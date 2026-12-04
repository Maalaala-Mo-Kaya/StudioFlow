// School balance sheet (Admin → Export → "Balance sheet"): every student of a school, by level, then
// section, with their package, total, amount paid and balance, like the studio's paper list. A Word
// file (to edit) or a PDF (to print). Built from the same rows as the Overall Excel (/student-excel),
// without the Excel library. Cancelled orders and walk-in clients are left out.
import type { StudentExcelData, StudentExcelRow } from './studentExcel';
import { inRange, rangeLabel, type DateRange } from './exportRange';
import { STUDIO_INFO } from '../../constants/studio';
import { docxBlob, para, run, table, type Cell } from '../../utils/docx';
import { downloadBlob } from '../../utils/downloadBlob';
// This module is itself loaded only when a sheet is exported (useAdminData), so jsPDF stays out of the app's first load.
import { jsPDF } from 'jspdf';

export type BalanceFormat = 'pdf' | 'docx';
export interface BalanceOptions {
  /** One school's id, or '' for every school (each starts on a new page). */
  schoolId: string;
  range: DateRange;
  /** Only students who still owe something. */
  onlyBalance: boolean;
  format: BalanceFormat;
}

type Status = 'PAID' | 'BALANCE' | 'UNPAID' | 'OVERPAID';
interface Student { name: string; jobOrder: string; course: string; packageCode: string; due: number; paid: number; balance: number; status: Status }
interface Totals { count: number; due: number; paid: number; balance: number; owing: number }
interface Section extends Totals { name: string; students: Student[] }
interface Level extends Totals { name: string; sections: Section[] }
interface School extends Totals { name: string; levels: Level[] }

const LEVEL_ORDER = ['college', 'shs'];
const empty = (): Totals => ({ count: 0, due: 0, paid: 0, balance: 0, owing: 0 });
const add = (into: Totals, from: Totals | Student) => {
  if ('status' in from) {
    into.count += 1;
    into.due += from.due;
    into.paid += from.paid;
    into.balance += Math.max(0, from.balance);
    if (from.balance > 0) into.owing += 1;
  } else {
    into.count += from.count; into.due += from.due; into.paid += from.paid; into.balance += from.balance; into.owing += from.owing;
  }
};
const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

function student(row: StudentExcelRow): Student {
  const paid = row.payments.full + row.payments.additional + row.payments.down - (row.payments.refunded ?? 0);
  const balance = row.due - paid;
  const status: Status = balance < 0 ? 'OVERPAID' : balance === 0 ? 'PAID' : paid <= 0 ? 'UNPAID' : 'BALANCE';
  return { name: row.name, jobOrder: row.jobOrder, course: row.course, packageCode: row.packageCode, due: row.due, paid, balance, status };
}

/** The schools, levels and sections of the sheet, with their totals. */
export function balanceGroups(data: Pick<StudentExcelData, 'rows'>, options: Omit<BalanceOptions, 'format'>): School[] {
  const rows = data.rows.filter((row) => !row.cancelled && row.schoolId && row.schoolId !== '__walkin'
    && (!options.schoolId || row.schoolId === options.schoolId) && inRange(row, options.range));
  const schools = new Map<string, { name: string; levels: Map<string, { name: string; key: string; sections: Map<string, Student[]> }> }>();
  for (const row of rows) {
    const one = student(row);
    if (options.onlyBalance && one.balance <= 0) continue;
    const school = schools.get(row.schoolId!) ?? { name: row.schoolName || row.schoolCode || 'School', levels: new Map() };
    schools.set(row.schoolId!, school);
    const level = school.levels.get(row.level) ?? { name: row.levelName || row.level, key: row.level, sections: new Map() };
    school.levels.set(row.level, level);
    const section = (row.section || '').trim() || 'NO SECTION';
    level.sections.set(section, [...(level.sections.get(section) ?? []), one]);
  }
  const levelRank = (key: string) => (LEVEL_ORDER.includes(key) ? LEVEL_ORDER.indexOf(key) : LEVEL_ORDER.length);
  return [...schools.values()].sort((a, b) => byName(a.name, b.name)).map((school) => {
    const levels = [...school.levels.values()]
      .sort((a, b) => levelRank(a.key) - levelRank(b.key) || byName(a.name, b.name))
      .map((level) => {
        const sections = [...level.sections.entries()]
          .sort(([a], [b]) => (a === 'NO SECTION' ? 1 : b === 'NO SECTION' ? -1 : byName(a, b)))
          .map(([name, students]) => {
            const totals = empty();
            const sorted = [...students].sort((a, b) => byName(a.name, b.name));
            for (const one of sorted) add(totals, one);
            return { name, students: sorted, ...totals };
          });
        const totals = empty();
        for (const section of sections) add(totals, section);
        return { name: level.name, sections, ...totals };
      });
    const totals = empty();
    for (const level of levels) add(totals, level);
    return { name: school.name, levels, ...totals };
  });
}

const peso = (centavos: number) => `₱${(centavos / 100).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "₱" isn't in the PDF's built-in fonts: the PDF writes "P". */
const pesoPdf = (centavos: number) => peso(centavos).replace('₱', 'P');
const statusText = (one: Student) => (one.status === 'OVERPAID' ? `OVERPAID ${peso(-one.balance)}` : one.status);
const summary = (totals: Totals, money: (centavos: number) => string) =>
  `${totals.count} student${totals.count === 1 ? '' : 's'} · total ${money(totals.due)} · paid ${money(totals.paid)} · balance ${money(totals.balance)}`
  + ` · ${totals.owing} with a balance`;
const stamp = () => new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(new Date());

// ---------- Word ----------

function toDocx(schools: School[], options: BalanceOptions): Blob {
  const parts: string[] = [];
  const widths = [450, 850, 2900, 850, 850, 1350, 1350, 1480];
  schools.forEach((school, index) => {
    parts.push(para(run(school.name.toUpperCase(), { bold: true, size: 32 }), { after: 0, pageBreak: index > 0 }));
    parts.push(para(run(`Student balances · ${rangeLabel(options.range)}${options.onlyBalance ? ' · students with a balance only' : ''}`, { size: 20, color: '555555' }), { after: 0 }));
    parts.push(para(run(`${STUDIO_INFO.name} · printed ${stamp()}`, { size: 16, color: '777777', italic: true }), { after: 80 }));
    parts.push(para(run(summary(school, peso), { bold: true, size: 20 }), { after: 160 }));
    for (const level of school.levels) {
      parts.push(para(run(level.name.toUpperCase(), { bold: true, size: 26, color: '7A5C12' }), { before: 200, after: 40, keepNext: true }));
      parts.push(para(run(summary(level, peso), { size: 18, color: '555555' }), { after: 80, keepNext: true }));
      for (const section of level.sections) {
        parts.push(para(run(`Section ${section.name}`, { bold: true, size: 22 }) + run(`   ${summary(section, peso)}`, { size: 16, color: '555555' }),
          { before: 120, after: 40, keepNext: true }));
        const rows: (string | Cell)[][] = section.students.map((one, i) => [
          String(i + 1),
          one.jobOrder || '—',
          one.name,
          one.course,
          one.packageCode || '—',
          peso(one.due),
          peso(one.paid),
          one.balance > 0
            ? { text: `${peso(one.balance)}\n${one.status}`, bold: true, color: 'B91C1C', fill: 'FDECEC' }
            : { text: statusText(one), bold: true, color: one.status === 'OVERPAID' ? 'B45309' : '15803D' },
        ]);
        rows.push([{ text: '' }, { text: '' }, { text: 'SECTION TOTAL', bold: true }, '', '', { text: peso(section.due), bold: true },
          { text: peso(section.paid), bold: true }, { text: peso(section.balance), bold: true, color: section.balance ? 'B91C1C' : undefined }]);
        parts.push(table(['#', 'JO №', 'Student', 'Course', 'Package', 'Total', 'Paid', 'Balance'], rows, widths, [5, 6, 7]));
      }
    }
  });
  if (!schools.length) parts.push(para(run('No students match these choices.', { italic: true, size: 22 })));
  return docxBlob(parts.join(''));
}

// ---------- PDF (letter, portrait) ----------

async function toPdf(schools: School[], options: BalanceOptions): Promise<Blob> {
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const left = 36;
  const bottom = 792 - 40;
  const columns = [
    { title: '#', width: 20, right: false }, { title: 'JO No.', width: 38, right: false }, { title: 'Student', width: 170, right: false },
    { title: 'Course', width: 48, right: false }, { title: 'Package', width: 44, right: false },
    { title: 'Total', width: 68, right: true }, { title: 'Paid', width: 68, right: true },
    { title: 'Balance', width: 84, right: true },
  ];
  let y = 0;
  let heading = '';
  const newPage = (first: boolean) => {
    if (!first) doc.addPage();
    y = 40;
    if (heading && !first) {
      doc.setFont('helvetica', 'italic').setFontSize(8).setTextColor(110);
      doc.text(`${heading} (continued)`, left, y);
      y += 14;
    }
  };
  const room = (height: number) => { if (y + height > bottom) newPage(false); };
  const headerRow = () => {
    room(30);
    doc.setFillColor(243, 231, 196).rect(left, y - 10, 540, 14, 'F');
    doc.setFont('helvetica', 'bold').setFontSize(8).setTextColor(20);
    let x = left;
    for (const column of columns) {
      doc.text(column.title, column.right ? x + column.width - 4 : x + 3, y, { align: column.right ? 'right' : 'left' });
      x += column.width;
    }
    y += 12;
  };
  const row = (cells: string[], o: { bold?: boolean; balanceColor?: [number, number, number]; fill?: [number, number, number] } = {}) => {
    const lines = cells.map((text, i) => doc.splitTextToSize(text, columns[i].width - 6) as string[]);
    const height = Math.max(...lines.map((l) => l.length)) * 9 + 4;
    if (y + height > bottom) { newPage(false); headerRow(); }
    if (o.fill) doc.setFillColor(...o.fill).rect(left, y - 8, 540, height, 'F');
    let x = left;
    lines.forEach((text, i) => {
      const balance = i === columns.length - 1;
      doc.setFont('helvetica', o.bold || balance ? 'bold' : 'normal').setFontSize(8);
      if (balance && o.balanceColor) doc.setTextColor(...o.balanceColor); else doc.setTextColor(20);
      doc.text(text, columns[i].right ? x + columns[i].width - 4 : x + 3, y, { align: columns[i].right ? 'right' : 'left' });
      x += columns[i].width;
    });
    doc.setDrawColor(200).line(left, y + height - 8, left + 540, y + height - 8);
    y += height;
  };

  newPage(true);
  schools.forEach((school, index) => {
    if (index > 0) newPage(false);
    heading = school.name.toUpperCase();
    doc.setFont('helvetica', 'bold').setFontSize(15).setTextColor(20).text(school.name.toUpperCase(), left, y);
    y += 16;
    doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(90)
      .text(`Student balances · ${rangeLabel(options.range)}${options.onlyBalance ? ' · students with a balance only' : ''} · ${STUDIO_INFO.name} · printed ${stamp()}`, left, y);
    y += 14;
    doc.setFont('helvetica', 'bold').setFontSize(9).setTextColor(20).text(summary(school, pesoPdf), left, y);
    y += 20;
    for (const level of school.levels) {
      room(60);
      heading = `${school.name.toUpperCase()} · ${level.name.toUpperCase()}`;
      doc.setFont('helvetica', 'bold').setFontSize(12).setTextColor(122, 92, 18).text(level.name.toUpperCase(), left, y);
      y += 12;
      doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(90).text(summary(level, pesoPdf), left, y);
      y += 16;
      for (const section of level.sections) {
        room(50);
        heading = `${school.name.toUpperCase()} · ${level.name.toUpperCase()} · SECTION ${section.name}`;
        doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(20).text(`Section ${section.name}`, left, y);
        doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(90).text(summary(section, pesoPdf), left + 90, y);
        y += 14;
        headerRow();
        section.students.forEach((one, i) => {
          const owes = one.balance > 0;
          row([String(i + 1), one.jobOrder || '-', one.name, one.course, one.packageCode || '-',
            pesoPdf(one.due), pesoPdf(one.paid), owes ? `${pesoPdf(one.balance)} ${one.status}` : statusText(one).replace('₱', 'P')], {
            balanceColor: owes ? [185, 28, 28] : one.status === 'OVERPAID' ? [180, 83, 9] : [21, 128, 61],
            fill: owes ? [253, 236, 236] : undefined,
          });
        });
        row(['', '', 'SECTION TOTAL', '', '', pesoPdf(section.due), pesoPdf(section.paid), pesoPdf(section.balance)], {
          bold: true, balanceColor: section.balance ? [185, 28, 28] : [20, 20, 20],
        });
        y += 10;
      }
    }
  });
  if (!schools.length) doc.setFont('helvetica', 'italic').setFontSize(11).text('No students match these choices.', left, y);
  // Page numbers.
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal').setFontSize(7).setTextColor(130).text(`Page ${page} of ${pages}`, 612 - 36, 792 - 20, { align: 'right' });
  }
  return doc.output('blob');
}

/** The sheet as a file (PDF or Word). */
export async function balanceSheetFile(data: Pick<StudentExcelData, 'rows'>, options: BalanceOptions): Promise<Blob> {
  const schools = balanceGroups(data, options);
  return options.format === 'pdf' ? toPdf(schools, options) : toDocx(schools, options);
}

export async function downloadBalanceSheet(data: Pick<StudentExcelData, 'rows'>, options: BalanceOptions, label: string) {
  const file = await balanceSheetFile(data, options);
  const what = (label || 'AllSchools').replace(/[^A-Za-z0-9-]+/g, '');
  const dates = options.range.from || options.range.to ? `_${options.range.from || 'start'}_to_${options.range.to || 'now'}` : '';
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  downloadBlob(file, `StudioFlow-Balances-${what}${dates}-${day}.${options.format}`);
}
