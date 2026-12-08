// Owner master list: the Master Overall export as the owner asked for it.
// - STUDIO pages (one per school, walk-ins last): Studio charges only, and the Studio's part of each
//   payment (each payment goes to the order's MUA charges first, then Studio, as everywhere else).
//   Money columns in this order: FULL PAYMENT, DOWNPAYMENT / INITIAL PAYMENT, 2ND PAYMENT ONWARD (every
//   payment after the first),
//   REFUND, ADDITIONAL PAYMENT (= the Studio add-ons the client bought), DISCOUNT CREDIT,
//   TOTAL PAYMENT RECEIVED (payments less refunds), BALANCE.
//   No TOTAL DUE, STUDIO REVENUE or UNALLOCATED CASH. Charges with no revenue type count as Studio.
// - MUA & SHARES page: every MUA charge, what was collected for it, and the studio's share of each MUA
//   add-on (add_ons.studio_share, as sold) against the MUA team's share.
// - SUMMARY linking both, and EXPENSES with the Studio net (as on the master export).
import ExcelJS, { type Row, type Worksheet } from 'exceljs';
import { formatCurrency } from '../../utils/formatters';
import { downloadBlob } from '../../utils/downloadBlob';
import { STUDIO_INFO } from '../../constants/studio';
import { excelBytes } from '../../utils/excelBytes';
import {
  LEVEL_ORDER, MUA_FILL, PESO, WALKIN_SCHOOL, expensesInRange, inRange, pictorialDate, rangeLabel, sheetName, writeExpensesSheet,
  type CatalogColumn, type DateRange, type StudentExcelData, type StudentExcelRow,
} from './studentExcel';
import type { MuaPayoutLine } from './muaPayouts';

/** Who gets an MUA charge that no artist finished at the MUA station. */
const MUA_TEAM = 'MUA team (shared)';
const NOT_DONE = 'Not done yet';
/** One MUA charge on a job order, and who gets it. */
interface Credit {
  who: string;
  row: StudentExcelRow;
  /** "addon:<id>" / "package:<id>". */
  charge: string;
  name: string;
  billed: number;
  share: number;
  /** The artist's completion of it (MUA station on). */
  line?: MuaPayoutLine;
}

const peso = { numFmt: PESO };
const BLACK = 'FF0A0A0A';
const GOLD = 'FFC9A227';
const TOTAL_FILL = 'FFF4E7B7';
const OTHER_FEES = 'otherFees';
const stamp = new Intl.DateTimeFormat('en-PH', {
  timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const fileDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' });
const manilaParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const DAY_FORMAT = 'dd-mmm-yy';
const TIME_FORMAT = 'dd-mmm-yy h:mm AM/PM';
/**
 * The row's date: the pictorial (or event) date, or, when none is set yet, when the client registered,
 * with the time (Manila). Excel shows it as written, so it is built in UTC from the Manila parts.
 */
function dateOf(row: StudentExcelRow): { value: Date | null; numFmt: string } {
  const pictorial = pictorialDate(row.date);
  if (pictorial) return { value: pictorial, numFmt: DAY_FORMAT };
  const created = row.created ? new Date(row.created.replace(' ', 'T')) : null;
  if (!created || !Number.isFinite(created.getTime())) return { value: null, numFmt: DAY_FORMAT };
  const parts = Object.fromEntries(manilaParts.formatToParts(created).map(({ type, value }) => [type, Number(value)]));
  return { value: new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)), numFmt: TIME_FORMAT };
}
const catalogWidth = (name: string) => Math.min(44, Math.max(24, Math.ceil(name.length / 2) + 4));
const isMua = (column?: CatalogColumn) => column?.category === 'mua';
const sum = (values: Record<string, number>) => Object.values(values).reduce((total, value) => total + value, 0);

/** The Studio page's money columns, in the owner's order. */
const STUDIO_MONEY = [
  { key: 'full', header: 'FULL PAYMENT' },
  { key: 'down', header: 'DOWNPAYMENT / INITIAL PAYMENT' },
  { key: 'later', header: '2ND PAYMENT ONWARD\n(payments after the first)' },
  { key: 'refund', header: 'REFUND' },
  { key: 'additional', header: 'ADDITIONAL PAYMENT\n(add-ons bought)' },
  { key: 'credit', header: 'DISCOUNT CREDIT' },
  { key: 'received', header: 'TOTAL PAYMENT RECEIVED\n(less refunds)' },
  { key: 'balance', header: 'BALANCE' },
] as const;
type StudioMoneyKey = typeof STUDIO_MONEY[number]['key'];
const MUA_MONEY = [
  { key: 'muaBilled', header: 'MUA BILLED' },
  { key: 'muaCollected', header: 'MUA COLLECTED' },
  { key: 'muaToCollect', header: 'MUA STILL TO COLLECT' },
  { key: 'share', header: 'STUDIO SHARE' },
  { key: 'team', header: 'MUA TEAM SHARE' },
] as const;
type MuaMoneyKey = typeof MUA_MONEY[number]['key'];

/** One job order's figures, Studio and MUA apart, in centavos. */
export interface OwnerFigures {
  /** Studio charges by column key (package:<id>, addon:<id>, otherFees), before the discount. */
  studio: Record<string, number>;
  /** MUA charges by column key (MUA package or add-ons). */
  mua: Record<string, number>;
  /** Studio share of each MUA add-on, by column key. */
  shares: Record<string, number>;
  full: number;
  /** Downpayment / initial payment (Studio part). */
  down: number;
  /** Every payment after the first (Studio part). */
  later: number;
  /** full + down + later − refund. */
  received: number;
  refund: number;
  /** The Studio add-ons bought. */
  additional: number;
  credit: number;
  balance: number;
  /** Studio part paid above its charges (to give back). */
  overpaid: number;
  muaBilled: number;
  muaCollected: number;
  muaToCollect: number;
  share: number;
  team: number;
}

export function ownerFigures(
  row: StudentExcelRow,
  packageOf: (id: string) => CatalogColumn | undefined,
  addOnOf: (id: string) => CatalogColumn | undefined,
): OwnerFigures {
  const studio: Record<string, number> = {};
  const mua: Record<string, number> = {};
  const shares: Record<string, number> = {};
  if (row.packageId) (isMua(packageOf(row.packageId)) ? mua : studio)[`package:${row.packageId}`] = row.packageAmount;
  for (const [id, amount] of Object.entries(row.addOns)) {
    const key = `addon:${id}`;
    if (isMua(addOnOf(id))) {
      mua[key] = (mua[key] ?? 0) + amount;
      const share = Math.min(row.shares?.[id] ?? 0, amount);
      if (share > 0) shares[key] = share;
    } else studio[key] = (studio[key] ?? 0) + amount;
  }
  if ((row.otherFees ?? 0) > 0) studio[OTHER_FEES] = row.otherFees ?? 0;

  // Each payment covers the MUA charges first, then Studio (allocateRevenue), in the order paid:
  // the downpayment, a full payment, then later payments.
  const muaBilled = sum(mua);
  let muaLeft = muaBilled;
  const studioPart = (amount: number) => {
    const toMua = Math.min(amount, muaLeft);
    muaLeft -= toMua;
    return amount - toMua;
  };
  const { full: fullPaid, down: downPaid, additional: laterPaid } = row.payments;
  const down = studioPart(downPaid);
  const full = studioPart(fullPaid);
  const later = studioPart(laterPaid);
  const refunded = row.payments.refunded ?? 0;
  const gross = fullPaid + downPaid + laterPaid;
  const net = gross - refunded;
  const muaGross = Math.min(gross, muaBilled);
  const muaCollected = Math.min(Math.max(0, net), muaBilled);
  // A refund comes off the Studio part first; past it, off the MUA part.
  const refund = refunded - (muaGross - muaCollected);

  const additional = Object.entries(studio).filter(([key]) => key.startsWith('addon:')).reduce((total, [, value]) => total + value, 0);
  const credit = row.discount ?? 0;
  const received = full + down + later - refund;
  const owed = sum(studio) - credit - received;
  const share = sum(shares);
  return {
    studio, mua, shares, full, down, later, refund, additional, credit, received,
    balance: Math.max(0, owed), overpaid: Math.max(0, -owed),
    muaBilled, muaCollected, muaToCollect: Math.max(0, muaBilled - muaCollected), share, team: muaBilled - share,
  };
}

interface Totals {
  sheet: string;
  row: number;
  countCell: string;
  count: number;
  columns: Record<string, { letter: string; result: number }>;
}

function styleHeader(sheet: Worksheet, detailColumns: number, muaKeys: Set<string>, height = 76) {
  const header = sheet.getRow(1);
  header.height = height;
  header.eachCell((cell, column) => {
    const details = column <= detailColumns;
    const muaColumn = muaKeys.has(String(sheet.getColumn(column).key));
    cell.font = { bold: true, color: { argb: details || muaColumn ? 'FFFFFFFF' : BLACK } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: details ? BLACK : muaColumn ? MUA_FILL : GOLD } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
}

function styleTotals(row: Row, columns: number) {
  row.height = 20;
  for (let column = 1; column <= columns; column++) {
    const cell = row.getCell(column);
    cell.font = { bold: true, color: { argb: BLACK } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: TOTAL_FILL } };
  }
}

const resultOf = (value: unknown) => (typeof value === 'number' ? value
  : value && typeof value === 'object' && 'result' in value ? Number((value as { result: unknown }).result) || 0 : 0);
const round2 = (value: number) => Math.round(value * 100) / 100;
const ref = (sheet: string, cell: string) => `'${sheet.replace(/'/g, "''")}'!${cell}`;

export function buildOwnerMasterWorkbook(
  { packages, addOns, rows: allRows, expenses = [], mua: artistData }: StudentExcelData,
  range: DateRange = {},
  now = new Date(),
) {
  const workbook = new ExcelJS.Workbook();
  workbook.calcProperties.fullCalcOnLoad = true;
  workbook.creator = STUDIO_INFO.name;
  const period = rangeLabel(range);
  const used = new Set<string>();
  const packageById = new Map(packages.map((item) => [item.id, item]));
  const addOnById = new Map(addOns.map((item) => [item.id, item]));
  const scoped = allRows.filter((row) => inRange(row, range));
  const rows = scoped.filter((row) => !row.cancelled);
  const cancelled = scoped.filter((row) => row.cancelled);
  const figures = new Map(rows.map((row) => [row, ownerFigures(row, (id) => packageById.get(id), (id) => addOnById.get(id))]));
  const figuresOf = (row: StudentExcelRow) => figures.get(row)!;

  // Catalog columns: Studio ones on the Studio pages, MUA ones on the MUA page.
  const catalogColumn = (item: CatalogColumn, kind: 'package' | 'addon') => ({
    key: `${kind}:${item.id}`,
    header: kind === 'package'
      ? [item.code, item.name, formatCurrency(item.amount, { exact: true })].filter(Boolean).join('\n')
      : `${item.name}\n${formatCurrency(item.amount, { exact: true })}`,
    width: catalogWidth(item.name),
    style: peso,
  });
  const studioPackages = packages.filter((item) => !isMua(item)).map((item) => catalogColumn(item, 'package'));
  const studioAddOns = addOns.filter((item) => !isMua(item)).map((item) => catalogColumn(item, 'addon'));
  const muaPackages = packages.filter(isMua).map((item) => catalogColumn(item, 'package'));
  const muaAddOns = addOns.filter(isMua).map((item) => ({
    ...catalogColumn(item, 'addon'),
    header: `${item.name}\n${formatCurrency(item.amount, { exact: true })}${item.share ? `\nStudio share ${formatCurrency(item.share, { exact: true })}` : ''}`,
  }));
  const otherFeesColumns = rows.some((row) => (row.otherFees ?? 0) > 0)
    ? [{ key: OTHER_FEES, header: 'OTHER FEES', width: 16, style: peso }] : [];
  const studioCatalog = [...studioPackages, ...studioAddOns, ...otherFeesColumns];
  const studioMoneyKeys = [...studioCatalog.map(({ key }) => key), ...STUDIO_MONEY.map(({ key }) => key)];

  const summary = workbook.addWorksheet(sheetName('SUMMARY', used));

  // ---- STUDIO pages ------------------------------------------------------------------------
  const detailColumns = [
    { key: 'date', header: 'DATE OF PICTORIAL\n(or registered, with time)', width: 20, style: { numFmt: DAY_FORMAT } },
    { key: 'jobOrder', header: 'STUDIO #', width: 12, style: { numFmt: '@' } },
    { key: 'course', header: 'COURSE', width: 14 },
    { key: 'name', header: 'NAME', width: 32 },
    { key: 'packageCode', header: 'PACKAGE CODE', width: 15 },
  ];
  const writeStudioSheet = (title: string, students: StudentExcelRow[], walkin: boolean, grouped: boolean): Totals => {
    const sheet = workbook.addWorksheet(title, {
      views: [{ state: 'frozen', xSplit: detailColumns.length, ySplit: 1 }],
      properties: { tabColor: { argb: GOLD } },
    });
    sheet.columns = [
      ...detailColumns,
      ...studioCatalog,
      ...STUDIO_MONEY.map((column) => ({ ...column, width: 18, style: peso })),
    ];
    if (walkin) {
      sheet.getCell(1, 1).value = 'SESSION / EVENT DATE';
      sheet.getCell(1, 3).value = 'SESSION';
    }
    styleHeader(sheet, detailColumns.length, new Set());
    sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' };
    sheet.headerFooter.oddFooter = `&L${STUDIO_INFO.name} · ${title} · Studio · ${period}&RPage &P of &N`;
    const letter = (key: string) => sheet.getColumn(key).letter;
    const range = (keys: { key: string }[], row: number) =>
      keys.length ? `SUM(${letter(keys[0].key)}${row}:${letter(keys[keys.length - 1].key)}${row})` : '';

    const groups = new Map<string, StudentExcelRow[]>();
    for (const student of students) {
      const key = grouped ? student.level : 'all';
      groups.set(key, [...(groups.get(key) ?? []), student]);
    }
    const order = [...groups.keys()].sort((a, b) => {
      const rank = (key: string) => (LEVEL_ORDER.includes(key) ? LEVEL_ORDER.indexOf(key) : LEVEL_ORDER.length);
      return rank(a) - rank(b) || a.localeCompare(b);
    });
    const grand = new Map<string, number>();
    const blocks: Array<{ first: number; last: number; subtotalRow?: number }> = [];
    for (const key of order) {
      const block = (groups.get(key) ?? []).sort((a, b) => a.course.localeCompare(b.course) || a.name.localeCompare(b.name));
      if (grouped) sheet.addRow({ name: (block[0]?.levelName || key).toUpperCase() }).font = { bold: true, size: 12 };
      const first = sheet.rowCount + 1;
      const amounts = new Map<string, number>();
      for (const student of block) {
        const f = figuresOf(student);
        const inRow: Record<string, number> = { ...f.studio };
        for (const { key: column } of STUDIO_MONEY) inRow[column] = f[column];
        for (const [column, cents] of Object.entries(inRow)) {
          amounts.set(column, (amounts.get(column) ?? 0) + cents);
          grand.set(column, (grand.get(column) ?? 0) + cents);
        }
        const row = sheet.addRow({
          date: dateOf(student).value, jobOrder: student.jobOrder, course: student.course,
          name: student.name, packageCode: student.packageCode,
          ...Object.fromEntries(Object.entries(inRow).map(([column, cents]) => [column, cents / 100])),
        });
        row.getCell('date').numFmt = dateOf(student).numFmt;
        if (student.discount && student.discountNote) row.getCell('credit').note = student.discountNote;
        const at = (column: string) => row.getCell(column).address;
        if (studioAddOns.length) row.getCell('additional').value = { formula: `ROUND(${range(studioAddOns, row.number)},2)`, result: f.additional / 100 };
        // TOTAL PAYMENT RECEIVED = full + downpayment + 2nd payment onward − refund.
        row.getCell('received').value = {
          formula: `ROUND(${at('full')}+${at('down')}+${at('later')}-${at('refund')},2)`, result: f.received / 100,
        };
        // BALANCE = package + other fees + ADDITIONAL − DISCOUNT CREDIT − TOTAL PAYMENT RECEIVED.
        const charges = [range(studioPackages, row.number), otherFeesColumns.length ? at(OTHER_FEES) : '', at('additional')].filter(Boolean).join('+');
        row.getCell('balance').value = {
          formula: `MAX(0,ROUND(${charges}-${at('credit')}-${at('received')},2))`,
          result: f.balance / 100,
        };
      }
      const last = sheet.rowCount;
      if (grouped) {
        const subtotal = sheet.addRow({ name: `${(block[0]?.levelName || key).toUpperCase()} SUBTOTAL (${block.length})` });
        for (const column of studioMoneyKeys) {
          subtotal.getCell(column).value = block.length
            ? { formula: `ROUND(SUM(${letter(column)}${first}:${letter(column)}${last}),2)`, result: (amounts.get(column) ?? 0) / 100 }
            : 0;
        }
        subtotal.font = { bold: true };
        subtotal.eachCell((cell) => { cell.border = { top: { style: 'thin' } }; });
        blocks.push({ first, last, subtotalRow: subtotal.number });
        sheet.addRow([]);
      } else blocks.push({ first, last });
    }
    if (!grouped && students.length) {
      sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: sheet.rowCount, column: sheet.columnCount } };
    }
    sheet.addRow([]).height = 8;
    const totalRow = sheet.addRow({ name: grouped ? 'TOTAL AMOUNT (all levels)' : 'TOTAL AMOUNT' });
    const countRow = sheet.addRow({ name: walkin ? 'NO. CLIENTS' : 'NO. STUDENTS' });
    const sumAcross = (column: string) => (grouped
      ? blocks.map((block) => `${letter(column)}${block.subtotalRow}`).join('+')
      : blocks.map((block) => `SUM(${letter(column)}${block.first}:${letter(column)}${block.last})`).join('+'));
    const columns: Totals['columns'] = {};
    for (const column of studioMoneyKeys) {
      const result = (grand.get(column) ?? 0) / 100;
      totalRow.getCell(column).value = students.length ? { formula: `ROUND(${sumAcross(column)},2)`, result } : 0;
      columns[column] = { letter: letter(column), result };
    }
    const filled = blocks.filter((block) => block.last >= block.first);
    countRow.getCell('jobOrder').value = filled.length
      ? { formula: filled.map((block) => `COUNTA(${letter('name')}${block.first}:${letter('name')}${block.last})`).join('+'), result: students.length }
      : 0;
    countRow.getCell('jobOrder').numFmt = '0';
    for (const { key: column } of studioCatalog) {
      const count = students.filter((student) => column in figuresOf(student).studio).length;
      const cell = countRow.getCell(column);
      cell.value = filled.length
        ? { formula: filled.map((block) => `COUNT(${letter(column)}${block.first}:${letter(column)}${block.last})`).join('+'), result: count }
        : 0;
      cell.numFmt = '0';
    }
    styleTotals(totalRow, sheet.columnCount);
    styleTotals(countRow, sheet.columnCount);
    sheet.addRow([]);
    sheet.addRow({ name: 'Studio part only: MUA charges and the money that paid them are on the MUA & SHARES page. 2ND PAYMENT ONWARD: every payment after the first. ADDITIONAL PAYMENT = the Studio add-ons bought. TOTAL PAYMENT RECEIVED = payments less refunds.' })
      .font = { italic: true };
    return { sheet: title, row: totalRow.number, countCell: `${letter('jobOrder')}${countRow.number}`, count: students.length, columns };
  };

  const bySchool = new Map<string, StudentExcelRow[]>();
  for (const row of rows) {
    const key = row.level === 'walkin' ? WALKIN_SCHOOL : row.schoolId || '';
    bySchool.set(key, [...(bySchool.get(key) ?? []), row]);
  }
  const schoolKeys = [...bySchool.keys()].sort((a, b) => {
    if (a === WALKIN_SCHOOL || b === WALKIN_SCHOOL) return Number(a === WALKIN_SCHOOL) - Number(b === WALKIN_SCHOOL);
    const first = (key: string) => bySchool.get(key)?.[0];
    return (first(a)?.schoolCode || first(a)?.schoolName || '').localeCompare(first(b)?.schoolCode || first(b)?.schoolName || '');
  });
  const schoolLabel = (key: string) => {
    const sample = bySchool.get(key)?.[0];
    const walkin = key === WALKIN_SCHOOL;
    return {
      walkin,
      code: walkin ? 'WALK-IN' : sample?.schoolCode || sample?.schoolName || 'SCHOOL',
      name: walkin ? 'Walk-in clients' : sample?.schoolName || 'School',
    };
  };
  const studioTotals = schoolKeys.map((key) => {
    const { walkin, code, name } = schoolLabel(key);
    return { code, name, result: writeStudioSheet(sheetName(`${code} STUDIO`, used), bySchool.get(key) ?? [], walkin, !walkin) };
  });

  // ---- Who gets each MUA charge ------------------------------------------------------------
  // The artist whose completion (MUA station) was for it; else the MUA team when it is shared money
  // (wardrobe, or makeup while the station was off); else nobody has done it yet.
  const chargeName = (key: string) => (key.startsWith('package:') ? packageById.get(key.slice(8))?.name : addOnById.get(key.slice(6))?.name) ?? 'MUA charge';
  const linesByJob = new Map<string, MuaPayoutLine[]>();
  for (const line of artistData?.lines ?? []) linesByJob.set(line.jobId, [...(linesByJob.get(line.jobId) ?? []), line]);
  const sharedByJob = new Map<string, Set<string>>();
  for (const line of artistData?.shared ?? []) {
    sharedByJob.set(line.jobId, new Set([...(sharedByJob.get(line.jobId) ?? []), line.item.trim().toLowerCase()]));
  }
  const credits: Credit[] = [];
  const creditsOf = new Map<StudentExcelRow, Credit[]>();
  for (const row of rows) {
    const f = figuresOf(row);
    const lines = row.id ? linesByJob.get(row.id) ?? [] : [];
    const claimed = new Map<string, MuaPayoutLine>();
    // First by what each completion says it was for, then by the service's name.
    for (const line of lines) {
      for (const source of line.sources ?? []) {
        const key = source.startsWith('package:') ? source : `addon:${source.replace(/^add_on:/, '')}`;
        if (key in f.mua && !claimed.has(key)) claimed.set(key, line);
      }
    }
    const used = new Set(claimed.values());
    for (const line of lines.filter((item) => !used.has(item))) {
      const key = Object.keys(f.mua).find((charge) => !claimed.has(charge) && chargeName(charge).trim().toLowerCase() === line.service.trim().toLowerCase());
      if (key) claimed.set(key, line);
    }
    const shared = row.id ? sharedByJob.get(row.id) : undefined;
    const mine: Credit[] = Object.entries(f.mua).map(([charge, billed]) => {
      const line = claimed.get(charge);
      const name = chargeName(charge);
      const who = line ? line.artistName || 'Artist' : shared?.has(name.trim().toLowerCase()) ? MUA_TEAM : NOT_DONE;
      return { who, row, charge, name, billed, share: f.shares[charge] ?? 0, line };
    });
    creditsOf.set(row, mine);
    credits.push(...mine);
  }
  credits.sort((a, b) => a.who.localeCompare(b.who) || (a.line?.completedAt ?? '').localeCompare(b.line?.completedAt ?? '')
    || a.row.name.localeCompare(b.row.name));
  /** The ARTIST cell of a client: everyone who gets part of their MUA money. */
  const artistsOf = (row: StudentExcelRow) => [...new Set((creditsOf.get(row) ?? []).map((credit) => credit.who))].join(' · ');

  // ---- MUA & SHARES page -------------------------------------------------------------------
  const muaTitle = sheetName('MUA & SHARES', used);
  const mua = workbook.addWorksheet(muaTitle, {
    views: [{ state: 'frozen', xSplit: 6, ySplit: 1 }],
    properties: { tabColor: { argb: MUA_FILL } },
  });
  const muaCatalog = [...muaPackages, ...muaAddOns];
  mua.columns = [
    { key: 'date', header: 'DATE OF PICTORIAL / EVENT\n(or registered, with time)', width: 20, style: { numFmt: DAY_FORMAT } },
    { key: 'jobOrder', header: 'STUDIO #', width: 12, style: { numFmt: '@' } },
    { key: 'school', header: 'SCHOOL / CLIENT TYPE', width: 16 },
    { key: 'course', header: 'COURSE / SESSION', width: 14 },
    { key: 'name', header: 'NAME', width: 32 },
    { key: 'artist', header: 'ARTIST\n(who did the makeup)', width: 24 },
    ...muaCatalog,
    ...MUA_MONEY.map((column) => ({ ...column, width: 18, style: peso })),
  ];
  const muaKeys = new Set([...muaCatalog.map(({ key }) => key), ...MUA_MONEY.map(({ key }) => key)]);
  styleHeader(mua, 6, muaKeys, 90);
  mua.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' };
  mua.headerFooter.oddFooter = `&L${STUDIO_INFO.name} · MUA & shares · ${period}&RPage &P of &N`;
  const muaLetter = (key: string) => mua.getColumn(key).letter;
  const muaMoneyKeys = [...muaCatalog.map(({ key }) => key), ...MUA_MONEY.map(({ key }) => key)];
  const muaGrand = new Map<string, number>();
  const muaSubtotals: number[] = [];
  let muaClients = 0;
  for (const key of schoolKeys) {
    const clients = (bySchool.get(key) ?? []).filter((row) => figuresOf(row).muaBilled > 0)
      .sort((a, b) => a.course.localeCompare(b.course) || a.name.localeCompare(b.name));
    if (!clients.length) continue;
    const { code, name } = schoolLabel(key);
    mua.addRow({ school: code, name: name.toUpperCase() }).font = { bold: true, size: 12 };
    const first = mua.rowCount + 1;
    const amounts = new Map<string, number>();
    for (const client of clients) {
      const f = figuresOf(client);
      const inRow: Record<string, number> = { ...f.mua };
      for (const { key: column } of MUA_MONEY) inRow[column] = f[column as MuaMoneyKey];
      for (const [column, cents] of Object.entries(inRow)) {
        amounts.set(column, (amounts.get(column) ?? 0) + cents);
        muaGrand.set(column, (muaGrand.get(column) ?? 0) + cents);
      }
      const row = mua.addRow({
        date: dateOf(client).value, jobOrder: client.jobOrder, school: code, course: client.course, name: client.name,
        artist: artistsOf(client),
        ...Object.fromEntries(Object.entries(inRow).map(([column, cents]) => [column, cents / 100])),
      });
      row.getCell('date').numFmt = dateOf(client).numFmt;
      const at = (column: string) => row.getCell(column).address;
      if (muaCatalog.length) {
        row.getCell('muaBilled').value = {
          formula: `ROUND(SUM(${muaLetter(muaCatalog[0].key)}${row.number}:${muaLetter(muaCatalog[muaCatalog.length - 1].key)}${row.number}),2)`,
          result: f.muaBilled / 100,
        };
      }
      row.getCell('muaToCollect').value = { formula: `MAX(0,ROUND(${at('muaBilled')}-${at('muaCollected')},2))`, result: f.muaToCollect / 100 };
      row.getCell('team').value = { formula: `ROUND(${at('muaBilled')}-${at('share')},2)`, result: f.team / 100 };
      // Which add-ons carry the share, as a note on the cell.
      const shared = Object.entries(f.shares).map(([column, cents]) => `${addOnById.get(column.slice(6))?.name ?? 'Add-on'}: ${formatCurrency(cents / 100, { exact: true })}`);
      if (shared.length) row.getCell('share').note = `Studio share · ${shared.join(' · ')}`;
    }
    const last = mua.rowCount;
    muaClients += clients.length;
    const subtotal = mua.addRow({ name: `${code} SUBTOTAL (${clients.length})` });
    for (const column of muaMoneyKeys) {
      subtotal.getCell(column).value = { formula: `ROUND(SUM(${muaLetter(column)}${first}:${muaLetter(column)}${last}),2)`, result: (amounts.get(column) ?? 0) / 100 };
    }
    subtotal.font = { bold: true };
    subtotal.eachCell((cell) => { cell.border = { top: { style: 'thin' } }; });
    muaSubtotals.push(subtotal.number);
    mua.addRow([]);
  }
  mua.addRow([]).height = 8;
  const muaTotal = mua.addRow({ name: 'TOTAL MUA' });
  const muaColumns: Totals['columns'] = {};
  for (const column of muaMoneyKeys) {
    const result = (muaGrand.get(column) ?? 0) / 100;
    muaTotal.getCell(column).value = muaSubtotals.length
      ? { formula: `ROUND(${muaSubtotals.map((row) => `${muaLetter(column)}${row}`).join('+')},2)`, result } : 0;
    muaColumns[column] = { letter: muaLetter(column), result };
  }
  const muaCount = mua.addRow({ name: 'NO. CLIENTS WITH MUA' });
  muaCount.getCell('jobOrder').value = muaClients;
  muaCount.getCell('jobOrder').numFmt = '0';
  styleTotals(muaTotal, mua.columnCount);
  styleTotals(muaCount, mua.columnCount);

  // MUA COLLECTED / shares explained under the clients.
  mua.addRow([]);
  mua.addRow({ name: 'ARTIST: who did the makeup (MUA station), "MUA team (shared)" for wardrobe or makeup while the MUA station was off, "Not done yet" when no artist has finished it. MUA COLLECTED: each payment covers the MUA charges first, then Studio. STUDIO SHARE: the share set on each MUA add-on when it was sold (orders sold before shares were set use the share now). MUA TEAM SHARE = MUA BILLED − STUDIO SHARE. MUA services are never discounted. Who gets the money: MUA BY ARTIST sheet; shares per add-on: SHARES BY ADD-ON sheet.' })
    .font = { italic: true };

  // ---- MUA BY ARTIST: who did whose makeup, and who gets the money -------------------------
  const artistTitle = sheetName('MUA BY ARTIST', used);
  const artistSheet = workbook.addWorksheet(artistTitle, { properties: { tabColor: { argb: MUA_FILL } } });
  artistSheet.columns = [
    { key: 'who', width: 28 }, { key: 'done', width: 20 }, { key: 'jobOrder', width: 12, style: { numFmt: '@' } },
    { key: 'client', width: 32 }, { key: 'school', width: 16 }, { key: 'service', width: 30 },
    { key: 'billed', width: 16, style: peso }, { key: 'share', width: 16, style: peso }, { key: 'theirs', width: 18, style: peso },
    { key: 'paid', width: 22 }, { key: 'payout', width: 14 },
  ];
  const purple = (row: Row) => row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MUA_FILL } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  artistSheet.getCell('A1').value = 'WHO GETS THE MUA MONEY';
  artistSheet.getCell('A1').font = { bold: true, size: 14 };
  artistSheet.getCell('A2').value = `Job orders dated ${period}. Each MUA charge goes to the artist who did it at the MUA station; the studio keeps its share.`;
  const whoHead = artistSheet.getRow(4);
  whoHead.values = ['WHO GETS IT', 'SERVICES', 'CLIENTS', '', '', '', 'BILLED', 'STUDIO SHARE', 'THEIR SHARE', 'SERVICES PAID OUT (MUA Payouts)'];
  whoHead.height = 34;
  purple(whoHead);
  const people = [...new Set(credits.map((credit) => credit.who))].sort((a, b) => {
    const rank = (who: string) => (who === MUA_TEAM ? 1 : who === NOT_DONE ? 2 : 0);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  const detailFirst = 5 + people.length + 4;
  const whoFirst = 5;
  // The summary lines add up the detail lines below (SUMIF on WHO), so both always agree.
  const detailLast = detailFirst + credits.length - 1;
  const sumIf = (letter: string, at: number) => credits.length
    ? `ROUND(SUMIF($A$${detailFirst}:$A$${detailLast},$A$${at},${letter}$${detailFirst}:${letter}$${detailLast}),2)` : '0';
  for (const who of people) {
    const mine = credits.filter((credit) => credit.who === who);
    const line = artistSheet.addRow({ who });
    const at = line.number;
    line.getCell('done').value = { formula: credits.length ? `COUNTIF($A$${detailFirst}:$A$${detailLast},$A$${at})` : '0', result: mine.length };
    line.getCell('jobOrder').value = new Set(mine.map((credit) => credit.row)).size;
    line.getCell('jobOrder').numFmt = '0';
    line.getCell('done').numFmt = '0';
    const billed = mine.reduce((total, credit) => total + credit.billed, 0);
    const share = mine.reduce((total, credit) => total + credit.share, 0);
    line.getCell('billed').value = { formula: sumIf('G', at), result: billed / 100 };
    line.getCell('share').value = { formula: sumIf('H', at), result: share / 100 };
    line.getCell('theirs').value = { formula: sumIf('I', at), result: (billed - share) / 100 };
    line.getCell('paid').value = mine.filter((credit) => credit.line?.payoutNo).length;
    line.getCell('paid').numFmt = '0';
    if (who === MUA_TEAM || who === NOT_DONE) line.getCell('who').font = { italic: true };
  }
  const whoLast = artistSheet.rowCount;
  const whoTotal = artistSheet.addRow({ who: 'TOTAL MUA' });
  const creditSum = (pick: (credit: Credit) => number) => credits.reduce((total, credit) => total + pick(credit), 0) / 100;
  for (const [key, result] of [['billed', creditSum((c) => c.billed)], ['share', creditSum((c) => c.share)], ['theirs', creditSum((c) => c.billed - c.share)]] as const) {
    const letter = artistSheet.getColumn(key).letter;
    whoTotal.getCell(key).value = people.length ? { formula: `ROUND(SUM(${letter}${whoFirst}:${letter}${whoLast}),2)`, result } : 0;
  }
  styleTotals(whoTotal, 10);
  for (let column = 1; column <= 10; column++) whoTotal.getCell(column).border = { top: { style: 'medium' }, bottom: { style: 'double' } };
  const whoCheck = artistSheet.addRow({ who: 'Check: BILLED − MUA & SHARES total (must be ₱0.00)' });
  whoCheck.font = { bold: true };
  whoCheck.getCell('billed').value = { formula: `ROUND(G${whoTotal.number}-${ref(muaTitle, `${muaColumns.muaBilled.letter}${muaTotal.number}`)},2)`, result: 0 };
  artistSheet.addRow([]);
  // Each charge: who did it, for whom, and what they get.
  const detailHead = artistSheet.addRow(['WHO GETS IT', 'DONE ON', 'STUDIO #', 'CLIENT', 'SCHOOL / CLIENT TYPE', 'SERVICE', 'BILLED', 'STUDIO SHARE', 'THEIR SHARE', 'CLIENT PAID THE MUA PART?', 'PAYOUT #']);
  detailHead.height = 34;
  purple(detailHead);
  if (detailHead.number + 1 !== detailFirst) throw new Error('MUA BY ARTIST layout');
  for (const credit of credits) {
    const f = figuresOf(credit.row);
    const done = credit.line?.completedAt ? new Date(credit.line.completedAt.replace(' ', 'T')) : null;
    const line = artistSheet.addRow({
      who: credit.who, jobOrder: credit.row.jobOrder, client: credit.row.name,
      school: credit.row.level === 'walkin' ? 'WALK-IN' : credit.row.schoolCode || credit.row.schoolName || '',
      service: credit.name, billed: credit.billed / 100, share: credit.share / 100,
      paid: f.muaToCollect ? `No: ${formatCurrency(f.muaToCollect / 100, { exact: true })} to collect` : 'Yes',
      payout: credit.line?.payoutNo || '',
    });
    if (done && Number.isFinite(done.getTime())) {
      const parts = Object.fromEntries(manilaParts.formatToParts(done).map(({ type, value }) => [type, Number(value)]));
      line.getCell('done').value = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute));
      line.getCell('done').numFmt = TIME_FORMAT;
    }
    line.getCell('theirs').value = { formula: `ROUND(G${line.number}-H${line.number},2)`, result: (credit.billed - credit.share) / 100 };
  }
  if (credits.length) artistSheet.autoFilter = { from: { row: detailHead.number, column: 1 }, to: { row: artistSheet.rowCount, column: 11 } };
  artistSheet.views = [{ state: 'frozen', ySplit: 4 }];
  artistSheet.addRow([]);
  artistSheet.addRow({ who: 'BILLED: the price on the job order. MUA Payouts pay artists the price less the studio share, from their own records (with any adjustments made in MUA Performance). MUA team (shared): wardrobe, or makeup while the MUA station was off, split by the team. Not done yet: no artist has finished it at the MUA station.' })
    .font = { italic: true };
  artistSheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  artistSheet.headerFooter.oddFooter = `&L${STUDIO_INFO.name} · MUA by artist · ${period}&RPage &P of &N`;

  // ---- SHARES BY ADD-ON: each MUA add-on sold, its studio share, and the split -------------
  const sharesTitle = sheetName('SHARES BY ADD-ON', used);
  const sharesSheet = workbook.addWorksheet(sharesTitle, {
    views: [{ state: 'frozen', ySplit: 1 }], properties: { tabColor: { argb: MUA_FILL } },
  });
  sharesSheet.columns = [
    { key: 'code', header: 'CODE', width: 14 }, { key: 'name', header: 'MUA ADD-ON', width: 34 },
    { key: 'price', header: 'PRICE NOW', width: 14, style: peso }, { key: 'shareNow', header: 'STUDIO SHARE NOW', width: 16, style: peso },
    { key: 'sold', header: 'SOLD', width: 10, style: { numFmt: '0' } }, { key: 'billed', header: 'BILLED', width: 16, style: peso },
    { key: 'share', header: 'STUDIO SHARE', width: 16, style: peso }, { key: 'team', header: 'MUA TEAM SHARE', width: 18, style: peso },
  ];
  sharesSheet.getRow(1).height = 34;
  purple(sharesSheet.getRow(1));
  const sold = new Map<string, { count: number; billed: number; share: number }>();
  for (const row of rows) {
    const f = figuresOf(row);
    for (const [column, billed] of Object.entries(f.mua)) {
      if (!column.startsWith('addon:')) continue;
      const found = sold.get(column) ?? { count: 0, billed: 0, share: 0 };
      found.count++;
      found.billed += billed;
      found.share += f.shares[column] ?? 0;
      sold.set(column, found);
    }
  }
  for (const [column, { count, billed, share }] of [...sold].sort((a, b) => b[1].billed - a[1].billed)) {
    const item = addOnById.get(column.slice(6));
    const line = sharesSheet.addRow({
      code: item?.code || '', name: item?.name ?? 'Add-on', price: item?.amount ?? 0, shareNow: item?.share ?? 0,
      sold: count, billed: billed / 100, share: share / 100,
    });
    line.getCell('team').value = { formula: `ROUND(F${line.number}-G${line.number},2)`, result: (billed - share) / 100 };
  }
  const soldLast = sharesSheet.rowCount;
  const soldTotal = sharesSheet.addRow({ name: 'TOTAL BY ADD-ON' });
  const soldSum = (pick: (item: { count: number; billed: number; share: number }) => number) => [...sold.values()].reduce((total, item) => total + pick(item), 0);
  for (const [key, result] of [['sold', soldSum((i) => i.count)], ['billed', soldSum((i) => i.billed) / 100], ['share', soldSum((i) => i.share) / 100],
    ['team', soldSum((i) => i.billed - i.share) / 100]] as const) {
    const letter = sharesSheet.getColumn(key).letter;
    soldTotal.getCell(key).value = soldLast >= 2 ? { formula: `ROUND(SUM(${letter}2:${letter}${soldLast}),2)`, result } : 0;
  }
  // Set apart like the other totals: gold, bold, ruled above and below.
  styleTotals(soldTotal, 8);
  for (let column = 1; column <= 8; column++) soldTotal.getCell(column).border = { top: { style: 'medium' }, bottom: { style: 'double' } };
  const soldCheck = sharesSheet.addRow({ name: 'Check: STUDIO SHARE − MUA & SHARES total studio share (must be ₱0.00)' });
  soldCheck.font = { bold: true };
  soldCheck.getCell('share').value = { formula: `ROUND(G${soldTotal.number}-${ref(muaTitle, `${muaColumns.share.letter}${muaTotal.number}`)},2)`, result: 0 };
  sharesSheet.addRow([]);
  sharesSheet.addRow({ name: 'STUDIO SHARE: as set on each add-on when it was sold (orders sold before shares were set use the share now). MUA packages have no share.' })
    .font = { italic: true };
  sharesSheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  sharesSheet.headerFooter.oddFooter = `&L${STUDIO_INFO.name} · Studio shares by MUA add-on · ${period}&RPage &P of &N`;

  // ---- EXPENSES ----------------------------------------------------------------------------
  const expenseTotals = writeExpensesSheet(workbook, sheetName('EXPENSES', used), expensesInRange(expenses, range), period);

  // ---- SUMMARY -----------------------------------------------------------------------------
  summary.columns = [
    { key: 'code', width: 14 }, { key: 'name', width: 44 }, { key: 'count', width: 10 },
    ...STUDIO_MONEY.map(({ key }) => ({ key, width: 18, style: peso })),
  ];
  summary.getCell('A1').value = `${STUDIO_INFO.name} · Owner Master List`;
  summary.getCell('A1').font = { bold: true, size: 14 };
  summary.getCell('A2').value = `Job orders dated ${period} (pictorial date, or registration date when there is none). Studio and MUA apart.`;
  summary.getCell('A3').value = `Exported ${stamp.format(now)}`;
  const studioHead = summary.getRow(5);
  studioHead.values = ['STUDIO', 'SCHOOL / CLIENTS', 'CLIENTS', ...STUDIO_MONEY.map(({ header }) => header)];
  studioHead.height = 34;
  studioHead.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: BLACK } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GOLD } };
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
  });
  const firstLine = 6;
  for (const { code, name, result } of studioTotals) {
    const line = summary.addRow({ code, name });
    line.getCell('count').value = { formula: ref(result.sheet, result.countCell), result: result.count };
    for (const { key } of STUDIO_MONEY) {
      const column = result.columns[key];
      line.getCell(key).value = { formula: ref(result.sheet, `${column.letter}${result.row}`), result: column.result };
    }
  }
  const lastLine = summary.rowCount;
  const grand = summary.addRow({ code: 'GRAND TOTAL' });
  for (const key of ['count', ...STUDIO_MONEY.map(({ key }) => key)]) {
    const column = summary.getColumn(key).letter;
    const result = Array.from({ length: lastLine - firstLine + 1 }, (_, index) => resultOf(summary.getRow(firstLine + index).getCell(key).value))
      .reduce((total, value) => total + value, 0);
    grand.getCell(key).value = lastLine >= firstLine ? { formula: `ROUND(SUM(${column}${firstLine}:${column}${lastLine}),2)`, result: round2(result) } : 0;
  }
  grand.font = { bold: true };
  grand.eachCell((cell) => { cell.border = { top: { style: 'medium' }, bottom: { style: 'double' } }; });
  const letterOf = (key: string) => summary.getColumn(key).letter;
  const atGrand = (key: StudioMoneyKey) => `${letterOf(key)}${grand.number}`;
  const grandOf = (key: StudioMoneyKey) => resultOf(grand.getCell(key).value);
  const amountColumn = 'full';
  const line = (code: string, name: string, formula: string | null, result: number, mua = false) => {
    const added = summary.addRow({ code, name });
    added.getCell(amountColumn).value = formula ? { formula, result: round2(result) } : round2(result);
    if (mua) added.getCell('code').font = { bold: true, color: { argb: MUA_FILL } };
    return added;
  };
  summary.addRow([]);
  summary.addRow({ code: 'STUDIO', name: 'Studio money (GRAND TOTAL above)' }).font = { bold: true, size: 12 };
  const cash = line('STUDIO', 'Studio cash collected (TOTAL PAYMENT RECEIVED)', atGrand('received'), grandOf('received'));
  const overpaid = rows.reduce((total, row) => total + figuresOf(row).overpaid, 0) / 100;
  line('STUDIO', 'Refund due: paid more than the Studio charges, still to give back', null, overpaid);

  summary.addRow([]);
  summary.addRow({ code: 'EXPENSES', name: 'Studio net after expenses' }).font = { bold: true, size: 12 };
  const spent = line('EXPENSES', `Less: expenses (${period}; EXPENSES sheet, ${expenseTotals.count})`, ref(expenseTotals.sheet, expenseTotals.cell), expenseTotals.total / 100);
  const studioNet = line('NET', 'STUDIO NET (Studio cash collected − expenses)',
    `ROUND(${letterOf(amountColumn)}${cash.number}-${letterOf(amountColumn)}${spent.number},2)`,
    resultOf(cash.getCell(amountColumn).value) - expenseTotals.total / 100);
  studioNet.font = { bold: true };
  studioNet.getCell(amountColumn).border = { top: { style: 'thin' }, bottom: { style: 'double' } };

  summary.addRow([]);
  summary.addRow({ code: 'MUA', name: `MUA & shares (MUA & SHARES sheet, ${muaClients} clients)` }).font = { bold: true, size: 12, color: { argb: MUA_FILL } };
  const muaRef = (key: MuaMoneyKey) => ref(muaTitle, `${muaColumns[key].letter}${muaTotal.number}`);
  for (const [key, name] of [
    ['muaBilled', 'MUA services billed'],
    ['muaCollected', 'MUA collected from clients'],
    ['muaToCollect', 'MUA still to collect'],
    ['share', 'Studio share of MUA add-ons'],
    ['team', 'MUA team share (billed − studio share)'],
  ] as const) line('MUA', name, muaRef(key), muaColumns[key].result, true);

  summary.addRow({ name: 'Who did whose makeup and what each artist gets: MUA BY ARTIST sheet. Studio share of each MUA add-on: SHARES BY ADD-ON sheet.' })
    .font = { italic: true, color: { argb: MUA_FILL } };
  if (cancelled.length) {
    const kept = cancelled.reduce((total, row) => total + row.payments.full + row.payments.additional + row.payments.down - (row.payments.refunded ?? 0), 0) / 100;
    summary.addRow([]);
    line('CANCELLED', `Cancelled job orders (${cancelled.length}): not listed, they owe nothing. Money they still hold after refunds:`, null, kept);
  }
  summary.addRow([]);
  summary.addRow({ name: 'Studio pages show only the Studio part: each payment covers the MUA charges first, then Studio. Charges with no revenue type count as Studio. 2ND PAYMENT ONWARD is every payment after the first; ADDITIONAL PAYMENT is the Studio add-ons bought; TOTAL PAYMENT RECEIVED is payments less refunds.' })
    .font = { italic: true };
  summary.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  summary.headerFooter.oddFooter = `&L${STUDIO_INFO.name} · Owner Master List · ${period}&RPage &P of &N`;
  return workbook;
}

export async function downloadOwnerMasterList(data: StudentExcelData, range: DateRange = {}) {
  const bytes = await excelBytes(buildOwnerMasterWorkbook(data, range));
  const file = new Blob([new Uint8Array(bytes)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const dates = range.from || range.to ? `_${range.from || 'start'}_to_${range.to || 'now'}` : '';
  downloadBlob(file, `StudioFlow-OwnerMasterList${dates}-${fileDay.format(new Date())}.xlsx`);
}
