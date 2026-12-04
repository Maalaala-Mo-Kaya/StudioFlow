import React, { useId, useState } from 'react';
import { Camera } from 'lucide-react';
import { workflowError } from '../../hooks/useWorkflowData';
import { shrinkPhoto } from '../../utils/packagePhotos';
import { uploadReceipt, type Expense } from './expenses';

/**
 * Adds the receipt photo to an expense saved without one (the receipt came later, or the upload
 * failed). The admin may add one to any expense; a cashier to their own, the same day.
 */
export const AttachReceiptButton: React.FC<{ expense: Expense; onAttached: () => void; label?: string }> = ({ expense, onAttached, label = 'Add receipt' }) => {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attach = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      await uploadReceipt(expense.id, file.type.startsWith('image/') ? await shrinkPhoto(file) : file);
      onAttached();
    } catch (err) {
      setError(workflowError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <input id={id} type="file" accept="image/*,application/pdf" className="sr-only" disabled={busy}
        aria-label={`Receipt photo for ${expense.no}`}
        onChange={(event) => { void attach(event.target.files?.[0]); event.target.value = ''; }} />
      <label htmlFor={id} onClick={(event) => event.stopPropagation()}
        className={`btn-tactile inline-flex min-h-8 items-center gap-1 border border-gold px-2 text-[10px] font-black uppercase ${busy ? 'opacity-60 cursor-wait' : 'cursor-pointer'}`}>
        <Camera className="size-3.5" aria-hidden="true" /> {busy ? 'Uploading…' : label}
      </label>
      {error && <span role="alert" className="max-w-48 text-[10px] font-bold text-red-700">{error}</span>}
    </span>
  );
};
