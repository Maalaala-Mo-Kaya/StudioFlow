// School balance sheet (src/features/admin/balanceSheet.ts): grouping by school, level and section,
// paid / balance / status, the filters, and the Word and PDF files. Run: npm run test:balances
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runnerImport } from 'vite';
import { strFromU8, unzipSync } from 'fflate';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const { module: sheet } = await runnerImport(join(repo, 'src/features/admin/balanceSheet.ts'), { configFile: false, root: repo, logLevel: 'silent' });

const row = (name, level, section, due, paid, extra = {}) => ({
  id: name, level, levelName: level === 'shs' ? 'Senior High School' : 'College', schoolId: 'aclc', schoolName: 'ACLC College of Mandaue',
  schoolCode: 'ACLC', created: '2026-12-02 01:00:00.000Z', date: '', jobOrder: '00012', course: 'ABM', section, name, packageId: 'p',
  packageCode: 'A', packageAmount: due, addOns: {}, due, payments: { full: 0, additional: 0, down: paid, refunded: 0 }, ...extra,
});
const rows = [
  row('BORAGAY, MARGARETTE CORONEL', 'shs', 'AM21', 169500, 75000),
  row('ALTAMERO, SANSHA MARIE VERGARA', 'shs', 'AM21', 169500, 169500),
  row('ALOB, SHANNYL ERVINE MEJIAS', 'shs', 'AM21', 169500, 85000),
  row('MAGNO, JARRETH CHEVAN ELERIA', 'shs', 'AM21', 149500, 0),
  row('CRUZ, JUAN', 'shs', 'AM22', 149500, 75000),
  row('NO SECTION, KID', 'shs', '', 149500, 149500),
  row('DELA PAZ, ANA', 'college', 'BSIT-4A', 250000, 300000),
  row('OLD, ONE', 'shs', 'AM21', 149500, 0, { created: '2026-11-01 01:00:00.000Z' }),
  row('CANCELLED, ONE', 'shs', 'AM21', 149500, 0, { cancelled: true }),
  row('OTHER, SCHOOL', 'shs', 'X1', 149500, 0, { schoolId: 'usc', schoolName: 'University of San Carlos' }),
  { ...row('WALKIN, FAM', 'walkin', '', 100000, 0), schoolId: '__walkin' },
];
const base = { schoolId: '', range: {}, onlyBalance: false };

test('groups every school by level (College first, then SHS) and section, students by name', () => {
  const [aclc, usc] = sheet.balanceGroups({ rows }, base);
  assert.deepEqual([aclc.name, usc.name], ['ACLC College of Mandaue', 'University of San Carlos'], 'Walk-ins and cancelled orders are left out.');
  assert.deepEqual(aclc.levels.map((level) => level.name), ['College', 'Senior High School']);
  const shs = aclc.levels[1];
  assert.deepEqual(shs.sections.map((section) => section.name), ['AM21', 'AM22', 'NO SECTION']);
  assert.deepEqual(shs.sections[0].students.map((one) => one.name.split(',')[0]), ['ALOB', 'ALTAMERO', 'BORAGAY', 'MAGNO', 'OLD']);
});

test('paid, balance and status per student; totals per section, level and school', () => {
  const [aclc] = sheet.balanceGroups({ rows }, base);
  const am21 = aclc.levels[1].sections[0];
  const of = (name) => am21.students.find((one) => one.name.startsWith(name));
  assert.deepEqual([of('ALOB').paid, of('ALOB').balance, of('ALOB').status], [85000, 84500, 'BALANCE']);
  assert.deepEqual([of('ALTAMERO').balance, of('ALTAMERO').status], [0, 'PAID']);
  assert.equal(of('MAGNO').status, 'UNPAID');
  assert.equal(aclc.levels[0].sections[0].students[0].status, 'OVERPAID');
  assert.deepEqual([am21.count, am21.owing, am21.balance], [5, 4, 84500 + 94500 + 149500 + 149500]);
  assert.equal(aclc.count, 8);
  assert.equal(aclc.balance, aclc.levels.reduce((sum, level) => sum + level.balance, 0), 'An overpaid student is not a negative balance.');
});

test('filters: one school, a date range, only students with a balance', () => {
  assert.deepEqual(sheet.balanceGroups({ rows }, { ...base, schoolId: 'usc' }).map((school) => school.name), ['University of San Carlos']);
  const [onDay] = sheet.balanceGroups({ rows }, { ...base, schoolId: 'aclc', range: { from: '2026-12-02', to: '2026-12-02' } });
  assert.ok(!onDay.levels[1].sections[0].students.some((one) => one.name.startsWith('OLD')), 'Registered on another day.');
  const [owing] = sheet.balanceGroups({ rows }, { ...base, schoolId: 'aclc', onlyBalance: true });
  assert.ok(owing.levels.every((level) => level.sections.every((section) => section.students.every((one) => one.balance > 0))));
  assert.equal(owing.count, owing.owing);
});

test('the Word file lists every student with paid and balance under level and section', async () => {
  const file = await sheet.balanceSheetFile({ rows }, { ...base, schoolId: 'aclc', format: 'docx' });
  const document = strFromU8(unzipSync(new Uint8Array(await file.arrayBuffer()))['word/document.xml']);
  const text = document.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const part of ['ACLC COLLEGE OF MANDAUE', 'SENIOR HIGH SCHOOL', 'Section AM21', 'ALOB, SHANNYL ERVINE MEJIAS', '₱845.00', 'Balance', 'SECTION TOTAL']) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(!text.includes('Status') && !text.includes(' owe '), 'No status column.');
  assert.ok(document.includes('w:fill="000000"') && document.includes('w:val="D4AF37"'), 'Gold on black column headings.');
});

test('the PDF file is made, with the students in it', async () => {
  const file = await sheet.balanceSheetFile({ rows }, { ...base, schoolId: 'aclc', format: 'pdf' });
  const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  assert.ok(bytes.toString('latin1').includes('ALOB, SHANNYL ERVINE MEJIAS'));
});
