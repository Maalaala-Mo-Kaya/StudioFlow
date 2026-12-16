import React, { useState } from 'react';
import { Block } from '../components/common/Block';
import { useAlignedBlocks } from '../hooks/useAlignedBlocks';
import { CheckCircle2, TriangleAlert } from 'lucide-react';
import { peso } from '../features/cashier/dayClose';
import type { OwnerGroup, OwnerPeriodId, OwnerSummary } from './ownerTypes';

const PERIODS: { id: OwnerPeriodId; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: 'month', label: 'This month' }, { id: 'all', label: 'All time' },
];

/** The Admin → Analytics figures for a period (the same audit rules, built on the studio PC). */
export const OwnerOverview: React.FC<{ summary: OwnerSummary }> = ({ summary }) => {
  const [period, setPeriod] = useState<OwnerPeriodId>('today');
  const data = summary.periods[period];
  const { totals } = data;
  const cash = totals.collections - totals.refunds;
  const words = period === 'today' ? 'today' : period === 'month' ? 'this month' : 'so far';
  const dayClose = summary.dayClose.rows.filter((row) => row.day === summary.day);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Period">
        {PERIODS.map(({ id, label }) => (
          <button key={id} type="button" onClick={() => setPeriod(id)} aria-pressed={period === id}
            className={`btn-tactile min-h-10 px-4 text-[11px] font-black uppercase tracking-wider cursor-pointer ${period === id
              ? 'bg-gold text-on-gold' : 'border border-line bg-panel text-ink'}`}>{label}</button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card dark label={period === 'all' ? 'Total collections' : `Collected ${words}`} value={peso(cash)}
          note={totals.discountCredits > 0 ? `Cash, net of refunds · + ${peso(totals.discountCredits)} discount credits = ${peso(totals.analyticsCollected)} settled` : 'Cash received, net of refunds'} />
        <Card label="Gross invoiced" value={peso(totals.gross)}
          note={`Job orders made ${words} · ${totals.activeOrders} client${totals.activeOrders === 1 ? '' : 's'}${totals.cancelledOrders ? ` (${totals.cancelledOrders} cancelled not counted)` : ''}`} />
        <Card label="Outstanding balances" value={peso(totals.outstanding)} tone="red"
          note={period === 'all' ? 'Still to collect from active orders' : `Still unpaid on the job orders made ${words}`} />
        <Card label="Payments" value={String(totals.countedPayments)}
          note={`${totals.voidedPayments} voided · ${totals.refundCount} refund${totals.refundCount === 1 ? '' : 's'} (${peso(totals.refunds)})`} />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card label="Studio revenue" value={peso(totals.revenue.studio)} note="Studio share of the cash" />
        <Card label="MUA services" value={peso(totals.revenue.mua)} note="To pay out to the MUA team" />
        <Card label="Held, not yet split" value={peso(totals.revenue.unallocated)}
          note="Downpayments on orders with Studio and MUA charges, split when fully paid" />
      </div>

      {/* As on Admin → Analytics: money out, and what the studio keeps after it (MUA money is the team's). */}
      {data.expenses !== undefined && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Card label="Expenses" value={peso(data.expenses)} tone={data.expenses > 0 ? 'red' : undefined}
            note={`Money the studio spent ${words}, by the day spent (voided ones not counted)`} />
          <Card label="Studio net after expenses" value={peso(Math.round((totals.revenue.studio - data.expenses) * 100) / 100)}
            note="Studio revenue − expenses (MUA money is paid to the MUA team, so it is left out)" />
        </div>
      )}

      <p role="status" className={`m-0 flex items-start gap-2 border p-3 text-xs ${data.balanced
        ? 'border-emerald-400 bg-emerald-50 text-emerald-900' : 'border-red-300 bg-red-50 text-red-800'}`}>
        {data.balanced ? <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" /> : <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />}
        {data.balanced
          ? `Balanced: gross ${peso(totals.gross)} = paid ${peso(totals.paidOnOrders - totals.refundedOnOrders)} + balances ${peso(totals.outstanding)}${totals.overpaid ? ` − overpaid ${peso(totals.overpaid)}` : ''}. Collections ${peso(cash)} include ${peso(totals.collectionsOnEarlierOrders - totals.refundsOnEarlierOrders)} for older job orders.`
          : 'The totals do not add up for this period. Download the Audit Export and check its Summary sheet, or ask the admin.'}
      </p>
      {/* The ledger check: the figures the cashier and the prints read, against the receipts. */}
      {summary.ledgerMismatches !== undefined && (summary.ledgerMismatches > 0 ? (
        <p role="alert" className="m-0 flex items-start gap-2 border border-red-300 bg-red-50 p-3 text-xs text-red-800">
          <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
          {summary.ledgerMismatches} job order{summary.ledgerMismatches === 1 ? '\'s' : 's\''} saved paid / balance figures differ from {summary.ledgerMismatches === 1 ? 'its' : 'their'} receipts.
          The figures above come from the receipts; the admin fixes the saved ones with Recalculate in StudioFlow (Clients Directory or Settlement &amp; Ledger).
        </p>
      ) : (
        <p role="status" className="m-0 flex items-start gap-2 border border-emerald-400 bg-emerald-50 p-3 text-xs text-emerald-900">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          Ledger check: every job order's saved paid and balance figures match its receipts.
        </p>
      ))}
      {summary.unallocatedOrders > 0 && (
        <p role="alert" className="m-0 border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          {summary.unallocatedOrders} job order{summary.unallocatedOrders === 1 ? ' has' : 's have'} charges with no Studio / MUA type, so part of the cash can't be split. The admin fixes this in StudioFlow (Analytics shows the list).
        </p>
      )}

      {dayClose.length > 0 && (
        <section className="border-2 border-line bg-panel p-4">
          <h2 className="m-0 mb-2 text-xs font-black uppercase tracking-wider">Cashiers today</h2>
          <ul className="m-0 list-none space-y-1 p-0 text-xs">
            {dayClose.map((row) => (
              <li key={row.cashierId} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-1.5">
                <span className="font-black uppercase">{row.cashierName || 'Not recorded'}</span>
                <span className="font-mono">{peso(row.expectedTotal)} · {row.payments} payment{row.payments === 1 ? '' : 's'} · {row.close ? (row.status === 'matched' ? 'counted, matches' : row.status === 'changed' ? 'counted, changed after' : 'counted, off') : 'not counted yet'}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Groups title="By school / client type" groups={data.bySchool} />
      <Groups title="By package" groups={data.byPackage} />
    </div>
  );
};

function Card({ label, value, note, dark = false, tone }: { label: string; value: string; note: string; dark?: boolean; tone?: 'red' }) {
  return (
    <div className={`border-2 border-line p-4 ${dark ? 'theme-night bg-obsidian text-white shadow-lux-gold' : 'bg-panel shadow-lux'}`}>
      <p className={`m-0 font-mono text-[10px] font-black uppercase tracking-wider ${dark ? 'text-gold' : 'text-neutral-600'}`}>{label}</p>
      <p className={`m-0 mt-1 font-mono text-2xl font-black ${dark ? 'text-gold' : tone === 'red' ? 'text-red-600' : 'text-ink'}`}>{value}</p>
      <p className={`m-0 mt-1 text-[11px] ${dark ? 'text-neutral-400' : 'text-neutral-500'}`}>{note}</p>
    </div>
  );
}

function Groups({ title, groups }: { title: string; groups: OwnerGroup[] }) {
  const tableRef = useAlignedBlocks();
  if (!groups.length) return null;
  return (
    <section className="border-2 border-line bg-panel p-4">
      <h2 className="m-0 mb-2 text-xs font-black uppercase tracking-wider">{title}</h2>
      <div className="overflow-x-auto">
        <table ref={tableRef} className="[&_th]:text-center w-full min-w-[640px] border-collapse font-mono text-xs">
          <thead>
            <tr className="border-b-2 border-line text-center text-[10px] uppercase tracking-wider text-neutral-600">
              <th className="py-1.5 pr-2">Name</th><th className="py-1.5 pr-2">Orders</th><th className="py-1.5 pr-2">Billed</th>
              <th className="py-1.5 pr-2">Discount</th><th className="py-1.5 pr-2">Collected</th><th className="py-1.5 pr-2">Held</th>
              <th className="py-1.5 pr-2">Balance</th><th className="py-1.5">MUA collected</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <tr key={group.code + group.name} className="border-b border-line">
                <td className="py-1.5 pr-2 font-sans"><Block column="c0"><b>{group.code}</b> <span className="text-neutral-600">{group.name !== group.code ? group.name : ''}</span></Block></td>
                <td className="py-1.5 pr-2 text-right"><Block column="c1">{group.count}</Block></td>
                <td className="py-1.5 pr-2 text-right"><Block column="c2">{peso(group.billed)}</Block></td>
                <td className="py-1.5 pr-2 text-right"><Block column="c3">{group.discount ? `−${peso(group.discount)}` : '—'}</Block></td>
                <td className="py-1.5 pr-2 text-right"><Block column="c4">{peso(group.collected)}</Block></td>
                <td className="py-1.5 pr-2 text-right"><Block column="c5">{group.held ? peso(group.held) : '—'}</Block></td>
                <td className={`py-1.5 pr-2 text-right ${group.balance > 0 ? 'text-red-700' : ''}`}><Block column="c6">{peso(group.balance)}</Block></td>
                <td className="py-1.5 text-right"><Block column="c7">{group.muaCollected ? peso(group.muaCollected) : '—'}</Block></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 mt-2 text-[11px] text-neutral-500">Studio charges: billed − discount − collected − balance = 0 for each line. Held is cash not yet split between Studio and MUA.</p>
    </section>
  );
}
