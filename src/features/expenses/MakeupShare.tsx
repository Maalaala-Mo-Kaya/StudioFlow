import React, { useRef, useState } from 'react';
import { pb } from '../../db/pocketbase';
import { useWorkflowData, workflowError } from '../../hooks/useWorkflowData';
import { randomId } from '../../utils/randomId';
import { peso } from '../cashier/dayClose';
import { manilaToday } from './expenses';
import type { CashTake } from './cashTakes';

// The staff share from makeup (pb_hooks/studio_makeup_share.js): the studio's share of the makeup and
// grooming sold on a pictorial day, split equally. Saved as cash taken, never as an expense.

interface PoolView {
  day: string;
  total: number;
  items: { name: string; count: number; amount: number }[];
  given: CashTake[];
  left: number;
  staff: { name: string; role: string }[];
  /** The people ticked the last time. */
  last: string[];
}

const label = 'block text-[11px] font-black uppercase tracking-wider text-ink';
const field = 'mt-1 block min-h-11 w-full border border-neutral-400 bg-panel px-3 text-sm font-normal normal-case tracking-normal text-ink';

export function MakeupShareForm({ admin, onSaved }: { admin?: boolean; onSaved: () => void }) {
  const [day, setDay] = useState(manilaToday());
  const { data, error: loadError, refresh } = useWorkflowData<PoolView>(`/makeup-share?day=${day}`);
  // null = not touched yet: last time's people.
  const [ticked, setTicked] = useState<string[] | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [paidOn, setPaidOn] = useState(manilaToday());
  const [paidFrom, setPaidFrom] = useState<'drawer' | 'outside'>('drawer');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<CashTake[]>([]);
  const clientKey = useRef(randomId());

  // Another day's figures may still be on screen while the new one loads.
  const pool = data?.day === day ? data : undefined;
  const people = ticked ?? data?.last ?? [];
  const names = [...new Set([...(data?.staff ?? []).map((item) => item.name), ...(data?.last ?? []), ...added])];
  const roleOf = (name: string) => data?.staff.find((item) => item.name === name)?.role;
  const left = pool?.left ?? 0;
  const each = people.length ? Math.floor(Math.round(left * 100) / people.length) / 100 : 0;
  const ready = left > 0 && people.length > 0 && (!admin || Boolean(paidOn));

  const toggle = (name: string) => setTicked(people.includes(name) ? people.filter((item) => item !== name) : [...people, name]);
  const addName = () => {
    const name = other.trim().replace(/\s+/g, ' ');
    if (name.length < 2) return;
    setAdded((current) => [...current, name]);
    if (!people.includes(name)) setTicked([...people, name]);
    setOther('');
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    setError('');
    try {
      const { rows } = await pb.send<{ rows: CashTake[] }>('/api/studioflow/makeup-share', {
        method: 'POST', requestKey: null,
        body: { day, people, client_key: clientKey.current, ...(admin ? { taken_on: paidOn, paid_from: paidFrom } : {}) },
      });
      setSaved(rows);
      clientKey.current = randomId();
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
      {saved.length > 0 && (
        <p role="status" className="m-0 border border-emerald-400 bg-emerald-50 p-2.5 text-xs font-bold text-emerald-900">
          Saved: {saved.map((row) => `${row.takenBy} ${peso(row.amount)}`).join(', ')}.
        </p>
      )}
      <label className={`${label} sm:w-48`}>
        Pictorial day
        <input type="date" value={day} max={manilaToday()} className={field}
          onChange={(event) => { if (event.target.value) { setDay(event.target.value); setSaved([]); setError(''); } }} />
      </label>

      <div className="border border-line p-2.5 text-xs">
        {!pool ? <p className="m-0 text-neutral-600">Adding up the day…</p> : pool.total === 0 ? (
          <p className="m-0 text-neutral-600">No makeup with a studio share was sold on this day.</p>
        ) : (
          <>
            {pool.items.map((item) => (
              <p key={item.name} className="m-0 flex justify-between gap-3"><span>{item.count} × {item.name}</span><span className="font-mono">{peso(item.amount)}</span></p>
            ))}
            <p className="m-0 mt-1 flex justify-between gap-3 border-t border-line pt-1 font-black"><span>Staff share of the day</span><span className="font-mono">{peso(pool.total)}</span></p>
            {pool.given.length > 0 && (
              <p className="m-0 mt-1 text-neutral-600">
                Already given: {pool.given.map((row) => `${row.takenBy} ${peso(row.amount)}`).join(', ')}.
                {pool.left === 0 ? ' Nothing left; void a part to give it again.' : ` Left: ${peso(pool.left)}.`}
              </p>
            )}
          </>
        )}
      </div>

      <fieldset className="m-0 border-0 p-0">
        <legend className={label}>Who shares it</legend>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {names.map((name) => (
            <button key={name} type="button" aria-pressed={people.includes(name)} onClick={() => toggle(name)}
              className={`btn-tactile min-h-10 border px-3 text-xs font-bold cursor-pointer ${people.includes(name) ? 'border-gold bg-gold text-on-gold' : 'border-line'}`}>
              {name}{roleOf(name) ? <span className="ml-1 font-normal opacity-70">· {roleOf(name)}</span> : null}
            </button>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          <input type="text" value={other} maxLength={120} placeholder="Someone else" aria-label="Someone else"
            onChange={(event) => setOther(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addName(); } }}
            className="min-h-10 min-w-0 flex-1 border border-neutral-400 bg-panel px-2.5 text-sm text-ink" />
          <button type="button" onClick={addName} disabled={other.trim().length < 2}
            className="btn-tactile min-h-10 border border-line px-3 text-[10px] font-black uppercase cursor-pointer disabled:opacity-50">Add</button>
        </div>
      </fieldset>

      {admin && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>
            Day given
            <input type="date" value={paidOn} max={manilaToday()} className={field} onChange={(event) => setPaidOn(event.target.value)} />
          </label>
          <label className={label}>
            From
            <select value={paidFrom} className={field} onChange={(event) => setPaidFrom(event.target.value as 'drawer' | 'outside')}>
              <option value="drawer">My drawer (comes off my day close)</option>
              <option value="outside">Not from a drawer (record only)</option>
            </select>
          </label>
        </div>
      )}
      {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <span className="text-xs font-black uppercase">
          {people.length ? <>{people.length} × <span className="font-mono text-lg">{peso(each)}</span></> : 'Tick who shares it'}
        </span>
        <button type="submit" disabled={!ready || saving}
          className="btn-tactile min-h-11 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
          {saving ? 'Saving…' : `Give ${peso(left)}`}
        </button>
      </div>
    </form>
  );
}
