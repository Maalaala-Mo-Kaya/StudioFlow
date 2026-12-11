/// <reference path="../pb_data/types.d.ts" />
// Cash taken from the cashier (rules in studio_cash_takes.js). Not an expense: it only comes off the
// drawer in Close my day. Cashier → Cash taken; Admin → Expenses.

routerAdd("GET", "/api/studioflow/cash-takes", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const expenses = require(__hooks + "/studio_expenses.js");
  const takes = require(__hooks + "/studio_cash_takes.js");
  const query = e.request.url.query();
  const from = query.get("from") || "";
  const to = query.get("to") || "";
  if ((from && !expenses.validDay(from)) || (to && !expenses.validDay(to)) || (from && to && from > to)) {
    throw new BadRequestError("Choose a valid period (From on or before To).");
  }
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { today: expenses.today(), rows: takes.list(e.app, account, from, to), names: takes.names(e.app) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/cash-takes", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const saved = require(__hooks + "/studio_cash_takes.js").create(e.app, account, e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/cash-takes/{id}/void", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const saved = require(__hooks + "/studio_cash_takes.js").voidTake(e.app, account, e.request.pathValue("id"), e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

// Never deleted (voided instead), even by a superuser in the dashboard.
onRecordDelete((e) => {
  throw new BadRequestError("Cash taken is kept on record. Void it instead.");
}, "cash_takes");
