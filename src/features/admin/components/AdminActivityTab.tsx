import React, { useState } from 'react';
import { History } from 'lucide-react';
import { DataFeedback } from '../../../components/common/DataFeedback';
import { useWorkflowData } from '../../../hooks/useWorkflowData';
import { clampDay, useStudioCalendar } from '../../../hooks/useStudioCalendar';
import { studioDate } from '../../../utils/studioDay';
import { formatCurrency, formatJobOrderNo } from '../../../utils/formatters';
import { usePagedList } from '../../../hooks/usePagedList';
import { useAlignedBlocks } from '../../../hooks/useAlignedBlocks';
import { ListPager } from '../../../components/common/ListPager';

type Kind = 'money' | 'order' | 'expense' | 'system';
interface ActivityEvent {
  at: string; kind: Kind; title: string; detail: string; by: string; amount?: number;
  registration?: string; jobOrder?: string; client?: string;
}
interface Activity { from: string; to: string; total: number; events: ActivityEvent[]; truncated: boolean }

const kinds: { id: '' | Kind; label: string }[] = [
  { id: '', label: 'Everything' }, { id: 'money', label: 'Money' }, { id: 'order', label: 'Orders' }, { id: 'expense', label: 'Expenses' },
  { id: 'system', label: 'System (DEV CON, storage)' },
];
const kindStyle: Record<Kind, string> = {
  money: 'border-emerald-500 text-emerald-800', order: 'border-gold text-gold-soft', expense: 'border-red-400 text-red-700',
  system: 'border-red-700 bg-red-50 text-red-800',
};

const timeOf = (at: string) => new Date(at).toLocaleString('en-PH', {
  timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

/**
 * Admin → Dashboard → Activity log (pb_hooks/studio_activity.js): every payment, void, refund, order
 * change (items, discounts, retake fees, counter prices), cancellation, release, retake, priority
 * correction, cashier edit, expense and day close, newest first, for the days chosen. Read from the
 * records the studio keeps anyway: it stores nothing and there is nothing to delete.
 */
export const AdminActivityTab: React.FC = () => {
  const calendar = useStudioCalendar();
  const today = studioDate();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [kind, setKind] = useState<'' | Kind>('');
  const [search, setSearch] = useState('');
  const { data, loading, error, refresh } = useWorkflowData<Activity>(
    `/activity?${new URLSearchParams({ from, to, ...(kind ? { kind } : {}) })}`, 60_000, true);
  const shown = data && data.from === from && data.to === to ? data : undefined;
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const events = (shown?.events ?? []).filter((event) => !words.length
    || words.every((word) => [event.title, event.detail, event.by, event.client, event.jobOrder].join(' ').toLowerCase().includes(word)));
  const tableRef = useAlignedBlocks();
  const pager = usePagedList(events, { pageSize: 25 });
  const moneyIn = events.filter((event) => event.kind === 'money' && (event.amount ?? 0) > 0).reduce((sum, event) => sum + (event.amount ?? 0), 0);
  const moneyOut = events.filter((event) => (event.kind === 'money' || event.kind === 'expense') && (event.amount ?? 0) < 0)
    .reduce((sum, event) => sum - (event.amount ?? 0), 0);

  const quick = (days: number) => {
    const start = new Date(Date.parse(today + 'T00:00:00Z') - (days - 1) * 86400000).toISOString().slice(0, 10);
    setFrom(clampDay(start, calendar.start)); setTo(today); pager.setPage(1);
  };

  return (
    <section aria-label="Activity log" className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 border-2 border-line bg-panel p-4 shadow-lux">
        <History className="size-6 shrink-0 self-start text-gold" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1 text-xs text-neutral-700">
          <h2 className="m-0 text-sm font-black uppercase tracking-wider text-ink">Activity log</h2>
          <p className="m-0">Who did what with money and job orders, newest first. Read from the studio&apos;s own records, so nothing extra is stored and nothing can be erased.</p>
        </div>
        <label className="block text-[11px] font-black uppercase tracking-wider text-ink">From
          <input type="date" value={from} min={calendar.start || undefined} max={to}
            onChange={(event) => { if (event.target.value) { setFrom(clampDay(event.target.value, calendar.start, to)); pager.setPage(1); } }}
            className="mt-1 block min-h-[42px] border border-neutral-400 bg-canvas px-3 text-sm font-normal" />
        </label>
        <label className="block text-[11px] font-black uppercase tracking-wider text-ink">To
          <input type="date" value={to} min={from} max={today}
            onChange={(event) => { if (event.target.value) { setTo(clampDay(event.target.value, from, today)); pager.setPage(1); } }}
            className="mt-1 block min-h-[42px] border border-neutral-400 bg-canvas px-3 text-sm font-normal" />
        </label>
        <div className="flex gap-1.5">
          {([[1, 'Today'], [7, '7 days'], [30, '30 days']] as const).map(([days, label]) => (
            <button key={days} type="button" onClick={() => quick(days)}
              className="btn-tactile min-h-[42px] border border-line bg-canvas px-3 text-[11px] font-black uppercase tracking-wider text-ink cursor-pointer">{label}</button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {kinds.map((item) => (
          <button key={item.id || 'all'} type="button" aria-pressed={kind === item.id} onClick={() => { setKind(item.id); pager.setPage(1); }}
            className={`btn-tactile min-h-10 border px-3 text-[11px] font-black uppercase tracking-wider cursor-pointer ${kind === item.id ? 'border-line bg-obsidian text-gold' : 'border-neutral-300 bg-canvas text-neutral-700'}`}>
            {item.label}
          </button>
        ))}
        <input type="search" value={search} onChange={(event) => { setSearch(event.target.value); pager.setPage(1); }}
          placeholder="Search client, JO, staff, receipt no., reason…"
          className="min-h-10 min-w-[16rem] flex-1 border border-neutral-400 bg-canvas px-3 text-sm" />
      </div>

      <DataFeedback loading={loading && !shown} error={error} onRetry={refresh} loadingMessage="Reading the activity…" />

      {shown && (
        <>
          <p className="m-0 font-mono text-xs text-neutral-700">
            {events.length} event{events.length === 1 ? '' : 's'}
            {' · '}money in <b className="text-emerald-700">{formatCurrency(moneyIn, { exact: true })}</b>
            {' · '}out (refunds, voids, expenses, cash taken) <b className="text-red-700">{formatCurrency(moneyOut, { exact: true })}</b>
            {shown.truncated && <span className="text-amber-700"> · showing the newest {shown.events.length} of {shown.total}: pick fewer days</span>}
          </p>
          <div className="overflow-x-auto border-2 border-line bg-panel">
            <table ref={tableRef} className="w-full min-w-[860px] text-xs">
              <thead>
                <tr className="border-b-2 border-line text-center uppercase tracking-wide">
                  <th className="p-2">When</th><th className="p-2">What</th><th className="p-2">Client</th>
                  <th className="p-2">Details</th><th className="p-2">By</th><th className="p-2">Amount</th>
                </tr>
              </thead>
              <tbody>
                {events.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-neutral-600">Nothing happened in these days{words.length ? ' that matches the search' : ''}.</td></tr>}
                {pager.items.map((event, index) => (
                  <tr key={`${event.at}-${index}`} className="border-b border-line align-top">
                    <td className="whitespace-nowrap p-2 font-mono"><div data-block="when" className="mx-auto w-fit max-w-full">{timeOf(event.at)}</div></td>
                    <td className="p-2"><div data-block="what" className="mx-auto w-fit max-w-full"><span className={`inline-block whitespace-nowrap border px-1.5 py-0.5 text-[10px] font-black uppercase ${kindStyle[event.kind]}`}>{event.title}</span></div></td>
                    <td className="p-2"><div data-block="client" className="mx-auto w-fit max-w-full">{event.client
                      ? <><span className="font-bold">{event.client}</span>{event.jobOrder && <span className="block font-mono text-neutral-500">JO {formatJobOrderNo(event.jobOrder)}</span>}</>
                      : <span className="text-neutral-400">—</span>}</div></td>
                    <td className="p-2 text-neutral-700"><div data-block="detail" className="mx-auto w-fit max-w-full">{event.detail || '—'}</div></td>
                    <td className="whitespace-nowrap p-2"><div data-block="by" className="mx-auto w-fit max-w-full">{event.by || '—'}</div></td>
                    <td className={`whitespace-nowrap p-2 text-center font-mono font-black ${(event.amount ?? 0) < 0 ? 'text-red-700' : (event.amount ?? 0) > 0 ? 'text-emerald-700' : 'text-neutral-400'}`}>
                      {event.amount ? `${event.amount > 0 ? '+' : '−'}${formatCurrency(Math.abs(event.amount), { exact: true })}` : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ListPager pager={pager} noun="events" />
        </>
      )}
    </section>
  );
};
