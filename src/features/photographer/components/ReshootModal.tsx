import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { Modal } from '../../../components/common/Modal';
import { workflowApi, workflowError } from '../../../hooks/useWorkflowData';
import { useToast } from '../../../context/ToastContext';
import { formatClientName, formatCurrency, formatJobOrderNo } from '../../../utils/formatters';
import { refreshClientDocuments } from '../../receipts/clientDocuments';
import type { Registration } from '../../../types';

const REASON_MAX = 300;
/** The server's typo guard (studio_shoot_review.js maxRetakeFee). */
const FEE_MAX = 100_000;

interface RetakeResult { paid: boolean; fee: number; total: number; balance: number }

/**
 * Admin retake (POST /shoot/:id/retake): a client the Chooser closed goes back to the photographers.
 * Paid: the fee is added to the job order (other fees) in the same step and the cashier collects
 * the new balance. Free (the studio's fault): nothing is charged. Either way the photos the client
 * chose stay picked in the Chooser, where they can keep or change them.
 */
export const ReshootModal: React.FC<{
  registration: Registration;
  onClose: () => void;
  /** `summary`: one line for the toast (what was charged and what is left to pay). */
  onDone: (reg: Registration, summary: string) => void;
}> = ({ registration: reg, onClose, onDone }) => {
  const { toast } = useToast();
  const [paid, setPaid] = useState(true);
  const [fee, setFee] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const feeValue = Number(fee.trim());
  const feeProblem = !paid ? '' : !fee.trim() ? 'Enter the retake fee.'
    : !/^\d+$/.test(fee.trim()) || feeValue < 1 ? 'Whole pesos only, at least ₱1.'
      : feeValue > FEE_MAX ? `At most ${formatCurrency(FEE_MAX)}.` : '';
  const ready = !!reason.trim() && !feeProblem && !busy;

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const result = await pb.send<RetakeResult>(`${workflowApi}/shoot/${reg.id}/retake`, {
        method: 'POST', body: { reason: reason.trim(), paid, ...(paid ? { fee: feeValue } : {}) },
      });
      // The job order's saved PDF follows its new total.
      if (result.paid) refreshClientDocuments(reg.id, (message) => toast.error(message));
      onDone({ ...reg, status: 'shooting', total_amount: result.total, balance: result.balance },
        result.paid
          ? `Retake fee ${formatCurrency(result.fee, { exact: true })} added: the cashier collects ${formatCurrency(result.balance, { exact: true })}.`
          : 'Free retake: nothing was charged.');
    } catch (failure) {
      setError(workflowError(failure));
      setBusy(false);
    }
  };

  const choice = (value: boolean, title: string, hint: string) => (
    <button type="button" role="radio" aria-checked={paid === value} disabled={busy} onClick={() => setPaid(value)}
      className={`btn-tactile flex-1 border-2 p-3 text-left cursor-pointer ${paid === value ? 'border-gold bg-gold-wash' : 'border-line bg-canvas hover:border-gold'}`}>
      <span className="block text-xs font-black uppercase tracking-wider text-ink">{title}</span>
      <span className="mt-0.5 block text-[11px] text-neutral-600">{hint}</span>
    </button>
  );

  return (
    <Modal title="Retake" icon={RotateCcw} size="md" busy={busy} onClose={onClose}
      subtitle={<>{formatClientName(reg)} · {formatJobOrderNo(reg.job_order_no)}</>}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy}
            className="btn-tactile min-h-10 border border-line bg-canvas px-4 text-xs font-black uppercase tracking-wider text-ink cursor-pointer disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={() => void submit()} disabled={!ready}
            className="btn-tactile inline-flex min-h-10 items-center gap-1.5 border border-line bg-gold px-4 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
            <RotateCcw className="size-4" aria-hidden="true" />
            {busy ? 'Reopening…' : paid ? `Start retake · charge ${feeProblem ? '' : formatCurrency(feeValue)}` : 'Start free retake'}
          </button>
        </div>
      )}>
      <div className="space-y-3 font-sans text-sm">
        <p className="m-0 text-neutral-700">
          The client goes back to the Photo Floor and production moves back to the start. The photos they chose stay
          picked in the Chooser (also ones already sent to edits): after the new shoot they can keep them or change them.
        </p>
        <div role="radiogroup" aria-label="Who pays for the retake" className="flex flex-col gap-2 sm:flex-row">
          {choice(true, 'Paid retake', 'The client pays a retake fee: it is added to the job order.')}
          {choice(false, 'Free retake', "The studio's fault (bad shots, lost files): nothing is charged.")}
        </div>
        {paid && (
          <label className="block">
            <span className="text-[11px] font-black uppercase tracking-wider text-ink">Retake fee (₱, whole pesos)</span>
            <input value={fee} inputMode="numeric" disabled={busy} autoFocus
              onChange={(event) => setFee(event.target.value.replace(/[^\d]/g, ''))} placeholder="e.g. 1000"
              className="mt-1 w-full border border-neutral-400 bg-canvas px-2 py-1.5 font-mono text-sm" />
            {fee && feeProblem && <span className="mt-1 block text-[11px] font-bold text-red-700">{feeProblem}</span>}
            <span className="mt-1 block text-[11px] text-neutral-600">
              Added to the job order now (other fees). The cashier sees the new balance; the photos can't be released until it is paid.
            </span>
          </label>
        )}
        <label className="block">
          <span className="text-[11px] font-black uppercase tracking-wider text-ink">Reason (required)</span>
          <textarea value={reason} maxLength={REASON_MAX} rows={3} disabled={busy}
            onChange={(event) => setReason(event.target.value)}
            placeholder={paid ? 'e.g. client wants a different look' : 'e.g. shots out of focus'}
            className="mt-1 w-full resize-y border border-neutral-400 bg-canvas px-2 py-1.5 text-sm" />
        </label>
        {error && <p role="alert" className="m-0 font-bold text-red-700">{error}</p>}
      </div>
    </Modal>
  );
};
