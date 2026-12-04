import React, { useState } from 'react';
import { ArrowLeftRight, Check, Hash } from 'lucide-react';
import type { Registration } from '../../../types';
import { Modal } from '../../../components/common/Modal';
import { useToast } from '../../../context/ToastContext';
import { formatClientName, formatJobOrderNo, formatQueueNumber } from '../../../utils/formatters';
import { usePriorityCheck } from '../../../hooks/usePriorityCheck';
import { priorityDayLabel } from '../../../utils/priority';
import { changePriorityNumber } from '../../../utils/priorityApi';

/**
 * Corrects a client's priority number (the cashier typed the wrong stub). The number is checked as it
 * is typed: one another client already has that day is named at once, with the choice to swap the two
 * numbers (two stubs handed out the wrong way round). Nobody else's number moves; the stations take
 * clients in number order, so the client simply takes the new number's place in line.
 */
export const PriorityNumberModal: React.FC<{
  registration: Registration;
  onClose: () => void;
  onSaved: (saved: Registration, message: string) => void;
}> = ({ registration: reg, onClose, onSaved }) => {
  const { toast } = useToast();
  const current = reg.queue_number || 0;
  const [value, setValue] = useState(current ? String(current) : '');
  const [saving, setSaving] = useState(false);
  const number = Number(value);
  const valid = /^\d{1,4}$/.test(value) && number >= 1 && number <= 9999;
  const same = valid && number === current;
  const check = usePriorityCheck(valid && !same ? number : 0, reg.id);
  const day = priorityDayLabel(reg.queue_day);
  const history = reg.priority_changes ?? [];

  const save = async (swapWith?: string) => {
    if (!valid || same || saving) return;
    setSaving(true);
    try {
      const result = await changePriorityNumber(reg.id, number, swapWith);
      onSaved(result.registration, result.swapped
        ? `Swapped: ${formatClientName(reg)} is now #${number}, ${result.swapped.name} is now #${current}.`
        : `${formatClientName(reg)} is now priority #${number}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The priority number could not be changed.');
    } finally {
      setSaving(false);
    }
  };

  const taken = check.state === 'taken' ? check.holder : null;
  return (
    <Modal title="Change priority number" icon={Hash} size="md" busy={saving} onClose={onClose}
      subtitle={<>{formatClientName(reg)}{reg.job_order_no ? <> · JO {formatJobOrderNo(reg.job_order_no)}</> : null}</>}
      footer={<>
        <button type="button" onClick={onClose} disabled={saving}
          className="btn-tactile min-h-[42px] px-4 border border-neutral-400 text-ink text-xs font-black uppercase cursor-pointer disabled:opacity-50">Cancel</button>
        <button type="button" onClick={() => void save()} disabled={saving || !valid || same || check.state !== 'free'}
          className="btn-tactile min-h-[42px] px-5 inline-flex items-center gap-2 bg-gold text-on-gold text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
          <Check className="w-4 h-4" /> {saving ? 'Saving…' : 'Save number'}
        </button>
      </>}>
      <form className="space-y-3 font-sans text-sm" onSubmit={(event) => { event.preventDefault(); if (check.state === 'free') void save(); }}>
        <p>
          Now <b className="font-mono">{formatQueueNumber(current)}</b>{day && <> (numbered on {day})</>}.
          Type the number on the stub the client holds. The stations call clients in priority-number order,
          so they move to that number&apos;s place in line; no other client&apos;s number changes.
        </p>
        <label className="block text-[11px] font-black uppercase tracking-wider">
          New priority number
          <input autoFocus type="text" inputMode="numeric" autoComplete="off" maxLength={4} value={value}
            onChange={(event) => setValue(event.target.value.replace(/\D/g, ''))} disabled={saving}
            aria-invalid={!!taken || (!!value && !valid)}
            className="mt-1 block w-32 min-h-11 border-2 border-line bg-panel px-3 font-mono text-2xl font-black text-ink focus-visible:outline-2 focus-visible:outline-gold" />
        </label>
        {value && !valid && <p role="alert" className="text-xs font-bold text-red-600">A whole number from 1 to 9999.</p>}
        {same && <p className="text-xs text-neutral-600">That is the client&apos;s number now.</p>}
        {check.state === 'checking' && <p className="text-xs text-neutral-600">Checking #{number}…</p>}
        {check.state === 'free' && <p role="status" className="text-xs font-bold text-emerald-700">#{number} is free{day ? ` on ${day}` : ' today'}.</p>}
        {check.state === 'error' && <p className="text-xs text-amber-700">Could not check the number. Try again.</p>}
        {taken && (
          <div role="alert" className="space-y-2 border-2 border-red-600 bg-red-50 p-3 text-red-900">
            <p><b>#{number} is already given to {taken.name}</b>{taken.jobOrder ? ` (JO ${formatJobOrderNo(taken.jobOrder)})` : ''}{day ? ` on ${day}` : ' today'}.
              Check the stub, or swap if the two stubs were handed out the wrong way round.</p>
            {current > 0 && (
              <button type="button" onClick={() => void save(taken.id)} disabled={saving}
                className="btn-tactile min-h-[38px] px-3 inline-flex items-center gap-2 border border-red-700 bg-canvas text-red-800 text-[11px] font-black uppercase cursor-pointer disabled:opacity-50">
                <ArrowLeftRight className="w-3.5 h-3.5" /> Swap: {formatClientName(reg)} #{number}, {taken.name} #{current}
              </button>
            )}
          </div>
        )}
        {history.length > 0 && (
          <div className="border-t border-line pt-2 text-xs text-neutral-600">
            <p className="font-black uppercase text-[10px]">Changed before</p>
            <ul className="mt-1 space-y-0.5">
              {history.slice(-5).reverse().map((change) => (
                <li key={`${change.at}-${change.to}`}>
                  #{change.from || '—'} → #{change.to} · {change.by} · {new Date(change.at).toLocaleString('en-PH', { dateStyle: 'medium', timeStyle: 'short' })}
                  {change.swapped_with && <> · swapped with {change.swapped_with.name}</>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Modal>
  );
};
