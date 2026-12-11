import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Ban, HandCoins, Plus, Users } from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { Paged } from '../../components/common/ListPager';
import { useWorkflowData, workflowError } from '../../hooks/useWorkflowData';
import { randomId } from '../../utils/randomId';
import { peso } from '../cashier/dayClose';
import { loadMyDay } from '../cashier/dayCloseApi';
import { manilaToday } from './expenses';
import { saveCashTake, takenTotal, voidCashTake, type CashTake, type CashTakeList } from './cashTakes';
import { MakeupShareForm } from './MakeupShare';

const amountPattern = /^\d{0,8}(\.\d{0,2})?$/;
const label = 'block text-[11px] font-black uppercase tracking-wider text-ink';
const field = 'mt-1 block min-h-11 w-full border border-neutral-400 bg-panel px-3 text-sm font-normal normal-case tracking-normal text-ink';

interface FormProps {
  admin?: boolean;
  /** Names written before. */
  names: readonly string[];
  /** Already recorded, for the "saved twice?" warning. */
  recent: readonly CashTake[];
  /** Cash this cashier's drawer should hold from today's work (not given while a blind count hides it). */
  drawerCash?: number;
  onSaved: () => void;
}

function CashTakeForm({ admin, names, recent, drawerCash, onSaved }: FormProps) {
  const [takenBy, setTakenBy] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [day, setDay] = useState(manilaToday());
  const [paidFrom, setPaidFrom] = useState<'drawer' | 'outside'>('drawer');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<CashTake>();
  const clientKey = useRef(randomId());

  const value = Number(amount);
  const takenOn = admin ? day : manilaToday();
  const twin = value > 0 && takenBy.trim()
    ? recent.find((row) => !row.voided && row.day === takenOn && Math.round(row.amount * 100) === Math.round(value * 100)
      && row.takenBy.toLowerCase() === takenBy.trim().toLowerCase())
    : undefined;
  const overDrawer = !admin && drawerCash !== undefined && value > 0 && value > drawerCash;
  const missing = [
    takenBy.trim().length < 2 && 'who took it',
    !(value > 0) && 'the amount',
    reason.trim().length < 2 && 'what for',
    admin && !day && 'the day',
  ].filter(Boolean);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (missing.length || saving) return;
    setSaving(true);
    setError('');
    try {
      const record = await saveCashTake({
        taken_by: takenBy.trim(), reason: reason.trim(), amount: Math.round(value * 100) / 100, client_key: clientKey.current,
        ...(admin ? { taken_on: day, paid_from: paidFrom } : {}),
      });
      setSaved(record);
      clientKey.current = randomId();
      setTakenBy(''); setAmount(''); setReason('');
      onSaved();
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 font-sans">
      {saved && (
        <p role="status" className="m-0 border border-emerald-400 bg-emerald-50 p-2.5 text-xs font-bold text-emerald-900">
          Saved {saved.no}: {saved.takenBy} took {peso(saved.amount)}.
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Who took it
          <input type="text" value={takenBy} maxLength={120} list="cash-take-names" autoComplete="off" className={field}
            onChange={(event) => setTakenBy(event.target.value)} placeholder="Name" />
          <datalist id="cash-take-names">{names.map((name) => <option key={name} value={name} />)}</datalist>
        </label>
        <label className={label}>
          Amount (₱)
          <input type="text" inputMode="decimal" value={amount} placeholder="0.00" className={`${field} text-right font-mono font-bold`}
            onChange={(event) => { if (amountPattern.test(event.target.value)) setAmount(event.target.value); }} />
        </label>
      </div>
      <label className={label}>
        What for
        <input type="text" value={reason} maxLength={200} className={field} onChange={(event) => setReason(event.target.value)}
          placeholder="e.g. Owner took cash" />
      </label>
      {admin && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>
            Day taken
            <input type="date" value={day} max={manilaToday()} className={field} onChange={(event) => setDay(event.target.value)} />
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
      {twin && <p role="status" className="m-0 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">{twin.no} already has {twin.takenBy}, {peso(twin.amount)} on this day. Save only if it was taken twice.</p>}
      {overDrawer && <p role="status" className="m-0 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">This is more than the {peso(drawerCash)} cash you took in today. Check the amount (your change fund may cover it).</p>}
      {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-neutral-600">{missing.length ? `Still needed: ${missing.join(', ')}.` : 'Not an expense: it only comes off the drawer.'}</span>
        <button type="submit" disabled={missing.length > 0 || saving}
          className="btn-tactile min-h-11 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </form>
  );
}

function VoidCashTake({ take, onClose, onVoided }: { take: CashTake; onClose: () => void; onVoided: () => void }) {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (saving || reason.trim().length < 3) return;
    setSaving(true);
    setError('');
    try {
      await voidCashTake(take.id, reason.trim());
      onVoided();
    } catch (err) {
      setError(workflowError(err));
      setSaving(false);
    }
  };
  return (
    // Above the Modal (z-40), like the other action popups.
    <div role="dialog" aria-modal="true" aria-labelledby="void-take-title" className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/85 p-4">
      <div className="w-full max-w-md border-2 border-line bg-panel p-5 font-sans text-xs text-ink shadow-lux-gold">
        <h3 id="void-take-title" className="m-0 flex items-center gap-2 text-sm font-black uppercase tracking-wider"><Ban className="size-4 text-red-600" aria-hidden="true" /> Void {take.no}</h3>
        <p className="mt-2 mb-3">{take.takenBy} · {peso(take.amount)} · {take.day}. It stays on record and is no longer counted{take.paidFrom === 'drawer' ? ' (the drawer expects that cash again)' : ''}.</p>
        <label className={label}>
          Reason
          <input type="text" value={reason} maxLength={500} autoFocus onChange={(event) => setReason(event.target.value)} placeholder="e.g. Recorded twice" className={field} />
        </label>
        {error && <p role="alert" className="mt-3 mb-0 border border-red-300 bg-red-50 p-2.5 text-red-800">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="btn-tactile min-h-11 border border-line px-4 text-xs font-black uppercase tracking-wider cursor-pointer">Cancel</button>
          <button type="button" onClick={() => void submit()} disabled={saving || reason.trim().length < 3}
            className="btn-tactile min-h-11 bg-[#dc2626] px-4 text-xs font-black uppercase tracking-wider text-[#fff] cursor-pointer disabled:opacity-50">
            {saving ? 'Voiding…' : 'Void'}
          </button>
        </div>
      </div>
    </div>
  );
}

function CashTakeRows({ rows, admin, empty, onVoid }: { rows: CashTake[]; admin?: boolean; empty: string; onVoid: (take: CashTake) => void }) {
  if (!rows.length) return <p className="m-0 text-xs text-neutral-600">{empty}</p>;
  return (
    <Paged items={rows} noun="records">
      {(page) => (
        <ul className="m-0 list-none space-y-1 p-0">
          {page.map((row) => (
            <li key={row.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 border border-line px-2.5 py-2 text-xs ${row.voided ? 'text-neutral-500 line-through' : ''}`}>
              <span className="font-mono font-bold">{row.no}</span>
              <span className="min-w-0 flex-1">
                <b>{row.takenBy}</b> <span className="text-neutral-500">· {row.reason}
                  {admin ? ` · ${row.day} · ${row.paidFrom === 'drawer' ? `from ${row.by}’s drawer` : `not from a drawer, recorded by ${row.by}`}` : ''}</span>
              </span>
              <span className="font-mono font-bold">{peso(row.amount)}</span>
              {row.voided
                ? <span className="w-full text-[11px] no-underline">Voided by {row.voidedBy}: {row.voidReason}</span>
                : <button type="button" onClick={() => onVoid(row)} className="btn-tactile min-h-8 border border-red-300 px-2 text-[10px] font-black uppercase text-red-700 cursor-pointer">Void</button>}
            </li>
          ))}
        </ul>
      )}
    </Paged>
  );
}

/** Cashier → Cash taken: someone took money from this drawer today. Close my day expects that much less. */
export const CashTakenModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const today = manilaToday();
  const { data, error, refresh } = useWorkflowData<CashTakeList>(`/cash-takes?from=${today}&to=${today}`);
  const [voiding, setVoiding] = useState<CashTake | null>(null);
  const [kind, setKind] = useState<'take' | 'share'>('take');
  const [drawerCash, setDrawerCash] = useState<number>();
  const loadDrawer = useCallback(() => {
    loadMyDay().then((day) => setDrawerCash(day.blind ? undefined : day.row?.expected.cash ?? 0)).catch(() => setDrawerCash(undefined));
  }, []);
  useEffect(() => { loadDrawer(); }, [loadDrawer]);
  const changed = () => { refresh(); loadDrawer(); };
  const rows = data?.rows ?? [];
  return (
    <Modal title="Cash taken from the drawer" icon={HandCoins} size="lg" onClose={onClose}
      subtitle="Money someone took from your drawer today. For things bought for the studio, use Expense.">
      <div className="mb-3 flex flex-wrap gap-2">
        {(['take', 'share'] as const).map((option) => (
          <button key={option} type="button" aria-pressed={kind === option} onClick={() => setKind(option)}
            className={`btn-tactile min-h-10 border px-4 text-xs font-black uppercase tracking-wider cursor-pointer ${kind === option ? 'border-gold bg-gold text-on-gold' : 'border-line'}`}>
            {option === 'take' ? 'Someone took cash' : 'Makeup staff share'}
          </button>
        ))}
      </div>
      {kind === 'take'
        ? <CashTakeForm names={data?.names ?? []} recent={rows} drawerCash={drawerCash} onSaved={changed} />
        : <MakeupShareForm onSaved={changed} />}
      <div className="mt-5 border-t-2 border-line pt-3 font-sans">
        <p className="m-0 mb-2 flex flex-wrap items-baseline justify-between gap-2 text-[11px] font-black uppercase tracking-wider">
          <span>Taken from my drawer today</span>
          <span className="font-mono text-sm">{peso(takenTotal(rows))}</span>
        </p>
        {error && <p role="alert" className="m-0 mb-2 text-xs text-red-700">{error}</p>}
        <CashTakeRows rows={rows} empty="Nothing yet today." onVoid={setVoiding} />
      </div>
      {voiding && <VoidCashTake take={voiding} onClose={() => setVoiding(null)} onVoided={() => { setVoiding(null); changed(); }} />}
    </Modal>
  );
};

/** Admin → Expenses: cash taken from the drawers in the period shown, kept apart from the expenses. */
export const CashTakenSection: React.FC<{ from: string; to: string }> = ({ from, to }) => {
  const { data, error, refresh } = useWorkflowData<CashTakeList>('/cash-takes');
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [voiding, setVoiding] = useState<CashTake | null>(null);
  const all = data?.rows ?? [];
  const rows = all.filter((row) => (!from || row.day >= from) && (!to || row.day <= to));
  return (
    <div className="space-y-2 border-t-2 border-line pt-4 font-sans">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="m-0 flex items-center gap-2 text-xs font-black uppercase tracking-wider"><HandCoins className="size-4 text-gold" aria-hidden="true" /> Cash taken from the cashier</h4>
          <p className="m-0 text-[11px] text-neutral-500">Not an expense: it is not counted in the total above or in net, only taken off the drawer.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-sm font-black">{peso(takenTotal(rows))}</span>
          <button type="button" onClick={() => setSharing(true)} className="btn-tactile inline-flex min-h-10 items-center gap-1.5 border border-line px-3 text-[10px] font-black uppercase cursor-pointer">
            <Users className="size-3.5" aria-hidden="true" /> Makeup staff share
          </button>
          <button type="button" onClick={() => setAdding(true)} className="btn-tactile inline-flex min-h-10 items-center gap-1.5 border border-line px-3 text-[10px] font-black uppercase cursor-pointer">
            <Plus className="size-3.5" aria-hidden="true" /> Record cash taken
          </button>
        </div>
      </div>
      {error && <p role="alert" className="m-0 text-xs text-red-700">{error}</p>}
      <CashTakeRows rows={rows} admin empty="None in this period." onVoid={setVoiding} />
      {adding && (
        <Modal title="Record cash taken" icon={HandCoins} size="lg" onClose={() => setAdding(false)}>
          <CashTakeForm admin names={data?.names ?? []} recent={all} onSaved={refresh} />
        </Modal>
      )}
      {sharing && (
        <Modal title="Makeup staff share" icon={Users} size="lg" onClose={() => setSharing(false)}>
          <MakeupShareForm admin onSaved={refresh} />
        </Modal>
      )}
      {voiding && <VoidCashTake take={voiding} onClose={() => setVoiding(null)} onVoided={() => { setVoiding(null); refresh(); }} />}
    </div>
  );
};
