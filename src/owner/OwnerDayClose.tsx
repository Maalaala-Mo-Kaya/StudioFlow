import React, { useState } from 'react';
import { STATUS_LABEL, differenceLabel, peso, statusClass, totalOf, type DayCloseReport, type DayCloseRow } from '../features/cashier/dayClose';
import { DayCloseDetails } from '../features/cashier/components/DayCloseDetails';

type Filter = 'all' | DayCloseRow['status'];
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'difference', label: 'Off' }, { id: 'changed', label: 'Changed after count' },
  { id: 'open', label: 'Not counted' }, { id: 'matched', label: 'Matched' },
];

/**
 * The cashier day close, as the cashier and the admin see it: for each day and cashier, what the
 * payments say, what the cashier counted and the difference, with their note and every recount.
 */
export const OwnerDayClose: React.FC<{ report: DayCloseReport }> = ({ report }) => {
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<DayCloseRow | null>(null);
  const count = (status: DayCloseRow['status']) => report.rows.filter((row) => row.status === status).length;
  const rows = filter === 'all' ? report.rows : report.rows.filter((row) => row.status === filter);
  const short = report.rows.reduce((total, row) => total + Math.min(0, row.difference ? totalOf(row.difference) : 0), 0);
  const over = report.rows.reduce((total, row) => total + Math.max(0, row.difference ? totalOf(row.difference) : 0), 0);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        {([['Matched', count('matched'), 'text-emerald-700'], ['Off', count('difference'), count('difference') ? 'text-red-700' : 'text-ink'],
          ['Changed after count', count('changed'), count('changed') ? 'text-amber-700' : 'text-ink'], ['Not counted', count('open'), count('open') ? 'text-amber-700' : 'text-ink']] as const)
          .map(([label, value, tone]) => (
            <div key={label} className="border-2 border-line bg-panel p-3">
              <p className="m-0 font-mono text-[10px] font-black uppercase tracking-wider text-neutral-600">{label}</p>
              <p className={`m-0 font-mono text-2xl font-black ${tone}`}>{value}</p>
            </div>
          ))}
      </div>
      <p className="m-0 text-xs text-neutral-600">
        {report.from} to {report.to} · short {peso(Math.abs(short))} · over {peso(over)} in total.
        {' '}Each cashier counts at the end of the day in StudioFlow (Cashier → Close my day); the system compares it with the payments they recorded.
      </p>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
        {FILTERS.map(({ id, label }) => (
          <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id}
            className={`btn-tactile min-h-9 px-3 text-[10px] font-black uppercase tracking-wider cursor-pointer ${filter === id
              ? 'bg-gold text-on-gold' : 'border border-line bg-panel text-ink'}`}>{label}</button>
        ))}
      </div>

      <div className="overflow-x-auto border-2 border-line bg-panel">
        <table className="w-full min-w-[720px] border-collapse font-mono text-xs">
          <thead>
            <tr className="border-b-2 border-line text-left text-[10px] uppercase tracking-wider text-neutral-600">
              <th className="p-2">Day</th><th className="p-2">Cashier</th><th className="p-2">Status</th><th className="p-2 text-right">System</th>
              <th className="p-2 text-right">Counted</th><th className="p-2 text-right">Difference</th><th className="p-2">Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.day}|${row.cashierId}`} onClick={() => setOpen(row)} className="cursor-pointer border-b border-line hover:bg-gold-wash">
                <td className="p-2">{row.day}</td>
                <td className="p-2 font-black uppercase">{row.cashierName || 'Not recorded'}</td>
                <td className="p-2"><span className={`inline-block border px-1.5 py-0.5 text-[10px] font-black uppercase ${statusClass(row.status)}`}>{STATUS_LABEL[row.status]}</span></td>
                <td className="p-2 text-right">{peso(row.expectedTotal + (row.close?.float ?? 0))}</td>
                <td className="p-2 text-right">{row.close ? peso(totalOf(row.close.counted)) : '—'}</td>
                <td className={`p-2 text-right font-bold ${row.difference && totalOf(row.difference) !== 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                  {row.difference ? differenceLabel(totalOf(row.difference)) : '—'}
                </td>
                <td className="p-2 font-sans text-[11px] text-neutral-600">{row.close?.note || ''}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="p-6 text-center font-sans text-neutral-600">Nothing to show for this filter.</td></tr>}
          </tbody>
        </table>
      </div>
      {open && <DayCloseDetails row={open} onClose={() => setOpen(null)} />}
    </div>
  );
};
