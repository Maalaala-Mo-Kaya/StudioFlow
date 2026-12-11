import { pb } from '../../db/pocketbase';

// Cash taken from the cashier (pb_hooks/studio_cash_takes.js): money someone takes out of the drawer.
// Not an expense: it never counts against sales; it only comes off Close my day.

export interface CashTake {
  id: string;
  no: string;
  /** Manila day the money was taken (YYYY-MM-DD). */
  day: string;
  takenBy: string;
  reason: string;
  /** Pesos. */
  amount: number;
  paidFrom: 'drawer' | 'outside';
  byId: string;
  by: string;
  voided: boolean;
  voidReason: string;
  voidedBy: string;
  /** The pictorial day of a makeup staff share, else ''. */
  poolDay?: string;
  created: string;
}

export interface CashTakeList { today: string; rows: CashTake[]; /** Names written before. */ names: string[] }

export interface NewCashTake {
  taken_by: string;
  reason: string;
  amount: number;
  taken_on?: string;
  paid_from?: 'drawer' | 'outside';
  client_key: string;
}

export const saveCashTake = (body: NewCashTake) =>
  pb.send<CashTake>('/api/studioflow/cash-takes', { method: 'POST', body, requestKey: null });

export const voidCashTake = (id: string, reason: string) =>
  pb.send<CashTake>(`/api/studioflow/cash-takes/${id}/void`, { method: 'POST', body: { reason }, requestKey: null });

/** Counted (not voided) total, in pesos. */
export const takenTotal = (rows: readonly CashTake[]) =>
  rows.reduce((sum, row) => (row.voided ? sum : sum + Math.round(row.amount * 100)), 0) / 100;
