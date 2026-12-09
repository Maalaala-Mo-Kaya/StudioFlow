import type { PaymentRecord } from '../../types';

const timeOf = (value: string) => Date.parse(value.includes('T') ? value : value.replace(' ', 'T'));

/** Whether a payment counted at that moment: not while it was voided (a void may have been undone since). */
function countedAt(payment: PaymentRecord, at: number): boolean {
  if (payment.status === 'voided' && payment.voided_at && timeOf(payment.voided_at) <= at) return false;
  return !(payment.void_history ?? []).some((entry) => timeOf(entry.voidedAt) <= at && at < timeOf(entry.unvoidedAt));
}

/**
 * Each payment's balances as they stand without voided payments, for the printed forms. The server
 * saves `balance_before` / `balance_after` as they were on the day, so a void (or unvoid) made later
 * would leave every payment recorded after it printing a balance that no longer holds. Those get
 * `balance_corrected`. Other changes to the order (items, discounts) stay as they were that day.
 */
export function withCurrentBalances(payments: PaymentRecord[]): PaymentRecord[] {
  return payments.map((payment) => {
    // A voided receipt keeps what it said; old records saved no balances.
    if (payment.status === 'voided' || (!payment.balance_before && !payment.balance_after)) return payment;
    const at = timeOf(payment.created);
    let cents = 0;
    for (const other of payments) {
      if (other.id === payment.id || timeOf(other.created) >= at) continue;
      cents += (Number(countedAt(other, at)) - Number(other.status !== 'voided')) * Math.round(other.amount * 100);
    }
    if (!cents) return payment;
    const corrected = (value = 0) => Math.max(0, Math.round(value * 100) + cents) / 100;
    return { ...payment, balance_before: corrected(payment.balance_before), balance_after: corrected(payment.balance_after), balance_corrected: true };
  });
}
