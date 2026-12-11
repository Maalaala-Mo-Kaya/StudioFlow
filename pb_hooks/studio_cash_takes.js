// Cash taken from the cashier: money someone takes out of the drawer. It is NOT an expense (it never
// counts against sales or net); it only explains where drawer cash went.
//
// - A cashier records it for their own drawer, dated today (Manila): their day close expects that
//   much less cash (studio_day_close.js). The admin may date one back and say whether it came from
//   their own drawer or from outside the drawers.
// - Never deleted or changed. A mistake is voided with a reason (admin: any; cashier: their own,
//   the same day) and stays listed, not counted.
const KEY = /^[A-Za-z0-9_-]{8,100}$/;

const clean = (value, max) => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, max);

function summary(record) {
  return {
    id: record.id,
    no: record.getString("take_no"),
    day: record.getString("taken_on"),
    takenBy: record.getString("taken_by"),
    reason: record.getString("reason"),
    amount: record.getFloat("amount"),
    paidFrom: record.getString("paid_from"),
    byId: record.getString("recorded_by_id"),
    by: record.getString("recorded_by"),
    voided: record.getBool("voided"),
    voidReason: record.getString("void_reason"),
    voidedBy: record.getString("voided_by"),
    // The pictorial day of a makeup staff share (studio_makeup_share.js), else "".
    poolDay: record.getString("pool_day"),
    created: record.getString("created"),
  };
}

/** Records cash taken, for `account` (admin or cashier). A retry with the same client_key returns the first one. */
// `extra` (a makeup staff share: studio_makeup_share.js) never comes from a request.
function create(app, account, body, extra) {
  const expenses = require(__hooks + "/studio_expenses.js");
  const ledger = require(__hooks + "/studio_ledger.js");
  const role = account.getString("role");
  const key = clean(body?.client_key, 100);
  if (key && !KEY.test(key)) throw new BadRequestError("Invalid request key.");
  if (key) {
    let found = null;
    try { found = app.findFirstRecordByData("cash_takes", "client_key", key); } catch (_) { /* a new one */ }
    if (found) {
      if (found.getString("recorded_by_id") !== account.id) throw new BadRequestError("Invalid request key.");
      return summary(found);
    }
  }
  const takenBy = clean(body?.taken_by, 120);
  if (takenBy.length < 2) throw new BadRequestError("Write who took the money.");
  const reason = clean(body?.reason, 200);
  if (reason.length < 2) throw new BadRequestError("Write what it was taken for.");
  const amount = expenses.readAmount(body?.amount);
  const now = expenses.today();
  let day = now;
  let paidFrom = "drawer";
  if (role === "admin") {
    day = String(body?.taken_on || now);
    if (!expenses.validDay(day) || day > now || day < "2000-01-01") throw new BadRequestError("Choose the day the money was taken (today or earlier).");
    paidFrom = body?.paid_from === "outside" ? "outside" : "drawer";
  }
  let saved;
  app.runInTransaction((tx) => {
    // Serialize numbering.
    tx.db().newQuery("UPDATE studio_settings SET id = id WHERE key = 'main'").execute();
    const record = new Record(tx.findCollectionByNameOrId("cash_takes"), {
      take_no: ledger.nextNumber(tx, "cash_takes", "take_no", "CT-"),
      taken_on: day,
      taken_by: takenBy,
      reason,
      amount,
      paid_from: paidFrom,
      recorded_by_id: account.id,
      recorded_by: ledger.actorName(account),
      recorded_role: role,
      voided: false,
      client_key: key,
      pool_day: extra?.pool_day || "",
      pool: extra?.pool || null,
    });
    tx.save(record);
    saved = summary(record);
  });
  return saved;
}

/** Voids one (kept on record, no longer counted). */
function voidTake(app, account, id, body) {
  const ledger = require(__hooks + "/studio_ledger.js");
  const reason = ledger.readReason(body?.reason);
  let saved;
  app.runInTransaction((tx) => {
    let record;
    try { record = tx.findRecordById("cash_takes", id); } catch (_) { throw new NotFoundError("Record not found."); }
    if (record.getBool("voided")) throw new ApiError(409, "This one was already voided.");
    if (account.getString("role") !== "admin") {
      if (record.getString("recorded_by_id") !== account.id) throw new ForbiddenError("Only the admin can void another person's record.");
      if (record.getString("taken_on") !== require(__hooks + "/studio_expenses.js").today()) throw new ForbiddenError("Only today's records can be voided here. Ask the admin.");
    }
    record.set("voided", true);
    record.set("void_reason", reason);
    record.set("voided_by", ledger.actorName(account));
    record.set("voided_at", new Date().toISOString().replace("T", " "));
    tx.save(record);
    saved = summary(record);
  });
  return saved;
}

/** Records of the Manila days from..to (both optional), newest first; a cashier sees their own. */
function list(app, account, from, to) {
  const filters = [];
  const params = {};
  if (from) { filters.push("taken_on >= {:from}"); params.from = from; }
  if (to) { filters.push("taken_on <= {:to}"); params.to = to; }
  if (account.getString("role") !== "admin") { filters.push("recorded_by_id = {:me}"); params.me = account.id; }
  return app.findRecordsByFilter("cash_takes", filters.join(" && ") || "id != ''", "-taken_on,-created", 0, 0, params).map(summary);
}

/** Names written before, most used first, so the same person is spelled the same way. */
function names(app) {
  const uses = new Map();
  for (const record of app.findRecordsByFilter("cash_takes", "voided = false", "-created", 500, 0)) {
    const name = record.getString("taken_by");
    const key = name.toLowerCase();
    const found = uses.get(key);
    if (found) found.uses++;
    else uses.set(key, { name, uses: 1 });
  }
  return [...uses.values()].sort((a, b) => b.uses - a.uses).slice(0, 40).map((item) => item.name);
}

module.exports = { create, list, names, summary, voidTake };
