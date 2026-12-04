import { useState } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { formatCurrency } from '../../../utils/formatters';
import type { accountTotals } from '../accountFigures';

const money = (centavos: number) => formatCurrency(centavos / 100, { exact: true });

/**
 * The totals of the accounts listed (after search and filters), the same line under the Clients
 * Directory and the Settlement & Ledger, so the two can be compared at a glance
 * (billed + held on cancelled orders = paid + balance − refund due).
 */
export function AccountTotalsLine({ totals }: Readonly<{ totals: ReturnType<typeof accountTotals> }>) {
  const item = (label: string, value: string, tone = 'text-ink') => (
    <span className="whitespace-nowrap"><span className="text-neutral-500">{label}</span> <b className={tone}>{value}</b></span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line bg-canvas px-4 py-2 font-mono text-[11px]"
      aria-label="Totals of the accounts listed">
      {item('Accounts', `${totals.count}${totals.count !== totals.active ? ` (${totals.count - totals.active} cancelled)` : ''}`)}
      {item('Billed', money(totals.billed))}
      {totals.discount > 0 && item('Discounts', money(totals.discount), 'text-amber-700')}
      {item('Paid (net of refunds)', money(totals.net), 'text-emerald-700')}
      {item('Balance', `${money(totals.balance)}${totals.owing ? ` · ${totals.owing} owe` : ''}`, totals.balance ? 'text-red-600' : 'text-emerald-700')}
      {totals.overpaid > 0 && item('Refund due', money(totals.overpaid), 'text-red-600')}
      {totals.held > 0 && item('Held on cancelled', money(totals.held))}
    </div>
  );
}

export interface SavedMismatch { id: string; label: string; lines: string[] }

/**
 * Job orders whose saved paid / refunded / balance (what the Clients Directory, the cashier and the
 * prints read) differ from their receipts (what the ledger adds up). Recalculate rewrites them from
 * the receipts on the server. Nothing shows while everything agrees, unless `showOk`.
 */
export function LedgerCheckBanner({ mismatches, checked, onFixed, showOk = false }: Readonly<{
  mismatches: SavedMismatch[]; checked: number; onFixed: () => void; showOk?: boolean;
}>) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  if (!mismatches.length) {
    if (!showOk) return null;
    return (
      <p className="flex items-center gap-2 border-2 border-emerald-600 bg-emerald-50 p-3 font-mono text-xs font-bold text-emerald-900">
        <ShieldCheck className="size-4 shrink-0" />
        All {checked} job orders: the saved paid, refunded and balance match their receipts, so the Clients Directory and the ledger agree.
      </p>
    );
  }
  const recalculate = async () => {
    setBusy(true);
    setMessage('');
    try {
      const result = await pb.send<{ fixed: unknown[] }>('/api/studioflow/ledger-check/recalculate', { method: 'POST' });
      setMessage(`Recalculated ${result.fixed.length} job order${result.fixed.length === 1 ? '' : 's'} from the receipts.`);
      onFixed();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not recalculate. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section role="alert" className="border-2 border-red-600 bg-red-50 p-3 font-mono text-xs text-red-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-black uppercase">
            <TriangleAlert className="size-4 shrink-0" />
            {mismatches.length} job order{mismatches.length === 1 ? '' : 's'}: saved figures differ from the receipts
          </p>
          <p className="mt-1 font-sans text-[11px]">
            The Clients Directory, the cashier and the prints read the figures saved on the job order; the ledger adds up the receipts.
            Recalculate rewrites the saved figures from the receipts (payments that count, minus refunds). No payment or refund is changed.
          </p>
          <ul className="mt-2 max-h-32 space-y-0.5 overflow-y-auto">
            {mismatches.map((one) => <li key={one.id}><b>{one.label}</b>: {one.lines.join(' · ')}</li>)}
          </ul>
          {message && <p className="mt-2 font-bold">{message}</p>}
        </div>
        <button type="button" onClick={() => void recalculate()} disabled={busy}
          className="btn-tactile shrink-0 border border-red-700 bg-red-600 px-3 py-2 text-[11px] font-black uppercase text-white cursor-pointer disabled:cursor-wait disabled:opacity-60">
          {busy ? 'Recalculating…' : 'Recalculate from receipts'}
        </button>
      </div>
    </section>
  );
}
