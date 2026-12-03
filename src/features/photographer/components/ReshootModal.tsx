import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { Modal } from '../../../components/common/Modal';
import { workflowApi, workflowError } from '../../../hooks/useWorkflowData';
import { formatClientName, formatJobOrderNo } from '../../../utils/formatters';
import type { Registration } from '../../../types';

const REASON_MAX = 300;

/**
 * Admin paid retake (POST /shoot/:id/retake): a client the Chooser closed goes back to the
 * photographers; the saved selection is cleared. (On the Photo Floor a client still being shot is
 * simply selected again: there is no free re-shoot step any more.)
 */
export const ReshootModal: React.FC<{
  registration: Registration;
  onClose: () => void;
  onDone: (reg: Registration) => void;
}> = ({ registration: reg, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async () => {
    // A paid retake needs the reason (and fee note).
    if (!reason.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await pb.send(`${workflowApi}/shoot/${reg.id}/retake`, { method: 'POST', body: { reason: reason.trim() } });
      onDone({ ...reg, status: 'shooting' });
    } catch (failure) {
      setError(workflowError(failure));
      setBusy(false);
    }
  };

  return (
    <Modal title="Paid retake" icon={RotateCcw} size="md" busy={busy} onClose={onClose}
      subtitle={<>{formatClientName(reg)} · {formatJobOrderNo(reg.job_order_no)}</>}
      footer={(
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy}
            className="btn-tactile min-h-10 border border-line bg-canvas px-4 text-xs font-black uppercase tracking-wider text-ink cursor-pointer disabled:opacity-50">
            Cancel
          </button>
          <button type="button" onClick={() => void submit()} disabled={busy || !reason.trim()}
            className="btn-tactile inline-flex min-h-10 items-center gap-1.5 border border-line bg-gold px-4 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
            <RotateCcw className="size-4" aria-hidden="true" /> {busy ? 'Reopening…' : 'Start paid retake'}
          </button>
        </div>
      )}>
      <div className="space-y-3 font-sans text-sm">
        <p className="m-0 text-neutral-700">
          The client has already chosen photos. A paid retake sends them back to the Photo Floor,
          clears the Chooser's saved selection and moves production back to the start. The Chooser picks again after the new shoot;
          the earlier picks stay in the folder and show as selected.
          {' '}Their shots so far stay in their folder; new shots are added to them.
        </p>
        <label className="block">
          <span className="text-[11px] font-black uppercase tracking-wider text-ink">Reason and payment note (required)</span>
          <textarea value={reason} maxLength={REASON_MAX} rows={3} autoFocus disabled={busy}
            onChange={(event) => setReason(event.target.value)} placeholder="e.g. client unhappy with the shots; retake fee ₱1,000 added as other fees"
            className="mt-1 w-full resize-y border border-neutral-400 bg-canvas px-2 py-1.5 text-sm" />
        </label>
        <p className="m-0 text-[11px] text-neutral-600">
          This doesn't charge the client. Add the retake fee to the order (<strong>Admin → Students → Edit</strong>, other fees) and the cashier collects it.
        </p>
        {error && <p role="alert" className="m-0 font-bold text-red-700">{error}</p>}
      </div>
    </Modal>
  );
};
