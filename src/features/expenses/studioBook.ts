import type { Workbook, Worksheet } from 'exceljs';
import type { StudentExcelData, StudentExcelRow } from '../admin/studentExcel';
import { orderDay, type DateRange } from '../admin/exportRange';
import type { MuaPayoutLine } from '../admin/muaPayouts';
import { borrow } from './bookStyle';

// The owner's studio workbook (ORIGINAL-FILE.xlsx), made from StudioFlow's own records:
//   • one sheet per pictorial date (the owner's "DATE" sheets): a row per client with the package, the
//     payments, the BALANCE, and on the right the makeup artists' pay;
//   • one OVERALL sheet per school level (FOR SHS-OVERALL, COLLEGE-OVERALL…): the same rows for every date;
//   • EXPENSES (expenseBook.ts), and a hidden LISTS sheet that feeds the dropdowns.
// Looks (fonts, fills, borders, widths, heights) come from the owner's file (studioBookStyles.ts). The math is
// the owner's, with its slips corrected (see CLAUDE.md → Expense book) and made to tie to StudioFlow:
//   package column = the package's price when the PACKAGE CODE matches; ADDITIONAL = Studio add-ons;
//   MUA SERVICES = the makeup add-ons (typed in the artists' block on the right); OTHER FEES; DISCOUNT;
//   TOTAL PAYMENT = full + additional + down + 2nd payment onward − refunded (the owner master list's TOTAL
//   PAYMENT RECEIVED); BALANCE = charges − discount − total payment, which is the balance StudioFlow shows
//   for the same job order.

const ACCOUNTING = '_-[$₱-464]* #,##0.00_-;-[$₱-464]* #,##0.00_-;_-[$₱-464]* "-"??_-;_-@_-';
const DAY_FORMAT = '[$-3409]dd-mmm-yy;@';
const WIDTH = 19.43;
const FIRST = 4;
const MIN_LAST = 153;
const MUA_TEAM = 'MUA TEAM';

/** exceljs writes data validations but its typings leave them out. */
const validations = (sheet: Worksheet) => (sheet as unknown as { dataValidations: { add: (range: string, rule: object) => void } }).dataValidations;

const round2 = (value: number) => Math.round(value * 100) / 100;
const pesos = (centavos: number | undefined) => round2((centavos || 0) / 100);

const letterOf = (n: number) => {
  let text = '';
  for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26)) text = String.fromCharCode(65 + ((rest - 1) % 26)) + text;
  return text;
};

const dayDate = (day: string) => {
  const [year, month, date] = day.split('-').map(Number);
  return year ? new Date(Date.UTC(year, month - 1, date)) : null;
};

/** A name Excel accepts for a defined name; `C` and `R` and cell-like names get a trailing underscore (the owner's `C_`). */
export function safeName(raw: string, used: Set<string>) {
  let name = raw.toUpperCase().replace(/[^A-Z0-9_.]/g, '') || 'P';
  if (/^\d/.test(name)) name = `_${name}`;
  if (/^(R|C|RC|R\d+|C\d+|R\d+C\d+|[A-Z]{1,3}\d+)$/.test(name)) name += '_';
  let unique = name;
  for (let n = 2; used.has(unique); n++) unique = `${name}_${n}`;
  used.add(unique);
  return unique;
}

export interface BookPackage { id: string; code: string; name: string; price: number }
interface MuaItem { id: string; name: string; price: number; rate: number }
interface Artist { code: string; name: string }
interface MuaCharge { id: string; amount: number; who: string }

export interface Student {
  row: StudentExcelRow;
  day: string;
  pkg?: BookPackage;
  /** What the package column holds for this client (the price they bought it at). */
  pkgPrice: number;
  addl: number;
  addlNote: string;
  mua: MuaCharge[];
  muaTotal: number;
  fees: number;
  discount: number;
  discountNote: string;
}

export interface BookContext {
  packages: BookPackage[];
  muaItems: MuaItem[];
  artists: Artist[];
  hasTeam: boolean;
  students: Student[];
}

/** Everything the sheets need, worked out once: packages with workbook-safe codes, who did each makeup charge. */
export function prepareStudents(data: StudentExcelData, range: DateRange = {}): BookContext {
  const used = new Set<string>();
  const packages: BookPackage[] = data.packages.map((item) => ({
    id: item.id, name: item.name, price: round2(item.amount || 0),
    code: safeName(item.code || item.name.split(/\s+/).map((word) => word[0]).join('') || 'P', used),
  }));
  const packageById = new Map(packages.map((item) => [item.id, item]));
  const addOnById = new Map(data.addOns.map((item) => [item.id, item]));
  const muaItems: MuaItem[] = data.addOns.filter((item) => item.category === 'mua')
    .map((item) => ({ id: item.id, name: item.name, price: round2(item.amount || 0), rate: Math.max(0, round2((item.amount || 0) - (item.share || 0))) }));
  const muaIds = new Set(muaItems.map((item) => item.id));

  // Artist codes: the initials of the name, a longer start when two artists would share them.
  const lines = data.mua?.lines ?? [];
  const names = [...new Set(lines.map((line) => line.artistName || 'Artist'))].sort((a, b) => a.localeCompare(b));
  const codes = new Set<string>(['NMU', 'TEAM']);
  const artists: Artist[] = names.map((name) => {
    const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter(Boolean);
    let code = words.map((word) => word[0]).join('') || 'X';
    for (let n = 2; codes.has(code) && n <= (words[0]?.length ?? 1); n++) code = words[0].slice(0, n) + words.slice(1).map((word) => word[0]).join('');
    for (let n = 2; codes.has(code); n++) code = `${words.map((word) => word[0]).join('') || 'X'}${n}`;
    codes.add(code);
    return { code, name };
  });
  const codeOfArtist = new Map(artists.map((artist) => [artist.name, artist.code]));

  const linesByJob = new Map<string, MuaPayoutLine[]>();
  for (const line of lines) linesByJob.set(line.jobId, [...(linesByJob.get(line.jobId) ?? []), line]);
  const sharedByJob = new Map<string, Set<string>>();
  for (const line of data.mua?.shared ?? []) sharedByJob.set(line.jobId, new Set([...(sharedByJob.get(line.jobId) ?? []), line.item.trim().toLowerCase()]));
  let hasTeam = false;

  const students: Student[] = [];
  for (const row of data.rows) {
    if (row.cancelled) continue;
    const day = orderDay(row);
    if (!day || (range.from && day < range.from) || (range.to && day > range.to)) continue;
    const pkg = packageById.get(row.packageId);
    const muaLines = (row.id ? linesByJob.get(row.id) : undefined) ?? [];
    const claimed = new Map<string, MuaPayoutLine>();
    for (const line of muaLines) {
      for (const source of line.sources ?? []) {
        const id = source.replace(/^add_on:/, '');
        if (source.startsWith('add_on:') && row.addOns[id] !== undefined && !claimed.has(id)) claimed.set(id, line);
      }
    }
    const taken = new Set(claimed.values());
    for (const line of muaLines.filter((item) => !taken.has(item))) {
      const id = Object.keys(row.addOns).find((key) => !claimed.has(key) && (addOnById.get(key)?.name ?? '').trim().toLowerCase() === line.service.trim().toLowerCase());
      if (id) claimed.set(id, line);
    }
    const shared = row.id ? sharedByJob.get(row.id) : undefined;

    let addl = 0;
    const notes: string[] = [];
    const mua: MuaCharge[] = [];
    for (const [id, cents] of Object.entries(row.addOns)) {
      const item = addOnById.get(id);
      if (muaIds.has(id)) {
        const line = claimed.get(id);
        const teamed = !line && shared?.has((item?.name ?? '').trim().toLowerCase());
        if (teamed) hasTeam = true;
        mua.push({ id, amount: pesos(cents), who: line ? codeOfArtist.get(line.artistName || 'Artist') ?? '' : teamed ? 'TEAM' : '' });
      } else {
        addl += cents;
        notes.push(`${item?.name ?? 'Add-on'}: ₱${pesos(cents).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`);
      }
    }
    // A package StudioFlow has no code for, and any difference to the job order's total, stay visible in ADDITIONAL.
    const pkgPrice = pkg ? pesos(row.packageAmount) : 0;
    const muaCents = mua.reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
    const fees = row.otherFees ?? 0;
    const discount = row.discount ?? 0;
    const charged = (pkg ? Math.round(pkgPrice * 100) : 0) + addl + muaCents + fees - discount;
    const gap = row.due - charged;
    if (!pkg && row.packageAmount) notes.push(`Package without a code: ₱${pesos(row.packageAmount).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`);
    const extra = gap;
    if (extra !== 0 && pkg) notes.push(`Difference to the job order total: ₱${pesos(extra).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`);
    students.push({
      row, day, pkg, pkgPrice, mua, muaTotal: pesos(muaCents), fees: pesos(fees), discount: pesos(discount),
      addl: pesos(addl + extra), addlNote: notes.join('\n'), discountNote: row.discountNote ?? '',
    });
  }
  students.sort((a, b) => a.day.localeCompare(b.day) || a.row.jobOrder.localeCompare(b.row.jobOrder) || a.row.name.localeCompare(b.row.name));
  return { packages, muaItems, artists, hasTeam, students };
}

type ColId = string;
interface Col { id: ColId; header: string; from: string; width?: number; hidden?: boolean }
type Letters = Record<ColId, string>;

const peso = (value: number) => value.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function layout(context: BookContext, withMua: boolean) {
  const cols: Col[] = [
    { id: 'date', header: 'DATE OF PICTORIAL', from: 'A', width: 22.43 },
    { id: 'job', header: 'STUDIO #', from: 'B', width: 22.14 },
    { id: 'course', header: 'COURSE', from: 'C', width: 17.86 },
    { id: 'name', header: 'NAME', from: 'D', width: 43.14 },
    { id: 'code', header: 'PACKAGE CODE', from: 'E', width: 11.71 },
  ];
  context.packages.forEach((item, index) => cols.push({
    id: `pkg:${item.id}`, from: index === 0 ? 'F' : 'G',
    header: `${item.name.toUpperCase()}  {${item.code}}  ₱${peso(item.price)}`,
  }));
  cols.push(
    { id: 'addl', header: 'ADDITIONAL\nADD-ONS (STUDIO)', from: 'K' },
    { id: 'mua', header: 'MUA SERVICES\n(BILLED)', from: 'L' },
    { id: 'fees', header: 'OTHER FEES\n(RETAKE, ETC.)', from: 'L' },
    { id: 'disc', header: 'DISCOUNT', from: 'L' },
    { id: 'full', header: 'FULLPAYMENT\n(MUST BE SELECTED WHEN STUDENT PAID IN FULL)', from: 'M' },
    { id: 'extra', header: ' ADDITIONAL PAYMENT', from: 'N' },
    { id: 'down', header: 'DOWN PAYMENT\n(1ST PAYMENT)', from: 'O' },
    { id: 'total', header: 'TOTAL PAYMENT\n(LESS REFUNDS)', from: 'P' },
    // Every payment after the first, added into this one column.
    { id: 'later', header: '2ND PAYMENT ONWARD', from: 'Q' },
    { id: 'laterOn', header: 'DATE OF LATEST\n2ND PAYMENT ONWARD', from: 'R' },
    { id: 'refund', header: 'REFUNDED', from: 'Q' },
    { id: 'bal', header: 'BALANCE', from: 'S' },
    // The owner's school-batch columns, kept (hidden) as in the original.
    { id: 'hT', header: 'DATE PAID', from: 'T', hidden: true },
    { id: 'hU', header: 'BALANCE PAYMENT (STUDIO)', from: 'U', hidden: true },
    { id: 'hV', header: 'BALANCE', from: 'V', hidden: true },
    { id: 'hW', header: 'DATE PAID', from: 'W', hidden: true },
    { id: 'hX', header: '1ST BATCH PAYMENT\n(SCHOOL)', from: 'X', hidden: true },
    { id: 'hY', header: '2ND BATCH PAYMENT\n(SCHOOL)', from: 'Y', hidden: true },
    { id: 'hZ', header: '3RD BATCH PAYMENT\n(SCHOOL)', from: 'Z', hidden: true },
    { id: 'hAA', header: 'BALANCE', from: 'AA', hidden: true },
  );
  if (withMua && context.muaItems.length) {
    cols.push({ id: 'gap', header: '', from: 'AB' });
    for (const item of context.muaItems) {
      cols.push({ id: `amt:${item.id}`, header: `${item.name.toUpperCase()}\n₱${peso(item.price)}`, from: 'AC' });
      cols.push({ id: `who:${item.id}`, header: 'ARTIST', from: 'AD' });
    }
    cols.push({ id: 'gap2', header: '', from: 'AB' });
    cols.push({ id: 'sCode', header: 'CODE', from: 'AI' }, { id: 'sName', header: 'MUA', from: 'AJ' });
    for (const item of context.muaItems) {
      cols.push({ id: `sCount:${item.id}`, header: `${item.name.toUpperCase()}\n(COUNT)`, from: 'AK' });
      cols.push({ id: `sPay:${item.id}`, header: `AMOUNT\nAT ₱${peso(item.rate)}`, from: 'AM' });
    }
    cols.push({ id: 'sTotal', header: 'TOTAL AMOUNT RCVD', from: 'AQ' });
  }
  const letters: Letters = {};
  cols.forEach((col, index) => { letters[col.id] = letterOf(index + 1); });
  return { cols, letters };
}

/** One roster sheet: a date sheet (`day`, with the artists' block) or an OVERALL sheet (`overall`). */
function writeRoster(workbook: Workbook, title: string, students: Student[], context: BookContext, kind: 'day' | 'overall', tab: boolean) {
  const withMua = kind === 'day';
  const { cols, letters } = layout(context, withMua);
  const last = Math.max(MIN_LAST, FIRST - 1 + students.length);
  const ws = workbook.addWorksheet(title, {
    views: [{ state: 'frozen', ySplit: 1, zoomScale: 75, zoomScaleNormal: 75 }],
    properties: { defaultRowHeight: 30, ...(tab ? { tabColor: { argb: 'FF00B0F0' } } : {}) },
  });
  ws.columns = cols.map((col) => ({ width: col.hidden ? 0 : col.width ?? WIDTH, hidden: col.hidden }));
  const key = (col: Col, row: number) => `d${col.from}${row}`;
  const pkgCols = cols.filter((col) => col.id.startsWith('pkg:'));

  // ---- headings (rows 1–3) ----
  ws.getRow(1).height = 81;
  ws.getRow(2).height = 57.75;
  ws.getRow(3).height = 30;
  cols.forEach((col, index) => {
    const head = ws.getCell(1, index + 1);
    head.value = col.header || null;
    borrow(head, key(col, 1));
    if (col.id.startsWith('s')) head.alignment = { ...head.alignment, wrapText: true, vertical: 'middle', horizontal: 'center' };
    const total = ws.getCell(2, index + 1);
    borrow(total, key(col, 2));
    borrow(ws.getCell(3, index + 1), key(col, 3));
  });
  ws.getCell('A2').value = 'FORMAT\n\nDD-MMM-YY';
  ws.getCell('B2').value = 'TOTAL AMOUNT';
  ws.getCell('B3').value = 'NO. STUDENTS';
  for (const id of ['hT', 'hW']) {
    const cell = ws.getCell(`${letters[id]}2`);
    cell.value = 'FORMAT\n\nDD-MMM-YY';
  }

  // ---- the rows ----
  const sums: Record<ColId, number> = {};
  const counts = new Map<string, number>();
  const add = (id: ColId, value: number) => { sums[id] = round2((sums[id] ?? 0) + value); };
  const amtIds = withMua ? context.muaItems.map((item) => `amt:${item.id}`) : [];
  for (let r = FIRST; r <= last; r++) {
    const student = students[r - FIRST];
    const lastRow = r === last;
    const styleRow = r === FIRST ? FIRST : lastRow ? MIN_LAST : 5;
    ws.getRow(r).height = 30;
    cols.forEach((col, index) => borrow(ws.getCell(r, index + 1), key(col, styleRow)));
    const at = (id: ColId) => ws.getCell(`${letters[id]}${r}`);
    const money = (id: ColId, value: number | { formula: string; result: number }) => {
      const cell = at(id);
      cell.value = value;
      cell.numFmt = ACCOUNTING;
      add(id, typeof value === 'number' ? value : value.result);
    };
    const row = student?.row;
    if (student && row) {
      at('date').value = dayDate(student.day);
      at('date').numFmt = DAY_FORMAT;
      at('job').value = row.jobOrder || null;
      at('job').numFmt = '@';
      at('course').value = row.course || null;
      at('name').value = row.name;
      at('code').value = student.pkg?.code ?? null;
      if (student.pkg) counts.set(student.pkg.id, (counts.get(student.pkg.id) ?? 0) + 1);
    }
    // Package columns: the price when the PACKAGE CODE matches (a client who bought it at another price keeps theirs, with a note).
    let charged = 0;
    for (const col of pkgCols) {
      const item = context.packages.find((p) => `pkg:${p.id}` === col.id)!;
      const sold = student?.pkg?.id === item.id ? student.pkgPrice : item.price;
      const price = student?.pkg?.id === item.id ? sold : item.price;
      money(col.id, { formula: `IF($${letters.code}${r}="${item.code}",${price},0)`, result: student?.pkg?.id === item.id ? sold : 0 });
      if (student?.pkg?.id === item.id) {
        charged += sold;
        if (sold !== item.price) at(col.id).note = `Sold at ₱${peso(sold)}; the catalog price now is ₱${peso(item.price)}.`;
      }
    }
    if (student) {
      money('addl', student.addl);
      if (student.addlNote) at('addl').note = student.addlNote;
      charged += student.addl;
      if (withMua && amtIds.length) {
        for (const item of context.muaItems) {
          const charge = student.mua.find((entry) => entry.id === item.id);
          if (charge) {
            const amount = at(`amt:${item.id}`);
            amount.value = charge.amount;
            amount.numFmt = ACCOUNTING;
            add(`amt:${item.id}`, charge.amount);
            at(`who:${item.id}`).value = charge.who || null;
          }
        }
        const present = student.mua.map((charge) => at(`amt:${charge.id}`).address);
        money('mua', present.length ? { formula: `SUM(${present.join(',')})`, result: student.muaTotal } : 0);
      } else {
        money('mua', student.muaTotal);
      }
      charged += student.muaTotal;
      money('fees', student.fees);
      charged += student.fees;
      money('disc', student.discount);
      if (student.discountNote) at('disc').note = student.discountNote;
    } else {
      for (const id of ['addl', 'mua', 'fees', 'disc']) money(id, 0);
    }
    const payments = row?.payments;
    if (student && payments?.full) money('full', pesos(payments.full)); else at('full').numFmt = ACCOUNTING;
    money('extra', 0);
    money('down', pesos(payments?.down));
    // TOTAL PAYMENT is what the client has paid in all (the owner master list's TOTAL PAYMENT RECEIVED):
    // full + downpayment + 2nd payment onward, less what was refunded.
    const paid = round2(pesos(payments?.full) + pesos(payments?.down) + pesos(payments?.additional) - pesos(payments?.refunded));
    money('total', { formula: `ROUND(${letters.full}${r}+${letters.extra}${r}+${letters.down}${r}+${letters.later}${r}-${letters.refund}${r},2)`, result: paid });
    money('later', pesos(payments?.additional));
    if (payments?.additionalOn) { at('laterOn').value = dayDate(payments.additionalOn); at('laterOn').numFmt = DAY_FORMAT; }
    money('refund', pesos(payments?.refunded));
    const firstCharge = pkgCols.length ? letters[pkgCols[0].id] : letters.addl;
    const balance = round2(charged - (student?.discount ?? 0) - paid);
    money('bal', {
      formula: `ROUND(SUM(${firstCharge}${r}:${letters.fees}${r})-${letters.disc}${r}-${letters.total}${r},2)`,
      result: balance,
    });
    money('hU', 0);
    money('hV', { formula: `${letters.bal}${r}-${letters.hU}${r}`, result: balance });
    for (const id of ['hX', 'hY', 'hZ']) money(id, 0);
    money('hAA', { formula: `${letters.hV}${r}-${letters.hX}${r}-${letters.hY}${r}-${letters.hZ}${r}`, result: balance });
    at('hT').numFmt = DAY_FORMAT;
    at('hW').numFmt = DAY_FORMAT;
  }

  // ---- totals row (2) and counts (3) ----
  const moneyIds = [...pkgCols.map((col) => col.id), 'addl', 'mua', 'fees', 'disc', 'full', 'extra', 'down', 'total', 'later', 'refund', 'bal', 'hU', 'hV', 'hX', 'hY', 'hZ', 'hAA', ...amtIds];
  for (const id of moneyIds) {
    const cell = ws.getCell(`${letters[id]}2`);
    cell.value = { formula: `SUM(${letters[id]}${FIRST}:${letters[id]}${last})`, result: sums[id] ?? 0 };
    cell.numFmt = ACCOUNTING;
  }
  if (pkgCols.length) {
    for (const col of pkgCols) {
      const item = context.packages.find((p) => `pkg:${p.id}` === col.id)!;
      const cell = ws.getCell(`${letters[col.id]}3`);
      cell.value = { formula: `COUNTIF($${letters.code}$${FIRST}:$${letters.code}$${last},"${item.code}")`, result: counts.get(item.id) ?? 0 };
    }
    ws.getCell('C3').value = {
      formula: `SUM(${letters[pkgCols[0].id]}3:${letters[pkgCols[pkgCols.length - 1].id]}3)`,
      result: [...counts.values()].reduce((sum, n) => sum + n, 0),
    };
  }

  // ---- artists' pay (the table on the right of a date sheet) ----
  if (withMua && context.muaItems.length) writeArtistTable(ws, context, letters, last);

  // ---- colours that follow the numbers: a balance still owed is pink, over ₱1 red ----
  for (const id of ['bal', 'hV', 'hAA']) {
    const column = letters[id];
    ws.addConditionalFormatting({
      ref: `${column}${FIRST}:${column}${last}`,
      rules: [
        { type: 'cellIs', operator: 'greaterThan', formulae: [1], priority: 1, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFF0000' } } } },
        { type: 'cellIs', operator: 'greaterThan', formulae: [0], priority: 2, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFCCCC' } } } },
      ],
    });
  }
  for (const item of context.muaItems.filter(() => withMua)) {
    const column = letters[`amt:${item.id}`];
    ws.addConditionalFormatting({
      ref: `${column}${FIRST}:${column}${last}`,
      rules: [{ type: 'cellIs', operator: 'equal', formulae: ['"NMU"'], priority: 3, style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFF5050' } } } }],
    });
  }

  // ---- dropdowns ----
  if (context.packages.length) {
    validations(ws).add(`${letters.code}${FIRST}:${letters.code}${last}`, {
      type: 'list', allowBlank: true, showErrorMessage: true, formulae: ['PACKAGECODE'],
      errorTitle: 'Package code', error: 'Pick one of the package codes in the list.',
    });
    validations(ws).add(`${letters.full}${FIRST}:${letters.full}${last}`, {
      type: 'list', allowBlank: true, showErrorMessage: true, errorStyle: 'warning', formulae: [`INDIRECT(SUBSTITUTE(${letters.code}${FIRST}," ",""))`],
      errorTitle: 'Full payment', error: 'This is not the package price. Keep it anyway?',
    });
  }
  if (withMua) {
    for (const item of context.muaItems) {
      validations(ws).add(`${letters[`amt:${item.id}`]}${FIRST}:${letters[`amt:${item.id}`]}${last}`, {
        type: 'list', allowBlank: true, showErrorMessage: true, errorStyle: 'warning', formulae: [`"${item.price}, NMU"`],
        errorTitle: item.name, error: 'Use the price or NMU (no make up). Keep what you typed?',
      });
      if (context.artists.length || context.hasTeam) {
        validations(ws).add(`${letters[`who:${item.id}`]}${FIRST}:${letters[`who:${item.id}`]}${last}`, {
          type: 'list', allowBlank: true, showErrorMessage: true, errorStyle: 'warning', formulae: ['ARTISTCODE'],
          errorTitle: 'Artist', error: 'Use the artist\'s code from the table on the right. Keep what you typed?',
        });
      }
    }
  }
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:3' };
  return { ws, letters, last, sums };
}

function writeArtistTable(ws: Worksheet, context: BookContext, letters: Letters, last: number) {
  const people = [
    ...context.artists.map((artist) => ({ code: artist.code, name: artist.name.toUpperCase() })),
    ...(context.hasTeam ? [{ code: 'TEAM', name: MUA_TEAM }] : []),
  ];
  const rows = [...people, { code: 'NMU', name: 'NO MAKE UP' }];
  rows.forEach((person, index) => {
    const r = 2 + index;
    const isNmu = person.code === 'NMU';
    const sourceRow = isNmu ? 12 : 5;
    const cell = (id: ColId) => ws.getCell(`${letters[id]}${r}`);
    cell('sCode').value = person.code;
    cell('sName').value = person.name;
    for (const id of ['sCode', 'sName']) borrow(cell(id), `d${id === 'sCode' ? 'AI' : 'AJ'}${sourceRow}`);
    const pays: string[] = [];
    let total = 0;
    for (const item of context.muaItems) {
      const count = cell(`sCount:${item.id}`);
      const pay = cell(`sPay:${item.id}`);
      borrow(count, `dAK${sourceRow}`);
      borrow(pay, `dAM${sourceRow}`);
      count.numFmt = '0';
      pay.numFmt = ACCOUNTING;
      let counted = 0;
      for (let rr = FIRST; rr <= last; rr++) {
        if (isNmu) {
          if (ws.getCell(`${letters[`amt:${item.id}`]}${rr}`).value === 'NMU') counted++;
        } else if (ws.getCell(`${letters[`who:${item.id}`]}${rr}`).value === person.code) counted++;
      }
      const range = isNmu ? `${letters[`amt:${item.id}`]}$${FIRST}:${letters[`amt:${item.id}`]}$${last}` : `${letters[`who:${item.id}`]}$${FIRST}:${letters[`who:${item.id}`]}$${last}`;
      count.value = { formula: `COUNTIFS(${range},$${letters.sCode}${r})`, result: counted };
      const earned = isNmu ? 0 : round2(counted * item.rate);
      pay.value = { formula: `ROUND(${letters[`sCount:${item.id}`]}${r}*${item.rate},2)`, result: earned };
      pays.push(pay.address);
      total += earned;
    }
    const sum = cell('sTotal');
    borrow(sum, `dAQ${sourceRow}`);
    sum.numFmt = ACCOUNTING;
    sum.value = { formula: `SUM(${pays.join(',')})`, result: round2(total) };
  });
}

/** The OVERALL sheet of a school's level: "ACLC SHS-OVERALL", "ACLC COLLEGE-OVERALL"; walk-ins share one. */
export function overallName(row: StudentExcelRow) {
  if (row.level === 'walkin') return 'WALK-IN-OVERALL';
  const level = row.level === 'shs' ? 'SHS' : row.level === 'college' ? 'COLLEGE' : (row.levelName || row.level).toUpperCase();
  return `${(row.schoolCode || row.schoolName || 'SCHOOL').toUpperCase()} ${level}-OVERALL`;
}

const sheetTitle = (wanted: string, used: Set<string>) => {
  const base = wanted.replace(/[:\\/?*[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Sheet';
  let title = base;
  for (let n = 2; used.has(title.toLowerCase()); n++) title = `${base.slice(0, 29 - String(n).length)} ${n}`;
  used.add(title.toLowerCase());
  return title;
};

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** "DEC 10": the date sheets are named by month and day (a second year with the same day gets DEC 10 2, from sheetTitle). */
export const daySheetName = (day: string) => {
  const [, month, date] = day.split('-');
  return `${MONTHS[Number(month) - 1]} ${Number(date)}`;
};

/** Writes the date sheets, the OVERALL sheets and the hidden LISTS sheet; returns the sheet names used. */
export function writeStudioSheets(workbook: Workbook, data: StudentExcelData, range: DateRange, used: Set<string>) {
  const context = prepareStudents(data, range);
  const days = [...new Set(context.students.map((student) => student.day))].sort();
  const written: { name: string; day?: string; rows: number; bal: number }[] = [];
  const levels = new Map<string, Student[]>();
  for (const student of context.students) levels.set(overallName(student.row), [...(levels.get(overallName(student.row)) ?? []), student]);
  const order = (name: string) => (name.startsWith('WALK-IN') ? 9 : name.includes(' SHS-') ? 0 : name.includes(' COLLEGE-') ? 1 : 2);
  for (const [wanted, rows] of [...levels].sort((a, b) => order(a[0]) === 9 || order(b[0]) === 9 ? order(a[0]) - order(b[0]) : a[0].split(' ')[0].localeCompare(b[0].split(' ')[0]) || order(a[0]) - order(b[0]) || a[0].localeCompare(b[0]))) {
    const name = sheetTitle(wanted, used);
    const { sums } = writeRoster(workbook, name, rows, context, 'overall', true);
    written.push({ name, rows: rows.length, bal: sums.bal ?? 0 });
  }
  days.forEach((day, index) => {
    const rows = context.students.filter((student) => student.day === day);
    const name = sheetTitle(daySheetName(day), used);
    const { sums } = writeRoster(workbook, name, rows, context, 'day', index === days.length - 1);
    written.push({ name, day, rows: rows.length, bal: sums.bal ?? 0 });
  });
  return { context, written };
}

/** The hidden LISTS sheet and the names the dropdowns use (PACKAGECODE, ARTISTCODE, and one per package code = its price). */
export function writeLists(workbook: Workbook, context: BookContext) {
  const ws = workbook.addWorksheet('LISTS', { state: 'hidden' });
  ws.columns = [{ width: 18 }, { width: 14 }, { width: 4 }, { width: 14 }, { width: 26 }];
  ws.mergeCells('A1:E1');
  const banner = ws.getCell('A1');
  banner.value = 'PLS DO NOT REMOVE OR ALTER THE FORMULA BELOW!!!';
  borrow(banner, 'dAK36');
  ws.getRow(1).height = 40;
  ws.getRow(2).values = ['PACKAGECODE', 'FULLPAYMENT', '', 'ARTISTCODE', 'ARTIST'];
  ws.getRow(2).font = { bold: true };
  context.packages.forEach((item, index) => {
    const r = 3 + index;
    ws.getCell(`A${r}`).value = item.code;
    ws.getCell(`B${r}`).value = item.price;
    ws.getCell(`B${r}`).numFmt = ACCOUNTING;
    workbook.definedNames.add(`LISTS!$B$${r}`, item.code);
  });
  if (context.packages.length) workbook.definedNames.add(`LISTS!$A$3:$A$${2 + context.packages.length}`, 'PACKAGECODE');
  const people = [...context.artists, ...(context.hasTeam ? [{ code: 'TEAM', name: MUA_TEAM }] : [])];
  people.forEach((person, index) => {
    ws.getCell(`D${3 + index}`).value = person.code;
    ws.getCell(`E${3 + index}`).value = person.name;
  });
  if (people.length) workbook.definedNames.add(`LISTS!$D$3:$D$${2 + people.length}`, 'ARTISTCODE');
}
