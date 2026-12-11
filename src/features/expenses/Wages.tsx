import React, { useRef, useState } from 'react';
import { Users } from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { SearchableSelect } from '../../components/common/SearchableSelect';
import { pb } from '../../db/pocketbase';
import { useWorkflowData, workflowError } from '../../hooks/useWorkflowData';
import { randomId } from '../../utils/randomId';
import { peso } from '../cashier/dayClose';
import { manilaToday, type Expense } from './expenses';

// Wages (pb_hooks/studio_wages.js): pay a person on the staff list. The payment is saved as an expense
// under Wages, so it shows in the expense list, the day close and the Excel files.

export interface WageWorker {
  id: string;
  name: string;
  dailyRate: number;
  active: boolean;
  /** The latest payment still counted. */
  last: { no: string; day: string; amount: number; days: number } | null;
}

interface WageList { today: string; workers: WageWorker[] }

const numberPattern = /^\d{0,7}(\.\d{0,2})?$/;
const label = 'block text-[11px] font-black uppercase tracking-wider text-ink';
const field = 'mt-1 block min-h-11 w-full border border-neutral-400 bg-panel px-3 text-sm font-normal normal-case tracking-normal text-ink';
const money = `${field} text-right font-mono font-bold`;

const lastLabel = (last: NonNullable<WageWorker['last']>) =>
  `${last.day} · ${last.days ? `${last.days} day${last.days === 1 ? '' : 's'}, ` : ''}${peso(last.amount)} (${last.no})`;

interface PayProps {
  admin?: boolean;
  /** Cash this cashier took in today (not given while a blind count hides it). */
  drawerCash?: number;
  onSaved: () => void;
}

export function PayWageForm({ admin, drawerCash, onSaved }: PayProps) {
  const { data, error: loadError, refresh } = useWorkflowData<WageList>('/wages');
  const [workerId, setWorkerId] = useState('');
  const [days, setDays] = useState('');
  const [rate, setRate] = useState('');
  const [allowance, setAllowance] = useState('');
  const [deduction, setDeduction] = useState('');
  const [note, setNote] = useState('');
  const [day, setDay] = useState(manilaToday());
  const [paidFrom, setPaidFrom] = useState<'drawer' | 'outside'>(admin ? 'outside' : 'drawer');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Expense>();
  const clientKey = useRef(randomId());

  const workers = (data?.workers ?? []).filter((item) => item.active);
  const worker = workers.find((item) => item.id === workerId);
  // The admin may type another rate for this one payment (filled with the listed one when a person is picked).
  const usedRate = admin ? Number(rate) : worker?.dailyRate ?? 0;
  const noRate = Number(days) > 0 && !(usedRate > 0);
  const total = Math.round(Number(days) * Math.round(usedRate * 100) + Number(allowance) * 100 - Number(deduction) * 100) / 100;
  const paidOn = admin ? day : manilaToday();
  const twin = worker?.last && worker.last.day === paidOn ? worker.last : null;
  const overDrawer = !admin && drawerCash !== undefined && total > drawerCash;

  const typed = (set: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
    if (numberPattern.test(event.target.value)) set(event.target.value);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!worker || noRate || total <= 0 || saving) return;
    setSaving(true);
    setError('');
    try {
      const expense = await pb.send<Expense>('/api/studioflow/wages/pay', {
        method: 'POST', requestKey: null,
        body: {
          worker: worker.id, days: Number(days), allowance: Number(allowance), deduction: Number(deduction), note: note.trim(),
          client_key: clientKey.current, ...(admin ? { rate: usedRate, spent_on: day, paid_from: paidFrom } : {}),
        },
      });
      setSaved(expense);
      clientKey.current = randomId();
      setWorkerId(''); setDays(''); setRate(''); setAllowance(''); setDeduction(''); setNote('');
      refresh();
      onSaved();
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 font-sans">
      {loadError && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{loadError}</p>}
      {saved && (
        <p role="status" className="m-0 border border-emerald-400 bg-emerald-50 p-2.5 text-xs font-bold text-emerald-900">
          Saved {saved.no}: {saved.description}, {peso(saved.amount)}{saved.paidFrom === 'drawer' ? ' (from the drawer)' : ''}.
        </p>
      )}
      {data && workers.length === 0 && (
        <p role="status" className="m-0 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
          No one is on the staff list yet. {admin ? 'Add them with Staff & rates.' : 'Ask the admin to add them (Expenses → Staff & rates).'}
        </p>
      )}
      <div>
        <label htmlFor="wage-worker" className={label}>Who is being paid</label>
        <SearchableSelect id="wage-worker" value={workerId} placeholder="Choose a person" className="mt-1"
          options={workers.map((item) => ({ value: item.id, label: `${item.name} · ${peso(item.dailyRate)} a day` }))}
          onChange={(value) => { setWorkerId(value); setRate(String(workers.find((item) => item.id === value)?.dailyRate ?? '')); setSaved(undefined); }} />
        {worker && <p className="m-0 mt-1 text-[11px] text-neutral-600">{worker.last ? `Last paid ${lastLabel(worker.last)}.` : 'Not paid yet.'}</p>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Days worked
          <input type="text" inputMode="decimal" value={days} placeholder="e.g. 4.5" className={money} onChange={typed(setDays)} />
        </label>
        <label className={label}>
          Daily rate (₱)
          <input type="text" inputMode="decimal" value={admin ? rate : worker ? String(worker.dailyRate) : ''} readOnly={!admin}
            placeholder="0.00" className={`${money} ${admin ? '' : 'bg-canvas'}`} onChange={typed(setRate)} />
        </label>
        <label className={label}>
          Allowance (₱) <span className="font-normal normal-case text-neutral-500">optional</span>
          <input type="text" inputMode="decimal" value={allowance} placeholder="0.00" className={money} onChange={typed(setAllowance)} />
        </label>
        <label className={label}>
          Deduction (₱) <span className="font-normal normal-case text-neutral-500">optional</span>
          <input type="text" inputMode="decimal" value={deduction} placeholder="0.00" className={money} onChange={typed(setDeduction)} />
        </label>
      </div>
      <label className={label}>
        Note <span className="font-normal normal-case text-neutral-500">optional</span>
        <input type="text" value={note} maxLength={500} className={field} onChange={(event) => setNote(event.target.value)} placeholder="e.g. Cash advance, Nov 9–14" />
      </label>
      {admin && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>
            Day paid
            <input type="date" value={day} max={manilaToday()} className={field} onChange={(event) => setDay(event.target.value)} />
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
      {twin && <p role="status" className="m-0 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">{worker?.name} was already paid on this day: {peso(twin.amount)} ({twin.no}). Save only if this is another payment.</p>}
      {overDrawer && <p role="status" className="m-0 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">This is more than the {peso(drawerCash)} cash you took in today. Check the days (your change fund may cover it).</p>}
      {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <span className="text-xs font-black uppercase">To pay <span className="ml-2 font-mono text-lg">{peso(worker ? Math.max(0, total) : 0)}</span></span>
        <button type="submit" disabled={!worker || noRate || total <= 0 || saving || (admin && !day)}
          className="btn-tactile min-h-11 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
          {saving ? 'Saving…' : 'Pay wage'}
        </button>
      </div>
    </form>
  );
}

/** Admin: the people paid wages and their daily rate. */
export function StaffRatesModal({ onClose }: { onClose: () => void }) {
  const { data, error: loadError, refresh } = useWorkflowData<WageList>('/wages');
  const [name, setName] = useState('');
  const [rate, setRate] = useState('');
  const [rates, setRates] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const collection = pb.collection('wage_workers');
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      refresh();
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setBusy(false);
    }
  };
  const input = 'min-h-10 border border-neutral-400 bg-panel px-2.5 font-sans text-sm text-ink';
  return (
    <Modal title="Staff & daily rates" icon={Users} size="md" busy={busy} onClose={onClose}
      subtitle="The people paid wages. A new rate applies to the next payment; paid ones keep theirs.">
      <div className="space-y-3 font-sans">
        <form className="flex flex-wrap gap-2" onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && Number(rate) > 0) {
            void run(async () => { await collection.create({ name: name.trim(), daily_rate: Number(rate), is_active: true }); setName(''); setRate(''); });
          }
        }}>
          <input type="text" value={name} maxLength={80} placeholder="Name" aria-label="Name" onChange={(event) => setName(event.target.value)} className={`${input} min-w-0 flex-1`} />
          <input type="text" inputMode="decimal" value={rate} placeholder="Rate a day" aria-label="Daily rate"
            onChange={(event) => { if (numberPattern.test(event.target.value)) setRate(event.target.value); }} className={`${input} w-32 text-right font-mono`} />
          <button type="submit" disabled={busy || !name.trim() || !(Number(rate) > 0)}
            className="btn-tactile min-h-10 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-50">Add</button>
        </form>
        {(error || loadError) && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{error || loadError}</p>}
        <ul className="m-0 list-none space-y-1.5 p-0">
          {(data?.workers ?? []).map((item) => {
            const value = rates[item.id] ?? String(item.dailyRate);
            return (
              <li key={item.id} className={`flex flex-wrap items-center gap-2 border border-line p-2 ${item.active ? '' : 'opacity-60'}`}>
                <span className="min-w-0 flex-1 text-sm">
                  <b>{item.name}</b>
                  <span className="block text-[11px] text-neutral-500">{item.last ? `Last paid ${lastLabel(item.last)}` : 'Not paid yet'}</span>
                </span>
                <input type="text" inputMode="decimal" value={value} aria-label={`Daily rate of ${item.name}`}
                  onChange={(event) => { if (numberPattern.test(event.target.value)) setRates((current) => ({ ...current, [item.id]: event.target.value })); }}
                  className={`${input} w-28 text-right font-mono`} />
                {Number(value) !== item.dailyRate && (
                  <button type="button" disabled={busy || !(Number(value) > 0)} onClick={() => void run(() => collection.update(item.id, { daily_rate: Number(value) }))}
                    className="btn-tactile min-h-10 bg-gold px-3 text-[10px] font-black uppercase text-on-gold cursor-pointer">Save</button>
                )}
                <button type="button" disabled={busy} onClick={() => void run(() => collection.update(item.id, { is_active: !item.active }))}
                  className="btn-tactile min-h-10 border border-line px-3 text-[10px] font-black uppercase cursor-pointer">{item.active ? 'Turn off' : 'Turn on'}</button>
                {!item.last && (
                  <button type="button" disabled={busy} onClick={() => void run(() => collection.delete(item.id))}
                    className="btn-tactile min-h-10 border border-red-300 px-3 text-[10px] font-black uppercase text-red-700 cursor-pointer">Delete</button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
