import { pb } from '../../db/pocketbase';

// Studio expenses (pb_hooks/studio_expenses.js): money out, recorded by the admin or a cashier.
// A cashier's expense is cash from their drawer and comes off their day close.

export interface Expense {
  id: string;
  no: string;
  /** Manila day the money was spent (YYYY-MM-DD). */
  day: string;
  categoryId: string;
  category: string;
  description: string;
  /** Pesos. */
  amount: number;
  paidFrom: 'drawer' | 'outside';
  payee: string;
  reference: string;
  note: string;
  byId: string;
  by: string;
  role: string;
  voided: boolean;
  voidReason: string;
  voidedBy: string;
  voidedAt: string;
  /** File name of the receipt photo ('' when none); a protected file. */
  receipt: string;
  /** Set on a wage payment: the staff list entry and how the amount was worked out. */
  worker?: string;
  wage?: { days: number; rate: number; allowance: number; deduction: number } | null;
  /** Set on a school share payment. */
  share?: { organization: string; day: string; count: number; rate: number } | null;
  collectionId: string;
  collectionName: string;
  created: string;
}

export interface ExpenseList { today: string; rows: Expense[] }

/** Something spent before: one tap fills the form with it. */
export interface ExpenseSuggestion {
  description: string;
  categoryId: string;
  category: string;
  amount: number;
  payee: string;
  uses: number;
  last: string;
}

export interface ExpenseCategory {
  id: string;
  name: string;
  sort: number;
  is_active: boolean;
  /** Where its expenses go in the expense book: wages, com, operating or misc ('' = misc). */
  sheet_column?: string;
}

export interface NewExpense {
  category: string;
  description: string;
  amount: number;
  spent_on?: string;
  paid_from?: 'drawer' | 'outside';
  payee?: string;
  reference?: string;
  note?: string;
  client_key: string;
}

export const PAID_FROM_LABEL: Record<Expense['paidFrom'], string> = {
  drawer: 'Cashier drawer',
  outside: 'Outside the drawer',
};

export const manilaToday = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);

export { expensesTotal } from './expenseTotals';

/** Counted expenses per category, biggest first. */
export function byCategory(rows: readonly Expense[]) {
  const totals = new Map<string, { category: string; amount: number; count: number }>();
  for (const row of rows) {
    if (row.voided) continue;
    const found = totals.get(row.category) ?? { category: row.category, amount: 0, count: 0 };
    found.amount = Math.round((found.amount * 100 + Math.round(row.amount * 100))) / 100;
    found.count++;
    totals.set(row.category, found);
  }
  return [...totals.values()].sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));
}

export function saveExpense(body: NewExpense) {
  return pb.send<Expense>('/api/studioflow/expenses', { method: 'POST', body, requestKey: null });
}

export function voidExpense(id: string, reason: string) {
  return pb.send<Expense>(`/api/studioflow/expenses/${id}/void`, { method: 'POST', body: { reason }, requestKey: null });
}

/** Adds the receipt photo to a saved expense. */
export function uploadReceipt(id: string, file: File) {
  const body = new FormData();
  body.append('receipt', file);
  return pb.send<Expense>(`/api/studioflow/expenses/${id}/receipt`, { method: 'POST', body, requestKey: null });
}

/** Opens the receipt photo in a new tab (protected file: fetched with a file token). */
export async function openReceipt(expense: Expense) {
  // Opened first, while the click still counts, so the browser doesn't block the new tab.
  const tab = window.open('', '_blank');
  try {
    const token = await pb.files.getToken({ requestKey: null });
    const response = await fetch(pb.files.getURL(expense, expense.receipt, { token }), { cache: 'no-store' });
    if (!response.ok) throw new Error(`The receipt could not be loaded (${response.status}).`);
    const url = URL.createObjectURL(await response.blob());
    if (tab) tab.location.href = url;
    else window.location.assign(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

export async function loadSuggestions() {
  return (await pb.send<{ items: ExpenseSuggestion[] }>('/api/studioflow/expenses/suggestions', { requestKey: null, cache: 'no-store' })).items;
}

export function loadCategories() {
  return pb.collection('expense_categories').getFullList<ExpenseCategory>({ sort: 'sort,name', requestKey: null });
}
