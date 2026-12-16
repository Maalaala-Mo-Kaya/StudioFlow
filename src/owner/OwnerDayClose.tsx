import React, { useState } from 'react';
import { Block } from '../components/common/Block';
import { useAlignedBlocks } from '../hooks/useAlignedBlocks';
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
  const tableRef = useAlignedBlocks();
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
        <table ref={tableRef} className="[&_th]:text-center w-full min-w-[720px] border-collapse font-mono text-xs">
          <thead>
            <tr className="border-b-2 border-line text-center text-[10px] uppercase tracking-wider text-neutral-600">
              <th className="p-2">Day</th><th className="p-2">Cashier</th><th className="p-2">Status</th><th className="p-2">System</th>
              <th className="p-2">Counted</th><th className="p-2">Difference</th><th className="p-2">Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.day}|${row.cashierId}`} onClick={() => setOpen(row)} className="cursor-pointer border-b border-line hover:bg-gold-wash">
                <td className="p-2"><Block column="c0">{row.day}</Block></td>
                <td className="p-2 font-black uppercase"><Block column="c1">{row.cashierName || 'Not recorded'}</Block></td>
                <td className="p-2"><Block column="c2"><span className={`inline-block border px-1.5 py-0.5 text-[10px] font-black uppercase ${statusClass(row.status)}`}>{STATUS_LABEL[row.status]}</span></Block></td>
                <td className="p-2 text-right"><Block column="c3">{peso(row.expectedTotal + (row.close?.float ?? 0))}</Block></td>
                <td className="p-2 text-right"><Block column="c4">{row.close ? peso(totalOf(row.close.counted)) : '—'}</Block></td>
                <td className={`p-2 text-right font-bold ${row.difference && totalOf(row.difference) !== 0 ? 'text-red-700' : 'text-emerald-700'}`}><Block column="c5">
                  {row.difference ? differenceLabel(totalOf(row.difference)) : '—'}
                </Block></td>
                <td className="p-2 font-sans text-[11px] text-neutral-600"><Block column="c6">{row.close?.note || ''}</Block></td>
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
