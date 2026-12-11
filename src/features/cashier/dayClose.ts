// Cashier day close (pb_hooks/studio_day_close.js): the cashier's count at the end of the day beside
// what the payments and refunds say. The cashier, the admin and the owner online read the same figures.

export const DAY_CLOSE_METHODS = ['cash', 'gcash', 'maya', 'card'] as const;
export type DayCloseMethod = typeof DAY_CLOSE_METHODS[number];
export type MethodAmounts = Record<DayCloseMethod, number>;

export const METHOD_LABELS: Record<DayCloseMethod, string> = { cash: 'Cash', gcash: 'GCash', maya: 'Maya', card: 'Card' };

export interface DayCloseRecord {
  id: string;
  closeNo: string;
  day: string;
  cashierId: string;
  cashierName: string;
  /** 0 for the first count of the day, 1 for the first recount… */
  recount: number;
  /** The change fund the drawer started with (part of the cash counted). */
  float: number;
  counted: MethodAmounts;
  /** What the records said at the count (cash includes the change fund). */
  expected: MethodAmounts;
  /** counted − expected: negative is short, positive is over. */
  difference: MethodAmounts;
  detail: { payments?: number; voids?: number; refunds?: number; receipts?: string[]; spent?: number; expenses?: number; expenseNos?: string[]; taken?: number; takes?: number; takeNos?: string[] };
  note: string;
  closedAt: string;
}

/** One cashier's day: live figures from the records, and their counts. */
export interface DayCloseRow {
  day: string;
  cashierId: string;
  cashierName: string;
  collected: MethodAmounts;
  refunded: MethodAmounts;
  voided: MethodAmounts;
  /** collected − refunded, and cash also − drawer expenses and cash taken (no change fund). */
  expected: MethodAmounts;
  expectedTotal: number;
  payments: number;
  voids: number;
  refunds: number;
  /** Expenses this cashier paid from the drawer that day (pesos, already taken off expected cash). */
  spent?: number;
  expenses?: number;
  expenseNos?: string[];
  /** Cash someone took from this drawer that day (not an expense; already taken off expected cash). */
  taken?: number;
  takes?: number;
  takeNos?: string[];
  receipts: string[];
  /** The latest count, or null when the day isn't closed. */
  close: DayCloseRecord | null;
  closes: number;
  history: DayCloseRecord[];
  /** What changed after the latest count (payments recorded or voided after it). */
  afterClose: null | { payments: number; refunds: number; voids: number; unvoids?: number; refundVoids?: number; expenses?: number; takes?: number; amount: number; receipts: string[] };
  /** The latest count against the records as they are now (the count's own difference is close.difference). */
  difference: MethodAmounts | null;
  /**
   * open: not counted · matched: the count equals the records now · difference: the count was off ·
   * changed: it matched, but payments were recorded or voided after it (count again).
   */
  status: 'open' | 'matched' | 'difference' | 'changed';
}

export interface MyDayClose {
  day: string;
  today: string;
  /** The earliest day the cashier may still close. */
  earliest: string;
  cashierName: string;
  /**
   * Blind count: the admin's switch is on and this cashier hasn't counted the day yet. `row` then
   * carries only how many payments, refunds and expenses there were, no amounts (don't read them).
   */
  blind?: boolean;
  row: DayCloseRow | null;
}

export interface DayCloseReport { from: string; to: string; rows: DayCloseRow[]; /** The blind count switch (admin report only). */ blind?: boolean }

export const totalOf = (values: Partial<MethodAmounts> | null | undefined) =>
  DAY_CLOSE_METHODS.reduce((sum, method) => sum + Math.round((values?.[method] ?? 0) * 100), 0) / 100;

/** ₱1,234.50: counts are compared to the centavo, so they are never abbreviated. */
export const peso = (value: number) =>
  `${value < 0 ? '−' : ''}₱${Math.abs(value).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "Matches", "Short ₱200.00", "Over ₱50.00". */
export function differenceLabel(amount: number) {
  const value = Math.round(amount * 100) / 100;
  if (value === 0) return 'Matches';
  return `${value < 0 ? 'Short' : 'Over'} ${peso(Math.abs(value))}`;
}

/** Short names and badge colours of a day's status. */
export const STATUS_LABEL: Record<DayCloseRow['status'], string> = {
  open: 'Not counted', matched: 'Matched', difference: 'Off', changed: 'Changed after count',
};
/** Something was recorded or voided after the latest count. */
export const changedAfterCount = (after: DayCloseRow['afterClose']) =>
  Boolean(after && (after.payments > 0 || after.voids > 0 || (after.unvoids ?? 0) > 0 || (after.refundVoids ?? 0) > 0 || after.refunds > 0 || (after.expenses ?? 0) > 0 || (after.takes ?? 0) > 0));

export const statusClass = (status: DayCloseRow['status']) => ({
  open: 'border-amber-400 text-amber-800', matched: 'border-emerald-500 text-emerald-700',
  difference: 'border-red-500 text-red-700', changed: 'border-amber-400 text-amber-800',
}[status]);
