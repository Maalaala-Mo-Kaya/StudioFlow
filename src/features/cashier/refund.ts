import type { Registration } from '../../types';
import { toCentavos } from '../../utils/revenue';

/**
 * What can be given back on a job order now (pesos), as the server allows it (refundable in
 * pb_hooks/studio_ledger.js): a cancelled order, what it still holds; an active one, what was paid
 * above its total (after a price change). 0 = nothing to refund.
 */
export function refundableOf(reg: Registration): number {
  const paid = toCentavos(reg.paid_amount);
  const centavos = reg.status === 'cancelled' ? paid : paid - toCentavos(reg.total_amount);
  return Math.max(0, centavos) / 100;
}
