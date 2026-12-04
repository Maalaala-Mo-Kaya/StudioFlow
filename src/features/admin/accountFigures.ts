import type { PaymentRecord, RefundRecord, Registration } from '../../types';
import { countedPayment, discountCents, toCentavos } from '../../utils/revenue';

/**
 * One client's account, worked out from their receipts (payments and refunds): the single rule the
 * Clients Directory and the Settlement & Ledger both show, so the two always agree. Centavos.
 * Mirrors `ledger` / `applyTotals` in pb_hooks/studio_ledger.js.
 */
export interface AccountFigures {
  cancelled: boolean;
  /** The job order total (after any discount). */
  total: number;
  /** The discount given (0 on a cancelled order). */
  discount: number;
  /** Counted payments (not voided). */
  paid: number;
  refunded: number;
  /** Paid − refunded. */
  net: number;
  /** The discount counted as settled: up to what was still unpaid. */
  credit: number;
  /** Still to collect (0 when cancelled). */
  balance: number;
  /** Paid above the total on an active order: a refund is due. */
  overpaid: number;
  /** Money a cancelled order still holds (to refund). */
  held: number;
  /** Most that can be refunded now. */
  refundable: number;
}

/** Payments and refunds by job order, for many accounts at once. */
export function receiptsByOrder(payments: PaymentRecord[], refunds: RefundRecord[]) {
  const byOrder = new Map<string, { payments: PaymentRecord[]; refunds: RefundRecord[] }>();
  const of = (id: string) => {
    let entry = byOrder.get(id);
    if (!entry) byOrder.set(id, entry = { payments: [], refunds: [] });
    return entry;
  };
  for (const payment of payments) of(payment.registration).payments.push(payment);
  for (const refund of refunds) of(refund.registration).refunds.push(refund);
  return byOrder;
}

export function accountFigures(registration: Registration, payments: PaymentRecord[] = [], refunds: RefundRecord[] = []): AccountFigures {
  const cancelled = registration.status === 'cancelled';
  const paid = payments.reduce((sum, payment) => (countedPayment(payment) ? sum + toCentavos(payment.amount) : sum), 0);
  const refunded = refunds.reduce((sum, refund) => sum + toCentavos(refund.amount), 0);
  const net = paid - refunded;
  const total = toCentavos(registration.total_amount);
  const discount = cancelled ? 0 : discountCents(registration);
  const overpaid = cancelled ? 0 : Math.max(0, net - total);
  return {
    cancelled, total, discount, paid, refunded, net,
    credit: Math.min(discount, Math.max(0, total + discount - net)),
    balance: cancelled ? 0 : Math.max(0, total - net),
    overpaid,
    held: cancelled ? Math.max(0, net) : 0,
    refundable: cancelled ? Math.max(0, net) : overpaid,
  };
}

/** What the job order record says it was paid and still owes (the server keeps them from the receipts). */
export const savedFigures = (registration: Registration) => ({
  net: toCentavos(registration.paid_amount),
  refunded: toCentavos(registration.refunded_amount),
  balance: toCentavos(registration.balance),
});

/**
 * Where the job order's saved paid / refunded / balance differ from its receipts, as readable
 * lines ("" when they agree). The server's Recalculate fixes these.
 */
export function savedMismatch(registration: Registration, figures: AccountFigures): string[] {
  const saved = savedFigures(registration);
  const peso = (centavos: number) => `₱${(centavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const lines: string[] = [];
  if (saved.net !== figures.net) lines.push(`paid ${peso(saved.net)} saved, receipts say ${peso(figures.net)}`);
  if (saved.refunded !== figures.refunded) lines.push(`refunded ${peso(saved.refunded)} saved, refunds say ${peso(figures.refunded)}`);
  if (saved.balance !== figures.balance) lines.push(`balance ${peso(saved.balance)} saved, receipts say ${peso(figures.balance)}`);
  return lines;
}

/** Totals of a list of accounts (centavos), for the lines under the directory and the ledger. */
export function accountTotals(accounts: AccountFigures[]) {
  const sum = (value: (account: AccountFigures) => number) => accounts.reduce((total, account) => total + value(account), 0);
  const active = accounts.filter((account) => !account.cancelled);
  return {
    count: accounts.length,
    active: active.length,
    billed: sum((a) => (a.cancelled ? 0 : a.total)),
    discount: sum((a) => a.discount),
    net: sum((a) => a.net),
    balance: sum((a) => a.balance),
    owing: active.filter((a) => a.balance > 0).length,
    overpaid: sum((a) => a.overpaid),
    held: sum((a) => a.held),
  };
}
