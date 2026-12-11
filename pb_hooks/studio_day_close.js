// Cashier day close: at the end of the day each cashier counts what they took in (cash in the drawer,
// GCash / Maya / card totals) and saves it here. The server works out, from the payments and refunds
// themselves, what that cashier should have, and keeps both side by side, so the cashier, the admin
// and the owner (online, see studio_owner_online.js) all read the same numbers.
//
// - Expected, per method = payments the cashier recorded that day (completed, not voided) minus
//   refunds they gave back that day, and for cash also minus the expenses they paid from the drawer
//   that day (studio_expenses.js, paid_from 'drawer', not voided) and the cash someone took from it
//   (studio_cash_takes.js, not an expense). Cash is the whole drawer, so its expected amount (saved with the
//   count) also holds the change fund the drawer started with; the live figures don't include it.
// - A close is never changed or deleted. Counting again saves a new close (a recount); the latest one
//   is the day's count, and the earlier ones stay on record.
// - The figures are live: a payment recorded after the count, or a payment voided later, shows as a
//   change since the count (`afterClose`), so nothing moves silently.
// - "Today" is the studio day in Asia/Manila (UTC+8).
// - Blind count (studio_settings.day_close_blind, the admin's switch): a cashier doesn't see what the
//   system expects (amounts per method, the difference) until they have saved a count for that day, so
//   they count what is really in the drawer instead of typing the expected figure. The count then
//   needs no note to save; the result shows after saving, and a note can be added to it (addNote).
//   Recounts stay on record, so the admin sees the first, blind count. The admin is never blind.
const METHODS = ["cash", "gcash", "maya", "card"];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** How far back a cashier may still close a day they forgot. */
const CLOSE_BACK_DAYS = 7;

const cents = (value) => Math.round(Number(value || 0) * 100);
const pesos = (value) => Math.round(value) / 100;
const zero = () => ({ cash: 0, gcash: 0, maya: 0, card: 0 });

function validDay(value) {
  if (!DAY.test(value || "")) return false;
  const instant = new Date(value + "T00:00:00Z");
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
}
function today(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}
function addDays(day, count) {
  return new Date(Date.parse(day + "T00:00:00Z") + count * 86400000).toISOString().slice(0, 10);
}
/** Manila day → UTC bound as PocketBase stores datetimes ("2026-11-21 16:00:00.000Z"). */
function dayStart(day) {
  return new Date(Date.parse(day + "T00:00:00+08:00")).toISOString().replace("T", " ");
}
function studioDay(value) {
  const time = Date.parse(String(value).replace(" ", "T"));
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 10) : "";
}
const later = (a, b) => Date.parse(String(a).replace(" ", "T")) > Date.parse(String(b).replace(" ", "T"));

/** Payments and refunds of the Manila days from..to, as plain rows. */
function movements(app, from, to) {
  const start = dayStart(from);
  const end = dayStart(addDays(to, 1));
  const payments = arrayOf(new DynamicModel({
    id: "", receipt_no: "", cashier_id: "", cashier_name: "", payment_method: "", amount: 0, status: "", created: "", voided_at: "",
    void_history: "",
  }));
  app.db().newQuery(`SELECT id, receipt_no, cashier_id, cashier_name, payment_method, amount, COALESCE(status, '') AS status,
      created, COALESCE(voided_at, '') AS voided_at, CAST(COALESCE(void_history, '') AS TEXT) AS void_history
    FROM payments WHERE created >= {:start} AND created < {:end} ORDER BY created`).bind({ start, end }).all(payments);
  const refunds = arrayOf(new DynamicModel({
    id: "", refund_no: "", refunded_by_id: "", refunded_by: "", method: "", amount: 0, created: "",
  }));
  app.db().newQuery(`SELECT id, refund_no, refunded_by_id, refunded_by, method, amount, created
    FROM refunds WHERE created >= {:start} AND created < {:end} ORDER BY created`).bind({ start, end }).all(refunds);
  const voidedRefunds = arrayOf(new DynamicModel({
    refunded_by_id: "", amount: 0.5, refunded_at: "", voided_at: "",
  }));
  if (app.hasTable("voided_refunds")) {
    app.db().newQuery(`SELECT refunded_by_id, amount, refunded_at, voided_at
      FROM voided_refunds WHERE refunded_at >= {:start} AND refunded_at < {:end}`).bind({ start, end }).all(voidedRefunds);
  }
  const expenses = arrayOf(new DynamicModel({
    // amount: a float placeholder (an expense may have centavos; 0 would scan as an integer).
    id: "", expense_no: "", recorded_by_id: "", recorded_by: "", amount: 0.5, voided: 0, voided_at: "", spent_on: "", created: "",
  }));
  if (app.hasTable("expenses")) {
    app.db().newQuery(`SELECT id, expense_no, recorded_by_id, recorded_by, amount, CAST(COALESCE(voided, 0) AS INTEGER) AS voided, COALESCE(voided_at, '') AS voided_at, spent_on, created
      FROM expenses WHERE paid_from = 'drawer' AND spent_on >= {:from} AND spent_on <= {:to} ORDER BY created`).bind({ from, to }).all(expenses);
  }
  const takes = arrayOf(new DynamicModel({
    id: "", take_no: "", recorded_by_id: "", recorded_by: "", amount: 0.5, voided: 0, voided_at: "", taken_on: "", created: "",
  }));
  if (app.hasTable("cash_takes")) {
    app.db().newQuery(`SELECT id, take_no, recorded_by_id, recorded_by, amount, CAST(COALESCE(voided, 0) AS INTEGER) AS voided, COALESCE(voided_at, '') AS voided_at, taken_on, created
      FROM cash_takes WHERE paid_from = 'drawer' AND taken_on >= {:from} AND taken_on <= {:to} ORDER BY created`).bind({ from, to }).all(takes);
  }
  return {
    takes: takes.map((row) => ({
      id: row.id, take: row.take_no, cashier: row.recorded_by_id, name: row.recorded_by, amount: cents(row.amount),
      voided: Number(row.voided) === 1, voidedAt: row.voided_at, created: row.created, day: row.taken_on,
    })),
    voidedRefunds: voidedRefunds.map((row) => ({
      cashier: row.refunded_by_id, amount: cents(row.amount), created: row.refunded_at, voidedAt: row.voided_at,
      day: studioDay(row.refunded_at),
    })),
    expenses: expenses.map((row) => ({
      id: row.id, expense: row.expense_no, cashier: row.recorded_by_id, name: row.recorded_by, amount: cents(row.amount),
      voided: Number(row.voided) === 1, voidedAt: row.voided_at, created: row.created, day: row.spent_on,
    })),
    payments: payments.map((row) => ({
      id: row.id, receipt: row.receipt_no, cashier: row.cashier_id, name: row.cashier_name, method: row.payment_method,
      amount: cents(row.amount), voided: (row.status || "completed") === "voided", voidedAt: row.voided_at,
      created: row.created, day: studioDay(row.created), voidHistory: JSON.parse(row.void_history || "null") || [],
    })),
    refunds: refunds.map((row) => ({
      id: row.id, refund: row.refund_no, cashier: row.refunded_by_id, name: row.refunded_by, method: row.method,
      amount: cents(row.amount), created: row.created, day: studioDay(row.created),
    })),
  };
}

/** What one cashier's drawer should hold for their movements (centavos, per method). */
function tally(payments, refunds, expenses = [], takes = []) {
  const collected = zero();
  const refunded = zero();
  const voided = zero();
  let count = 0;
  for (const payment of payments) {
    const method = METHODS.includes(payment.method) ? payment.method : "cash";
    if (payment.voided) { voided[method] += payment.amount; continue; }
    collected[method] += payment.amount;
    count++;
  }
  for (const refund of refunds) refunded[METHODS.includes(refund.method) ? refund.method : "cash"] += refund.amount;
  const counted = expenses.filter((expense) => !expense.voided);
  const spent = counted.reduce((total, expense) => total + expense.amount, 0);
  const expected = zero();
  for (const method of METHODS) expected[method] = collected[method] - refunded[method];
  const held = takes.filter((take) => !take.voided);
  const taken = held.reduce((total, take) => total + take.amount, 0);
  // Expenses paid from the drawer, and cash someone took, are cash that left it.
  expected.cash -= spent + taken;
  return { collected, refunded, voided, expected, spent, taken, payments: count, voids: payments.length - count, refunds: refunds.length, expenses: counted.length, takes: held.length };
}

const toPesos = (values) => Object.fromEntries(METHODS.map((method) => [method, pesos(values[method] || 0)]));
const sum = (values) => METHODS.reduce((total, method) => total + (values[method] || 0), 0);

function closeSummary(record) {
  const read = (field) => { try { return JSON.parse(record.getString(field) || "null"); } catch (_) { return null; } };
  return {
    id: record.id, closeNo: record.getString("close_no"), day: record.getString("day"),
    cashierId: record.getString("cashier_id"), cashierName: record.getString("cashier_name"),
    recount: record.getInt("recount"), float: record.getFloat("float"),
    counted: read("counted") || toPesos(zero()), expected: read("expected") || toPesos(zero()),
    difference: read("difference") || toPesos(zero()), detail: read("detail") || {},
    note: record.getString("note"), closedAt: record.getString("created"),
  };
}

/**
 * Every cashier's day for the Manila days from..to: live figures from the records, the latest count
 * and how many counts there were, and what changed since the count. `cashierId` limits it to one.
 */
function report(app, from, to, cashierId) {
  const { payments, refunds, expenses, takes, voidedRefunds } = movements(app, from, to);
  const closes = app.findRecordsByFilter("cashier_day_closes", "day >= {:from} && day <= {:to}" + (cashierId ? " && cashier_id = {:cashier}" : ""),
    "created", 0, 0, { from, to, cashier: cashierId || "" }).map(closeSummary);
  const days = new Map();
  const entry = (day, id, name) => {
    const key = day + "|" + id;
    if (!days.has(key)) days.set(key, { day, cashierId: id, cashierName: name || "", payments: [], refunds: [], expenses: [], takes: [], closes: [] });
    const found = days.get(key);
    if (!found.cashierName && name) found.cashierName = name;
    return found;
  };
  for (const payment of payments) if (!cashierId || payment.cashier === cashierId) entry(payment.day, payment.cashier, payment.name).payments.push(payment);
  for (const refund of refunds) if (!cashierId || refund.cashier === cashierId) entry(refund.day, refund.cashier, refund.name).refunds.push(refund);
  for (const expense of expenses) if (!cashierId || expense.cashier === cashierId) entry(expense.day, expense.cashier, expense.name).expenses.push(expense);
  for (const take of takes) if (!cashierId || take.cashier === cashierId) entry(take.day, take.cashier, take.name).takes.push(take);
  for (const close of closes) entry(close.day, close.cashierId, close.cashierName).closes.push(close);

  const rows = [...days.values()].map((item) => {
    const live = tally(item.payments, item.refunds, item.expenses, item.takes);
    const close = item.closes[item.closes.length - 1] || null;
    let afterClose = null;
    let difference = null;
    let status = "open";
    if (close) {
      // Recorded after the count, or voided after it: the drawer was counted without them.
      const since = tally(
        item.payments.filter((payment) => later(payment.created, close.closedAt)),
        item.refunds.filter((refund) => later(refund.created, close.closedAt)),
        item.expenses.filter((expense) => later(expense.created, close.closedAt)),
        item.takes.filter((take) => later(take.created, close.closedAt)),
      );
      // Was the payment voided when the drawer was counted? (It may have been voided or unvoided since.)
      const voidedAtCount = (payment) => (payment.voided && !later(payment.voidedAt, close.closedAt))
        || payment.voidHistory.some((entry) => !later(entry.voidedAt, close.closedAt) && later(entry.unvoidedAt, close.closedAt));
      const before = item.payments.filter((payment) => !later(payment.created, close.closedAt));
      const voidedSince = before.filter((payment) => payment.voided && !voidedAtCount(payment));
      const unvoidedSince = before.filter((payment) => !payment.voided && voidedAtCount(payment));
      // An expense voided after the count: that cash is back in the drawer's expected amount.
      const unspentSince = item.expenses.filter((expense) => expense.voided && expense.voidedAt && !later(expense.created, close.closedAt)
        && later(expense.voidedAt, close.closedAt));
      const untakenSince = item.takes.filter((take) => take.voided && take.voidedAt && !later(take.created, close.closedAt)
        && later(take.voidedAt, close.closedAt));
      const refundsUndone = voidedRefunds.filter((refund) => refund.day === item.day && refund.cashier === item.cashierId
        && !later(refund.created, close.closedAt) && later(refund.voidedAt, close.closedAt));
      afterClose = {
        payments: since.payments, refunds: since.refunds, voids: voidedSince.length, unvoids: unvoidedSince.length,
        refundVoids: refundsUndone.length,
        expenses: since.expenses + unspentSince.length,
        takes: since.takes + untakenSince.length,
        amount: pesos(sum(since.expected) - voidedSince.reduce((total, payment) => total + payment.amount, 0)
          + unvoidedSince.reduce((total, payment) => total + payment.amount, 0)
          + unspentSince.reduce((total, expense) => total + expense.amount, 0)
          + untakenSince.reduce((total, take) => total + take.amount, 0)
          + refundsUndone.reduce((total, refund) => total + refund.amount, 0)),
        receipts: item.payments.filter((payment) => later(payment.created, close.closedAt)).map((payment) => payment.receipt).filter(Boolean),
      };
      // Against the records as they are now (the change fund counts as cash): a payment recorded after
      // the count makes the day off until the cashier counts again.
      const now = zero();
      for (const method of METHODS) now[method] = cents(close.counted[method]) - live.expected[method] - (method === "cash" ? cents(close.float) : 0);
      difference = toPesos(now);
      const offNow = METHODS.some((method) => now[method] !== 0);
      const offAtCount = METHODS.some((method) => cents(close.difference[method]) !== 0);
      status = !offNow ? "matched" : offAtCount ? "difference" : "changed";
    }
    return {
      day: item.day, cashierId: item.cashierId, cashierName: item.cashierName || (item.cashierId ? "" : "Not recorded"),
      collected: toPesos(live.collected), refunded: toPesos(live.refunded), voided: toPesos(live.voided),
      expected: toPesos(live.expected), expectedTotal: pesos(sum(live.expected)),
      payments: live.payments, voids: live.voids, refunds: live.refunds,
      spent: pesos(live.spent), expenses: live.expenses,
      expenseNos: item.expenses.filter((expense) => !expense.voided).map((expense) => expense.expense).filter(Boolean),
      taken: pesos(live.taken), takes: live.takes,
      takeNos: item.takes.filter((take) => !take.voided).map((take) => take.take).filter(Boolean),
      receipts: item.payments.filter((payment) => !payment.voided).map((payment) => payment.receipt).filter(Boolean),
      close, closes: item.closes.length, history: item.closes, afterClose, difference, status,
    };
  });
  rows.sort((a, b) => (a.day === b.day ? a.cashierName.localeCompare(b.cashierName) : a.day < b.day ? 1 : -1));
  return { from, to, methods: METHODS, rows };
}

/** Is the blind count switched on? */
function blindOn(app) {
  try { return app.findFirstRecordByData("studio_settings", "key", "main").getBool("day_close_blind"); } catch (_) { return false; }
}

/** Turns the blind count on or off (admin). */
function setBlind(app, on) {
  const settings = app.findFirstRecordByData("studio_settings", "key", "main");
  settings.set("day_close_blind", Boolean(on));
  app.save(settings);
}

/** A cashier's day before their first count, in a blind count: no amounts, only how many records. */
function hideFigures(row) {
  return {
    day: row.day, cashierId: row.cashierId, cashierName: row.cashierName,
    payments: row.payments, voids: row.voids, refunds: row.refunds, expenses: row.expenses, takes: row.takes,
    taken: null, takeNos: [],
    collected: null, refunded: null, voided: null, expected: null, expectedTotal: null, spent: null,
    receipts: [], expenseNos: [], close: null, closes: 0, history: [], afterClose: null, difference: null, status: "open",
  };
}

/**
 * Adds the note to a count saved without one (a blind count that came out off). Only the cashier
 * who counted, only while it has no note; the count itself never changes.
 */
function addNote(app, account, id, value) {
  const note = String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
  if (note.length < 3) throw new BadRequestError("Write the note (at least 3 characters).");
  let saved;
  app.runInTransaction((tx) => {
    let record;
    try { record = tx.findRecordById("cashier_day_closes", id); } catch (_) { throw new NotFoundError("Count not found."); }
    if (record.getString("cashier_id") !== account.id) throw new ForbiddenError("Only the cashier who counted can add its note.");
    if (record.getString("note")) throw new ApiError(409, "This count already has its note.");
    record.set("note", note);
    tx.save(record);
    saved = closeSummary(record);
  });
  return saved;
}

/** Reads a counted amount in pesos (0 when blank). */
function amount(value, label) {
  if (value === undefined || value === null || value === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100000000 || Math.abs(number * 100 - Math.round(number * 100)) > 1e-6) {
    throw new BadRequestError("Enter " + label + " in pesos (0 or more, up to 2 decimals).");
  }
  return cents(number);
}

/** Saves a count for `account` (route: POST /api/studioflow/day-close). */
function close(app, account, body) {
  const day = String(body?.day || today());
  const now = today();
  if (!validDay(day) || day > now) throw new BadRequestError("Choose today or an earlier day.");
  if (day < addDays(now, -CLOSE_BACK_DAYS)) throw new BadRequestError("Only the last " + CLOSE_BACK_DAYS + " days can be closed here. Ask the admin.");
  const input = body?.counted || {};
  const counted = zero();
  for (const method of METHODS) counted[method] = amount(input[method], method === "cash" ? "the cash in the drawer" : "the " + method.toUpperCase() + " total");
  // Cash is the whole drawer, so it also holds the change fund it started the day with.
  const float = amount(body?.float, "the change fund");
  const note = String(body?.note ?? "").trim().replace(/\s+/g, " ").slice(0, 500);

  let saved;
  app.runInTransaction((tx) => {
    // Serialize closes (the number and the recount count).
    tx.db().newQuery("UPDATE studio_settings SET id = id WHERE key = 'main'").execute();
    const live = report(tx, day, day, account.id).rows[0];
    const expected = zero();
    if (live) for (const method of METHODS) expected[method] = cents(live.expected[method]);
    expected.cash += float;
    const difference = zero();
    for (const method of METHODS) difference[method] = counted[method] - expected[method];
    const off = METHODS.some((method) => difference[method] !== 0);
    // Blind count: the cashier couldn't know it is off, so the note is asked for after saving.
    const blind = account.getString("role") !== "admin" && blindOn(tx);
    if (off && note.length < 3 && !blind) {
      throw new ApiError(422, "The count is " + (sum(difference) < 0 ? "short" : "over") + " by ₱" + (Math.abs(sum(difference)) / 100).toFixed(2)
        + ". Count again, or write a note saying why.");
    }
    const previous = tx.findRecordsByFilter("cashier_day_closes", "day = {:day} && cashier_id = {:cashier}", "", 0, 0,
      { day, cashier: account.id }).length;
    const last = new DynamicModel({ n: 0 });
    tx.db().newQuery("SELECT COALESCE(MAX(CAST(SUBSTR(close_no, 4) AS INTEGER)), 0) AS n FROM cashier_day_closes WHERE close_no GLOB 'DC-[0-9]*'").one(last);
    const ledger = require(__hooks + "/studio_ledger.js");
    const record = new Record(tx.findCollectionByNameOrId("cashier_day_closes"), {
      close_no: "DC-" + String(last.n + 1).padStart(6, "0"),
      day, cashier_id: account.id, cashier_name: ledger.actorName(account), recount: previous,
      float: pesos(float), counted: toPesos(counted), expected: toPesos(expected), difference: toPesos(difference),
      detail: live ? {
        collected: live.collected, refunded: live.refunded, voided: live.voided,
        payments: live.payments, voids: live.voids, refunds: live.refunds, receipts: live.receipts,
        spent: live.spent, expenses: live.expenses, expenseNos: live.expenseNos,
        taken: live.taken, takes: live.takes, takeNos: live.takeNos,
      } : { payments: 0, voids: 0, refunds: 0, receipts: [], spent: 0, expenses: 0, expenseNos: [], taken: 0, takes: 0, takeNos: [] },
      note,
    });
    tx.save(record);
    saved = closeSummary(record);
  });
  return saved;
}

module.exports = { METHODS, addNote, blindOn, close, closeSummary, hideFigures, report, setBlind, today, addDays, validDay, CLOSE_BACK_DAYS };
