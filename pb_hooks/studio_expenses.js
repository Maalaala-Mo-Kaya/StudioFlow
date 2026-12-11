// Studio expenses: money that went out (food, necessities, supplies, rent…).
//
// - Recorded by the admin or a cashier through POST /api/studioflow/expenses only (no create API
//   rule). The server numbers it (EX-000001…), stamps who recorded it and refuses bad input.
// - A cashier's expense is always cash from their own drawer, dated today (Manila): their day close
//   expects that much less cash (studio_day_close.js). The admin may date one back and say whether it
//   came from their drawer or from outside the drawers (owner, bank, GCash…).
// - Never deleted or changed. A mistake is voided with a reason (admin: any; cashier: their own,
//   the same day) and stays listed, not counted.
// - Suggestions: what was spent before (description, category, last amount, payee), most used first,
//   so the next one is a tap instead of typing it all again.
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KEY = /^[A-Za-z0-9_-]{8,100}$/;
const MAX_AMOUNT = 10000000;

const clean = (value, max) => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, max);
const today = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);

function validDay(value) {
  if (!DAY.test(value || "")) return false;
  const instant = new Date(value + "T00:00:00Z");
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value;
}

function summary(record) {
  return {
    id: record.id,
    no: record.getString("expense_no"),
    day: record.getString("spent_on"),
    categoryId: record.getString("category"),
    category: record.getString("category_name"),
    description: record.getString("description"),
    amount: record.getFloat("amount"),
    paidFrom: record.getString("paid_from"),
    payee: record.getString("payee"),
    reference: record.getString("reference"),
    note: record.getString("note"),
    byId: record.getString("recorded_by_id"),
    by: record.getString("recorded_by"),
    role: record.getString("recorded_role"),
    voided: record.getBool("voided"),
    voidReason: record.getString("void_reason"),
    voidedBy: record.getString("voided_by"),
    voidedAt: record.getString("voided_at"),
    receipt: record.getString("receipt"),
    // A wage payment (studio_wages.js): who, and the days, rate, allowance and deduction.
    worker: record.getString("worker"),
    wage: JSON.parse(record.getString("wage") || "null"),
    // A school share payment: { organization, day, count, rate }.
    share: JSON.parse(record.getString("share") || "null"),
    collectionId: record.collection().id,
    collectionName: "expenses",
    created: record.getString("created"),
  };
}

/**
 * Attaches the receipt photo (`file`). The admin may add or replace one on any expense; a cashier
 * adds one to their own expense, the same day, while it has none.
 */
function attachReceipt(app, account, id, file) {
  let saved;
  app.runInTransaction((tx) => {
    let record;
    try { record = tx.findRecordById("expenses", id); } catch (_) { throw new NotFoundError("Expense not found."); }
    if (account.getString("role") !== "admin") {
      if (record.getString("recorded_by_id") !== account.id) throw new ForbiddenError("Only the admin can add a receipt to another person's expense.");
      if (record.getString("spent_on") !== today()) throw new ForbiddenError("Only today's expenses can get a receipt here. Ask the admin.");
      if (record.getString("receipt")) throw new ApiError(409, "This expense already has its receipt. Ask the admin to replace it.");
    }
    record.set("receipt", file);
    tx.save(record);
    saved = summary(record);
  });
  return saved;
}

function readAmount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > MAX_AMOUNT || Math.abs(number * 100 - Math.round(number * 100)) > 1e-6) {
    throw new BadRequestError("Enter the amount in pesos (more than 0, up to 2 decimals).");
  }
  return Math.round(number * 100) / 100;
}

/** Records an expense for `account` (admin or cashier). A retry with the same client_key returns the first one. */
// `extra` (a wage or a school share: studio_wages.js, studio_school_share.js) never comes from a request;
// its `guard` runs inside the saving transaction.
function create(app, account, body, extra) {
  const role = account.getString("role");
  const key = clean(body?.client_key, 100);
  if (key && !KEY.test(key)) throw new BadRequestError("Invalid request key.");
  if (key) {
    let found = null;
    try { found = app.findFirstRecordByData("expenses", "client_key", key); } catch (_) { /* a new one */ }
    if (found) {
      if (found.getString("recorded_by_id") !== account.id) throw new BadRequestError("Invalid request key.");
      return summary(found);
    }
  }
  const description = clean(body?.description, 200);
  if (description.length < 2) throw new BadRequestError("Write what the money was spent on.");
  const amount = readAmount(body?.amount);
  let category;
  try { category = app.findRecordById("expense_categories", String(body?.category || "")); } catch (_) {
    throw new BadRequestError("Choose a category.");
  }
  if (!category.getBool("is_active")) throw new BadRequestError("That category is turned off. Choose another one.");
  const now = today();
  let day = now;
  let paidFrom = "drawer";
  if (role === "admin") {
    day = String(body?.spent_on || now);
    if (!validDay(day) || day > now || day < "2000-01-01") throw new BadRequestError("Choose the day the money was spent (today or earlier).");
    paidFrom = body?.paid_from === "drawer" ? "drawer" : "outside";
  }
  const ledger = require(__hooks + "/studio_ledger.js");
  let saved;
  app.runInTransaction((tx) => {
    // Serialize numbering.
    tx.db().newQuery("UPDATE studio_settings SET id = id WHERE key = 'main'").execute();
    extra?.guard?.(tx);
    const record = new Record(tx.findCollectionByNameOrId("expenses"), {
      expense_no: ledger.nextNumber(tx, "expenses", "expense_no", "EX-"),
      spent_on: day,
      category: category.id,
      category_name: category.getString("name"),
      description,
      amount,
      paid_from: paidFrom,
      payee: clean(body?.payee, 120),
      reference: clean(body?.reference, 60),
      note: clean(body?.note, 500),
      recorded_by_id: account.id,
      recorded_by: ledger.actorName(account),
      recorded_role: role,
      voided: false,
      client_key: key,
      worker: extra?.worker || "",
      wage: extra?.wage || null,
      share_key: extra?.share_key || "",
      share: extra?.share || null,
    });
    tx.save(record);
    saved = summary(record);
  });
  return saved;
}

/** Voids an expense (kept on record, no longer counted). */
function voidExpense(app, account, id, body) {
  const reason = require(__hooks + "/studio_ledger.js").readReason(body?.reason);
  let saved;
  app.runInTransaction((tx) => {
    let record;
    try { record = tx.findRecordById("expenses", id); } catch (_) { throw new NotFoundError("Expense not found."); }
    if (record.getBool("voided")) throw new ApiError(409, "This expense was already voided.");
    if (account.getString("role") !== "admin") {
      if (record.getString("recorded_by_id") !== account.id) throw new ForbiddenError("Only the admin can void another person's expense.");
      if (record.getString("spent_on") !== today()) throw new ForbiddenError("Only today's expenses can be voided here. Ask the admin.");
    }
    record.set("voided", true);
    record.set("void_reason", reason);
    record.set("voided_by", require(__hooks + "/studio_ledger.js").actorName(account));
    record.set("voided_at", new Date().toISOString().replace("T", " "));
    tx.save(record);
    saved = summary(record);
  });
  return saved;
}

/** Expenses of the Manila days from..to (both optional), newest first; a cashier sees their own. */
function list(app, account, from, to) {
  const filters = [];
  const params = {};
  if (from) { filters.push("spent_on >= {:from}"); params.from = from; }
  if (to) { filters.push("spent_on <= {:to}"); params.to = to; }
  if (account.getString("role") !== "admin") { filters.push("recorded_by_id = {:me}"); params.me = account.id; }
  return app.findRecordsByFilter("expenses", filters.join(" && ") || "id != ''", "-spent_on,-created", 0, 0, params).map(summary);
}

/** What was spent before, most used first: one tap fills the form. */
function suggestions(app) {
  const recent = app.findRecordsByFilter("expenses", "voided = false && worker = '' && share_key = ''", "-created", 500, 0);
  const active = new Set(app.findRecordsByFilter("expense_categories", "is_active = true", "", 0, 0).map((record) => record.id));
  const items = new Map();
  for (const record of recent) {
    const description = record.getString("description");
    const categoryId = record.getString("category");
    if (!active.has(categoryId)) continue;
    const key = description.toLowerCase() + "|" + categoryId;
    const found = items.get(key);
    if (found) { found.uses++; continue; }
    // The newest one comes first, so its amount and payee are the ones offered.
    items.set(key, {
      description, categoryId, category: record.getString("category_name"),
      amount: record.getFloat("amount"), payee: record.getString("payee"), uses: 1, last: record.getString("spent_on"),
    });
  }
  return [...items.values()].sort((a, b) => b.uses - a.uses || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0)).slice(0, 60);
}

module.exports = { attachReceipt, create, list, readAmount, suggestions, summary, today, validDay, voidExpense };
