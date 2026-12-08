import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { useToast } from '../../../context/ToastContext';
import { useWorkflowData, workflowError } from '../../../hooks/useWorkflowData';
import { stationCard } from '../../workflow/StationLayout';
import type { MoneyRights } from '../../cashier/moneyRights';

/**
 * Admin switch: who may give money back at the counter (refunds, and the discount of a paid order).
 * Off, every cashier may; on, only the cashiers ticked here.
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
  if (!data) return null;
  return (
    <section className={`${stationCard} space-y-3 font-mono text-xs`} aria-label="Cashier refunds and discounts">
      <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-wider"><ShieldCheck className="w-4 h-4 text-gold" /> Cashier refunds &amp; discounts</h3>
      <label className="flex cursor-pointer items-start gap-2">
        <input type="checkbox" checked={data.restricted} disabled={saving} onChange={(event) => void save({ restricted: event.target.checked })} className="mt-0.5" />
        <span><b className="uppercase">Only chosen cashiers</b> may give refunds or change the discount of a paid order.
          <span className="block font-sans text-neutral-600">Off: every cashier may. Discounts at the first payment are always allowed. Admins are never limited.</span></span>
      </label>
      <fieldset className="border border-line p-3" disabled={saving}>
        <legend className="px-1 font-black uppercase">Allowed while the switch is on</legend>
        {data.cashiers?.length ? data.cashiers.map((cashier) => (
          <label key={cashier.id} className="mr-5 inline-flex cursor-pointer items-center gap-1.5 py-1">
            <input type="checkbox" checked={cashier.allowed} onChange={(event) => void save({ cashier: cashier.id, allowed: event.target.checked })} />
            {cashier.name}
          </label>
        )) : <p className="font-sans text-neutral-600">No cashier accounts yet.</p>}
      </fieldset>
    </section>
  );
}
