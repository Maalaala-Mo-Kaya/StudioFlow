// The staff share from makeup: add-ons for makeup carry a "studio share" (₱30 of a ₱150 makeup, ₱20 of
// a ₱50 grooming). For a pictorial day those shares are added up and split equally among the people
// ticked (photographer, cashier, chooser…).
//
// - Counted: job orders (paid at least once, not cancelled) of the pictorial day, as sold. A client
//   with no makeup adds nothing.
// - Not an expense: it comes from MUA money, which Studio sales leave out. Each person's part is saved
//   as cash taken (studio_cash_takes.js), so it comes off the drawer and is voided the same way.
// - A day can't be shared twice: only what is left of its pool can be given.
// - A cashier gives it from their own drawer today; the admin may date it back or give it outside.

/** The day's pool in centavos, by add-on. */
function poolOf(app, day) {
  const { DAY_SQL } = require(__hooks + "/studio_school_share.js");
  const { savedAddOns, studioShareCents } = require(__hooks + "/studio_pricing.js");
  const rows = arrayOf(new DynamicModel({ id: "" }));
  app.db().newQuery(`SELECT r.id AS id FROM registrations r
    WHERE COALESCE(r.job_order_no, '') != '' AND r.status != 'cancelled' AND ${DAY_SQL} = {:day}`).bind({ day }).all(rows);
  const items = new Map();
  let total = 0;
  const ids = rows.map((row) => row.id);
  for (let i = 0; i < ids.length; i += 500) {
    for (const job of app.findRecordsByIds("registrations", ids.slice(i, i + 500))) {
      for (const line of savedAddOns(job)) {
        const share = studioShareCents(app, line);
        if (!share) continue;
        const quantity = Number.isSafeInteger(line.quantity) && line.quantity > 0 ? line.quantity : 1;
        const found = items.get(line.name) || { name: line.name, count: 0, amount: 0 };
        found.count += quantity;
        found.amount += share;
        items.set(line.name, found);
        total += share;
      }
    }
  }
  return { total, items: [...items.values()] };
}

/** The parts of a day's pool already given (not voided). */
function givenFor(app, day) {
  return app.findRecordsByFilter("cash_takes", "pool_day = {:day} && voided = false", "created", 0, 0, { day });
}
const centsOf = (records) => records.reduce((sum, record) => sum + Math.round(record.getFloat("amount") * 100), 0);

/** The pool of a day, what was given, and who can be ticked (last time's people marked). */
function overview(app, day) {
  const pool = poolOf(app, day);
  const given = givenFor(app, day);
  const summary = require(__hooks + "/studio_cash_takes.js").summary;
  const [latest] = app.findRecordsByFilter("cash_takes", "pool_day != '' && voided = false", "-created", 1, 0);
  const last = latest ? JSON.parse(latest.getString("pool") || "null")?.people || [] : [];
  const staff = app.findRecordsByFilter("users", "disabled = false && (role = 'photographer' || role = 'cashier' || role = 'chooser')", "role,name", 0, 0)
    .map((user) => ({ name: user.getString("name") || user.getString("username"), role: user.getString("role") }));
  return {
    total: pool.total / 100,
    items: pool.items.map((item) => ({ name: item.name, count: item.count, amount: item.amount / 100 })),
    given: given.map(summary),
    left: Math.max(0, pool.total - centsOf(given)) / 100,
    staff,
    last,
  };
}

/** Splits `amount` (default: all that is left) equally; the spare centavos go to the first ones. */
function give(app, account, body) {
  const expenses = require(__hooks + "/studio_expenses.js");
  const takes = require(__hooks + "/studio_cash_takes.js");
  const day = String(body?.day || "");
  if (!expenses.validDay(day) || day > expenses.today()) throw new BadRequestError("Choose the pictorial day (today or earlier).");
  const key = String(body?.client_key || "");
  if (!/^[A-Za-z0-9_-]{8,90}$/.test(key)) throw new BadRequestError("Invalid request key.");
  const names = [];
  const seen = new Set();
  for (const value of Array.isArray(body?.people) ? body.people : []) {
    const name = String(value || "").trim().replace(/\s+/g, " ").slice(0, 120);
    if (name.length >= 2 && !seen.has(name.toLowerCase())) { seen.add(name.toLowerCase()); names.push(name); }
  }
  if (!names.length || names.length > 30) throw new BadRequestError("Tick who shares it.");

  let saved;
  app.runInTransaction((tx) => {
    // Serialize, so two stations can't share the same day.
    tx.db().newQuery("UPDATE studio_settings SET id = id WHERE key = 'main'").execute();
    const repeat = tx.findRecordsByFilter("cash_takes", "client_key ~ {:key} && recorded_by_id = {:me}", "take_no", 0, 0, { key: key + "-", me: account.id });
    if (repeat.length) { saved = repeat.map(takes.summary); return; }
    const pool = poolOf(tx, day);
    const left = Math.max(0, pool.total - centsOf(givenFor(tx, day)));
    if (!left) throw new ApiError(409, pool.total ? "This day's share was already given. Void it first to change it." : "No makeup share was sold on this day.");
    let amount = left;
    if (body?.amount !== undefined && body.amount !== "") amount = Math.round(expenses.readAmount(body.amount) * 100);
    if (amount > left) throw new ApiError(409, "Only ₱" + (left / 100).toFixed(2) + " of this day's share is left.");
    if (amount < names.length) throw new BadRequestError("That is too little to split.");
    const each = Math.floor(amount / names.length);
    const spare = amount - each * names.length;
    saved = names.map((name, index) => takes.create(tx, account, {
      taken_by: name,
      reason: "Makeup staff share · " + day + " (split among " + names.length + ")",
      amount: (each + (index < spare ? 1 : 0)) / 100,
      taken_on: body?.taken_on,
      paid_from: body?.paid_from,
      client_key: key + "-" + index,
    }, { pool_day: day, pool: { day, amount: amount / 100, people: names } }));
  });
  return saved;
}

module.exports = { give, overview };
