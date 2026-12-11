import type { Workbook } from 'exceljs';
import type { PaymentRecord, RefundRecord } from '../../types';
import { countedPayment } from '../../utils/revenue';
import { downloadBlob } from '../../utils/downloadBlob';
import { excelBytes } from '../../utils/excelBytes';
import type { StudentExcelData } from '../admin/studentExcel';
import { orderDay } from '../admin/exportRange';
import { ownerFigures } from '../admin/ownerFigures';
import type { CashTake } from './cashTakes';
import { borrow } from './bookStyle';
import { writeLists, writeStudioSheets } from './studioBook';
import { studioDayOf } from '../../utils/studioDay';
import type { Expense } from './expenses';

// The owner's expense book (Admin → Expenses → Expense book): ONE sheet in the owner's own layout,
//   DATE | DESCRIPTION | AMOUNT | TOTAL WAGES | COM | OPERATING EXPENSES | MISC EXPENSES | TOTAL EXPENSES
//   | SALES | NET SALES | CASH RECEIVED | STATUS
// with a GRAND TOTAL row under the headings and each studio day stacked below it: the day's own row
// (its figures in the right-hand columns) and then its expense lines (description, amount).
//
// The math, per day (checked against the owner's own sheet):
//   TOTAL WAGES / COM / OPERATING / MISC = the day's expense lines of that column (a category's
//   `sheet_column`, set in Expense categories);  TOTAL EXPENSES = those four added;
//   SALES = the Studio money of the clients whose pictorial day it is (the date sheets' clients), paid on
//   any day, less refunds. Makeup money is left out (ownerFigures: each payment covers it first), and so
//   are cancelled orders;
//   NET SALES = SALES − TOTAL EXPENSES;
//   CASH RECEIVED = all money taken in that day (makeup too) less refunds given that day. Not in NET.
// STATUS says OK when the day's lines add up to TOTAL EXPENSES. The bottom of the sheet compares the
// sheet's totals with StudioFlow's own, then lists cash taken and the makeup staff share (neither is an
// expense).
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
  cash: number;
  net: number;
}

export interface BookInput {
  expenses: readonly Expense[];
  /** Expense category id → its `sheet_column`. */
  columnOfCategory: Readonly<Record<string, string>>;
  payments: readonly PaymentRecord[];
  refunds: readonly RefundRecord[];
  /** The clients, as the date sheets get them: SALES comes from these. */
  students: StudentExcelData;
  /** Cash taken from the cashier, the makeup staff share included. Listed, never counted. */
  cashTakes: readonly CashTake[];
  /** Inclusive studio days ('' = open). */
  range: { from?: string; to?: string };
}

const cents = (pesos: number | undefined) => Math.round((pesos || 0) * 100);
const inRange = (day: string, range: BookInput['range']) => !!day && (!range.from || day >= range.from) && (!range.to || day <= range.to);

/** Each job order of these pictorial days with its money split Studio / MUA, cancelled ones marked. */
function clientMoney({ students, range }: Pick<BookInput, 'students' | 'range'>) {
  const packages = new Map(students.packages.map((item) => [item.id, item]));
  const addOns = new Map(students.addOns.map((item) => [item.id, item]));
  return students.rows.flatMap((row) => {
    const day = orderDay(row);
    if (!inRange(day, range)) return [];
    const { full, down, additional, refunded = 0 } = row.payments;
    const figures = ownerFigures(row, (id) => packages.get(id), (id) => addOns.get(id));
    return [{ day, cancelled: !!row.cancelled, paid: full + down + additional - refunded, studio: figures.received, mua: figures.muaCollected }];
  });
}

/** Every studio day with an expense, sales or money received, oldest first. */
export function buildBookDays(input: BookInput): BookDay[] {
  const { expenses, columnOfCategory, payments, refunds, range } = input;
  const days = new Map<string, BookDay>();
  const dayOf = (day: string) => {
    let found = days.get(day);
    if (!found) {
      found = { day, lines: [], wages: 0, com: 0, operating: 0, misc: 0, expenses: 0, sales: 0, cash: 0, net: 0 };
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
  for (const client of clientMoney(input)) {
    if (!client.cancelled && client.studio !== 0) dayOf(client.day).sales += client.studio;
  }
  for (const payment of payments) {
    const day = studioDayOf(payment.created);
    if (countedPayment(payment) && inRange(day, range)) dayOf(day).cash += cents(payment.amount);
  }
  for (const refund of refunds) {
    const day = studioDayOf(refund.created);
    if (inRange(day, range)) dayOf(day).cash -= cents(refund.amount);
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
export function systemFigures(input: BookInput) {
  const { expenses, payments, refunds, range } = input;
  const clients = clientMoney(input);
  const total = (list: typeof clients, pick: (client: (typeof clients)[number]) => number) => list.reduce((sum, client) => sum + pick(client), 0);
  const open = clients.filter((client) => !client.cancelled);
  const sales = total(open, (client) => client.studio);
  const spent = expenses.reduce((sum, item) => (!item.voided && inRange(item.day, range) ? sum + cents(item.amount) : sum), 0);
  const received = payments.reduce((sum, item) => (countedPayment(item) && inRange(studioDayOf(item.created), range) ? sum + cents(item.amount) : sum), 0);
  const given = refunds.reduce((sum, item) => (inRange(studioDayOf(item.created), range) ? sum + cents(item.amount) : sum), 0);
  return {
    expenses: spent, sales, net: sales - spent, cash: received - given,
    /** All these clients paid (less refunds), the makeup part of it, and money kept on cancelled orders. */
    clientsPaid: total(open, (client) => client.paid), makeup: total(open, (client) => client.mua),
    cancelledHeld: total(clients.filter((client) => client.cancelled), (client) => client.paid),
  };
}

// The owner's EXPENSES sheet: accounting numbers without a peso sign, and its heading colours.
const PESO = '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-';
const COLOR = { wages: 'FF7030A0', com: 'FF7030A0', operating: 'FF7030A0', misc: 'FF7030A0', total: 'FF339933', sales: 'FFFF0000', net: 'FF0000FF', cash: 'FF0000FF' };
const dayDate = (day: string) => {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date));
};
const pesos = (value: number) => value / 100;

/** Builds the workbook (exceljs is loaded here, so screens import this file lazily on click). */
export type BookWorkbookInput = BookInput & { studio?: string; period?: string };

/**
 * The owner's workbook: EXPENSES first, then the date sheets and OVERALL sheets (studioBook.ts), then the hidden LISTS sheet behind the dropdowns.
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
  const { context } = writeStudioSheets(workbook, input.students, input.range, new Set(['expenses', 'lists']));
  writeLists(workbook, context);
  return { ...written, context };
}

export function writeExpenseBook(workbook: Workbook, input: BookWorkbookInput) {
  const days = buildBookDays(input);
  const sheet = workbook.addWorksheet('EXPENSES', {
    views: [{ state: 'frozen', ySplit: 2, zoomScale: 75, zoomScaleNormal: 75 }],
  });
  const widths = [15.71, 31.71, 14.29, 15.43, 15.43, 17, 15.43, 15.43, 15.86, 19.29, 19.29, 11.14, 12];
  sheet.columns = widths.map((width) => ({ width }));
  const headers = ['DATE', 'DESCRIPTION', 'AMOUNT', 'TOTAL WAGES', 'COM', 'OPERATING EXPENSES', 'MISC EXPENSES', 'TOTAL EXPENSES', 'SALES', 'NET SALES', 'CASH RECEIVED', 'STATUS', 'COLUMN'];
  const colors = ['FF000000', 'FF000000', 'FF000000', COLOR.wages, COLOR.com, COLOR.operating, COLOR.misc, COLOR.total, COLOR.sales, COLOR.net, COLOR.cash, 'FF00B050', 'FF7A7A7A'];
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
    head.getCell(11).value = pesos(entry.cash);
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
    H: sums((e) => e.expenses), I: sums((e) => e.sales), K: sums((e) => e.cash),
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
    row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    row.getCell(6).value = { formula: `IF(E${row.number}=0,"OK","CHECK")`, result: sheetCents === systemCents ? 'OK' : 'CHECK' };
    row.getCell(6).font = { bold: true };
    return row;
  };
  const rows = [
    compare('Expenses (Expenses tab total for these dates)', system.expenses, 'H2', days.reduce((sum, entry) => sum + entry.expenses, 0)),
    compare('Sales (Studio money of these pictorial days)', system.sales, 'I2', days.reduce((sum, entry) => sum + entry.sales, 0)),
    compare('Net sales (sales − expenses)', system.net, 'J2', sheetNet),
    compare('Cash received (payments − refunds, by day)', system.cash, 'K2', days.reduce((sum, entry) => sum + entry.cash, 0)),
  ];
  sheet.addConditionalFormatting({
    ref: `F${rows[0].number}:F${rows[3].number}`,
    rules: [{ type: 'cellIs', operator: 'equal', formulae: ['"CHECK"'], priority: 2, style: { font: { bold: true, color: { argb: 'FF9C0006' } }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } } }],
  });

  // Why SALES is not the date sheets' payments added up: those still hold the makeup money.
  sheet.addRow([]);
  sheet.addRow(['', 'HOW SALES IS WORKED OUT']).font = { bold: true };
  const figure = (label: string, value: number | { formula: string; result: number }) => {
    const row = sheet.addRow(['', label, value]);
    row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    money(row.getCell(3));
    return row;
  };
  const paidRow = figure('Paid by these clients (date sheets: TOTAL PAYMENT + 2ND PAYMENT ONWARD − REFUNDED)', pesos(system.clientsPaid));
  const makeupRow = figure('Less makeup money (for the MUA team)', pesos(system.makeup));
  figure('SALES', { formula: `ROUND(C${paidRow.number}-C${makeupRow.number},2)`, result: pesos(system.sales) }).font = { bold: true };
  if (system.cancelledHeld) figure('Kept on cancelled orders: not in SALES', pesos(system.cancelledHeld));

  // Money out of the drawer that is not an expense: listed, never in any total above.
  const takes = input.cashTakes.filter((take) => inRange(take.day, input.range)).sort((a, b) => a.day.localeCompare(b.day) || a.no.localeCompare(b.no));
  const takeRow = (take: CashTake) => {
    const text = [take.takenBy, take.reason, take.paidFrom === 'outside' ? '(not from a drawer)' : '', take.voided ? `· VOIDED: ${take.voidReason}` : ''];
    const row = sheet.addRow([dayDate(take.day), text.filter(Boolean).join(' '), take.amount]);
    row.getCell(1).numFmt = 'mmm-dd-yyyy';
    row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
    money(row.getCell(3));
    return row;
  };
  const takeBlock = (title: string, list: CashTake[]) => {
    if (!list.length) return;
    sheet.addRow([]);
    sheet.addRow(['', title]).font = { bold: true };
    const numbers = list.map((take) => takeRow(take).number);
    figure('Total', { formula: `ROUND(SUM(C${numbers[0]}:C${numbers[numbers.length - 1]}),2)`, result: pesos(list.reduce((sum, take) => sum + cents(take.amount), 0)) }).font = { bold: true };
  };
  takeBlock('CASH TAKEN: not an expense, not counted above', takes.filter((take) => !take.voided && !take.poolDay));
  takeBlock('MAKEUP STAFF SHARE: from makeup money, not counted above', takes.filter((take) => !take.voided && take.poolDay));
  const voidedTakes = takes.filter((take) => take.voided);
  if (voidedTakes.length) {
    sheet.addRow([]);
    sheet.addRow(['', `VOIDED CASH TAKEN (${voidedTakes.length})`]).font = { bold: true, color: { argb: 'FF9B2C2C' } };
    for (const take of voidedTakes) takeRow(take).font = { italic: true, strike: true, color: { argb: 'FF7A7A7A' } };
  }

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
    'TOTAL EXPENSES = wages + COM + operating + misc.   NET SALES = SALES − TOTAL EXPENSES.',
    'SALES = Studio money of the clients whose pictorial day it is, whenever they paid, less refunds. Makeup money and cancelled orders are left out. A 2nd payment onward raises that day.',
    'CASH RECEIVED = all money taken in that day (makeup too) less refunds given that day, to match the drawer and e-wallets. It is not part of NET SALES.',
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
