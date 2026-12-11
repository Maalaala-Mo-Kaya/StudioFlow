import React, { useCallback, useEffect, useState } from 'react';
import { Receipt } from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { useWorkflowData } from '../../hooks/useWorkflowData';
import { peso } from '../cashier/dayClose';
import { ExpenseForm } from './ExpenseForm';
import { VoidExpenseModal } from './VoidExpenseModal';
import { PayWageForm } from './Wages';
import { SchoolShareForm } from './SchoolShare';
import { AttachReceiptButton } from './AttachReceiptButton';
import { loadMyDay } from '../cashier/dayCloseApi';
import { expensesTotal, manilaToday, type Expense, type ExpenseList } from './expenses';

/**
 * Cashier → Expense: cash taken from the drawer for the studio (food, water, supplies…). Saved today
 * for this cashier; Close my day expects that much less cash. Today's own expenses are listed below,
 * and one recorded by mistake can be voided the same day.
 */
export const CashierExpenseModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const today = manilaToday();
  const { data, refresh } = useWorkflowData<ExpenseList>(`/expenses?from=${today}&to=${today}`);
  const [voiding, setVoiding] = useState<Expense | null>(null);
  // Wages (days × rate) and the school share (students × rate) have their own forms; all are listed below.
  const [kind, setKind] = useState<'expense' | 'wage' | 'share'>('expense');
  const rows = data?.rows ?? [];
  // Cash this cashier took in today (after refunds and expenses), for the "more than your drawer" warning.
  const [drawerCash, setDrawerCash] = useState<number>();
  const loadDrawer = useCallback(() => {
    loadMyDay().then((day) => setDrawerCash(day.blind ? undefined : day.row?.expected.cash ?? 0)).catch(() => setDrawerCash(undefined));
  }, []);
  useEffect(() => { loadDrawer(); }, [loadDrawer]);
  const changed = () => { refresh(); loadDrawer(); };
  return (
    <Modal title="Expense from the drawer" icon={Receipt} size="lg" onClose={onClose}
      subtitle="Cash you took from the drawer for the studio today">
      <div className="mb-3 flex flex-wrap gap-2">
        {(['expense', 'wage', 'share'] as const).map((option) => (
          <button key={option} type="button" aria-pressed={kind === option} onClick={() => setKind(option)}
            className={`btn-tactile min-h-10 border px-4 text-xs font-black uppercase tracking-wider cursor-pointer ${kind === option ? 'border-gold bg-gold text-on-gold' : 'border-line'}`}>
            {option === 'expense' ? 'Something bought' : option === 'wage' ? 'Pay a wage' : 'School share'}
          </button>
        ))}
      </div>
      {kind === 'expense' && <ExpenseForm onSaved={changed} recent={rows} drawerCash={drawerCash} />}
      {kind === 'wage' && <PayWageForm drawerCash={drawerCash} onSaved={changed} />}
      {kind === 'share' && <SchoolShareForm drawerCash={drawerCash} onSaved={changed} />}
      <div className="mt-5 border-t-2 border-line pt-3 font-sans">
        <p className="m-0 mb-2 flex flex-wrap items-baseline justify-between gap-2 text-[11px] font-black uppercase tracking-wider">
          <span>My expenses today</span>
          <span className="font-mono text-sm">{peso(expensesTotal(rows))}</span>
        </p>
        {rows.length === 0 && <p className="m-0 text-xs text-neutral-600">None yet today.</p>}
        <ul className="m-0 list-none space-y-1 p-0">
          {rows.map((row) => (
            <li key={row.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 border border-line px-2.5 py-2 text-xs ${row.voided ? 'text-neutral-500 line-through' : ''}`}>
              <span className="font-mono font-bold">{row.no}</span>
              <span className="min-w-0 flex-1"><b>{row.description}</b> <span className="text-neutral-500">· {row.category}{row.payee ? ` · ${row.payee}` : ''}</span></span>
              <span className="font-mono font-bold">{peso(row.amount)}</span>
              {!row.voided && !row.receipt && <AttachReceiptButton expense={row} onAttached={refresh} />}
              {row.voided
                ? <span className="w-full text-[11px] no-underline">Voided: {row.voidReason}</span>
                : <button type="button" onClick={() => setVoiding(row)} className="btn-tactile min-h-8 border border-red-300 px-2 text-[10px] font-black uppercase text-red-700 cursor-pointer">Void</button>}
            </li>
          ))}
        </ul>
      </div>
      {voiding && <VoidExpenseModal expense={voiding} onClose={() => setVoiding(null)} onVoided={() => { setVoiding(null); changed(); }} />}
    </Modal>
  );
};
