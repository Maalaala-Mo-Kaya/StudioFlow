import { useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { DayFilter } from '../../components/common/DayFilter';
import { useWorkflowData } from '../../hooks/useWorkflowData';
import { dayLabel, dayOf, type DayChoice } from '../../utils/dayChoice';

/** GET /api/studioflow/chooser-summary (pb_hooks/studio_chooser.pb.js). */
interface Summary { day: string; picked: number; byHand: number; sent: number }

/**
 * The Chooser's record for a studio day (or every day): how many clients picked their photos, how many
 * were closed with no photos (they chose by hand: counted as picked too), and how many went to edits.
 * Not narrowed by the list's filters below it.
 */
export function ChooserDayRecord() {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<DayChoice>('today');
  const { data, loading, error } = useWorkflowData<Summary>(`/chooser-summary?day=${dayOf(choice)}`, 15_000, true);
  const stats: [string, number | undefined, string][] = [
    ['Picked', data ? data.picked + data.byHand : undefined, 'chose their photos here or by hand'],
    ['Picked by hand', data?.byHand, 'done with photos, none in the folder'],
    ['Sent to edits', data?.sent, 'photos cut to the FOR EDITS folder'],
  ];
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog"
        className="btn-tactile mb-3 inline-flex min-h-10 items-center gap-2 border-2 border-line bg-panel px-4 text-xs font-black uppercase tracking-wider text-ink cursor-pointer hover:border-gold">
        <ClipboardCheck className="size-4 text-gold" aria-hidden="true" /> Chooser record
        <span className="font-mono normal-case text-neutral-600">{dayLabel(choice)}{data ? ` · ${data.picked + data.byHand} picked · ${data.sent} sent` : ''}</span>
      </button>
      {open && (
        <Modal title="Chooser record" subtitle={dayLabel(choice)} icon={ClipboardCheck} size="lg" onClose={() => setOpen(false)}>
    <section aria-label="Chooser record" className="space-y-3">
      <DayFilter id="chooser-record-day" value={choice} onChange={setChoice} label="Day" />
      <dl className="m-0 grid grid-cols-1 gap-2 sm:grid-cols-3">
        {stats.map(([label, value, hint]) => (
          <div key={label} className="border border-line bg-canvas px-3 py-2">
            <dt className="text-[11px] font-black uppercase tracking-wider text-neutral-600">{label}</dt>
            <dd className="m-0 font-mono text-2xl font-black text-ink">{value ?? (loading ? '…' : '—')}</dd>
            <dd className="m-0 text-[10px] text-neutral-500">{hint}</dd>
          </div>
        ))}
      </dl>
      {error && <p role="alert" className="m-0 text-[11px] font-bold text-red-700">{error}</p>}
      {choice === 'all' && <p className="m-0 text-[10px] text-neutral-500">Every day, including selections saved before the day was recorded.</p>}
    </section>
        </Modal>
      )}
    </>
  );
}
