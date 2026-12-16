import type { AddOn, Organization, Package, PaymentRecord, RefundRecord, Registration, RevenueSplit } from '../../types';
import { isWalkIn } from '../../utils/clientInfo';
import { getRegistrationAddOns } from '../../utils/registrationAddOns';
import { countedPayment, emptyRevenue, revenueKeys, revenueMovements, revenuePesos, revenueTerms } from '../../utils/revenue';

/**
 * One set of money rules for the admin overview cards, the school / package lists, the
 * Audit Export and the CSV, so they always agree. Amounts are added in centavos and returned in pesos.
 *
 * - A payment counts unless it is voided (or "refunded" on old records). Refunds are separate
 *   records dated when the money was given back; they never change the original payment.
 * - Collections = counted payments received in the period; Refunds = refunds given in the period;
 *   Net collections = Collections − Refunds.
 * - Gross invoiced = totals of job orders made in the period; a cancelled order counts only for the
 *   money it still holds (received − refunded), because the rest is no longer owed.
 * - Outstanding = what is still unpaid on the active (not cancelled) job orders made in the period.
 * - Checks: Gross = (Paid − Refunded on these orders) + Outstanding − Overpaid, and
 *   Collections − Refunds = (Paid − Refunded on these orders) + (Payments − Refunds for job orders made before the period).
 */

export const WALKIN_KEY = '__walkin';
export const UNKNOWN_PACKAGE = '__none';

export interface AuditOrder {
  revenue: RevenueSplit;
  registration: Registration;
  cancelled: boolean;
  /** The order's full price (job order total). */
  total: number;
  /** What it adds to Gross Invoiced (total, or only the money still held when cancelled). */
  billed: number;
  /** Counted payments ever received for it. */
  paid: number;
  /** Refunds ever given for it. */
  refunded: number;
  /** Paid − Refunded. */
  net: number;
  discountCredit: number;
  operationalCollected: number;
  /** Still unpaid (0 for cancelled orders). */
  balance: number;
  /** Net paid beyond the total: money owed back to the client (refund due). */
  overpaid: number;
  /** The studio's share of its MUA add-ons, as sold (0 on a cancelled order). */
  studioShare: number;
}

export interface AuditPayment {
  revenue: RevenueSplit;
  payment: PaymentRecord;
  registration?: Registration;
  counted: boolean;
  /** True when the job order was made before the period (only for Today / This Month). */
  earlierOrder: boolean;
}

export interface AuditRefund {
  revenue: RevenueSplit;
  refund: RefundRecord;
  registration?: Registration;
  earlierOrder: boolean;
}

export interface AuditGroup {
  key: string;
  code: string;
  name: string;
  /** Active job orders made in the period. */
  count: number;
  billed: number;
  /** Studio revenue: Studio cash received minus refunds in the period (as in the Studio revenue figure). */
  collected: number;
  /** Studio discount credits granted in the period. Billed − discount − collected − balance = 0 for each group. */
  discount: number;
  /** Studio charges on this group's job orders (made in the period) that no cash has been counted toward yet. */
  balance: number;
  /**
   * Cash received in the period not yet counted as Studio or MUA: downpayments on orders that mix
   * Studio and MUA charges (split when the order is fully paid), or charges with no revenue type.
   */
  held: number;
  /** The same figures for the MUA part of the studio (makeup services and shared MUA items such as Wardrobe). */
  muaCount: number;
  muaBilled: number;
  muaDiscount: number;
  /** MUA cash counted in the period (net of refunds): money to pay out to the MUA team. */
  muaCollected: number;
  muaBalance: number;
}

const emptyGroup = () => ({
  count: 0, billed: 0, collected: 0, discount: 0, balance: 0, held: 0,
  muaCount: 0, muaBilled: 0, muaDiscount: 0, muaCollected: 0, muaBalance: 0,
});

/** A discount credit counted in the period (granted then, on an active order), for the Discounts sheet. */
export interface AuditDiscount {
  registration: Registration;
  /** The credit counted (in pesos): the discount, up to what was still unpaid when it was given. */
  credit: number;
  percentage: number;
  /** Given as a peso amount (the percentage is worked out). */
  fixed: boolean;
  reason: string;
  by: string;
  at: string;
  earlierOrder: boolean;
}

export interface AuditData {
  since?: string;
  orders: AuditOrder[];
  payments: AuditPayment[];
  refunds: AuditRefund[];
  discounts: AuditDiscount[];
  totals: {
    gross: number;
    paidOnOrders: number;
    refundedOnOrders: number;
    outstanding: number;
    overpaid: number;
    /** Payments received in the period (before refunds). */
    collections: number;
    /** Refunds given in the period. */
    refunds: number;
    /** Collections − Refunds. */
    netCollections: number;
    discountCredits: number;
    analyticsCollected: number;
    revenue: RevenueSplit;
    collectionsOnEarlierOrders: number;
    refundsOnEarlierOrders: number;
    activeOrders: number;
    cancelledOrders: number;
    countedPayments: number;
    voidedPayments: number;
    refundCount: number;
  };
  /** Gross = (Paid − Refunded on these orders) + Outstanding − Overpaid. */
  ordersBalanced: boolean;
  /** Collections − Refunds = (Paid − Refunded on these orders) + (Payments − Refunds on earlier orders). */
  paymentsBalanced: boolean;
  bySchool: AuditGroup[];
  byPackage: AuditGroup[];
}

const cents = (amount: number | undefined) => Math.round((amount || 0) * 100);
const pesos = (value: number) => value / 100;
const createdTime = (value: string) => Date.parse(value.replace(' ', 'T'));
const inPeriod = (created: string, since?: string) => !since || created >= since;
/** A payment counts unless it was voided (or marked refunded under the old method). */
export const isCountedPayment = countedPayment;

export function buildAudit(
  registrations: Registration[],
  payments: PaymentRecord[],
  refunds: RefundRecord[] = [],
  since?: string,
  catalog: { organizations?: Organization[]; packages?: Package[]; addOns?: AddOn[] } = {},
): AuditData {
  // The share sold on the order; orders sold before shares were kept on them use the catalog's now
  // (the server's rule, studio_pricing.js studioShareCents).
  const catalogShare = new Map((catalog.addOns ?? []).map((add) => [add.id, Number(add.studio_share) || 0]));
  const studioShare = (reg: Registration) => getRegistrationAddOns(reg.add_ons)
    .filter((item) => item.revenue_category === 'mua')
    .reduce((sum, item) => {
      const share = Number.isFinite(item.studio_share) ? item.studio_share! : catalogShare.get(item.id ?? '') ?? 0;
      return sum + Math.max(0, Math.min(cents(share), cents(item.amount))) * (item.quantity ?? 1);
    }, 0);
  const regById = new Map(registrations.map((reg) => [reg.id, reg]));
  const groupByOrder = <T extends { registration: string }>(rows: T[]) => {
    const groups = new Map<string, T[]>();
    for (const row of rows) {
      if (!groups.has(row.registration)) groups.set(row.registration, []);
      groups.get(row.registration)!.push(row);
    }
    return groups;
  };
  const paymentGroups = groupByOrder(payments);
  const refundGroups = groupByOrder(refunds);
  const allocations = new Map([...new Set([...paymentGroups.keys(), ...refundGroups.keys()])].map((id) =>
    [id, revenueMovements(regById.get(id), paymentGroups.get(id) ?? [], refundGroups.get(id) ?? [])]));
  const paidById = new Map<string, number>();
  for (const payment of payments) {
    if (isCountedPayment(payment)) paidById.set(payment.registration, (paidById.get(payment.registration) ?? 0) + cents(payment.amount));
  }
  const refundedById = new Map<string, number>();
  for (const refund of refunds) refundedById.set(refund.registration, (refundedById.get(refund.registration) ?? 0) + cents(refund.amount));

  // Job orders made in the period.
  const orderRows = registrations
    .filter((reg) => inPeriod(reg.created, since))
    .sort((a, b) => (a.job_order_no || '').localeCompare(b.job_order_no || '') || createdTime(a.created) - createdTime(b.created))
    .map((registration) => {
      const cancelled = registration.status === 'cancelled';
      const total = cents(registration.total_amount);
      const paid = paidById.get(registration.id) ?? 0;
      const refunded = refundedById.get(registration.id) ?? 0;
      const net = paid - refunded;
      return {
        registration, cancelled, total, paid, refunded, net,
        revenue: allocations.get(registration.id)?.net ?? emptyRevenue(),
        billed: cancelled ? Math.max(0, net) : total,
        balance: cancelled ? 0 : Math.max(0, total - net),
        overpaid: cancelled ? 0 : Math.max(0, net - total),
        studioShare: cancelled ? 0 : studioShare(registration),
      };
    });
  const periodOrderIds = new Set(orderRows.map(({ registration }) => registration.id));

  // Payments received and refunds given in the period (voided payments listed but not counted).
  const paymentRows = payments
    .filter((payment) => inPeriod(payment.created, since))
    .sort((a, b) => createdTime(a.created) - createdTime(b.created) || a.id.localeCompare(b.id))
    .map((payment) => ({
      payment,
      revenue: allocations.get(payment.registration)?.movements.get('p:' + payment.id) ?? emptyRevenue(),
      registration: regById.get(payment.registration),
      counted: isCountedPayment(payment),
      earlierOrder: Boolean(since) && !periodOrderIds.has(payment.registration),
    }));
  const refundRows = refunds
    .filter((refund) => inPeriod(refund.created, since))
    .sort((a, b) => createdTime(a.created) - createdTime(b.created) || a.id.localeCompare(b.id))
    .map((refund) => ({
      refund,
      revenue: allocations.get(refund.registration)?.movements.get('r:' + refund.id) ?? emptyRevenue(),
      registration: regById.get(refund.registration),
      earlierOrder: Boolean(since) && !periodOrderIds.has(refund.registration),
    }));

  const sum = <T,>(rows: T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0);
  const gross = sum(orderRows, (row) => row.billed);
  const paidOnOrders = sum(orderRows, (row) => row.paid);
  const refundedOnOrders = sum(orderRows, (row) => row.refunded);
  const outstanding = sum(orderRows, (row) => row.balance);
  const overpaid = sum(orderRows, (row) => row.overpaid);
  // Cancelled orders that refunded more than they hold would make "billed" negative; keep the gap for the check.
  const cancelledShortfall = sum(orderRows.filter((row) => row.cancelled), (row) => Math.max(0, -row.net));
  const countedPayments = paymentRows.filter((row) => row.counted);
  const collections = sum(countedPayments, (row) => cents(row.payment.amount));
  const refundTotal = sum(refundRows, (row) => cents(row.refund.amount));
  const collectionsOnEarlierOrders = sum(countedPayments.filter((row) => row.earlierOrder), (row) => cents(row.payment.amount));
  const refundsOnEarlierOrders = sum(refundRows.filter((row) => row.earlierOrder), (row) => cents(row.refund.amount));

  // Breakdowns: schools (and walk-ins) and packages, each with a row for everything so totals match.
  const groupOf = (reg?: Registration) => (!reg || isWalkIn(reg) ? WALKIN_KEY : reg.organization || WALKIN_KEY);
  const packageOf = (reg?: Registration) => reg?.package_snapshot?.id || reg?.package || UNKNOWN_PACKAGE;
  const schools = new Map<string, AuditGroup>();
  for (const org of catalog.organizations ?? []) {
    schools.set(org.id, { key: org.id, code: org.code || 'ORG', name: org.name, ...emptyGroup() });
  }
  const packagesByKey = new Map<string, AuditGroup>();
  for (const pkg of catalog.packages ?? []) {
    packagesByKey.set(pkg.id, { key: pkg.id, code: pkg.code || 'PKG', name: pkg.name, ...emptyGroup() });
  }
  const schoolGroup = (reg?: Registration) => {
    const key = groupOf(reg);
    let group = schools.get(key);
    if (!group) {
      const org = reg?.expand?.organization;
      group = key === WALKIN_KEY
        ? { key, code: 'WALK-IN', name: 'Walk-in clients', ...emptyGroup() }
        : { key, code: org?.code || 'ORG', name: org?.name || 'Removed school', ...emptyGroup() };
      schools.set(key, group);
    }
    return group;
  };
  const packageGroup = (reg?: Registration) => {
    const key = packageOf(reg);
    let group = packagesByKey.get(key);
    if (!group) {
      const pkg = reg?.package_snapshot || reg?.expand?.package;
      group = { key, code: pkg?.code || '—', name: pkg?.name || 'No package / removed package', ...emptyGroup() };
      packagesByKey.set(key, group);
    }
    return group;
  };
  for (const row of orderRows) {
    for (const group of [schoolGroup(row.registration), packageGroup(row.registration)]) {
      if (!row.cancelled) group.count += 1;
      const terms = revenueTerms(row.registration);
      group.billed += row.cancelled ? row.revenue.studio : terms.studio + (row.registration.revenue_discount?.studio ?? 0);
      group.balance += row.cancelled ? 0 : Math.max(0, terms.studio - row.revenue.studio);
      // The MUA part, kept apart the same way.
      const muaCharge = terms.mua + (row.registration.revenue_discount?.mua ?? 0);
      if (!row.cancelled && muaCharge > 0) group.muaCount += 1;
      group.muaBilled += row.cancelled ? row.revenue.mua : muaCharge;
      group.muaBalance += row.cancelled ? 0 : Math.max(0, terms.mua - row.revenue.mua);
    }
  }
  const revenue = emptyRevenue();
  let discountCredits = 0;
  const orderCredits = new Map<string, number>();
  const discountRows: Omit<AuditDiscount, 'credit'>[] = [];
  for (const reg of registrations) {
    const discount = reg.revenue_discount;
    if (!discount || reg.status === 'cancelled' || !inPeriod(discount.at, since)) continue;
    const unpaid = Math.max(0, cents(reg.total_amount) + discount.studio + discount.mua
      - (paidById.get(reg.id) ?? 0) + (refundedById.get(reg.id) ?? 0));
    const studioCredit = Math.min(discount.studio, unpaid);
    const credit = studioCredit + Math.min(discount.mua, unpaid - studioCredit);
    orderCredits.set(reg.id, credit);
    discountCredits += credit;
    const full = cents(reg.total_amount) + discount.studio + discount.mua;
    discountRows.push({
      registration: reg, percentage: Number((discount.percentage ?? (full ? (discount.studio + discount.mua) * 100 / full : 0)).toFixed(2)),
      fixed: Boolean(discount.fixed), reason: discount.reason || '', by: discount.by || '', at: discount.at || '',
      earlierOrder: Boolean(since) && !periodOrderIds.has(reg.id),
    });
    schoolGroup(reg).discount += studioCredit;
    packageGroup(reg).discount += studioCredit;
    schoolGroup(reg).muaDiscount += credit - studioCredit;
    packageGroup(reg).muaDiscount += credit - studioCredit;
  }
  for (const row of [...countedPayments, ...refundRows]) {
    for (const group of [schoolGroup(row.registration), packageGroup(row.registration)]) {
      group.collected += row.revenue.studio;
      group.muaCollected += row.revenue.mua;
      group.held += row.revenue.unallocated;
    }
    for (const key of revenueKeys) revenue[key] += row.revenue[key];
  }
  const toPesos = (group: AuditGroup): AuditGroup => ({
    ...group, billed: pesos(group.billed), collected: pesos(group.collected), discount: pesos(group.discount), balance: pesos(group.balance), held: pesos(group.held),
    muaBilled: pesos(group.muaBilled), muaDiscount: pesos(group.muaDiscount), muaCollected: pesos(group.muaCollected), muaBalance: pesos(group.muaBalance),
  });
  // Walk-ins last; groups with nothing in the period after the active ones.
  const ordered = (groups: Iterable<AuditGroup>) => [...groups]
    .sort((a, b) => Number(a.key === WALKIN_KEY) - Number(b.key === WALKIN_KEY)
      || Number(!a.count && !a.collected && !a.discount) - Number(!b.count && !b.collected && !b.discount) || a.code.localeCompare(b.code))
    .map(toPesos);

  const netOnOrders = paidOnOrders - refundedOnOrders;
  return {
    since,
    orders: orderRows.map((row) => ({
      ...row, total: pesos(row.total), billed: pesos(row.billed), paid: pesos(row.paid), refunded: pesos(row.refunded),
      net: pesos(row.net), balance: pesos(row.balance), overpaid: pesos(row.overpaid), studioShare: pesos(row.studioShare),
      discountCredit: pesos(orderCredits.get(row.registration.id) ?? 0),
      operationalCollected: pesos(row.net + (orderCredits.get(row.registration.id) ?? 0)),
      revenue: revenuePesos(row.revenue),
    })),
    payments: paymentRows.map((row) => ({ ...row, revenue: revenuePesos(row.revenue) })),
    refunds: refundRows.map((row) => ({ ...row, revenue: revenuePesos(row.revenue) })),
    discounts: discountRows
      .map((row) => ({ ...row, credit: pesos(orderCredits.get(row.registration.id) ?? 0) }))
      .sort((a, b) => a.at.localeCompare(b.at)),
    totals: {
      gross: pesos(gross),
      paidOnOrders: pesos(paidOnOrders),
      refundedOnOrders: pesos(refundedOnOrders),
      outstanding: pesos(outstanding),
      overpaid: pesos(overpaid),
      collections: pesos(collections),
      refunds: pesos(refundTotal),
      netCollections: pesos(collections - refundTotal),
      discountCredits: pesos(discountCredits),
      analyticsCollected: pesos(collections - refundTotal + discountCredits),
      revenue: revenuePesos(revenue),
      collectionsOnEarlierOrders: pesos(collectionsOnEarlierOrders),
      refundsOnEarlierOrders: pesos(refundsOnEarlierOrders),
      activeOrders: orderRows.filter((row) => !row.cancelled).length,
      cancelledOrders: orderRows.filter((row) => row.cancelled).length,
      countedPayments: countedPayments.length,
      voidedPayments: paymentRows.length - countedPayments.length,
      refundCount: refundRows.length,
    },
    ordersBalanced: gross === netOnOrders + outstanding - overpaid + cancelledShortfall,
    paymentsBalanced: collections - refundTotal === netOnOrders + collectionsOnEarlierOrders - refundsOnEarlierOrders,
    bySchool: ordered(schools.values()),
    byPackage: ordered(packagesByKey.values()),
  };
}
