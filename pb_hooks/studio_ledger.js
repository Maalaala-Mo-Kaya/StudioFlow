/// <reference path="../pb_data/types.d.ts" />

// Shared money rules for a job order (load with require(__hooks + "/studio_ledger.js") inside a handler).
// Counted payments are "completed" (or empty, from old data). Voided and the old "refunded" status are not.
// Refunds are separate records; net paid = counted payments − refunds.

const cents = (amount) => Math.round((Number(amount) || 0) * 100);

function canEditDiscount(registration) {
  return registration.getString("status") === "pending_payment"
    && cents(registration.getFloat("paid_amount")) + cents(registration.getFloat("refunded_amount")) === 0;
}

function assertDiscountEditable(registration) {
  if (!canEditDiscount(registration)) {
    throw new ApiError(409, "Discounts can only be changed before the first payment on an unpaid order.");
  }
}

/**
 * Edit (admin, or the cashier's Edit) may change a discount on any open order, paid or not: the
 * total follows, so the client owes the difference or is due a refund. Released and cancelled
 * orders keep theirs. (The payment popup still offers it only at the first collection.)
 */
function assertDiscountChangeable(registration) {
  const status = registration.getString("status");
  if (status === "released") throw new ApiError(409, "This order was already released: its discount can't change.");
  if (status === "cancelled") throw new ApiError(409, "This order is cancelled. Restore it before changing its discount.");
}

/** Totals for one job order, in centavos. */
function ledger(app, registration) {
  const id = registration.id;
  const paid = app.findRecordsByFilter("payments",
    "registration = {:id} && (status = 'completed' || status = '')", "", 0, 0, { id })
    .reduce((sum, payment) => sum + cents(payment.getFloat("amount")), 0);
  const refunded = app.findRecordsByFilter("refunds", "registration = {:id}", "", 0, 0, { id })
    .reduce((sum, refund) => sum + cents(refund.getFloat("amount")), 0);
  const total = cents(registration.getFloat("total_amount"));
  const net = paid - refunded;
  return { total, paid, refunded, net, balance: Math.max(0, total - net), overpaid: Math.max(0, net - total) };
}

/**
 * Most that can be refunded now: a cancelled order can return everything still held;
 * an active order only what was paid beyond its total.
 */
function refundable(registration, totals) {
  return registration.getString("status") === "cancelled" ? Math.max(0, totals.net) : totals.overpaid;
}

/** Writes paid / balance / payment status on the job order from its payments and refunds (caller saves). */
function applyTotals(registration, totals) {
  registration.set("paid_amount", totals.net / 100);
  registration.set("refunded_amount", totals.refunded / 100);
  // A cancelled job order owes nothing; Restore recalculates the real balance.
  registration.set("balance", registration.getString("status") === "cancelled" ? 0 : totals.balance / 100);
  const credit = require(__hooks + "/studio_workflow.js").json(registration, "revenue_discount");
  const settled = totals.net + (credit?.studio || 0) + (credit?.mua || 0);
  registration.set("payment_status", settled <= 0 ? "unpaid" : totals.balance === 0 ? "fully_paid" : "downpayment");
}

/**
 * Next number in a sequence such as OR-000123 or RF-000004. It only moves forward: a counter row in
 * studio_number_sequences ('number:OR-') keeps what was issued, so a number is never given again when its
 * record is later deleted (DEV CON → Delete one client). It is never below what the table holds either
 * (the first use after an upgrade, a restored copy). Call it inside the transaction that saves the record:
 * a save that fails takes its number back with it.
 */
function nextNumber(app, collection, field, prefix) {
  const last = new DynamicModel({ n: 0 });
  // A voided refund keeps its number: the next one never reuses it.
  const source = collection === "refunds" ? `(SELECT ${field} FROM refunds UNION ALL SELECT ${field} FROM voided_refunds)` : collection;
  app.db().newQuery(
    `SELECT COALESCE(MAX(CAST(SUBSTR(${field}, ${prefix.length + 1}) AS INTEGER)), 0) AS n FROM ${source} WHERE ${field} GLOB '${prefix}[0-9]*'`
  ).one(last);
  const issued = new DynamicModel({ last_number: 0 });
  app.db().newQuery(`INSERT INTO studio_number_sequences (scope, last_number) VALUES ({:scope}, {:next})
    ON CONFLICT(scope) DO UPDATE SET last_number = MAX(last_number + 1, excluded.last_number) RETURNING last_number`)
    .bind({ scope: "number:" + prefix, next: last.n + 1 }).one(issued);
  return prefix + String(issued.last_number).padStart(6, "0");
}

/** The name recorded for who did something. */
function actorName(account) {
  return account.getString("name") || account.getString("username") || account.id;
}

/**
 * One transfer pays once: the receipt of another counted GCash / Maya / card payment with this
 * reference number ("" if none). A void frees the number. Spaces and letter case are ignored.
 */
function referenceReceipt(app, method, reference, exceptId) {
  const used = new DynamicModel({ receipt_no: "" });
  try {
    app.db().newQuery("SELECT receipt_no FROM payments WHERE id != {:id} AND payment_method = {:method} AND COALESCE(status, '') != 'voided' AND UPPER(REPLACE(remarks, ' ', '')) = {:reference} LIMIT 1")
      .bind({ id: exceptId || "", method, reference: String(reference).replace(/ /g, "").toUpperCase() }).one(used);
  } catch (err) {
    if (!String(err).includes("no rows")) throw err;
  }
  return used.receipt_no;
}

/** A required reason for a void, refund or cancellation (3–500 characters). */
function readReason(value) {
  const reason = String(value ?? "").trim().replace(/\s+/g, " ");
  if (reason.length < 3) throw new BadRequestError("Write the reason (at least 3 characters).");
  if (reason.length > 500) throw new BadRequestError("The reason is too long (500 characters at most).");
  return reason;
}

/** Job orders whose saved paid / refunded / balance differ from their receipts (studio_ledger_check.pb.js). */
function mismatches(app) {
  const rows = arrayOf(new DynamicModel({
    id: "", job_order_no: "", family_name: "", given_name: "", status: "",
    total: 0, saved_paid: 0, saved_refunded: 0, saved_balance: 0, paid: 0, refunded: 0,
  }));
  app.db().newQuery(`
    SELECT r.id, COALESCE(r.job_order_no, '') AS job_order_no, r.family_name, r.given_name, r.status,
      CAST(ROUND(COALESCE(r.total_amount, 0) * 100) AS INTEGER) AS total,
      CAST(ROUND(COALESCE(r.paid_amount, 0) * 100) AS INTEGER) AS saved_paid,
      CAST(ROUND(COALESCE(r.refunded_amount, 0) * 100) AS INTEGER) AS saved_refunded,
      CAST(ROUND(COALESCE(r.balance, 0) * 100) AS INTEGER) AS saved_balance,
      (SELECT CAST(COALESCE(SUM(ROUND(p.amount * 100)), 0) AS INTEGER) FROM payments p
        WHERE p.registration = r.id AND COALESCE(p.status, '') IN ('', 'completed')) AS paid,
      (SELECT CAST(COALESCE(SUM(ROUND(f.amount * 100)), 0) AS INTEGER) FROM refunds f
        WHERE f.registration = r.id) AS refunded
    FROM registrations r
    WHERE COALESCE(r.deleted_by_id, '') = ''
  `).all(rows);
  const mismatches = [];
  for (const row of rows) {
    const net = row.paid - row.refunded;
    const balance = row.status === "cancelled" ? 0 : Math.max(0, row.total - net);
    const differs = [];
    if (row.saved_paid !== net) differs.push({ field: "paid", saved: row.saved_paid / 100, receipts: net / 100 });
    if (row.saved_refunded !== row.refunded) differs.push({ field: "refunded", saved: row.saved_refunded / 100, receipts: row.refunded / 100 });
    if (row.saved_balance !== balance) differs.push({ field: "balance", saved: row.saved_balance / 100, receipts: balance / 100 });
    if (differs.length) {
      mismatches.push({
        id: row.id, jobOrder: row.job_order_no, name: `${row.family_name}, ${row.given_name}`, differs,
      });
    }
  }
  return { checked: rows.length, mismatches };
}

module.exports = { actorName, applyTotals, mismatches, assertDiscountChangeable, assertDiscountEditable, canEditDiscount, cents, ledger, nextNumber, readReason, referenceReceipt, refundable };
