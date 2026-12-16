import { STUDIO_INFO } from '../constants/studio.ts';
import type { AddOn, Organization, Package, PaymentRecord, RefundRecord, Registration } from '../types/index.ts';
import { buildAudit, type AuditData, type AuditGroup } from '../features/admin/auditData.ts';
import { buildAuditWorkbook } from '../features/admin/auditWorkbook.ts';
import { buildStudentWorkbook, type DateRange, type OverallScope, type StudentExcelData } from '../features/admin/studentExcel.ts';
import { buildMuaExportWorkbook, type MuaExportReport } from '../features/admin/muaPerformanceExport.ts';
import { buildDayCloseWorkbook } from '../features/cashier/dayCloseWorkbook.ts';
import type { DayCloseReport } from '../features/cashier/dayClose.ts';
import { buildRegistrationsCsv } from '../utils/csv.ts';
import { revenueTerms } from '../utils/revenue.ts';
import type { OwnerFileGroup, OwnerGroup, OwnerPeriod, OwnerPeriodId, OwnerRequestKind, OwnerSummary } from './ownerTypes.ts';
import { excelBytes } from '../utils/excelBytes.ts';
import { expensesTotal } from '../features/expenses/expenseTotals.ts';
import type { Expense } from '../features/expenses/expenses.ts';

// The owner's figures and files, built on the studio PC by the owner sync (scripts/owner-sync, which
// loads this file through Vite). Everything comes from the same code as Admin → Analytics and the
// Admin exports, so the owner's numbers and files are the admin's, to the centavo.

const MANILA_MS = 8 * 3600_000;
export const manilaDay = (now = Date.now()) => new Date(now + MANILA_MS).toISOString().slice(0, 10);
/** Manila midnight of a day as PocketBase stores datetimes ("2026-11-28 16:00:00.000Z"). */
export const dayStartUtc = (day: string) => new Date(Date.parse(`${day}T00:00:00+08:00`)).toISOString().replace('T', ' ');
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** What the sync reads from StudioFlow, with the same queries as the Admin screens. */
export interface OwnerSource {
  registrations: Registration[];
  payments: PaymentRecord[];
  refunds: RefundRecord[];
  organizations: Organization[];
  packages: Package[];
  addOns: AddOn[];
  dayClose: DayCloseReport;
  /** Every expense (GET /api/studioflow/expenses), for Expenses and Studio net after expenses. */
  expenses?: readonly Expense[];
  /** Job orders whose saved figures differ from their receipts (GET /api/studioflow/ledger-check). */
  ledgerMismatches?: number;
}

const group = (item: AuditGroup): OwnerGroup => ({
  code: item.code, name: item.name, count: item.count, billed: item.billed, collected: item.collected, discount: item.discount,
  balance: item.balance, held: item.held, muaBilled: item.muaBilled, muaCollected: item.muaCollected, muaBalance: item.muaBalance,
});
const active = (item: AuditGroup) => Boolean(item.count || item.billed || item.collected || item.discount || item.balance || item.held
  || item.muaBilled || item.muaCollected);

export function periodStarts(now = Date.now()): Record<OwnerPeriodId, { label: string; since?: string; from?: string }> {
  const day = manilaDay(now);
  const month = day.slice(0, 8) + '01';
  return {
    today: { label: 'Today', since: dayStartUtc(day), from: day },
    month: { label: 'This Month', since: dayStartUtc(month), from: month },
    all: { label: 'All Time' },
  };
}

function audit(source: OwnerSource, since?: string): AuditData {
  return buildAudit(source.registrations, source.payments, source.refunds, since,
    { organizations: source.organizations, packages: source.packages, addOns: source.addOns });
}

export function buildSummary(source: OwnerSource, now = Date.now()): OwnerSummary {
  const starts = periodStarts(now);
  const periods = Object.fromEntries((Object.keys(starts) as OwnerPeriodId[]).map((id) => {
    const data = audit(source, starts[id].since);
    const period: OwnerPeriod = {
      id, label: starts[id].label, since: starts[id].since, totals: data.totals,
      balanced: data.ordersBalanced && data.paymentsBalanced,
      bySchool: data.bySchool.filter(active).map(group), byPackage: data.byPackage.filter(active).map(group),
      // Same rule as the Admin → Analytics cards: counted expenses from the period's first day.
      ...(source.expenses ? { expenses: expensesTotal(source.expenses, starts[id].from ?? '') } : {}),
    };
    return [id, period];
  })) as Record<OwnerPeriodId, OwnerPeriod>;
  return {
    studio: STUDIO_INFO.name, builtAt: new Date(now).toISOString(), day: manilaDay(now), periods, dayClose: source.dayClose,
    unallocatedOrders: source.registrations.filter((reg) => reg.status !== 'cancelled' && revenueTerms(reg).unallocated > 0).length,
    counts: { registrations: source.registrations.length, payments: source.payments.length, refunds: source.refunds.length },
    ...(source.ledgerMismatches !== undefined ? { ledgerMismatches: source.ledgerMismatches } : {}),
  };
}

/**
 * One file the owner can download. `fingerprint` is everything the file is made from (not the time
 * it is made), so the sync rebuilds and uploads a file only when its contents would change.
 */
export interface OwnerFileSpec {
  key: string;
  group: OwnerFileGroup;
  title: string;
  period: string;
  fileName: string;
  mime: string;
  fingerprint: string;
  build: () => Promise<Uint8Array>;
}

const bytesOf = excelBytes;

function auditFile(source: OwnerSource, key: string, label: string, since: string | undefined, name: string, now: number): OwnerFileSpec {
  const data = audit(source, since);
  return {
    key, group: 'audit', title: 'Audit Export', period: label, mime: XLSX,
    fileName: `StudioFlow-Audit-${name}-${manilaDay(now)}.xlsx`,
    fingerprint: JSON.stringify(['audit', since ?? '', data]),
    build: () => bytesOf(buildAuditWorkbook(data, { label, since }, new Date(now))),
  };
}

function overallFile(excel: StudentExcelData, key: string, title: string, scope: OverallScope, range: DateRange, period: string, name: string, now: number): OwnerFileSpec {
  return {
    key, group: 'overall', title, period, mime: XLSX,
    fileName: `StudioFlow-Overall-${name}-${manilaDay(now)}.xlsx`,
    fingerprint: JSON.stringify(['overall', scope, range, excel]),
    build: () => bytesOf(buildStudentWorkbook(excel, scope, range, new Date(now))),
  };
}

/** Admin → Export → Owner master list (Studio and MUA apart), from the same data as the Overall Excel. */
function ownerMasterFile(excel: StudentExcelData, key: string, range: DateRange, period: string, name: string, now: number): OwnerFileSpec {
  return {
    key, group: 'overall', title: 'Owner master list · Studio and MUA apart', period, mime: XLSX,
    fileName: `StudioFlow-OwnerMasterList-${name}-${manilaDay(now)}.xlsx`,
    fingerprint: JSON.stringify(['owner-master', range, excel]),
    build: async () => {
      const { buildOwnerMasterWorkbook } = await import('../features/admin/ownerMasterList.ts');
      return bytesOf(buildOwnerMasterWorkbook(excel, range, new Date(now)));
    },
  };
}

function muaFile(report: MuaExportReport, key: string, period: string, from: string, to: string): OwnerFileSpec {
  return {
    key, group: 'mua', title: 'MUA performance & payouts', period, mime: XLSX,
    fileName: `StudioFlow-MUA_${from}_to_${to}.xlsx`,
    fingerprint: JSON.stringify(['mua', from, to, report]),
    build: async () => bytesOf(await buildMuaExportWorkbook(report)),
  };
}

function dayCloseFile(report: DayCloseReport, key: string, period: string): OwnerFileSpec {
  return {
    key, group: 'dayclose', title: 'Cashier day close', period, mime: XLSX,
    fileName: `StudioFlow-DayClose_${report.from}_to_${report.to}.xlsx`,
    fingerprint: JSON.stringify(['dayclose', report]),
    build: async () => bytesOf(await buildDayCloseWorkbook(report)),
  };
}

/** The MUA reports the standard files need: /mua-export for these Manila days. */
export function muaPeriods(now = Date.now(), firstDay = '') {
  const day = manilaDay(now);
  return {
    today: { from: day, to: day },
    month: { from: day.slice(0, 8) + '01', to: day },
    all: { from: firstDay && firstDay <= day ? firstDay : day.slice(0, 8) + '01', to: day },
  };
}

/** The files kept ready for the owner, newest data first in upload order. */
export function standardFiles(
  source: OwnerSource,
  extra: { excel: StudentExcelData; mua: Record<'today' | 'month' | 'all', MuaExportReport>; dayCloseMonth: DayCloseReport; firstDay: string },
  now = Date.now(),
): OwnerFileSpec[] {
  const starts = periodStarts(now);
  const day = manilaDay(now);
  const mua = muaPeriods(now, extra.firstDay);
  const ledger = buildRegistrationsCsv(source.registrations, source.payments, source.refunds);
  return [
    auditFile(source, 'audit-today', 'Today', starts.today.since, 'Today', now),
    dayCloseFile(extra.dayCloseMonth, 'dayclose-month', 'This month'),
    muaFile(extra.mua.today, 'mua-today', 'Today', mua.today.from, mua.today.to),
    auditFile(source, 'audit-month', 'This Month', starts.month.since, 'ThisMonth', now),
    overallFile(extra.excel, 'overall-master-month', 'Overall Excel · all schools', { kind: 'master' }, { from: starts.month.from, to: day }, 'This month', 'Master-ThisMonth', now),
    muaFile(extra.mua.month, 'mua-month', 'This month', mua.month.from, mua.month.to),
    auditFile(source, 'audit-all', 'All Time', undefined, 'AllTime', now),
    overallFile(extra.excel, 'overall-master-all', 'Overall Excel · all schools', { kind: 'master' }, {}, 'All time', 'Master', now),
    overallFile(extra.excel, 'overall-levels-all', 'Overall Excel · by level', { kind: 'levels' }, {}, 'All time', 'ByLevel', now),
    ownerMasterFile(extra.excel, 'owner-master-today', { from: day, to: day }, 'Today', 'Today', now),
    ownerMasterFile(extra.excel, 'owner-master-month', { from: starts.month.from, to: day }, 'This month', 'ThisMonth', now),
    ownerMasterFile(extra.excel, 'owner-master-all', {}, 'All time', 'AllTime', now),
    muaFile(extra.mua.all, 'mua-all', 'All time', mua.all.from, mua.all.to),
    {
      key: 'ledger-all', group: 'ledger', title: 'Settlement & ledger (CSV)', period: 'All time', mime: 'text/csv;charset=utf-8',
      fileName: `StudioFlow_Report_${day}.csv`, fingerprint: ledger,
      // The byte-order mark lets Excel read ₱ and accented names correctly.
      build: async () => new TextEncoder().encode('﻿' + ledger),
    },
  ];
}

/** A file for dates the owner chose (ownerRequests). `inputs` holds what the kind needs. */
export function requestedFile(
  kind: OwnerRequestKind, from: string, to: string, key: string,
  inputs: { source?: OwnerSource; excel?: StudentExcelData; mua?: MuaExportReport; dayClose?: DayCloseReport },
  now = Date.now(),
): OwnerFileSpec {
  const period = from === to ? from : `${from} to ${to}`;
  if (kind === 'audit') {
    // The Audit Export counts from a day to now (as in Admin → Analytics).
    return { ...auditFile(inputs.source!, key, `Since ${from}`, dayStartUtc(from), `Since${from}`, now), period: `${from} to now` };
  }
  if (kind === 'overall') return overallFile(inputs.excel!, key, 'Overall Excel · all schools', { kind: 'master' }, { from, to }, period, `Master_${from}_to_${to}`, now);
  if (kind === 'mua') return muaFile(inputs.mua!, key, period, from, to);
  return dayCloseFile(inputs.dayClose!, key, period);
}
