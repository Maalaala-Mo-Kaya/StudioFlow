import type { PaymentRecord, RefundRecord, Registration, RevenueSplit } from '../types';

export const revenueKeys = ['studio', 'mua', 'unallocated'] as const;
export const emptyRevenue = (): RevenueSplit => ({ studio: 0, mua: 0, unallocated: 0 });
export const countedPayment = (payment: PaymentRecord) => (payment.status || 'completed') === 'completed';
export const toCentavos = (amount: number | undefined) => Math.round((amount || 0) * 100);
export const revenuePesos = ({ studio, mua, unallocated }: RevenueSplit): RevenueSplit =>
  ({ studio: studio / 100, mua: mua / 100, unallocated: unallocated / 100 });
export const discountCents = (reg: Registration) => (reg.revenue_discount?.studio ?? 0) + (reg.revenue_discount?.mua ?? 0);

export const canEditOrderDiscount = (reg: Registration) => reg.status === 'pending_payment'
  && toCentavos(reg.paid_amount) + toCentavos(reg.refunded_amount) === 0;

/**
 * How a discount is described next to its amount: "10%", or "Fixed amount" for one given in pesos
 * (its worked-out percentage, e.g. 6.68%, would only confuse). '' when there is none.
 */
export function discountRate(discount: { percentage?: number; fixed?: boolean; studio?: number; mua?: number } | null | undefined, total?: number): string {
  if (!discount) return '';
  if (discount.fixed) return 'Fixed amount';
  const credit = (discount.studio ?? 0) + (discount.mua ?? 0);
  const percentage = discount.percentage ?? (credit && total !== undefined ? credit * 100 / (total * 100 + credit) : undefined);
  return percentage === undefined ? '' : `${Number(percentage.toFixed(2))}%`;
}

type SavedDiscount = NonNullable<Registration['revenue_discount']>;

/** A discount given as a rate ("10%"), worked out again when the order is repriced (`isRate` in studio_revenue.js). */
export const isRateDiscount = (discount: SavedDiscount) => !discount.fixed && Number.isInteger(discount.percentage)
  && (discount.percentage ?? 0) > 0 && (discount.percentage ?? 0) <= 100;

/**
 * The discount credit (centavos) after the order's items change, as the server works it out (`refit` in
 * studio_revenue.js): a rate is that rate of the new Studio charges, rounded to the whole peso; a fixed
 * amount stays, at most the new Studio charges.
 */
export function refitDiscount(discount: SavedDiscount, charges: RevenueSplit, exempt = 0): number {
  // `exempt`: the order's retake fees (retakeFeeCents), never discounted.
  const base = Math.max(0, charges.studio - exempt);
  if (isRateDiscount(discount) && !charges.unallocated) return Math.round(base * (discount.percentage ?? 0) / 10000) * 100;
  return Math.min(discount.studio ?? 0, base);
}

/** What paid retakes added to the order (centavos), at most its other fees: never discounted (pb_hooks/studio_revenue.js retakeCents). */
export function retakeFeeCents(reg: Pick<Registration, 'order_changes' | 'other_fees'>): number {
  const total = (Array.isArray(reg.order_changes) ? reg.order_changes : []).reduce((sum, change) => change.kind === 'retake_fee' && change.fees
    ? sum + Math.max(0, toCentavos(change.fees.to) - toCentavos(change.fees.from)) : sum, 0);
  return Math.min(total, toCentavos(reg.other_fees ?? 0));
}

export function revenueTerms(reg?: Registration): RevenueSplit {
  const due = toCentavos(reg?.total_amount);
  const terms = reg?.revenue_terms;
  if (terms && revenueKeys.every((key) => Number.isSafeInteger(terms[key]) && terms[key] >= 0)
    && revenueKeys.reduce((sum, key) => sum + terms[key], 0) === due) return terms;
  return { ...emptyRevenue(), unallocated: due };
}

/**
 * How the cash received so far splits into Studio and MUA. **MUA first:** a client's payments cover
 * the order's MUA services before its Studio charges (artists are never paid from a discounted price),
 * so the MUA part counts as paid as soon as the cash covers it. What is left is Studio money. On an
 * order with charges that have no revenue type (older catalog records), that rest stays
 * unallocated, since it can't be told apart; cash above the total (overpaid) is unallocated too.
 */
export function allocateRevenue(net: number, terms: RevenueSplit): RevenueSplit {
  const total = terms.studio + terms.mua + terms.unallocated;
  if (net >= total) return { ...terms, unallocated: net - terms.studio - terms.mua };
  if (net <= 0) return { ...emptyRevenue(), unallocated: net };
  const mua = Math.min(net, terms.mua);
  const rest = net - mua;
  return terms.unallocated
    ? { studio: 0, mua, unallocated: rest }
    : { studio: rest, mua, unallocated: 0 };
}

/** Event movements in centavos, including reclassification of earlier cash on settlement. */
export function revenueMovements(reg: Registration | undefined, payments: PaymentRecord[], refunds: RefundRecord[]) {
  const terms = revenueTerms(reg);
  const events = [
    ...payments.filter(countedPayment).map((p) => ({
      key: 'p:' + p.id, date: p.created, sequence: p.receipt_no ?? p.id, amount: toCentavos(p.amount),
    })),
    ...refunds.map((r) => ({
      key: 'r:' + r.id, date: r.created, sequence: r.refund_no ?? r.id, amount: -toCentavos(r.amount),
    })),
  ].sort((a, b) => a.date.localeCompare(b.date) || Number(a.amount < 0) - Number(b.amount < 0)
    || a.sequence.localeCompare(b.sequence, undefined, { numeric: true }) || a.key.localeCompare(b.key));
  const movements = new Map<string, RevenueSplit>();
  let net = 0;
  let previous = emptyRevenue();
  for (const event of events) {
    net += event.amount;
    const next = allocateRevenue(net, terms);
    movements.set(event.key, {
      studio: next.studio - previous.studio,
      mua: next.mua - previous.mua,
      unallocated: next.unallocated - previous.unallocated,
    });
    previous = next;
  }
  return { movements, net: previous };
}
