import React, { useState } from 'react';
import { ClipboardCheck, Download, EyeOff } from 'lucide-react';
import { DataFeedback } from '../../../components/common/DataFeedback';
import { DataTable, type DataTableColumn } from '../../../components/common/DataTable';
import { useWorkflowData, workflowError } from '../../../hooks/useWorkflowData';
import { setBlindCount } from '../../cashier/dayCloseApi';
import { clampDay, useStudioCalendar } from '../../../hooks/useStudioCalendar';
import { downloadBlob } from '../../../utils/downloadBlob';
import { stationButton, stationCard } from '../../workflow/StationLayout';
import { STATUS_LABEL, differenceLabel, peso, statusClass, totalOf, type DayCloseReport, type DayCloseRow } from '../../cashier/dayClose';
import { DayCloseDetails } from '../../cashier/components/DayCloseDetails';
import { excelBytes } from '../../../utils/excelBytes';

const manilaDay = (offsetDays = 0) => new Date(Date.now() + 8 * 3600000 + offsetDays * 86400000).toISOString().slice(0, 10);

/**
 * Every cashier's day: what the payments and refunds say beside what the cashier counted (Close my
 * day). The owner's site shows the same report.
 */
export const DayClosePanel: React.FC = () => {
  const today = manilaDay();
  const [range, setRange] = useState({ from: manilaDay(-13), to: today });
  const calendar = useStudioCalendar();
  const { start } = calendar;
  const valid = range.from && range.to && range.from <= range.to;
  const { data: report, loading, refreshing, error, refresh } = useWorkflowData<DayCloseReport>(
    valid ? `/day-close/report?from=${range.from}&to=${range.to}` : null);
  const [open, setOpen] = useState<DayCloseRow | null>(null);
  const [exporting, setExporting] = useState(false);
  const rows = report?.rows ?? [];
  // Blind count switch: cashiers count without seeing what the system expects.
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const blind = Boolean(report?.blind);
  const toggleBlind = async () => {
    setSwitching(true);
    setSwitchError('');
    try {
      await setBlindCount(!blind);
      refresh();
    } catch (err) {
      setSwitchError(workflowError(err));
    } finally {
      setSwitching(false);
    }
  };
  const count = (status: DayCloseRow['status']) => rows.filter((row) => row.status === status).length;

  const exportExcel = async () => {
    if (!report || exporting) return;
    setExporting(true);
    try {
      const { buildDayCloseWorkbook } = await import('../../cashier/dayCloseWorkbook');
      const bytes = await excelBytes(await buildDayCloseWorkbook(report));
      downloadBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        `StudioFlow-DayClose_${report.from}_to_${report.to}.xlsx`);
    } finally {
      setExporting(false);
    }
  };

  const columns: DataTableColumn<DayCloseRow>[] = [
    { id: 'day', header: 'Day', width: 100, accessor: (row) => row.day },
    { id: 'cashier', header: 'Cashier', minWidth: 140, cellClassName: 'font-black uppercase', accessor: (row) => row.cashierName || 'Not recorded' },
    { id: 'status', header: 'Status', minWidth: 130, cell: (row) => (
      <span className={`inline-block border px-1.5 py-0.5 text-[10px] font-black uppercase ${statusClass(row.status)}`}>{STATUS_LABEL[row.status]}</span>
    ) },
    { id: 'system', header: 'System', align: 'right', minWidth: 100, cell: (row) => peso(row.expectedTotal + (row.close?.float ?? 0)) },
    { id: 'counted', header: 'Counted', align: 'right', minWidth: 100, cell: (row) => row.close ? peso(totalOf(row.close.counted)) : '—' },
    { id: 'difference', header: 'Difference', align: 'right', minWidth: 110, cell: (row) => row.difference
      ? <span className={totalOf(row.difference) === 0 ? 'text-emerald-700' : 'font-black text-red-700'}>{differenceLabel(totalOf(row.difference))}</span> : '—' },
    { id: 'payments', header: 'Payments', align: 'right', width: 80, accessor: (row) => row.payments },
    { id: 'note', header: 'Note', minWidth: 160, cell: (row) => <span className="font-sans text-[11px] text-neutral-600">{row.close?.note
      || (row.close && totalOf(row.close.difference) !== 0 ? <i className="text-red-700">Off, no note yet</i> : '')}</span> },
  ];

  return (
    <section className={`${stationCard} space-y-4`} aria-label="Cashier day close">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-wider"><ClipboardCheck className="w-4 h-4 text-gold" /> Cashier Day Close</h3>
          <p className="text-[11px] text-neutral-500">Each cashier's count (Cashier → Close my day) beside what the payments and refunds say. The owner sees the same online.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-bold">
            <span className="block">From</span>
            <input type="date" value={range.from} min={start || undefined} max={range.to} onChange={(e) => setRange({ ...range, from: clampDay(e.target.value, start, range.to) })}
              className="min-h-10 border border-line bg-panel px-2" />
          </label>
          <label className="text-xs font-bold">
            <span className="block">To</span>
            <input type="date" value={range.to} min={range.from} max={today} onChange={(e) => setRange({ ...range, to: clampDay(e.target.value, range.from, today) })}
              className="min-h-10 border border-line bg-panel px-2" />
          </label>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} onClick={() => setRange({ from: today, to: today })}>Today</button>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} onClick={() => setRange({ from: today.slice(0, 8) + '01', to: today })}>This month</button>
          <button type="button" className={stationButton} disabled={!report || exporting} onClick={() => void exportExcel()}>
            <Download className="size-3.5" aria-hidden="true" /> {exporting ? 'Exporting…' : 'Export Excel'}
          </button>
        </div>
      </div>
      {report && (
        <div className={`flex flex-wrap items-center justify-between gap-3 border p-3 text-xs ${blind ? 'border-gold bg-gold-wash' : 'border-line bg-panel'}`}>
          <p className="m-0 min-w-0 flex-1">
            <b className="inline-flex items-center gap-1.5 uppercase"><EyeOff className="size-3.5 text-gold" aria-hidden="true" /> Blind count: {blind ? 'on' : 'off'}</b>
            <span className="block text-[11px] text-neutral-600">
              {blind
                ? 'Cashiers count the drawer without seeing what the system expects. They see the result after saving, and add a note when it is off. Recounts stay on record, so the first, blind count is always here.'
                : 'Cashiers see what the system expects while they count, so they could type that figure instead of counting. Turn this on to have them count first and see the result after saving.'}
            </span>
            {switchError && <span role="alert" className="block font-bold text-red-700">{switchError}</span>}
          </p>
          <button type="button" role="switch" aria-checked={blind} disabled={switching} onClick={() => void toggleBlind()}
            className={`${stationButton} ${blind ? '' : '!bg-panel !text-ink'}`}>
            {switching ? 'Saving…' : blind ? 'Turn off' : 'Turn on'}
          </button>
        </div>
      )}
      <DataFeedback {...calendar} loadingMessage="Loading available dates…" />
      {report && rows.length > 0 && (
        <p role="status" className={`m-0 border p-2.5 text-xs font-bold ${count('difference') ? 'border-red-300 bg-red-50 text-red-800'
          : count('open') || count('changed') ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-emerald-400 bg-emerald-50 text-emerald-900'}`}>
          {count('matched')} matched · {count('difference')} off · {count('changed')} changed after the count · {count('open')} not counted yet
        </p>
      )}
      {valid && <DataTable label="Cashier day close" rows={rows} columns={columns} getRowId={(row) => `${row.day}|${row.cashierId}`}
        loading={loading} refreshing={refreshing} error={error} onRetry={refresh} loadingMessage="Loading the day closes…"
        emptyMessage="No payments and no counts in this period." pagination={false} viewportClassName="min-h-44"
        headerClassName="uppercase" tableClassName="font-mono" onRowClick={setOpen} />}
      {open && <DayCloseDetails row={open} onClose={() => setOpen(null)} />}
    </section>
  );
};
