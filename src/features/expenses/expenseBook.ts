import type { Workbook } from 'exceljs';
import type { PaymentRecord, RefundRecord } from '../../types';
import { countedPayment } from '../../utils/revenue';
import { downloadBlob } from '../../utils/downloadBlob';
import { excelBytes } from '../../utils/excelBytes';
import type { StudentExcelData } from '../admin/studentExcel';
import { borrow } from './bookStyle';
import { writeLists, writeStudioSheets } from './studioBook';
import { studioDayOf } from '../../utils/studioDay';
import type { Expense } from './expenses';

// The owner's expense book (Admin → Expenses → Expense book): ONE sheet in the owner's own layout,
//   DATE | DESCRIPTION | AMOUNT | TOTAL WAGES | COM | OPERATING EXPENSES | MISC EXPENSES | TOTAL EXPENSES
//   | SALES | NET SALES | EXTRA PAYMENT | STATUS
// with a GRAND TOTAL row under the headings and each studio day stacked below it: the day's own row
// (its figures in the right-hand columns) and then its expense lines (description, amount).
//
// The math, per day (checked against the owner's own sheet):
//   TOTAL WAGES / COM / OPERATING / MISC = the day's expense lines of that column (a category's
//   `sheet_column`, set in Expense categories);  TOTAL EXPENSES = those four added;
//   SALES = payments received that day (voided ones left out) − refunds given that day;
//   NET SALES = SALES − TOTAL EXPENSES;  EXTRA PAYMENT = the part of SALES paid by clients who
//   registered on an earlier day (balances settled later).
// STATUS says OK when the day's lines add up to TOTAL EXPENSES. The bottom of the sheet compares the
// sheet's totals with StudioFlow's own (Expenses tab total, payments less refunds).
// Money is worked in centavos here and written as pesos.

export type BookColumn = 'wages' | 'com' | 'operating' | 'misc';

/** The four expense columns, in the owner's order. */
export const BOOK_COLUMNS: { id: BookColumn; label: string; short: string }[] = [
  { id: 'wages', label: 'WAGES', short: 'Total wages' },
  { id: 'com', label: 'COM', short: 'Commission / shares' },
  { id: 'operating', label: 'OPERATING', short: 'Operating expenses' },
  { id: 'misc', label: 'MISC', short: 'Misc expenses' },
];

/** A category with no (or an unknown) column goes to MISC, so no expense is ever left out. */
export const bookColumnOf = (value?: string): BookColumn => BOOK_COLUMNS.find((column) => column.id === value)?.id ?? 'misc';

export interface BookLine { category: string; description: string; column: BookColumn; cents: number }

export interface BookDay {
  day: string;
  lines: BookLine[];
  wages: number; com: number; operating: number; misc: number;
  expenses: number;
  sales: number;
  extra: number;
  net: number;
}

export interface BookInput {
  expenses: readonly Expense[];
  /** Expense category id → its `sheet_column`. */
  columnOfCategory: Readonly<Record<string, string>>;
  payments: readonly PaymentRecord[];
  refunds: readonly RefundRecord[];
  /** Order id → the studio day it was registered. */
  orderDay: ReadonlyMap<string, string>;
  /** Inclusive studio days ('' = open). */
  range: { from?: string; to?: string };
}

const cents = (pesos: number | undefined) => Math.round((pesos || 0) * 100);
const inRange = (day: string, range: BookInput['range']) => !!day && (!range.from || day >= range.from) && (!range.to || day <= range.to);

/** Every studio day with an expense or money received, oldest first. */
export function buildBookDays({ expenses, columnOfCategory, payments, refunds, orderDay, range }: BookInput): BookDay[] {
  const days = new Map<string, BookDay>();
  const dayOf = (day: string) => {
    let found = days.get(day);
    if (!found) {
      found = { day, lines: [], wages: 0, com: 0, operating: 0, misc: 0, expenses: 0, sales: 0, extra: 0, net: 0 };
      days.set(day, found);
    }
    return found;
  };
  for (const item of expenses) {
    if (item.voided || !inRange(item.day, range)) continue;
    const column = bookColumnOf(columnOfCategory[item.categoryId]);
    const amount = cents(item.amount);
    const entry = dayOf(item.day);
    entry.lines.push({ category: item.category, description: item.description, column, cents: amount });
    entry[column] += amount;
  }
  for (const payment of payments) {
    const day = studioDayOf(payment.created);
    if (!countedPayment(payment) || !inRange(day, range)) continue;
    const amount = cents(payment.amount);
    const entry = dayOf(day);
    entry.sales += amount;
    const registered = orderDay.get(payment.registration);
    if (registered && registered < day) entry.extra += amount;
  }
  for (const refund of refunds) {
    const day = studioDayOf(refund.created);
    if (inRange(day, range)) dayOf(day).sales -= cents(refund.amount);
  }
  // The owner's book lists a day's operating lines first, then COM, wages and misc.
  const sequence: BookColumn[] = ['operating', 'com', 'wages', 'misc'];
  const order = (line: BookLine) => sequence.indexOf(line.column);
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day)).map((entry) => {
    // Lines grouped like the owner's book: by column, then category, then as recorded.
    entry.lines = entry.lines
      .map((line, index) => ({ line, index }))
      .sort((a, b) => order(a.line) - order(b.line) || a.line.category.localeCompare(b.line.category) || a.index - b.index)
      .map(({ line }) => line);
    entry.expenses = entry.wages + entry.com + entry.operating + entry.misc;
    entry.net = entry.sales - entry.expenses;
    return entry;
  });
}

/** The figures StudioFlow shows elsewhere for the same dates, worked out without the per-day split. */
export function systemFigures({ expenses, payments, refunds, range }: Pick<BookInput, 'expenses' | 'payments' | 'refunds' | 'range'>) {
  const spent = expenses.reduce((sum, item) => (!item.voided && inRange(item.day, range) ? sum + cents(item.amount) : sum), 0);
  const received = payments.reduce((sum, item) => (countedPayment(item) && inRange(studioDayOf(item.created), range) ? sum + cents(item.amount) : sum), 0);
  const given = refunds.reduce((sum, item) => (inRange(studioDayOf(item.created), range) ? sum + cents(item.amount) : sum), 0);
  return { expenses: spent, sales: received - given, net: received - given - spent };
}

// The owner's EXPENSES sheet: accounting numbers without a peso sign, and its heading colours.
const PESO = '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-';
const COLOR = { wages: 'FF7030A0', com: 'FF7030A0', operating: 'FF7030A0', misc: 'FF7030A0', total: 'FF339933', sales: 'FFFF0000', net: 'FF0000FF', extra: 'FF0000FF' };
const dayDate = (day: string) => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date));
};
const pesos = (value: number) => value / 100;

/** Builds the workbook (exceljs is loaded here, so screens import this file lazily on click). */
export type BookWorkbookInput = BookInput & { studio?: string; period?: string; students?: StudentExcelData };

/**
 * The owner's workbook: EXPENSES first, then the date sheets and OVERALL sheets (when the student data is given, studioBook.ts), then the hidden LISTS sheet behind the dropdowns.
 */
export async function buildExpenseBookWorkbook(input: BookWorkbookInput): Promise<Workbook> {
  const { default: { Workbook } } = await import('exceljs');
  const workbook = new Workbook();
  writeWholeBook(workbook, input);
  return workbook;
}

/** The sheets in the owner's order (no library import, so a test can hand it any exceljs Workbook). */
export function writeWholeBook(workbook: Workbook, input: BookWorkbookInput) {
  const written = writeExpenseBook(workbook, input);
  const context = input.students ? writeStudioSheets(workbook, input.students, input.range, new Set(['expenses', 'lists'])).context : undefined;
  if (context) writeLists(workbook, context);
  return { ...written, context };
}

export function writeExpenseBook(workbook: Workbook, input: BookInput & { studio?: string; period?: string }) {
  const days = buildBookDays(input);
  const sheet = workbook.addWorksheet('EXPENSES', {
    views: [{ state: 'frozen', ySplit: 2, zoomScale: 75, zoomScaleNormal: 75 }],
  });
  const widths = [15.71, 31.71, 14.29, 15.43, 15.43, 17, 15.43, 15.43, 15.86, 19.29, 36.86, 11.14, 12];
  sheet.columns = widths.map((width) => ({ width }));
  const headers = ['DATE', 'DESCRIPTION', 'AMOUNT', 'TOTAL WAGES', 'COM', 'OPERATING EXPENSES', 'MISC EXPENSES', 'TOTAL EXPENSES', 'SALES', 'NET SALES', 'EXTRA PAYMENT', 'STATUS', 'COLUMN'];
  const colors = ['FF000000', 'FF000000', 'FF000000', COLOR.wages, COLOR.com, COLOR.operating, COLOR.misc, COLOR.total, COLOR.sales, COLOR.net, COLOR.extra, 'FF00B050', 'FF7A7A7A'];
  const head = sheet.addRow(headers);
  head.height = 57.75;
  // The owner's own heading row and GRAND TOTAL row (fonts, colours, borders), so the sheet looks like theirs.
  for (let column = 1; column <= 12; column++) borrow(head.getCell(column), `xA1`.replace('A', String.fromCharCode(64 + column)));
  head.getCell(13).font = { bold: true, size: 9, color: { argb: 'FF7A7A7A' } };
  const grand = sheet.addRow(['GRAND TOTAL']);
  grand.height = 16.5;

  const money = (cell: { numFmt?: string }) => { cell.numFmt = PESO; };
  const first = 3;
  const dayRows: number[] = [];
  const boldBorder = { top: { style: 'thin' as const }, bottom: { style: 'thin' as const } };
  for (const entry of days) {
    const head = sheet.addRow([dayDate(entry.day), 'DAY TOTAL']);
    const at = head.number;
    dayRows.push(at);
    head.getCell(1).numFmt = 'mmm-dd-yyyy';
    head.getCell(1).alignment = { horizontal: 'left' };
    const start = at + 1;
    const end = at + entry.lines.length;
    const has = entry.lines.length > 0;
    const sum = (id: BookColumn, value: number) => {
      const cell = head.getCell(4 + BOOK_COLUMNS.findIndex((column) => column.id === id));
      cell.value = has
        ? { formula: `ROUND(SUMIF($M$${start}:$M$${end},"${id.toUpperCase()}",$C$${start}:$C$${end}),2)`, result: pesos(value) }
        : 0;
      money(cell);
    };
    sum('wages', entry.wages); sum('com', entry.com); sum('operating', entry.operating); sum('misc', entry.misc);
    head.getCell(8).value = { formula: `ROUND(SUM(D${at}:G${at}),2)`, result: pesos(entry.expenses) };
    head.getCell(9).value = pesos(entry.sales);
    head.getCell(10).value = { formula: `ROUND(I${at}-H${at},2)`, result: pesos(entry.net) };
    head.getCell(11).value = pesos(entry.extra);
    // OK: the day's expense lines add up to TOTAL EXPENSES (every line landed in a column).
    head.getCell(12).value = {
      formula: has ? `IF(ROUND(SUM(C${start}:C${end})-H${at},2)=0,"OK","CHECK")` : `IF(ROUND(H${at},2)=0,"OK","CHECK")`,
      result: 'OK',
    };
    for (let column = 4; column <= 11; column++) money(head.getCell(column));
    head.eachCell((cell, column) => {
      cell.font = { bold: true, color: { argb: colors[column - 1] === 'FF000000' ? 'FF000000' : colors[column - 1] } };
      cell.border = boldBorder;
    });
    head.getCell(12).alignment = { horizontal: 'center' };
    let previous = '';
    for (const line of entry.lines) {
      const row = sheet.addRow([line.category === previous ? '' : line.category, line.description, pesos(line.cents)]);
      previous = line.category;
      row.getCell(1).font = { italic: true, color: { argb: 'FF595959' } };
      row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
      money(row.getCell(3));
      row.getCell(13).value = line.column.toUpperCase();
      row.getCell(13).font = { color: { argb: 'FF7A7A7A' }, size: 9 };
    }
  }
  const last = Math.max(sheet.rowCount, first);

  // GRAND TOTAL: every day's row added up (SUMIF on the DAY TOTAL marker), net sales worked out again.
  const total = (column: string) => ({ formula: `ROUND(SUMIF($B$${first}:$B$${last},"DAY TOTAL",${column}$${first}:${column}$${last}),2)` });
  const sums = (pick: (entry: BookDay) => number) => pesos(days.reduce((sum, entry) => sum + pick(entry), 0));
  const results: Record<string, number> = {
    D: sums((e) => e.wages), E: sums((e) => e.com), F: sums((e) => e.operating), G: sums((e) => e.misc),
    H: sums((e) => e.expenses), I: sums((e) => e.sales), K: sums((e) => e.extra),
  };
  for (const column of ['D', 'E', 'F', 'G', 'H', 'I', 'K']) grand.getCell(column).value = { ...total(column), result: results[column] };
  grand.getCell('J').value = { formula: 'ROUND(I2-H2,2)', result: Math.round((results.I - results.H) * 100) / 100 };
  grand.getCell('L').value = {
    formula: `IF(AND(COUNTIF($L$${first}:$L$${last},"CHECK")=0,ROUND(SUM(D2:G2)-H2,2)=0),"OK","CHECK")`, result: 'OK',
  };
  for (let column = 1; column <= 12; column++) {
    const cell = grand.getCell(column);
    borrow(cell, `xA2`.replace('A', String.fromCharCode(64 + column)));
    if (column >= 4 && column <= 11) money(cell);
  }
  grand.getCell('L').alignment = { horizontal: 'center' };
  sheet.addConditionalFormatting({
    ref: `L2:L${last}`,
    rules: [{ type: 'cellIs', operator: 'equal', formulae: ['"CHECK"'], priority: 1, style: { font: { bold: true, color: { argb: 'FF9C0006' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } } }],
  });

  // Compared with StudioFlow's own figures for the same dates.
  const system = systemFigures(input);
  const sheetNet = days.reduce((sum, entry) => sum + entry.net, 0);
  sheet.addRow([]);
  const title = sheet.addRow(['', 'RECONCILED WITH STUDIOFLOW', 'STUDIOFLOW', 'THIS SHEET', 'DIFFERENCE']);
  title.font = { bold: true };
  title.eachCell((cell, column) => { if (column >= 2 && column <= 5) cell.border = boldBorder; });
  const compare = (label: string, systemCents: number, ref: string, sheetCents: number) => {
    const row = sheet.addRow(['', label, pesos(systemCents)]);
    row.getCell(4).value = { formula: ref, result: pesos(sheetCents) };
    row.getCell(5).value = { formula: `ROUND(D${row.number}-C${row.number},2)`, result: pesos(sheetCents - systemCents) };
    for (let column = 3; column <= 5; column++) money(row.getCell(column));
    row.getCell(6).value = { formula: `IF(E${row.number}=0,"OK","CHECK")`, result: sheetCents === systemCents ? 'OK' : 'CHECK' };
    row.getCell(6).font = { bold: true };
    return row;
  };
  const rows = [
    compare('Expenses (Expenses tab total for these dates)', system.expenses, 'H2', days.reduce((sum, entry) => sum + entry.expenses, 0)),
    compare('Sales (payments received − refunds given)', system.sales, 'I2', days.reduce((sum, entry) => sum + entry.sales, 0)),
    compare('Net sales (sales − expenses)', system.net, 'J2', sheetNet),
  ];
  sheet.addConditionalFormatting({
    ref: `F${rows[0].number}:F${rows[2].number}`,
    rules: [{ type: 'cellIs', operator: 'equal', formulae: ['"CHECK"'], priority: 2, style: { font: { bold: true, color: { argb: 'FF9C0006' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } } }],
  });

  const voided = input.expenses.filter((item) => item.voided && inRange(item.day, input.range));
  if (voided.length) {
    sheet.addRow([]);
    sheet.addRow(['', `VOIDED (${voided.length}): recorded by mistake, not counted above`]).font = { bold: true, color: { argb: 'FF9B2C2C' } };
    for (const item of [...voided].sort((a, b) => a.day.localeCompare(b.day))) {
      const row = sheet.addRow([dayDate(item.day), `${item.description} · VOIDED: ${item.voidReason || ''}`, item.amount]);
      row.getCell(1).numFmt = 'mmm-dd-yyyy';
      money(row.getCell(3));
      row.font = { italic: true, strike: true, color: { argb: 'FF7A7A7A' } };
    }
  }
  sheet.addRow([]);
  for (const note of [
    'Each day: its row (DAY TOTAL) holds the figures; the lines under it are what was spent. COLUMN says where a line was counted (set per category in Expense categories).',
    'TOTAL EXPENSES = wages + COM + operating + misc.   NET SALES = SALES − TOTAL EXPENSES.   SALES = payments received that day − refunds given that day.',
    'EXTRA PAYMENT = the part of SALES paid by clients who registered on an earlier day (it is already inside SALES).',
  ]) sheet.addRow(['', note]).font = { italic: true, color: { argb: 'FF595959' } };

  sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:2' };
  sheet.headerFooter.oddFooter = `&L${input.studio ?? 'StudioFlow'} · Expenses${input.period ? ` · ${input.period}` : ''}&RPage &P of &N`;
  return { sheet, days, system };
}

/** Builds the file and saves it. */
export async function downloadExpenseBook(input: BookWorkbookInput) {
  const bytes = await excelBytes(await buildExpenseBookWorkbook(input));
  const file = new Blob([new Uint8Array(bytes)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const { from, to } = input.range;
  downloadBlob(file, `StudioFlow-Book-${from || 'start'}_to_${to || 'now'}.xlsx`);
}
