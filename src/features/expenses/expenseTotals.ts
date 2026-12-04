// The expense total rule, without the PocketBase client (expenses.ts re-exports it), so the owner
// reports (src/owner/ownerReports.ts) can use it outside the browser.

/** Counted expenses (not voided) spent from `from` (inclusive; empty = all time), in pesos. */
export function expensesTotal(rows: readonly { day: string; amount: number; voided: boolean }[], from = '', to = '') {
  return Math.round(rows.reduce((sum, row) => (!row.voided && (!from || row.day >= from) && (!to || row.day <= to)
    ? sum + Math.round(row.amount * 100) : sum), 0)) / 100;
}
