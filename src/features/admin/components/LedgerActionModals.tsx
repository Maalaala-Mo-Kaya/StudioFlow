import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Undo2, X } from 'lucide-react';
import type { PaymentRecord, RefundRecord, Registration } from '../../../types';
import { formatClientName, formatCurrency } from '../../../utils/formatters';
import { randomId } from '../../../utils/randomId';

const errorText = (err: unknown) => (err && typeof err === 'object' && 'response' in err
  ? (err as { response?: { message?: string } }).response?.message : undefined)
  || (err instanceof Error ? err.message : 'Something went wrong. Please try again.');

const shell = (title: string, icon: React.ReactNode, onClose: () => void, children: React.ReactNode) => createPortal(
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-obsidian/80 modal-overlay">
    <div role="dialog" aria-modal="true" aria-label={title}
      className="w-full max-w-md bg-canvas border-2 border-line shadow-lux p-6 space-y-4 font-mono text-xs max-h-[92vh] overflow-y-auto">
      <div className="flex items-center justify-between pb-3 border-b-2 border-line">
        <h3 className="text-sm font-black uppercase tracking-wider text-ink flex items-center gap-2">{icon} {title}</h3>
        <button type="button" onClick={onClose} aria-label="Close"
          className="w-8 h-8 flex items-center justify-center bg-panel border border-line hover:bg-gold hover:text-on-gold cursor-pointer">
          <X className="w-4 h-4" />
        </button>
      </div>
      {children}
    </div>
  </div>,
  document.body,
);

interface VoidPaymentModalProps {
  payment: PaymentRecord;
  registration: Registration;
  onClose: () => void;
  onVoid: (paymentId: string, reason: string) => Promise<void>;
}

/** Void: the payment was recorded by mistake (the money was not really received). */
export const VoidPaymentModal: React.FC<VoidPaymentModalProps> = ({ payment, registration, onClose, onVoid }) => {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      await onVoid(payment.id, reason.trim());
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  return shell('Void Payment', <Ban className="w-4 h-4 text-red-600" />, onClose, <>
    <div className="p-3 bg-panel border border-line space-y-1">
      <div className="font-black uppercase text-ink">{formatClientName(registration)} · JO {registration.job_order_no}</div>
      <div>Receipt <strong>{payment.receipt_no || '—'}</strong> · {formatCurrency(payment.amount, { exact: true })} · {payment.payment_method?.toUpperCase()}</div>
    </div>
    <div className="p-3 border-2 border-red-600 bg-red-50 text-red-900 space-y-1 leading-relaxed">
      <p className="font-black uppercase">Void only a payment recorded by mistake</p>
      <p>Use Void when the money was never really received (wrong amount, wrong client, test entry). The receipt stays on record marked VOIDED, and the balance goes back up. If you void the wrong one, an admin can <strong>Unvoid</strong> it.</p>
      <p>If the client paid and is now getting money back, use <strong>Refund</strong> instead.</p>
    </div>
    <label className="block">
      <span className="block font-black uppercase text-ink mb-1">Reason <span className="text-red-600">*</span></span>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500}
        placeholder="e.g. Wrong amount entered; correct payment is OR-000045"
        className="w-full p-2 bg-panel border border-line text-ink font-sans" />
    </label>
    {error && <p role="alert" className="p-2 border border-red-600 text-red-700 font-bold">{error}</p>}
    <div className="flex gap-3 pt-2 border-t-2 border-line">
      <button type="button" onClick={onClose} className="flex-1 py-2.5 font-bold uppercase bg-panel border-2 border-line btn-tactile cursor-pointer">Cancel</button>
      <button type="button" onClick={() => void submit()} disabled={saving || reason.trim().length < 3}
        className="flex-1 py-2.5 font-black uppercase bg-red-600 text-white border-2 border-red-600 btn-tactile cursor-pointer disabled:opacity-40">
        {saving ? 'Voiding…' : 'Void Payment'}
      </button>
    </div>
  </>);
};

interface UnvoidPaymentModalProps {
  payment: PaymentRecord;
  registration: Registration;
  onClose: () => void;
  /** Payments recorded after the void: possibly the same money taken down again. */
  later: PaymentRecord[];
  onUnvoid: (paymentId: string, reason: string, confirm: boolean) => Promise<void>;
}

/** Unvoid: the void was the mistake (the money was received), so the payment counts again. */
export const UnvoidPaymentModal: React.FC<UnvoidPaymentModalProps> = ({ payment, registration, later, onClose, onUnvoid }) => {
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      await onUnvoid(payment.id, reason.trim(), confirmed);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  return shell('Unvoid Payment', <Undo2 className="w-4 h-4 text-emerald-700" />, onClose, <>
    <div className="p-3 bg-panel border border-line space-y-1">
      <div className="font-black uppercase text-ink">{formatClientName(registration)} · JO {registration.job_order_no}</div>
      <div>Receipt <strong>{payment.receipt_no || '—'}</strong> · {formatCurrency(payment.amount, { exact: true })} · {payment.payment_method?.toUpperCase()}</div>
      <div className="text-neutral-600">Voided by {payment.voided_by || '—'}: {payment.void_reason || '—'}</div>
    </div>
    <div className="p-3 border-2 border-line bg-panel space-y-1 leading-relaxed">
      <p className="font-black uppercase">Unvoid only if the money was really received</p>
      <p>The same receipt counts again and the balance goes down. The void and this unvoid both stay on record.</p>
      <p>If the payment was already recorded again, don&apos;t unvoid: the same money would count twice.</p>
    </div>
    {later.length > 0 && (
      <label className="flex items-start gap-2 p-3 border-2 border-red-600 bg-red-50 text-red-900 leading-relaxed cursor-pointer">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
        <span>
          Recorded after this void: <strong>{later.map((one) => `${one.receipt_no} (${formatCurrency(one.amount, { exact: true })})`).join(', ')}</strong>.
          The client really paid this one as well.
        </span>
      </label>
    )}
    <label className="block">
      <span className="block font-black uppercase text-ink mb-1">Reason <span className="text-red-600">*</span></span>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500}
        placeholder="e.g. Voided the wrong receipt"
        className="w-full p-2 bg-panel border border-line text-ink font-sans" />
    </label>
    {error && <p role="alert" className="p-2 border border-red-600 text-red-700 font-bold">{error}</p>}
    <div className="flex gap-3 pt-2 border-t-2 border-line">
      <button type="button" onClick={onClose} className="flex-1 py-2.5 font-bold uppercase bg-panel border-2 border-line btn-tactile cursor-pointer">Cancel</button>
      <button type="button" onClick={() => void submit()} disabled={saving || reason.trim().length < 3 || (later.length > 0 && !confirmed)}
        className="flex-1 py-2.5 font-black uppercase bg-gold text-on-gold border-2 border-line btn-tactile cursor-pointer disabled:opacity-40">
        {saving ? 'Saving…' : 'Unvoid Payment'}
      </button>
    </div>
  </>);
};

interface VoidRefundModalProps {
  refund: RefundRecord;
  registration: Registration;
  onClose: () => void;
  onVoidRefund: (refundId: string, reason: string, confirm: boolean) => Promise<void>;
}

/** Void a refund: it was recorded by mistake and no money was given back. */
export const VoidRefundModal: React.FC<VoidRefundModalProps> = ({ refund, registration, onClose, onVoidRefund }) => {
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const signed = Boolean(refund.signature);
  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      await onVoidRefund(refund.id, reason.trim(), confirmed);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  return shell('Void Refund', <Ban className="w-4 h-4 text-red-600" />, onClose, <>
    <div className="p-3 bg-panel border border-line space-y-1">
      <div className="font-black uppercase text-ink">{formatClientName(registration)} · JO {registration.job_order_no}</div>
      <div>Refund <strong>{refund.refund_no}</strong> · {formatCurrency(refund.amount, { exact: true })} · {refund.method?.toUpperCase()}</div>
      <div className="text-neutral-600">Given by {refund.refunded_by || '—'}: {refund.reason || '—'}</div>
    </div>
    <div className="p-3 border-2 border-line bg-panel space-y-1 leading-relaxed">
      <p className="font-black uppercase">Void only if the money was not given back</p>
      <p>The refund stops counting and the client&apos;s payments count in full again. It stays on record as voided.</p>
      <p>Wrong amount? Void it, then record the right refund.</p>
    </div>
    {signed && (
      <label className="flex items-start gap-2 p-3 border-2 border-red-600 bg-red-50 text-red-900 leading-relaxed cursor-pointer">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
        <span>The client signed for this refund. I checked: they did <strong>not</strong> receive the money.</span>
      </label>
    )}
    <label className="block">
      <span className="block font-black uppercase text-ink mb-1">Reason <span className="text-red-600">*</span></span>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500}
        placeholder="e.g. Recorded on the wrong client"
        className="w-full p-2 bg-panel border border-line text-ink font-sans" />
    </label>
    {error && <p role="alert" className="p-2 border border-red-600 text-red-700 font-bold">{error}</p>}
    <div className="flex gap-3 pt-2 border-t-2 border-line">
      <button type="button" onClick={onClose} className="flex-1 py-2.5 font-bold uppercase bg-panel border-2 border-line btn-tactile cursor-pointer">Cancel</button>
      <button type="button" onClick={() => void submit()} disabled={saving || reason.trim().length < 3 || (signed && !confirmed)}
        className="flex-1 py-2.5 font-black uppercase bg-red-600 text-white border-2 border-line btn-tactile cursor-pointer disabled:opacity-40">
        {saving ? 'Saving…' : 'Void Refund'}
      </button>
    </div>
  </>);
};

interface RefundModalProps {
  registration: Registration;
  /** Most that can be refunded now. */
  refundable: number;
  onClose: () => void;
  onRefund: (refund: { registrationId: string; amount: number; method: RefundRecord['method']; reason: string; clientKey: string }) => Promise<RefundRecord>;
  /** Called with the saved refund instead of onClose (to open the refund slip). */
  onRecorded?: (refund: RefundRecord) => void;
}

/** Refund: money given back today. The original payment stays as it was. */
export const RefundModal: React.FC<RefundModalProps> = ({ registration, refundable, onClose, onRefund, onRecorded }) => {
  const cancelled = registration.status === 'cancelled';
  const [amount, setAmount] = useState(String(refundable));
  const [method, setMethod] = useState<RefundRecord['method']>('cash');
  const [reason, setReason] = useState(cancelled ? 'Cancelled job order' : 'Overpaid after a price change');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // One key per refund attempt: retrying after a network error can't refund twice.
  const clientKey = useRef(randomId());
  const value = Number(amount);
  const valid = Number.isFinite(value) && value >= 0.01 && Math.round(value * 100) <= Math.round(refundable * 100)
    && reason.trim().length >= 3;
  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const saved = await onRefund({ registrationId: registration.id, amount: Math.round(value * 100) / 100, method, reason: reason.trim(), clientKey: clientKey.current });
      if (onRecorded) onRecorded(saved);
      else onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };
  return shell('Record Refund', <Undo2 className="w-4 h-4 text-gold" />, onClose, <>
    <div className="p-3 bg-panel border border-line space-y-1">
      <div className="font-black uppercase text-ink">{formatClientName(registration)} · JO {registration.job_order_no}</div>
      <div>Job order total {formatCurrency(registration.total_amount, { exact: true })} · paid (net) {formatCurrency(registration.paid_amount, { exact: true })}</div>
      <div className="font-bold text-ink">
        {cancelled ? 'Cancelled: up to' : 'Paid more than the total: up to'} {formatCurrency(refundable, { exact: true })} can be refunded.
      </div>
    </div>
    <p className="text-neutral-600 leading-relaxed">
      The refund is recorded today with its own number (RF-…), and today&apos;s collections go down by this amount.
      The original receipt is not changed. A refund slip opens next: the client signs the studio copy when they get the money.
    </p>
    <div className="grid grid-cols-2 gap-3">
      <label className="block">
        <span className="block font-black uppercase text-ink mb-1">Amount (₱)</span>
        <input type="number" min={0.01} step={0.01} max={refundable} value={amount} onChange={(e) => setAmount(e.target.value)}
          className="w-full p-2 bg-panel border border-line text-ink font-bold" />
      </label>
      <label className="block">
        <span className="block font-black uppercase text-ink mb-1">Given back by</span>
        <select value={method} onChange={(e) => setMethod(e.target.value as RefundRecord['method'])}
          className="w-full p-2 bg-panel border border-line text-ink font-bold uppercase">
          <option value="cash">Cash</option>
          <option value="gcash">GCash</option>
          <option value="maya">Maya</option>
          <option value="card">Card</option>
        </select>
      </label>
    </div>
    <label className="block">
      <span className="block font-black uppercase text-ink mb-1">Reason <span className="text-red-600">*</span></span>
      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500}
        className="w-full p-2 bg-panel border border-line text-ink font-sans" />
    </label>
    {error && <p role="alert" className="p-2 border border-red-600 text-red-700 font-bold">{error}</p>}
    <div className="flex gap-3 pt-2 border-t-2 border-line">
      <button type="button" onClick={onClose} className="flex-1 py-2.5 font-bold uppercase bg-panel border-2 border-line btn-tactile cursor-pointer">Cancel</button>
      <button type="button" onClick={() => void submit()} disabled={saving || !valid}
        className="flex-1 py-2.5 font-black uppercase bg-obsidian text-gold border-2 border-line btn-tactile cursor-pointer disabled:opacity-40">
        {saving ? 'Saving…' : `Refund ${valid ? formatCurrency(value, { exact: true }) : ''}`}
      </button>
    </div>
  </>);
};
