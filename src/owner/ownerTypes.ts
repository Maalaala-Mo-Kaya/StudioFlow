import type { AuditData } from '../features/admin/auditData';
import type { DayCloseReport } from '../features/cashier/dayClose';

// What the owner sync (scripts/owner-sync) sends to Firebase and the owner's website reads.
// Firestore layout (owner/firestore.rules):
//   owner/summary            OwnerSummary as JSON text (`json`), with `builtAt`
//   owner/status             the sync's heartbeat (OwnerStatus), every round even when nothing changed
//   ownerFiles/{key}         OwnerFileInfo: one Excel / CSV file, its pieces in ownerChunks
//   ownerChunks/{key}~{version}~{n}   { data: Bytes } — up to CHUNK_BYTES each
//   ownerRequests/{id}       OwnerRequest: a file for dates the owner chose, built by the studio PC

/** Bytes per stored piece of a file (Firestore documents hold at most 1 MiB). */
export const CHUNK_BYTES = 700_000;

export type OwnerPeriodId = 'today' | 'month' | 'all';

/** A school or package line of the Analytics breakdowns (pesos). */
export interface OwnerGroup {
  code: string; name: string; count: number;
  billed: number; collected: number; discount: number; balance: number; held: number;
  muaBilled: number; muaCollected: number; muaBalance: number;
}

export interface OwnerPeriod {
  id: OwnerPeriodId;
  label: string;
  /** Start of the period (UTC, as PocketBase stores it); none for all time. */
  since?: string;
  totals: AuditData['totals'];
  /** The audit's own checks: every peso of the period is accounted for. */
  balanced: boolean;
  bySchool: OwnerGroup[];
  byPackage: OwnerGroup[];
  /**
   * Expenses spent in the period (pesos, not voided; by the day spent), as on Admin → Analytics.
   * Studio net after expenses = totals.revenue.studio − expenses. Missing from an older sync.
   */
  expenses?: number;
}

export interface OwnerSummary {
  studio: string;
  /** When the studio PC built it (ISO). */
  builtAt: string;
  /** The studio day it was built on (Manila, YYYY-MM-DD). */
  day: string;
  periods: Record<OwnerPeriodId, OwnerPeriod>;
  /** Cashier day close of the last weeks (pb_hooks/studio_day_close.js). */
  dayClose: DayCloseReport;
  /** Active job orders whose charges have no revenue type yet (their cash can't be split Studio / MUA). */
  unallocatedOrders: number;
  counts: { registrations: number; payments: number; refunds: number };
  /**
   * The ledger check (GET /api/studioflow/ledger-check): job orders whose saved paid / balance figures
   * differ from their receipts (what the cashier and prints read). 0 = all match; missing = not checked.
   */
  ledgerMismatches?: number;
}

export interface OwnerStatus {
  /** When the studio PC last reached Firebase (ISO, its clock). */
  at: string;
  host: string;
  /** Files still to upload after this round. */
  pending: number;
  /** The last problem, '' when the round went through. */
  error: string;
  version: number;
}

export type OwnerFileGroup = 'audit' | 'overall' | 'mua' | 'dayclose' | 'ledger';

export interface OwnerFileInfo {
  key: string;
  group: OwnerFileGroup;
  title: string;
  period: string;
  fileName: string;
  mime: string;
  size: number;
  /** Changes with every new copy; the pieces are ownerChunks/{key}~{version}~{n}. */
  version: string;
  chunks: number;
  builtAt: string;
  /** Set on files made for an owner's request. */
  request?: string;
}

export type OwnerRequestKind = 'audit' | 'overall' | 'mua' | 'dayclose';

export interface OwnerRequest {
  id: string;
  kind: OwnerRequestKind;
  from: string;
  to: string;
  status: 'new' | 'building' | 'ready' | 'failed';
  fileKey?: string;
  error?: string;
  createdAt?: string;
}

export const REQUEST_KINDS: Record<OwnerRequestKind, string> = {
  audit: 'Audit Export',
  overall: 'Overall Excel (all schools)',
  mua: 'MUA performance & payouts',
  dayclose: 'Cashier day close',
};
