import React, { useMemo, useState } from 'react';
import { Banknote, FileSpreadsheet, Image as ImageIcon, Plus, Receipt, School, Tags, Users } from 'lucide-react';
import { useWorkflowData, workflowError } from '../../hooks/useWorkflowData';
import { Modal } from '../../components/common/Modal';
import { pb } from '../../db/pocketbase';
import { STUDIO_INFO } from '../../constants/studio';
import { studioDayOf } from '../../utils/studioDay';
import type { PaymentRecord, RefundRecord } from '../../types';
import type { StudentExcelData } from '../admin/studentExcel';
import { DataTable, type DataTableColumn } from '../../components/common/DataTable';
import { stationButton, stationCard } from '../workflow/StationLayout';
import { peso } from '../cashier/dayClose';
import { ExpenseForm } from './ExpenseForm';
import { ExpenseCategoriesModal } from './ExpenseCategoriesModal';
import { VoidExpenseModal } from './VoidExpenseModal';
import { CashTakenSection } from './CashTaken';
import { PayWageForm, StaffRatesModal } from './Wages';
import { SchoolShareForm } from './SchoolShare';
import { AttachReceiptButton } from './AttachReceiptButton';
import { PAID_FROM_LABEL, byCategory, loadCategories, expensesTotal, manilaToday, openReceipt, type Expense, type ExpenseList } from './expenses';

interface ExpensesPanelProps {
  rows: readonly Expense[];
  loading: boolean;
  refreshing?: boolean;
  error?: string;
  refresh: () => void;
}

/** Admin → Analytics & Overview → Expenses (its own sub-tab, under Settlement & Ledger). */
export const AdminExpensesTab: React.FC = () => {
  const feed = useWorkflowData<ExpenseList>('/expenses');
  return <ExpensesPanel rows={feed.data?.rows ?? []} loading={feed.loading} refreshing={feed.refreshing} error={feed.error} refresh={feed.refresh} />;
};

/**
 * Admin → Analytics → Expenses: every expense (admin and cashiers) for a period, the total by category,
 * record one, void one, and edit the categories. The master Overall Excel has the same list (EXPENSES
 * sheet) and takes the total off the Studio revenue.
 */
export const ExpensesPanel: React.FC<ExpensesPanelProps> = ({ rows, loading, refreshing, error, refresh }) => {
  const today = manilaToday();
  const [range, setRange] = useState({ from: today.slice(0, 8) + '01', to: today });
  const [adding, setAdding] = useState(false);
  const [paying, setPaying] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [editingStaff, setEditingStaff] = useState(false);
  const [editingCategories, setEditingCategories] = useState(false);
  const [voiding, setVoiding] = useState<Expense | null>(null);
  const [receiptError, setReceiptError] = useState('');
  const [bookBusy, setBookBusy] = useState(false);
  // The owner's expense book (Excel, one sheet): the expenses of these dates by column, with sales and net
  // sales per day, reconciled with the system (src/features/expenses/expenseBook.ts, loaded on click).
  const exportBook = async () => {
    setBookBusy(true);
    setReceiptError('');
    try {
      const [{ downloadExpenseBook }, categories, payments, refunds, orders, students] = await Promise.all([
        import('./expenseBook'),
        loadCategories(),
        pb.collection('payments').getFullList<PaymentRecord>({ fields: 'id,registration,amount,status,created', requestKey: null }),
        pb.collection('refunds').getFullList<RefundRecord>({ fields: 'id,registration,amount,created', requestKey: null }),
        pb.collection('registrations').getFullList<{ id: string; created: string }>({ fields: 'id,created', requestKey: null }),
        // The clients behind the date sheets and the OVERALL sheets (the same data as the Overall Excel).
        pb.send<Partial<StudentExcelData> | null>('/api/studioflow/student-excel', { method: 'GET', cache: 'no-store' }),
      ]);
      if (!Array.isArray(students?.packages) || !Array.isArray(students?.addOns) || !Array.isArray(students?.rows)) {
        throw new Error('The server could not send the client list. Update the server, then try again.');
      }
      await downloadExpenseBook({
        expenses: rows,
        columnOfCategory: Object.fromEntries(categories.map((item) => [item.id, item.sheet_column ?? ''])),
        payments, refunds,
        orderDay: new Map(orders.map((order) => [order.id, studioDayOf(order.created)])),
        range,
        students: { packages: students.packages, addOns: students.addOns, rows: students.rows, mua: Array.isArray(students.mua?.lines) && Array.isArray(students.mua?.shared) ? students.mua : undefined },
        studio: STUDIO_INFO.name,
        period: range.from || range.to ? `${range.from || 'start'} to ${range.to || 'now'}` : 'all time',
      });
    } catch (err) {
      setReceiptError(workflowError(err));
    } finally {
      setBookBusy(false);
    }
  };
  const showReceipt = (row: Expense) => {
    setReceiptError('');
    openReceipt(row).catch((err) => setReceiptError(workflowError(err)));
  };
  const shown = useMemo(() => rows.filter((row) => (!range.from || row.day >= range.from) && (!range.to || row.day <= range.to)), [rows, range]);
  const total = expensesTotal(shown);
  const categories = byCategory(shown);
  const drawer = expensesTotal(shown.filter((row) => row.paidFrom === 'drawer'));
  // Expenses outside the dates shown (an older day spent, a typo in the date): say so, so none look missing.
  const outside = rows.filter((row) => !row.voided && !shown.includes(row));

  const columns: DataTableColumn<Expense>[] = [
    { id: 'day', header: 'Day', width: 100, accessor: (row) => row.day },
    { id: 'no', header: 'No.', width: 100, accessor: (row) => row.no, cellClassName: 'font-bold' },
    { id: 'category', header: 'Category', minWidth: 140, accessor: (row) => row.category },
    { id: 'description', header: 'Description', minWidth: 200, accessor: (row) => row.description, cell: (row) => (
      <span className="font-sans">
        <b className={row.voided ? 'line-through' : ''}>{row.description}</b>
        {(row.payee || row.reference) && <span className="block text-[11px] text-neutral-500">{[row.payee, row.reference && `Ref ${row.reference}`].filter(Boolean).join(' · ')}</span>}
        {row.voided && <span className="block text-[11px] font-bold text-red-700">Voided by {row.voidedBy}: {row.voidReason}</span>}
      </span>
    ) },
    { id: 'from', header: 'Paid from', minWidth: 120, accessor: (row) => PAID_FROM_LABEL[row.paidFrom] },
    { id: 'by', header: 'Recorded by', minWidth: 120, accessor: (row) => row.by },
    { id: 'amount', header: 'Amount', align: 'right', minWidth: 110, accessor: (row) => (row.voided ? 0 : row.amount),
      cell: (row) => <span className={row.voided ? 'text-neutral-400 line-through' : 'font-black'}>{peso(row.amount)}</span> },
    // A receipt that came later (or failed to upload) can be added here; a wrong photo replaced.
    { id: 'receipt', header: 'Receipt', width: 130, sortable: false, cell: (row) => (row.receipt ? (
      <span className="inline-flex flex-wrap gap-1">
        <button type="button" onClick={(event) => { event.stopPropagation(); showReceipt(row); }}
          className="btn-tactile inline-flex min-h-8 items-center gap-1 border border-line px-2 text-[10px] font-black uppercase cursor-pointer">
          <ImageIcon className="size-3.5" aria-hidden="true" /> View
        </button>
        <AttachReceiptButton expense={row} onAttached={refresh} label="Replace" />
      </span>
    ) : <AttachReceiptButton expense={row} onAttached={refresh} />) },
    { id: 'actions', header: '', width: 80, sortable: false, cell: (row) => (row.voided ? null : (
      <button type="button" onClick={(event) => { event.stopPropagation(); setVoiding(row); }}
        className="btn-tactile min-h-8 border border-red-300 px-2 text-[10px] font-black uppercase text-red-700 cursor-pointer">Void</button>
    )) },
  ];

  return (
    <section className={`${stationCard} space-y-4`} aria-label="Expenses">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-wider"><Receipt className="w-4 h-4 text-gold" /> Expenses</h3>
          <p className="text-[11px] text-neutral-500">Money the studio spent. Cashiers record cash from their drawer (it comes off their day close). The master Excel lists them and takes them off Studio revenue.</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs font-bold">
            <span className="block">From</span>
            <input type="date" value={range.from} max={range.to || today} onChange={(e) => setRange({ ...range, from: e.target.value })}
              className="min-h-10 border border-line bg-panel px-2" />
          </label>
          <label className="text-xs font-bold">
            <span className="block">To</span>
            <input type="date" value={range.to} min={range.from} max={today} onChange={(e) => setRange({ ...range, to: e.target.value })}
              className="min-h-10 border border-line bg-panel px-2" />
          </label>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} onClick={() => setRange({ from: today, to: today })}>Today</button>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} onClick={() => setRange({ from: today.slice(0, 8) + '01', to: today })}>This month</button>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} onClick={() => setRange({ from: '', to: '' })}>All</button>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} onClick={() => setEditingCategories(true)}><Tags className="size-3.5" aria-hidden="true" /> Categories</button>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} onClick={() => setEditingStaff(true)}><Users className="size-3.5" aria-hidden="true" /> Staff &amp; rates</button>
          <button type="button" className={`${stationButton} !bg-panel !text-ink`} disabled={bookBusy} onClick={() => void exportBook()}
            title="The owner's workbook: a sheet per pictorial date, the OVERALL sheets and EXPENSES, with the dropdowns and formulas">
            <FileSpreadsheet className="size-3.5" aria-hidden="true" /> {bookBusy ? 'Building…' : 'Studio book (Excel)'}</button>
          <button type="button" className={stationButton} onClick={() => setSharing(true)}><School className="size-3.5" aria-hidden="true" /> School share</button>
          <button type="button" className={stationButton} onClick={() => setPaying(true)}><Banknote className="size-3.5" aria-hidden="true" /> Pay wages</button>
          <button type="button" className={stationButton} onClick={() => setAdding(true)}><Plus className="size-3.5" aria-hidden="true" /> Record expense</button>
        </div>
      </div>

      <div className="flex flex-wrap items-stretch gap-2">
        <div className="border-2 border-line bg-obsidian px-4 py-2 text-white">
          <span className="block font-mono text-[10px] font-black uppercase tracking-wider text-gold">Total spent</span>
          <span className="font-mono text-xl font-black text-gold">{peso(total)}</span>
          <span className="block font-mono text-[10px] text-neutral-400">{shown.filter((row) => !row.voided).length} expenses · {peso(drawer)} from drawers</span>
        </div>
        {categories.map((item) => (
          <div key={item.category} className="border border-line bg-panel px-3 py-2">
            <span className="block text-[10px] font-black uppercase tracking-wider text-neutral-600">{item.category}</span>
            <span className="font-mono text-sm font-black">{peso(item.amount)}</span>
            <span className="block font-mono text-[10px] text-neutral-500">{item.count}×</span>
          </div>
        ))}
      </div>

      {outside.length > 0 && (
        <p role="status" className="m-0 flex flex-wrap items-center gap-2 border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
          <span className="flex-1">
            {outside.length} other expense{outside.length === 1 ? ' is' : 's are'} dated outside these dates ({peso(expensesTotal(outside))}
            {', '}{[...new Set(outside.map((row) => row.day))].sort().slice(0, 3).join(', ')}{new Set(outside.map((row) => row.day)).size > 3 ? '…' : ''}).
            {' '}All time counts them. If a date is wrong, void that expense and record it again with the right day.
          </span>
          <button type="button" onClick={() => setRange({ from: '', to: '' })}
            className="btn-tactile min-h-9 border border-amber-500 px-3 text-[10px] font-black uppercase cursor-pointer">Show all</button>
        </p>
      )}
      {receiptError && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-2.5 text-xs text-red-800">{receiptError}</p>}
      <DataTable label="Expenses" rows={shown} columns={columns} getRowId={(row) => row.id}
        loading={loading} refreshing={refreshing} error={error} onRetry={refresh} loadingMessage="Loading expenses…"
        emptyMessage="No expenses in this period." viewportClassName="min-h-44" headerClassName="uppercase" tableClassName="font-mono" />

      <CashTakenSection from={range.from} to={range.to} />

      {adding && (
        <Modal title="Record an expense" icon={Receipt} size="lg" onClose={() => setAdding(false)}>
          <ExpenseForm admin onSaved={() => refresh()} recent={rows} />
        </Modal>
      )}
      {paying && (
        <Modal title="Pay a wage" icon={Banknote} size="lg" onClose={() => setPaying(false)}>
          <PayWageForm admin onSaved={refresh} />
        </Modal>
      )}
      {sharing && (
        <Modal title="School share" icon={School} size="lg" onClose={() => setSharing(false)}>
          <SchoolShareForm admin onSaved={refresh} />
        </Modal>
      )}
      {editingStaff && <StaffRatesModal onClose={() => setEditingStaff(false)} />}
      {editingCategories && <ExpenseCategoriesModal onClose={() => setEditingCategories(false)} />}
      {voiding && <VoidExpenseModal expense={voiding} onClose={() => setVoiding(null)} onVoided={() => { setVoiding(null); refresh(); }} />}
    </section>
  );
};
