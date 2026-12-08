// Who may give money back at the counter: record a refund, or change the discount of an order that
// already has money on it. Admins always may. Cashiers may while the admin's switch is off (the
// default); while it is on, only the cashiers the admin ticked (users.money_allowed).
// A discount at the first payment is never restricted.
const settings = (app) => app.findFirstRecordByData("studio_settings", "key", "main");

function restricted(app) {
  try { return settings(app).getBool("cashier_money_restricted"); } catch (_) { return false; }
}

function allowed(app, account) {
  return account.getString("role") === "admin" || !restricted(app) || account.getBool("money_allowed");
}

function assertAllowed(app, account, what) {
  if (!allowed(app, account)) throw new ForbiddenError(`Your account can't ${what}. Ask the admin.`);
}

/** The signed-in account's right; the admin also gets the switch and every cashier. */
function status(app, account) {
  const result = { restricted: restricted(app), allowed: allowed(app, account) };
  if (account.getString("role") !== "admin") return result;
  return { ...result, cashiers: app.findRecordsByFilter("users", "role = 'cashier' && disabled = false", "name,username", 0, 0)
    .map((user) => ({ id: user.id, name: user.getString("name") || user.getString("username"), allowed: user.getBool("money_allowed") })) };
}

/** Admin: `{ restricted }` flips the switch, `{ cashier, allowed }` sets one cashier. Both are logged. */
function change(app, account, body) {
  const events = require(__hooks + "/studio_admin_events.js");
  if (typeof body.restricted === "boolean") {
    const record = settings(app);
    record.set("cashier_money_restricted", body.restricted);
    app.save(record);
    events.record(app, account, "money_rights", body.restricted ? "Cashier refunds limited to chosen cashiers" : "Cashier refunds open to every cashier", "", { restricted: body.restricted });
  } else if (typeof body.cashier === "string" && typeof body.allowed === "boolean") {
    let user;
    try { user = app.findRecordById("users", body.cashier); } catch (_) { throw new NotFoundError("Cashier not found."); }
    if (user.getString("role") !== "cashier") throw new BadRequestError("Choose a cashier account.");
    user.set("money_allowed", body.allowed);
    app.save(user);
    events.record(app, account, "money_rights", body.allowed ? "Cashier allowed to refund" : "Cashier not allowed to refund",
      user.getString("name") || user.getString("username"), { cashier: user.id, allowed: body.allowed });
  } else {
    throw new BadRequestError("Choose what to change.");
  }
  require(__hooks + "/studio_station_events.js").notify(app);
  return status(app, account);
}

module.exports = { allowed, assertAllowed, change, status };
