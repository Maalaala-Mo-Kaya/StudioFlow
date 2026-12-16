import { useState } from 'react';
import { pb } from '../../../db/pocketbase';
import { useToast } from '../../../context/ToastContext';
import { useWorkflowData, workflowError } from '../../../hooks/useWorkflowData';
import type { MoneyRights } from '../../cashier/moneyRights';

/**
 * Admin → Staff Accounts → Cashier permissions: who may give money back at the counter
 * (refunds, and the discount of a paid order): every cashier, or only the ones ticked here.
 */
export function CashierMoneyRights() {
  const { toast } = useToast();
  const { data, refresh } = useWorkflowData<MoneyRights>('/money-rights');
  const [saving, setSaving] = useState(false);
  const save = async (body: { restricted: boolean } | { cashier: string; allowed: boolean }) => {
    setSaving(true);
    try {
      await pb.send('/api/studioflow/money-rights', { method: 'POST', body });
      refresh();
    } catch (error) {
      toast.error(workflowError(error));
    } finally {
      setSaving(false);
    }
  };
  if (!data) return <p className="m-0 text-xs text-neutral-600">Loading…</p>;
  return (
    <div className="space-y-3">
      <label className="flex flex-wrap items-center gap-2 text-xs font-black uppercase tracking-wider text-ink">
        Who may refund or discount a paid order?
        <select value={data.restricted ? 'chosen' : 'all'} disabled={saving} onChange={(event) => void save({ restricted: event.target.value === 'chosen' })}
          className="min-h-9 border border-gold bg-canvas px-2 text-xs font-bold text-ink cursor-pointer">
          <option value="all">Every cashier</option>
          <option value="chosen">Only chosen cashiers</option>
        </select>
      </label>
      {data.restricted && (
        <fieldset className="border border-line p-3" disabled={saving}>
          <legend className="px-1 text-[10px] font-black uppercase">Tick who may</legend>
          {data.cashiers?.length ? data.cashiers.map((cashier) => (
            <label key={cashier.id} className="mr-5 inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-xs">
              <input type="checkbox" checked={cashier.allowed} onChange={(event) => void save({ cashier: cashier.id, allowed: event.target.checked })} className="size-4" />
              {cashier.name}
            </label>
          )) : <p className="m-0 text-xs text-neutral-600">No cashier accounts yet.</p>}
        </fieldset>
      )}
      <p className="m-0 text-[11px] text-neutral-500">A discount at the first payment is always allowed. Admins are never limited.</p>
    </div>
  );
}
