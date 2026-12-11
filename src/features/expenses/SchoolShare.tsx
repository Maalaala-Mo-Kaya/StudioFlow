import React, { useRef, useState } from 'react';
import { SearchableSelect } from '../../components/common/SearchableSelect';
import { pb } from '../../db/pocketbase';
import { useWorkflowData, workflowError } from '../../hooks/useWorkflowData';
import { randomId } from '../../utils/randomId';
import { peso } from '../cashier/dayClose';
import { manilaToday, type Expense } from './expenses';

// The per-student school share (pb_hooks/studio_school_share.js): students of a pictorial day × the
// school's rate, saved as an expense under Commission / Shares.

interface ShareSchool {
  id: string;
  name: string;
  code: string;
  /** Pesos per student; 0 = not set. */
  rate: number;
  /** Job orders (paid, not cancelled) of this pictorial day. */
  students: number;
  paid: { count: number; amount: number; nos: string[] };
}

interface ShareList { day: string; today: string; schools: ShareSchool[] }

const label = 'block text-[11px] font-black uppercase tracking-wider text-ink';
const field = 'mt-1 block min-h-11 w-full border border-neutral-400 bg-panel px-3 text-sm font-normal normal-case tracking-normal text-ink';
const money = `${field} text-right font-mono font-bold`;

interface ShareProps {
  admin?: boolean;
  /** Cash this cashier took in today (not given while a blind count hides it). */
  drawerCash?: number;
  onSaved: () => void;
}

export function SchoolShareForm({ admin, drawerCash, onSaved }: ShareProps) {
  const [day, setDay] = useState(manilaToday());
  const { data, error: loadError, refresh } = useWorkflowData<ShareList>(`/school-share?day=${day}`);
  const [schoolId, setSchoolId] = useState('');
  // null = not typed yet: the students not covered, and the school's rate.
  const [typedCount, setTypedCount] = useState<string | null>(null);
  const [typedRate, setTypedRate] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [paidOn, setPaidOn] = useState(manilaToday());
  const [paidFrom, setPaidFrom] = useState<'drawer' | 'outside'>(admin ? 'outside' : 'drawer');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Expense>();
  const clientKey = useRef(randomId());

  // The list of another day may still be on screen while the new one loads.
  const schools = data?.day === day ? data.schools : [];
  // Schools with students that day first, then the others that have a rate.
  const choices = schools.filter((item) => item.students > 0 || item.rate > 0 || admin)
    .sort((a, b) => b.students - a.students || a.name.localeCompare(b.name));
  const school = schools.find((item) => item.id === schoolId);
  const left = school ? Math.max(0, school.students - school.paid.count) : 0;
  const count = typedCount ?? (left ? String(left) : '');
  const rate = typedRate ?? (school?.rate ? String(school.rate) : '');
  const total = Math.round(Number(count) * Number(rate) * 100) / 100;
  const covered = Boolean(school && school.paid.count > 0 && left === 0);
  const overDrawer = !admin && drawerCash !== undefined && total > drawerCash;
  const ready = Boolean(school) && Number(count) >= 1 && Number(rate) > 0 && !covered && (!admin || Boolean(paidOn));

  const choose = (id: string) => { setSchoolId(id); setTypedCount(null); setTypedRate(null); setSaved(undefined); setError(''); };

  const run = async (work: () => Promise<void>) => {
    setSaving(true);
    setError('');
    try {
      await work();
      refresh();
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setSaving(false);
    }
  };

  const keepRate = () => run(async () => {
    await pb.send('/api/studioflow/school-share/rate', { method: 'POST', requestKey: null, body: { organization: schoolId, rate: Number(rate) } });
  });

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    void run(async () => {
      const expense = await pb.send<Expense>('/api/studioflow/school-share/pay', {
        method: 'POST', requestKey: null,
        body: {
          organization: schoolId, day, count: Number(count), note: note.trim(), client_key: clientKey.current,
          ...(admin ? { rate: Number(rate), spent_on: paidOn, paid_from: paidFrom } : {}),
        },
      });
      setSaved(expense);
      clientKey.current = randomId();
      setTypedCount(null); setNote('');
      onSaved();
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3 font-sans">
      {loadError && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{loadError}</p>}
      {saved && (
        <p role="status" className="m-0 border border-emerald-400 bg-emerald-50 p-2.5 text-xs font-bold text-emerald-900">
          Saved {saved.no}: {saved.description}, {peso(saved.amount)}{saved.paidFrom === 'drawer' ? ' (from the drawer)' : ''}.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <label className={label}>
          Pictorial day
          <input type="date" value={day} max={manilaToday()} className={field}
            onChange={(event) => { if (event.target.value) { setDay(event.target.value); setTypedCount(null); setSaved(undefined); } }} />
        </label>
        <div>
          <label htmlFor="share-school" className={label}>School</label>
          <SearchableSelect id="share-school" value={schoolId} placeholder="Choose a school" className="mt-1"
            options={choices.map((item) => ({ value: item.id, keywords: item.code, label: `${item.name} · ${item.students} student${item.students === 1 ? '' : 's'}` }))}
            onChange={choose} />
        </div>
      </div>

      {school && (
        <p className="m-0 border border-line p-2.5 text-xs">
          <b>{school.students}</b> student{school.students === 1 ? '' : 's'} with a job order on this day.
          {school.paid.count > 0 && <> Already paid for <b>{school.paid.count}</b>, {peso(school.paid.amount)} ({school.paid.nos.join(', ')}).</>}
          {covered && <> Nothing left to pay. To change the number, void that expense first.</>}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Students to pay for
          <input type="text" inputMode="numeric" value={count} placeholder="0" className={money}
            onChange={(event) => { if (/^\d{0,4}$/.test(event.target.value)) setTypedCount(event.target.value); }} />
        </label>
        <label className={label}>
          Share per student (₱)
          <input type="text" inputMode="decimal" value={rate} placeholder="0.00" readOnly={!admin} className={`${money} ${admin ? '' : 'bg-canvas'}`}
            onChange={(event) => { if (/^\d{0,6}(\.\d{0,2})?$/.test(event.target.value)) setTypedRate(event.target.value); }} />
          {admin && school && rate !== '' && Number(rate) !== school.rate && (
            <button type="button" disabled={saving} onClick={() => void keepRate()}
              className="btn-tactile mt-1 min-h-8 border border-line px-2 text-[10px] font-black uppercase cursor-pointer">Keep as this school’s rate</button>
          )}
        </label>
      </div>
      {school && !school.rate && !admin && (
        <p role="status" className="m-0 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
          No share is set for this school. Ask the admin to set it (Expenses → School share).
        </p>
      )}

      <label className={label}>
        Note <span className="font-normal normal-case text-neutral-500">optional</span>
        <input type="text" value={note} maxLength={500} className={field} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Given to the school coordinator" />
      </label>
      {admin && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>
            Day paid
            <input type="date" value={paidOn} max={manilaToday()} className={field} onChange={(event) => setPaidOn(event.target.value)} />
          </label>
          <label className={label}>
            Paid from
            <select value={paidFrom} className={field} onChange={(event) => setPaidFrom(event.target.value as 'drawer' | 'outside')}>
              <option value="outside">Outside the drawers</option>
              <option value="drawer">My drawer (comes off my day close)</option>
            </select>
          </label>
        </div>
      )}
      {overDrawer && <p role="status" className="m-0 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">This is more than the {peso(drawerCash)} cash you took in today. Check the number (your change fund may cover it).</p>}
      {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <span className="text-xs font-black uppercase">To pay <span className="ml-2 font-mono text-lg">{peso(school ? total : 0)}</span></span>
        <button type="submit" disabled={!ready || saving}
          className="btn-tactile min-h-11 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
          {saving ? 'Saving…' : 'Pay share'}
        </button>
      </div>
    </form>
  );
}
