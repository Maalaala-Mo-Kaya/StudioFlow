import React, { useCallback, useEffect, useState } from 'react';
import { Block } from '../../../components/common/Block';
import { useAlignedBlocks } from '../../../hooks/useAlignedBlocks';
import { AlertTriangle, CheckCircle2, ClipboardCheck, History } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { workflowError } from '../../../hooks/useWorkflowData';
import {
  DAY_CLOSE_METHODS, METHOD_LABELS, changedAfterCount, differenceLabel, peso, totalOf, type DayCloseRecord, type MethodAmounts, type MyDayClose,
} from '../dayClose';
import { addDayCloseNote, loadMyDay, saveDayClose } from '../dayCloseApi';

const blank = { cash: '', gcash: '', maya: '', card: '' };
const amountPattern = /^\d{0,9}(\.\d{0,2})?$/;
const toNumber = (value: string) => (value.trim() === '' ? 0 : Number(value));
const shortTime = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });
const timeOf = (value: string) => {
  const date = new Date(value.replace(' ', 'T'));
  return Number.isFinite(date.getTime()) ? shortTime.format(date) : '';
};

/**
 * Close my day: the cashier counts the drawer and the e-wallet / card totals; the server compares
 * them with the payments and refunds of the day and keeps the count. The result shows at once, and
 * the admin and the owner (online) see exactly the same figures.
 * Blind count (the admin's switch): until the day's first count is saved, what the system expects is
 * not shown; the result shows after saving, and a count that is off gets its note then.
 */
export const DayCloseModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [day, setDay] = useState('');
  const [data, setData] = useState<MyDayClose>();
  const [error, setError] = useState('');
  const [float, setFloat] = useState('');
  const [counted, setCounted] = useState<Record<keyof MethodAmounts, string>>(blank);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState<DayCloseRecord>();
  const tableRef = useAlignedBlocks();

  const load = useCallback(async (wanted: string) => {
    setError('');
    try {
      const result = await loadMyDay(wanted || undefined);
      setData(result);
      if (!wanted) setDay(result.day);
    } catch (err) {
      setError(workflowError(err));
    }
  }, []);
  useEffect(() => { void load(''); }, [load]);

  const row = data?.day === day ? data.row : null;
  // Blind count: the row has no amounts until this day is counted.
  const blind = Boolean(data?.blind && data.day === day);
  const figures = blind ? null : row;
  const last = row?.close ?? null;
  // A recount starts from the change fund of the last count (forgetting it would read as over).
  const lastFloat = last?.float ?? 0;
  useEffect(() => { if (lastFloat > 0) setFloat((current) => (current.trim() === '' ? String(lastFloat) : current)); }, [lastFloat, day]);
  // Expected now, as the server will work it out (cash also holds the change fund).
  const expected: MethodAmounts = {
    cash: (figures?.expected.cash ?? 0) + toNumber(float),
    gcash: figures?.expected.gcash ?? 0, maya: figures?.expected.maya ?? 0, card: figures?.expected.card ?? 0,
  };
  const entered = DAY_CLOSE_METHODS.some((method) => counted[method].trim() !== '');
  const difference = Object.fromEntries(DAY_CLOSE_METHODS.map((method) =>
    [method, Math.round((toNumber(counted[method]) - expected[method]) * 100) / 100])) as MethodAmounts;
  const off = !blind && (totalOf(difference) !== 0 || DAY_CLOSE_METHODS.some((method) => difference[method] !== 0));

  const submit = async () => {
    if (saving || !data) return;
    setSaving(true);
    setSaveError('');
    try {
      const record = await saveDayClose({
        day, float: toNumber(float), note: note.trim(),
        counted: Object.fromEntries(DAY_CLOSE_METHODS.map((method) => [method, toNumber(counted[method])])) as MethodAmounts,
      });
      setSaved(record);
      setCounted(blank);
      setNote('');
      void load(day);
    } catch (err) {
      setSaveError(workflowError(err));
    } finally {
      setSaving(false);
    }
  };

  const input = (value: string, onChange: (value: string) => void, label: string) => (
    <input type="text" inputMode="decimal" value={value} aria-label={label} placeholder="0.00"
      onChange={(event) => { if (amountPattern.test(event.target.value)) onChange(event.target.value); }}
      className="min-h-11 w-full border border-neutral-400 bg-panel px-3 text-right font-mono text-sm font-bold text-ink" />
  );

  return (
    <Modal title="Close my day" icon={ClipboardCheck} size="lg" busy={saving} onClose={onClose}
      subtitle={data ? `${data.cashierName} · count the drawer and the e-wallet / card totals` : 'Loading…'}
      footer={saved ? (
        <button type="button" onClick={onClose} className="btn-tactile min-h-11 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer">Done</button>
      ) : (
        <>
          <button type="button" onClick={onClose} disabled={saving} className="btn-tactile min-h-11 border border-line px-4 text-xs font-black uppercase tracking-wider text-ink cursor-pointer">Cancel</button>
          <button type="button" onClick={() => void submit()} disabled={saving || !data || !entered || (off && note.trim().length < 3)}
            className="btn-tactile min-h-11 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
            {saving ? 'Saving…' : last ? 'Save the recount' : 'Save my count'}
          </button>
        </>
      )}>
      {error && <p role="alert" className="mb-3 border border-red-300 bg-red-50 p-3 text-red-800">{error}</p>}
      {!data && !error && <p role="status" className="text-neutral-600">Loading your payments for the day…</p>}

      {data && (
        <div className="space-y-4 font-sans">
          <label className="flex flex-wrap items-center gap-2 text-[11px] font-black uppercase tracking-wider text-ink">
            Day
            <input type="date" value={day} min={data.earliest} max={data.today}
              onChange={(event) => { setDay(event.target.value); setSaved(undefined); void load(event.target.value); }}
              className="min-h-10 border border-neutral-400 bg-panel px-2 font-mono text-xs" />
            {day !== data.today && <span className="font-sans text-[11px] font-bold normal-case text-amber-700">A past day: count what you kept from it.</span>}
          </label>

          {saved && <Result record={saved} />}
          {saved && !saved.note && totalOf(saved.difference) !== 0 && (
            <NoteAfterCount record={saved} onSaved={(record) => setSaved(record)} />
          )}
          {blind && !saved && (
            <p className="m-0 border border-gold bg-gold-wash p-3 text-xs text-ink">
              <b>Blind count:</b> count what is really in the drawer and type it in. What the system expects shows after you save,
              with the difference. If it is off, you can then add a note saying why.
            </p>
          )}

          {row?.afterClose && changedAfterCount(row.afterClose) && !saved && (
            <p role="alert" className="m-0 flex gap-2 border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              <span>
                Since your last count: {row.afterClose.payments} payment{row.afterClose.payments === 1 ? '' : 's'} recorded
                {row.afterClose.voids ? `, ${row.afterClose.voids} voided` : ''}{row.afterClose.unvoids ? `, ${row.afterClose.unvoids} unvoided` : ''}{row.afterClose.refundVoids ? `, ${row.afterClose.refundVoids} refund voided` : ''}{row.afterClose.refunds ? `, ${row.afterClose.refunds} refund${row.afterClose.refunds === 1 ? '' : 's'}` : ''}
                {row.afterClose.expenses ? `, ${row.afterClose.expenses} expense${row.afterClose.expenses === 1 ? '' : 's'}` : ''}
                {row.afterClose.takes ? `, ${row.afterClose.takes} cash taken` : ''}
                {' '}({peso(row.afterClose.amount)}). Count again so the day closes on the final figures.
              </span>
            </p>
          )}

          <div className="overflow-x-auto">
            <table ref={tableRef} className="[&_th]:text-center w-full min-w-[460px] border-collapse text-xs">
              <thead>
                <tr className="border-b-2 border-line text-center text-[10px] uppercase tracking-wider text-neutral-600">
                  <th className="py-2 pr-2">Method</th>
                  {!blind && <th className="py-2 pr-2">System says</th>}
                  <th className="py-2 pr-2">You counted</th>
                  {!blind && <th className="py-2">Difference</th>}
                </tr>
              </thead>
              <tbody>
                {DAY_CLOSE_METHODS.map((method) => (
                  <tr key={method} className="border-b border-line align-middle">
                    <td className="py-2 pr-2 font-black uppercase"><Block column="c0">
                      {method === 'cash' ? 'Cash in drawer' : METHOD_LABELS[method]}
                      {method === 'cash' && toNumber(float) > 0 && <span className="block text-[10px] font-normal normal-case text-neutral-500">with the {peso(toNumber(float))} change fund</span>}
                      {method === 'cash' && (figures?.spent ?? 0) > 0 && <span className="block text-[10px] font-normal normal-case text-neutral-500">less {peso(figures?.spent ?? 0)} expenses paid from the drawer</span>}
                      {method === 'cash' && (figures?.taken ?? 0) > 0 && <span className="block text-[10px] font-normal normal-case text-neutral-500">less {peso(figures?.taken ?? 0)} cash taken from the drawer</span>}
                      {method === 'cash' && blind && <span className="block text-[10px] font-normal normal-case text-neutral-500">the whole drawer, change fund included</span>}
                    </Block></td>
                    {!blind && <td className="py-2 pr-2 text-right font-mono"><Block column="c1">{peso(expected[method])}</Block></td>}
                    <td className="w-36 py-2 pr-2">{input(counted[method], (value) => setCounted((current) => ({ ...current, [method]: value })), `${METHOD_LABELS[method]} counted`)}</td>
                    {!blind && <td className={`py-2 text-right font-mono font-bold ${!entered ? 'text-neutral-400' : difference[method] === 0 ? 'text-emerald-700' : 'text-red-700'}`}><Block column="c3">
                      {entered ? differenceLabel(difference[method]) : '—'}
                    </Block></td>}
                  </tr>
                ))}
                <tr className="font-black">
                  <td className="py-2 pr-2 uppercase"><Block column="c0">Total</Block></td>
                  {!blind && <td className="py-2 pr-2 text-right font-mono"><Block column="c1">{peso(totalOf(expected))}</Block></td>}
                  <td className="py-2 pr-2 text-right font-mono"><Block column="c2">{entered ? peso(DAY_CLOSE_METHODS.reduce((sum, method) => sum + toNumber(counted[method]), 0)) : '—'}</Block></td>
                  {!blind && <td className={`py-2 text-right font-mono ${!entered ? 'text-neutral-400' : off ? 'text-red-700' : 'text-emerald-700'}`}><Block column="c3">{entered ? differenceLabel(totalOf(difference)) : '—'}</Block></td>}
                </tr>
              </tbody>
            </table>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-[11px] font-black uppercase tracking-wider text-ink">
              Change fund (cash you started with)
              <span className="mt-1 block">{input(float, setFloat, 'Change fund')}</span>
              {last && lastFloat > 0 && <span className="mt-0.5 block text-[10px] font-normal normal-case tracking-normal text-neutral-500">From your last count ({peso(lastFloat)}). Change it if it was different.</span>}
            </label>
            <p className="m-0 self-end text-[11px] text-neutral-600">
              {row ? `${row.payments} payment${row.payments === 1 ? '' : 's'}${row.voids ? `, ${row.voids} voided (not counted)` : ''}${row.refunds ? `, ${row.refunds} refund${row.refunds === 1 ? '' : 's'} given back` : ''}${row.expenses ? `, ${row.expenses} expense${row.expenses === 1 ? '' : 's'} paid from the drawer` : ''}${row.takes ? `, ${row.takes} cash taken` : ''} recorded by you on this day.`
                : 'No payments recorded by you on this day.'} Leave a method blank if you took none.
            </p>
          </div>

          <label className="block text-[11px] font-black uppercase tracking-wider text-ink">
            Note {off && entered ? <span className="text-red-700">(required: why is it off?)</span> : <span className="font-normal normal-case text-neutral-500">(optional)</span>}
            <textarea value={note} maxLength={500} rows={2} onChange={(event) => setNote(event.target.value)}
              placeholder={off && entered ? 'e.g. ₱200 change given twice to JO 01234' : 'Anything the owner should know about today'}
              className="mt-1 block w-full border border-neutral-400 bg-panel p-2 font-sans text-xs normal-case tracking-normal text-ink" />
          </label>
          {saveError && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-3 text-xs text-red-800">{saveError}</p>}
          <p className="m-0 text-[11px] text-neutral-600">
            The count is saved for good. Counting again saves a recount and keeps the earlier ones. The admin and the owner see the same figures.
          </p>

          {row && row.history.length > 0 && (
            <div>
              <p className="m-0 mb-1 flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-ink"><History className="size-3.5 text-gold" aria-hidden="true" /> Counts saved for this day</p>
              <ul className="m-0 list-none space-y-1 p-0 text-[11px]">
                {[...row.history].reverse().map((close) => (
                  <li key={close.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border border-line px-2 py-1.5">
                    <span className="font-mono font-bold">{close.closeNo}</span>
                    <span>{timeOf(close.closedAt)}{close.recount ? ` · recount ${close.recount}` : ''}</span>
                    <span className="font-mono">counted {peso(totalOf(close.counted))}</span>
                    <span className={`font-mono font-bold ${totalOf(close.difference) === 0 ? 'text-emerald-700' : 'text-red-700'}`}>{differenceLabel(totalOf(close.difference))}</span>
                    {close.note && <span className="w-full text-neutral-600">“{close.note}”</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};

/** The note of a count that came out off and was saved without one (a blind count). */
function NoteAfterCount({ record, onSaved }: { record: DayCloseRecord; onSaved: (record: DayCloseRecord) => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      onSaved(await addDayCloseNote(record.id, note.trim()));
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 border border-red-300 bg-panel p-3 text-xs">
      <label className="block text-[11px] font-black uppercase tracking-wider text-ink">
        Why is it off? <span className="text-red-700">(the owner reads this)</span>
        <textarea value={note} maxLength={500} rows={2} onChange={(event) => setNote(event.target.value)}
          placeholder="e.g. ₱200 change given twice to JO 01234"
          className="mt-1 block w-full border border-neutral-400 bg-panel p-2 font-sans text-xs normal-case tracking-normal text-ink" />
      </label>
      {error && <p role="alert" className="m-0 text-red-700">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-neutral-600">Or count the drawer again: a recount is saved beside this count.</span>
        <button type="button" onClick={() => void save()} disabled={busy || note.trim().length < 3}
          className="btn-tactile min-h-10 bg-gold px-4 text-[11px] font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
          {busy ? 'Saving…' : 'Save the note'}
        </button>
      </div>
    </div>
  );
}

function Result({ record }: { record: DayCloseRecord }) {
  const total = totalOf(record.difference);
  const matched = total === 0 && DAY_CLOSE_METHODS.every((method) => record.difference[method] === 0);
  return (
    <div role="status" className={`flex gap-3 border p-3 text-xs ${matched ? 'border-emerald-400 bg-emerald-50 text-emerald-900' : 'border-red-300 bg-red-50 text-red-800'}`}>
      {matched ? <CheckCircle2 className="size-5 shrink-0" aria-hidden="true" /> : <AlertTriangle className="size-5 shrink-0" aria-hidden="true" />}
      <div>
        <p className="m-0 text-sm font-black">{matched ? 'Your count matches the system.' : `Saved: ${differenceLabel(total)}.`}</p>
        <p className="m-0 mt-0.5">
          {record.closeNo} · counted {peso(totalOf(record.counted))}, system {peso(totalOf(record.expected))}.
          {!matched && ' Per method: ' + DAY_CLOSE_METHODS.filter((method) => record.difference[method] !== 0)
            .map((method) => `${METHOD_LABELS[method]} ${differenceLabel(record.difference[method])}`).join(', ') + '.'}
          {' '}The owner sees this count with your note.
        </p>
      </div>
    </div>
  );
}
