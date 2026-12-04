import React, { useState } from 'react';
import { Check, Tag } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { useToast } from '../../../context/ToastContext';
import { formatClientName, formatCurrency, formatJobOrderNo } from '../../../utils/formatters';
import { counterItems } from '../../../utils/counterPrice';
import { saveCounterPrice } from '../counterPriceApi';
import type { Registration, RegistrationAddOn } from '../../../types';

const DETAIL_MAX = 120;

interface Draft { amount: string; detail: string }

const draftOf = (item: RegistrationAddOn): Draft => ({ amount: item.priced ? String(item.amount) : '', detail: item.detail ?? '' });

/**
 * The cashier types the price (and which frame it is) of each add-on priced at the counter on this
 * order (pb_hooks/studio_counter_price.js). Changeable again at any time while the order is open;
 * after release only the note. No payment is taken while one has no price.
 */
export const CounterPriceModal: React.FC<{
  registration: Registration;
  onClose: () => void;
  /** At least one price or note was saved (reload the order). */
  onSaved: () => void;
}> = ({ registration: reg, onClose, onSaved }) => {
  const { toast } = useToast();
  const items = counterItems(reg).filter((item): item is RegistrationAddOn & { id: string } => !!item.id);
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(items.map((item) => [item.id, draftOf(item)])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const released = reg.status === 'released';

  const problemOf = (item: RegistrationAddOn & { id: string }) => {
    const draft = drafts[item.id];
    if (!draft.amount.trim()) return 'Type the price.';
    if (!/^\d+$/.test(draft.amount.trim())) return 'Whole pesos only.';
    if (draft.detail.length > DETAIL_MAX) return `Keep the note under ${DETAIL_MAX} characters.`;
    return '';
  };
  const changed = items.filter((item) => {
    const draft = drafts[item.id];
    return draft.amount.trim() !== (item.priced ? String(item.amount) : '') || draft.detail.trim() !== (item.detail ?? '');
  });
  const problems = changed.map(problemOf).filter(Boolean);
  const set = (id: string, patch: Partial<Draft>) => setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));

  const save = async () => {
    if (!changed.length || problems.length || busy) return;
    setBusy(true);
    setError('');
    let saved = 0;
    try {
      for (const item of changed) {
        const draft = drafts[item.id];
        await saveCounterPrice(reg.id, item.id, Number(draft.amount.trim()), draft.detail.trim());
        saved++;
      }
      toast.success(saved === 1 ? `${changed[0].name} saved.` : `${saved} prices saved.`);
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The price could not be saved.');
      if (saved) onSaved();
      setBusy(false);
    }
  };

  return (
    <Modal title="Price at the counter" icon={Tag} size="md" busy={busy} onClose={onClose}
      subtitle={<>{formatClientName(reg)}{reg.job_order_no ? <> · JO {formatJobOrderNo(reg.job_order_no)}</> : null}</>}
      footer={<>
        <button type="button" onClick={onClose} disabled={busy}
          className="btn-tactile min-h-[42px] px-4 border border-neutral-400 text-ink text-xs font-black uppercase cursor-pointer disabled:opacity-50">Cancel</button>
        <button type="button" onClick={() => void save()} disabled={busy || !changed.length || problems.length > 0}
          className="btn-tactile min-h-[42px] px-5 inline-flex items-center gap-2 bg-gold text-on-gold text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
          <Check className="w-4 h-4" /> {busy ? 'Saving…' : 'Save'}
        </button>
      </>}>
      <div className="space-y-3 font-sans">
        {!items.length && <p className="text-neutral-600">This order has no item priced at the counter.</p>}
        {items.map((item) => {
          const draft = drafts[item.id];
          const problem = draft.amount || item.priced ? problemOf(item) : '';
          return (
            <fieldset key={item.id} disabled={busy} className={`space-y-2 border-2 p-3 ${item.priced ? 'border-line' : 'border-amber-500'}`}>
              <legend className="px-1 text-xs font-black uppercase text-ink">{item.name}</legend>
              {!item.priced && <p className="m-0 text-[11px] font-bold text-amber-800">No price yet: the client can't pay until it has one.</p>}
              <label className="block">
                <span className="text-[10px] font-black uppercase tracking-wider text-neutral-600">Price (₱, whole pesos)</span>
                <input value={draft.amount} inputMode="numeric" disabled={released}
                  onChange={(event) => set(item.id, { amount: event.target.value.replace(/[^\d]/g, '') })}
                  placeholder="e.g. 1500"
                  className="mt-1 block w-full max-w-48 border border-neutral-400 bg-canvas px-2 py-1.5 font-mono font-black" />
                {released && <span className="mt-1 block text-[10px] text-neutral-500">Released: the price can&apos;t change, only the note.</span>}
              </label>
              <label className="block">
                <span className="text-[10px] font-black uppercase tracking-wider text-neutral-600">Which frame (optional, printed on the job order)</span>
                <input value={draft.detail} maxLength={DETAIL_MAX}
                  onChange={(event) => set(item.id, { detail: event.target.value })}
                  placeholder="e.g. 20x24 gold, wood"
                  className="mt-1 block w-full border border-neutral-400 bg-canvas px-2 py-1.5 text-sm" />
              </label>
              {item.priced && (
                <p className="m-0 text-[10px] text-neutral-500">Now {formatCurrency(item.amount, { exact: true })}{item.detail ? ` · ${item.detail}` : ''}</p>
              )}
              {problem && <p className="m-0 text-[11px] font-bold text-red-700">{problem}</p>}
            </fieldset>
          );
        })}
        <p className="m-0 text-[10px] text-neutral-500">
          The total and balance follow the price. A discount given as a percentage is worked out again on the new total.
        </p>
        {error && <p role="alert" className="m-0 font-bold text-red-700">{error}</p>}
      </div>
    </Modal>
  );
};
