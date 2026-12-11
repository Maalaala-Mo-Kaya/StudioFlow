// Expense book (src/features/expenses/expenseBook.ts): the owner's one-sheet expense layout. Builds the
// workbook from fixed records, recalculates every formula with HyperFormula (dev dependency, never
// shipped) and checks the figures by hand. Run: npm run test:expensebook
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runnerImport } from 'vite';
import ExcelJS from 'exceljs';
import { HyperFormula } from 'hyperformula';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const { module: book } = await runnerImport(join(repo, 'src/features/expenses/expenseBook.ts'), { configFile: false, root: repo, logLevel: 'silent' });
const { module: bookStudio } = await runnerImport(join(repo, 'src/features/expenses/studioBook.ts'), { configFile: false, root: repo, logLevel: 'silent' });
const { module: bytesModule } = await runnerImport(join(repo, 'src/utils/excelBytes.ts'), { configFile: false, root: repo, logLevel: 'silent' });

const expense = (day, categoryId, category, description, amount, extra = {}) => ({
  id: `${day}-${description}`, no: 'EX', day, categoryId, category, description, amount, voided: false, ...extra,
});
const columnOfCategory = { food: 'operating', share: 'com', allow: 'wages', other: 'misc', unset: '' };
const expenses = [
  // Dec 4 is the owner's own example: 450 + 537 operating, 16,800 COM, 775 + 300 + 300 wages.
  expense('2026-12-04', 'allow', 'Allowance', 'MIKAY 3*300', 775),
  expense('2026-12-04', 'food', 'Food & Meals', 'LUNCH 9*50', 450),
  expense('2026-12-04', 'food', 'Food & Meals', 'SNACKS & TRASHBAG', 537),
  expense('2026-12-04', 'share', 'Commission / Shares', 'SHARE 84*200', 16800),
  expense('2026-12-04', 'allow', 'Allowance', 'DIVINA', 300),
  expense('2026-12-04', 'allow', 'Allowance', 'OPIC', 300),
  expense('2026-12-04', 'food', 'Food & Meals', 'TYPO', 99999, { voided: true, voidReason: 'Twice' }),
  expense('2026-12-05', 'other', 'Other', 'PARKING', 150.5),
  expense('2026-12-05', 'unset', 'Old category', 'NO COLUMN', 20),
  expense('2026-12-06', 'food', 'Food & Meals', 'OUTSIDE THE DATES', 5000),
];
const payment = (id, registration, amount, created, status = 'completed') => ({ id, registration, amount, created, status });
const payments = [
  payment('p1', 'a', 59500, '2026-12-04 01:00:00.000Z'),       // Dec 4 09:00 Manila
  payment('p2', 'b', 38245, '2026-12-03 17:00:00.000Z'),       // Dec 4 01:00 Manila (UTC day is Dec 3)
  payment('p3', 'c', 500, '2026-12-04 15:59:00.000Z'),       // Dec 4 23:59 Manila
  payment('p4', 'a', 7000, '2026-12-04 16:00:00.000Z'),        // Dec 5 00:00 Manila, a balance on an earlier order
  payment('p5', 'c', 500, '2026-12-04 03:00:00.000Z', 'voided'), // voided: not counted
  payment('p6', 'd', 9999, '2026-12-01 01:00:00.000Z'),        // before the dates
];
const refunds = [{ id: 'r1', registration: 'b', amount: 1000, created: '2026-12-05 02:00:00.000Z' }];
const row = (o) => ({ level: 'shs', levelName: 'Senior High School', schoolId: 's', schoolName: 'S', schoolCode: 'S', cancelled: false, date: '2026-12-04 00:00:00.000Z', created: '2026-12-01 00:00:00.000Z', jobOrder: '00001', course: 'STEM', name: 'DOE, JANE', packageId: 'pA', packageCode: 'A', packageAmount: 259500, addOns: {}, due: 259500, payments: { full: 259500, additional: 0, down: 0, refunded: 0 }, ...o });
const students = {
  packages: [{ id: 'pA', code: 'A', name: 'Premium', amount: 2595 }, { id: 'pB', code: 'B', name: 'Standard', amount: 1995 }, { id: 'pC', code: 'C', name: 'SHS', amount: 1395 }],
  addOns: [{ id: 'a1', code: 'MU', name: 'Make up', amount: 150, category: 'mua', share: 30 }, { id: 'a2', code: 'EP', name: 'Extra pose', amount: 350, category: 'studio' }],
  rows: [
    row({ id: 'r1', addOns: { a1: 15000, a2: 35000 }, due: 309500, payments: { full: 0, additional: 100000, down: 100000, refunded: 0, additionalOn: '2026-12-06' } }),
    row({ id: 'r2', jobOrder: '00002', name: 'ROE, RICK', packageId: 'pB', packageCode: 'B', packageAmount: 199500, due: 189500, discount: 10000, level: 'college', levelName: 'College', payments: { full: 189500, additional: 0, down: 0, refunded: 5000 } }),
    row({ id: 'r3', jobOrder: '00003', name: 'POE, PAT', date: '2026-12-05 00:00:00.000Z', packageAmount: 250000, due: 250000, payments: { full: 0, additional: 0, down: 50000, refunded: 0 } }),
    row({ id: 'r4', jobOrder: '00004', cancelled: true }),
  ],
  mua: { lines: [{ jobId: 'r1', artistName: 'Reggie Cruz', service: 'Make up', sources: ['add_on:a1'] }], shared: [] },
};

const take = (no, day, takenBy, reason, amount, extra = {}) => ({ id: no, no, day, takenBy, reason, amount, paidFrom: 'drawer', voided: false, poolDay: '', ...extra });
const cashTakes = [
  take('CT-1', '2026-12-04', 'ANGELO', 'Taken to the bank', 70000),
  take('CT-2', '2026-12-05', 'MIKAY', 'Makeup staff share · 2026-12-04 (split among 3)', 90, { poolDay: '2026-12-04' }),
  take('CT-3', '2026-12-05', 'OPIC', 'Wrong', 5, { voided: true, voidReason: 'Mistake' }),
  take('CT-4', '2026-12-09', 'LATER', 'Outside the dates', 1),
];
const input = { expenses, columnOfCategory, payments, refunds, students, cashTakes, range: { from: '2026-12-04', to: '2026-12-05' } };

test('per day: wages, COM, operating, misc; total expenses; Studio sales; net sales; cash received', () => {
  const [dec4, dec5, ...more] = book.buildBookDays(input);
  assert.equal(more.length, 0, 'Dec 6 is outside the dates, Dec 1 is before them.');
  assert.deepEqual([dec4.day, dec4.wages, dec4.com, dec4.operating, dec4.misc], ['2026-12-04', 137500, 1680000, 98700, 0]);
  assert.equal(dec4.expenses, 1916200, '1,375 + 16,800 + 987 = 19,162 (the owner\'s sheet)');
  assert.equal(dec4.sales, 185000 + 184500, 'Jane: 2,000 paid less 150 makeup; Rick: 1,895 less 50 refunded; the cancelled order left out');
  assert.equal(dec4.net, 369500 - 1916200);
  assert.equal(dec4.cash, 9824500, '59,500 + 38,245 + 500, the voided payment left out, Manila day (not UTC)');
  assert.deepEqual([dec5.operating, dec5.misc, dec5.expenses], [0, 15050 + 2000, 17050], 'a category with no column goes to MISC');
  assert.equal(dec5.sales, 50000, 'the downpayment of the client whose pictorial day is Dec 5');
  assert.equal(dec5.cash, 700000 - 100000, 'payment of the Manila day less the refund given that day');
});

test('a pictorial day with no expense and no money that day still has its sales row', () => {
  const days = book.buildBookDays({ ...input, expenses: [], payments: [], refunds: [] });
  assert.deepEqual(days.map((day) => [day.day, day.sales, day.cash]), [['2026-12-04', 369500, 0], ['2026-12-05', 50000, 0]]);
});

test('lines are grouped by column and category; a voided expense is not a line', () => {
  const [dec4] = book.buildBookDays(input);
  assert.deepEqual(dec4.lines.map((line) => line.description), ['LUNCH 9*50', 'SNACKS & TRASHBAG', 'SHARE 84*200', 'MIKAY 3*300', 'DIVINA', 'OPIC']);
});

test('the system figures are worked out without the day split and agree with the sheet', () => {
  const days = book.buildBookDays(input);
  const system = book.systemFigures(input);
  assert.equal(system.expenses, days.reduce((sum, day) => sum + day.expenses, 0));
  assert.equal(system.sales, days.reduce((sum, day) => sum + day.sales, 0));
  assert.equal(system.net, days.reduce((sum, day) => sum + day.net, 0));
  assert.equal(system.cash, days.reduce((sum, day) => sum + day.cash, 0));
  assert.equal(system.clientsPaid - system.makeup, system.sales, 'what the clients paid, less makeup, is SALES');
  assert.deepEqual([system.makeup, system.cancelledHeld], [15000, 259500]);
});

test('the workbook: layout, formulas recalculate to the saved results, every check says OK', async () => {
  const workbook = new ExcelJS.Workbook();
  book.writeExpenseBook(workbook, { ...input, studio: 'Test', period: 'Dec 4-5' });
  const bytes = await bytesModule.excelBytes(workbook);
  const read = new ExcelJS.Workbook();
  await read.xlsx.load(bytes);
  assert.deepEqual(read.worksheets.map((sheet) => sheet.name), ['EXPENSES']);
  const sheet = read.worksheets[0];
  assert.deepEqual(sheet.getRow(1).values.slice(1, 13), ['DATE', 'DESCRIPTION', 'AMOUNT', 'TOTAL WAGES', 'COM', 'OPERATING EXPENSES', 'MISC EXPENSES', 'TOTAL EXPENSES', 'SALES', 'NET SALES', 'CASH RECEIVED', 'STATUS']);
  assert.equal(sheet.getCell('A2').value, 'GRAND TOTAL');
  assert.equal(sheet.views[0].ySplit, 2);

  const grid = [];
  const formulas = [];
  sheet.eachRow({ includeEmpty: true }, (row, r) => {
    const cells = [];
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      const v = cell.value;
      let out = null;
      if (v instanceof Date) out = (v.getTime() - Date.UTC(1899, 11, 30)) / 86400000;
      else if (v && typeof v === 'object' && 'formula' in v) {
        out = '=' + cell.formula;
        formulas.push({ r: r - 1, c: c - 1, address: cell.address, saved: v.result, formula: cell.formula });
      } else if (typeof v === 'string' && v.startsWith('=')) out = "'" + v;
      else out = v ?? null;
      cells[c - 1] = out;
    });
    grid[r - 1] = cells;
  });
  const hf = HyperFormula.buildFromSheets({ EXPENSES: Array.from(grid, (row) => Array.from(row ?? [], (cell) => cell ?? null)) }, { licenseKey: 'gpl-v3' });
  const id = hf.getSheetId('EXPENSES');
  const at = (address) => {
    const cell = sheet.getCell(address);
    return hf.getCellValue({ sheet: id, row: cell.row - 1, col: cell.col - 1 });
  };
  for (const f of formulas) {
    const got = hf.getCellValue({ sheet: id, row: f.r, col: f.c });
    const saved = f.saved ?? 0;
    const same = typeof got === 'number' && typeof saved === 'number' ? Math.abs(got - saved) < 0.005 : got === saved;
    assert.ok(same, `${f.address} (=${f.formula}) saved ${JSON.stringify(saved)}, recalculates to ${JSON.stringify(got)}`);
  }
  // GRAND TOTAL = the days added up; net sales worked out again; status OK.
  assert.deepEqual(['D2', 'E2', 'F2', 'G2', 'H2', 'I2', 'J2', 'K2', 'L2'].map(at),
    [1375, 16800, 987, 170.5, 19162 + 170.5, 4195, 4195 - 19162 - 170.5, 98245 + 6000, 'OK']);
  assert.equal(at('H3'), 19162, 'Dec 4 TOTAL EXPENSES');
  assert.equal(at('J3'), 3695 - 19162, 'Dec 4 NET SALES: Studio money less expenses; cash taken is not an expense');
  // The reconciliation lines: every difference is 0 and says OK.
  const found = [];
  sheet.eachRow((row) => { if (typeof row.getCell(2).value === 'string' && /^(Expenses|Sales|Net sales|Cash received) \(/.test(row.getCell(2).value)) found.push(row.number); });
  assert.equal(found.length, 4);
  for (const row of found) assert.deepEqual([at(`E${row}`), at(`F${row}`)], [0, 'OK']);
  // The voided expense is listed apart and not counted.
  const text = [];
  sheet.eachRow({ includeEmpty: true }, (row) => text.push(String(row.getCell(2).value ?? '')));
  assert.ok(text.some((line) => line.startsWith('TYPO · VOIDED: Twice')));
  assert.ok(!text.some((line) => line.startsWith('OUTSIDE THE DATES')));
  // Under the expenses: how SALES is reached, then cash taken and the staff share, each with its total.
  const rowOf = (start) => text.findIndex((line) => line.startsWith(start)) + 1;
  assert.deepEqual([at(`C${rowOf('Less makeup')}`), at(`C${rowOf('Kept on cancelled')}`)], [150, 2595]);
  assert.equal(at(`C${text.indexOf('SALES') + 1}`), 4195);
  const totals = text.flatMap((line, index) => (line === 'Total' ? [at(`C${index + 1}`)] : []));
  assert.deepEqual(totals, [70000, 90], 'cash taken, then the staff share; the voided one is in neither');
  assert.ok(rowOf('ANGELO') > rowOf('RECONCILED') && rowOf('MIKAY Makeup') > rowOf('MAKEUP STAFF SHARE'));
  assert.ok(text.some((line) => line === 'OPIC Wrong · VOIDED: Mistake'));
  assert.ok(!text.some((line) => line.startsWith('LATER')));
});

test('a changed day figure is caught by STATUS', async () => {
  const workbook = new ExcelJS.Workbook();
  book.writeExpenseBook(workbook, input);
  const sheet = workbook.worksheets[0];
  // Someone types over a day's operating total: the lines no longer add up to TOTAL EXPENSES.
  sheet.getCell('F3').value = 1;
  const bytes = await bytesModule.excelBytes(workbook);
  const read = new ExcelJS.Workbook();
  await read.xlsx.load(bytes);
  const grid = [];
  read.worksheets[0].eachRow({ includeEmpty: true }, (row, r) => {
    const cells = [];
    row.eachCell({ includeEmpty: true }, (cell, c) => {
      const v = cell.value;
      cells[c - 1] = v instanceof Date ? (v.getTime() - Date.UTC(1899, 11, 30)) / 86400000
        : v && typeof v === 'object' && 'formula' in v ? '=' + cell.formula : v ?? null;
    });
    grid[r - 1] = cells;
  });
  const hf = HyperFormula.buildFromSheets({ EXPENSES: Array.from(grid, (row) => Array.from(row ?? [], (cell) => cell ?? null)) }, { licenseKey: 'gpl-v3' });
  assert.equal(hf.getCellValue({ sheet: 0, row: 2, col: 11 }), 'CHECK');
  assert.equal(hf.getCellValue({ sheet: 0, row: 1, col: 11 }), 'CHECK', 'and the GRAND TOTAL says so too');
});

// ---- the date sheets, the OVERALL sheets and the dropdown lists (src/features/expenses/studioBook.ts) ----
test('date and OVERALL sheets: every formula recalculates, BALANCE ties to the job order, dropdowns and names exist', async () => {
  const workbook = new ExcelJS.Workbook();
  book.writeWholeBook(workbook, input);
  const read = new ExcelJS.Workbook();
  const bookBytes = await bytesModule.excelBytes(workbook);
  // To check the file in real Excel (open without a repair prompt, recalculate): STUDIOFLOW_SAVE_BOOK=<path>.
  if (process.env.STUDIOFLOW_SAVE_BOOK) (await import('node:fs/promises')).writeFile(process.env.STUDIOFLOW_SAVE_BOOK, Buffer.from(bookBytes));
  await read.xlsx.load(bookBytes);
  assert.deepEqual(read.worksheets.map((s) => s.name), ['EXPENSES', 'S SHS-OVERALL', 'S COLLEGE-OVERALL', 'DEC 4', 'DEC 5', 'LISTS']);
  assert.equal(read.getWorksheet('LISTS').state, 'hidden');
  const sheets = {};
  const formulas = [];
  for (const sheet of read.worksheets) {
    const grid = [];
    sheet.eachRow({ includeEmpty: true }, (r, n) => {
      const cells = [];
      r.eachCell({ includeEmpty: true }, (cell, c) => {
        const v = cell.value;
        if (v instanceof Date) cells[c - 1] = (v.getTime() - Date.UTC(1899, 11, 30)) / 86400000;
        else if (v && typeof v === 'object' && 'formula' in v) { cells[c - 1] = '=' + cell.formula; formulas.push({ sheet: sheet.name, r: n - 1, c: c - 1, saved: v.result, address: cell.address, formula: cell.formula }); }
        else cells[c - 1] = v ?? null;
      });
      grid[n - 1] = cells;
    });
    sheets[sheet.name] = Array.from(grid, (r) => Array.from(r ?? [], (cell) => cell ?? null));
  }
  const names = { PACKAGECODE: 'LISTS!$A$3:$A$5', A: 'LISTS!$B$3', B: 'LISTS!$B$4', C_: 'LISTS!$B$5', ARTISTCODE: 'LISTS!$D$3:$D$3' };
  const hf = HyperFormula.buildFromSheets(sheets, { licenseKey: 'gpl-v3' });
  for (const [name, ref] of Object.entries(names)) hf.addNamedExpression(name, '=' + ref);
  for (const f of formulas) {
    const got = hf.getCellValue({ sheet: hf.getSheetId(f.sheet), row: f.r, col: f.c });
    const saved = f.saved ?? 0;
    assert.ok(typeof got === 'number' && typeof saved === 'number' ? Math.abs(got - saved) < 0.005 : got === saved, `${f.sheet}!${f.address} (=${f.formula}) saved ${JSON.stringify(saved)}, recalculates to ${JSON.stringify(got)}`);
  }
  // EXPENSES says what these clients paid = TOTAL PAYMENT on the date sheets (full + down + 2nd onward − refunded): add the cells up.
  let onSheets = 0;
  for (const name of ['DEC 4', 'DEC 5']) {
    const headers = read.getWorksheet(name).getRow(1).values;
    for (const header of ['TOTAL PAYMENT\n(LESS REFUNDS)', '2ND PAYMENT ONWARD', 'REFUNDED', 'DOWN PAYMENT\n(1ST PAYMENT)', ' ADDITIONAL PAYMENT']) assert.ok(headers.includes(header), name + ' has the column ' + header);
    sheets[name].forEach((cells, index) => {
      if (index < 3 || !/^\d{5}$/.test(String(cells[1] ?? ''))) return;
      const value = (header) => Number(hf.getCellValue({ sheet: hf.getSheetId(name), row: index, col: headers.indexOf(header) - 1 })) || 0;
      onSheets += value('TOTAL PAYMENT\n(LESS REFUNDS)');
      // ... which is the same money as the columns it is made of.
      assert.ok(Math.abs(value('TOTAL PAYMENT\n(LESS REFUNDS)') - (value('FULLPAYMENT\n(MUST BE SELECTED WHEN STUDENT PAID IN FULL)') + value(' ADDITIONAL PAYMENT') + value('DOWN PAYMENT\n(1ST PAYMENT)') + value('2ND PAYMENT ONWARD') - value('REFUNDED'))) < 0.005);
    });
  }
  const paidRow = sheets.EXPENSES.find((cells) => String(cells[1] ?? '').startsWith('Paid by these clients'));
  assert.deepEqual([onSheets, paidRow[2]], [4345, 4345]);
  // BALANCE = the job order's balance: total due − paid + refunded. Find the BALANCE column by its heading.
  const day = read.getWorksheet('DEC 4');
  const balanceCol = day.getRow(1).values.indexOf('BALANCE');
  const balances = [4, 5].map((n) => hf.getCellValue({ sheet: hf.getSheetId('DEC 4'), row: n - 1, col: balanceCol - 1 }));
  assert.deepEqual(balances, [3095 - 2000, 1895 - 1895 + 50], 'Jane: 3,095 − 1,000 down − 1,000 later; Rick: 1,895 due, paid in full, ₱50 refunded back');
  assert.equal(day.getCell('E4').value, 'A');
  assert.equal(read.getWorksheet('DEC 5').getCell('B4').value, '00003');
  assert.ok(!JSON.stringify(sheets).includes('00004'), 'a cancelled order is on no sheet');
  // Dropdowns: package code and full payment on each sheet, from the LISTS names.
  const dv = day.dataValidations.model;
  assert.ok(Object.values(dv).some((v) => v.formulae[0] === 'PACKAGECODE'));
  assert.ok(Object.values(dv).some((v) => /INDIRECT\(SUBSTITUTE\(E4/.test(v.formulae[0])));
  assert.ok(Object.values(dv).some((v) => v.formulae[0] === '"150, NMU"'));
  const defined = read.definedNames.model.map((d) => d.name).sort();
  assert.deepEqual(defined, ['A', 'ARTISTCODE', 'B', 'C_', 'PACKAGECODE']);
  // Artist: Reggie Cruz gets ₱120 (₱150 less the ₱30 studio share).
  assert.ok(formulas.some((f) => f.sheet === 'DEC 4' && f.saved === 120));
});

test('workbook names are safe: C and R and cell-like codes get an underscore', () => {
  const used = new Set();
  assert.deepEqual(['A', 'C', 'R', 'BP', 'A1', 'C', 'p 1'].map((code) => bookStudio.safeName(code, used)), ['A', 'C_', 'R_', 'BP', 'A1_', 'C__2', 'P1_']);
});
