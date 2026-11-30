import React, { useState } from 'react';
import { Ban } from 'lucide-react';
import { workflowError } from '../../hooks/useWorkflowData';
import { peso } from '../cashier/dayClose';
import { voidExpense, type Expense } from './expenses';

/** Void an expense recorded by mistake: it stays listed, no longer counted. A reason is required. */
export const VoidExpenseModal: React.FC<{ expense: Expense; onClose: () => void; onVoided: (expense: Expense) => void }> = ({ expense, onClose, onVoided }) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    if (saving || reason.trim().length < 3) return;
    setSaving(true);
    setError('');
    try {
      onVoided(await voidExpense(expense.id, reason.trim()));
    } catch (err) {
      setError(workflowError(err));
      setSaving(false);
    }
  };
  return (
    // Above the Modal (z-40), like the other action popups.
    <div role="dialog" aria-modal="true" aria-labelledby="void-expense-title" className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/85 p-4">
      <div className="w-full max-w-md border-2 border-line bg-panel p-5 font-sans text-xs text-ink shadow-lux-gold">
        <h3 id="void-expense-title" className="m-0 flex items-center gap-2 text-sm font-black uppercase tracking-wider"><Ban className="size-4 text-red-600" aria-hidden="true" /> Void {expense.no}</h3>
        <p className="mt-2 mb-3">{expense.description} · {peso(expense.amount)} · {expense.day}. It stays on record and is no longer counted{expense.paidFrom === 'drawer' ? ' (the drawer expects that cash again)' : ''}.</p>
        <label className="block text-[11px] font-black uppercase tracking-wider">
          Reason
          <input type="text" value={reason} maxLength={500} autoFocus onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. Recorded twice" className="mt-1 block min-h-11 w-full border border-neutral-400 bg-panel px-3 text-sm normal-case tracking-normal" />
        </label>
        {error && <p role="alert" className="mt-3 mb-0 border border-red-300 bg-red-50 p-2.5 text-red-800">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={saving} className="btn-tactile min-h-11 border border-line px-4 text-xs font-black uppercase tracking-wider cursor-pointer">Cancel</button>
          <button type="button" onClick={() => void submit()} disabled={saving || reason.trim().length < 3}
            className="btn-tactile min-h-11 bg-[#dc2626] px-4 text-xs font-black uppercase tracking-wider text-[#fff] cursor-pointer disabled:opacity-50">
            {saving ? 'Voiding…' : 'Void expense'}
          </button>
        </div>
      </div>
    </div>
  );
};
