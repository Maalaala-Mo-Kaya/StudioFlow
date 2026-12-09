import React, { useState } from 'react';
import type { RegistrationAddOn } from '../../../types';
import { saveCounterPrice } from '../counterPriceApi';

/**
 * Prices an add-on the cashier prices (a big frame) right in the payment popup: no payment is taken
 * until it has one. `onSaved` reloads the order, keeping what the cashier already typed.
 */
export const PaymentCounterPrice: React.FC<{
  registrationId: string;
  item: RegistrationAddOn;
  disabled?: boolean;
  /** Set on the first one: where "Show me" and Enter lead while it has no price. */
  inputId?: string;
  onSaved: () => void;
}> = ({ registrationId, item, disabled, inputId, onSaved }) => {
  const [amount, setAmount] = useState('');
  const [detail, setDetail] = useState(item.detail ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ready = !!amount && !busy && !disabled && !!item.id;

  const save = async () => {
    if (!ready || !item.id) return;
    setBusy(true);
    setError('');
    try {
      await saveCounterPrice(registrationId, item.id, Number(amount), detail.trim());
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The price could not be saved.');
      setBusy(false);
    }
  };
  // Enter saves the price; it must never confirm the payment around it.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    void save();
  };

  return (
    <div className="space-y-1.5 border-2 border-amber-500 bg-panel p-2">
      <p className="m-0 text-[11px] font-bold text-amber-800"><b className="uppercase">{item.name}</b> has no price yet. Set it here.</p>
      <div className="flex gap-1.5">
        <input id={inputId} value={amount} inputMode="numeric" maxLength={7} aria-label={`Price of ${item.name} in pesos`} placeholder="₱ price"
          disabled={busy || disabled} onKeyDown={onKeyDown} onChange={(event) => setAmount(event.target.value.replace(/\D/g, ''))}
          className="h-9 w-24 border-2 border-line bg-canvas px-2 font-mono text-sm font-black text-ink" />
        <input value={detail} maxLength={120} aria-label={`Which ${item.name} (printed on the job order)`} placeholder="Which one? e.g. 20x24 gold"
          disabled={busy || disabled} onKeyDown={onKeyDown} onChange={(event) => setDetail(event.target.value)}
          className="h-9 min-w-0 flex-1 border border-neutral-400 bg-canvas px-2 text-xs text-ink" />
        <button type="button" onClick={() => void save()} disabled={!ready}
          className="btn-tactile h-9 shrink-0 bg-gold px-3 text-[11px] font-black uppercase text-on-gold cursor-pointer disabled:opacity-50">
          {busy ? 'Saving…' : 'Save price'}
        </button>
      </div>
      {error && <p role="alert" className="m-0 text-[11px] font-bold text-red-600">{error}</p>}
    </div>
  );
};
