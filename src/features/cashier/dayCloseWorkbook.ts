import type { Workbook } from 'exceljs';
import { DAY_CLOSE_METHODS, METHOD_LABELS, changedAfterCount, totalOf, type DayCloseReport, type DayCloseRow } from './dayClose.ts';

// The cashier day close as Excel (Admin → Analytics → Cashier Day Close, and the owner's site):
// one row per cashier per day (system figures, the latest count, difference, note), then every count.

const STATUS: Record<DayCloseRow['status'], string> = {
  open: 'NOT COUNTED', matched: 'MATCHED', difference: 'DIFFERENCE', changed: 'CHANGED AFTER COUNT',
};
const money = '"₱"#,##0.00;[Red]-"₱"#,##0.00';

/** Builds the workbook (exceljs is loaded here, so screens import this file only when exporting). */
export async function buildDayCloseWorkbook(report: DayCloseReport) {
  const { default: { Workbook } } = await import('exceljs');
  const workbook = new Workbook();
  addDayCloseSheets(workbook, report);
  return workbook;
}

export function addDayCloseSheets(workbook: Workbook, report: DayCloseReport) {
  const sheet = workbook.addWorksheet('DAY CLOSE', { views: [{ state: 'frozen', xSplit: 2, ySplit: 2 }], properties: { tabColor: { argb: 'FFC9A227' } } });
  sheet.addRow([`Cashier day close · ${report.from} to ${report.to}`]).font = { bold: true, size: 13 };
  const headers = ['DAY', 'CASHIER', 'STATUS',
    ...DAY_CLOSE_METHODS.map((method) => `SYSTEM ${METHOD_LABELS[method].toUpperCase()}`), 'CHANGE FUND', 'SYSTEM TOTAL (with fund)',
    ...DAY_CLOSE_METHODS.map((method) => `COUNTED ${METHOD_LABELS[method].toUpperCase()}`), 'COUNTED TOTAL', 'DIFFERENCE',
    'PAYMENTS', 'VOIDED', 'REFUNDS', 'COUNTS', 'AFTER COUNT', 'COUNT NO.', 'COUNTED AT', 'NOTE',
    'EXPENSES FROM DRAWER (already off SYSTEM CASH)', 'CASH TAKEN FROM DRAWER (already off SYSTEM CASH)'];
  sheet.columns = headers.map((name, index) => ({ width: index === 1 ? 22 : name === 'NOTE' ? 50 : Math.max(12, Math.min(18, name.length + 2)) }));
  const head = sheet.addRow(headers);
  head.height = 32;
  head.eachCell((cell) => {
    cell.font = { bold: true };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC9A227' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  const first = 3;
  for (const row of report.rows) {
    const close = row.close;
    const values = [
      row.day, row.cashierName || row.cashierId || 'Not recorded', STATUS[row.status],
      ...DAY_CLOSE_METHODS.map((method) => row.expected[method]), close?.float ?? 0,
    ];
    const r = sheet.rowCount + 1;
    const col = (index: number) => sheet.getColumn(index + 1).letter;
    // SYSTEM TOTAL = the four methods + the change fund; DIFFERENCE = counted − system.
    const systemTotal = { formula: `SUM(${col(3)}${r}:${col(7)}${r})`, result: totalOf(row.expected) + (close?.float ?? 0) };
    const counted = DAY_CLOSE_METHODS.map((method) => (close ? close.counted[method] : null));
    const countedTotal = close ? { formula: `SUM(${col(9)}${r}:${col(12)}${r})`, result: totalOf(close.counted) } : null;
    const difference = close ? { formula: `${col(13)}${r}-${col(8)}${r}`, result: totalOf(close.counted) - totalOf(row.expected) - close.float } : null;
    const added = sheet.addRow([
      ...values, systemTotal, ...counted, countedTotal, difference,
      row.payments, row.voids, row.refunds, row.closes,
      changedAfterCount(row.afterClose) ? row.afterClose?.amount ?? null : null,
      close?.closeNo ?? '', close?.closedAt ? close.closedAt.slice(0, 19) + ' UTC' : '', close?.note ?? '',
      row.spent ?? 0, row.taken ?? 0,
    ]);
    for (let c = 4; c <= 15; c++) added.getCell(c).numFmt = money;
    added.getCell(20).numFmt = money;
    added.getCell(headers.length - 1).numFmt = money;
    added.getCell(headers.length).numFmt = money;
    if (row.status === 'difference' || row.status === 'open') {
      added.getCell(3).font = { bold: true, color: { argb: row.status === 'difference' ? 'FFB91C1C' : 'FF92400E' } };
    }
  }
  if (report.rows.length) {
    const last = sheet.rowCount;
    const total = sheet.addRow(['TOTAL', '', '']);
    for (let c = 4; c <= 15; c++) {
      const letter = sheet.getColumn(c).letter;
      total.getCell(c).value = { formula: `SUM(${letter}${first}:${letter}${last})` };
      total.getCell(c).numFmt = money;
    }
    total.font = { bold: true };
  }

  const counts = workbook.addWorksheet('ALL COUNTS', { views: [{ state: 'frozen', ySplit: 1 }] });
  const countHeaders = ['COUNT NO.', 'DAY', 'CASHIER', 'RECOUNT', 'COUNTED AT', 'CHANGE FUND',
    ...DAY_CLOSE_METHODS.map((method) => `COUNTED ${METHOD_LABELS[method].toUpperCase()}`),
    ...DAY_CLOSE_METHODS.map((method) => `SYSTEM ${METHOD_LABELS[method].toUpperCase()}`), 'DIFFERENCE', 'NOTE'];
  counts.columns = countHeaders.map((name, index) => ({ width: index === countHeaders.length - 1 ? 50 : Math.max(12, Math.min(20, name.length + 2)) }));
  const countHead = counts.addRow(countHeaders);
  countHead.font = { bold: true };
  for (const row of report.rows) {
    for (const close of row.history) {
      const added = counts.addRow([
        close.closeNo, close.day, close.cashierName, close.recount, close.closedAt.slice(0, 19) + ' UTC', close.float,
        ...DAY_CLOSE_METHODS.map((method) => close.counted[method]), ...DAY_CLOSE_METHODS.map((method) => close.expected[method]),
        totalOf(close.difference), close.note,
      ]);
      for (let c = 6; c <= 15; c++) added.getCell(c).numFmt = money;
    }
  }
}
