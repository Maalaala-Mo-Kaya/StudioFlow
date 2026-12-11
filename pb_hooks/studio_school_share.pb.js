/// <reference path="../pb_data/types.d.ts" />
// The per-student school share (rules in studio_school_share.js). Cashier → Expense → School share;
// Admin → Expenses → School share. A payment is an expense, listed and voided with the others.

routerAdd("GET", "/api/studioflow/school-share", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const expenses = require(__hooks + "/studio_expenses.js");
  const day = e.request.url.query().get("day") || expenses.today();
  if (!expenses.validDay(day)) throw new BadRequestError("Choose a valid day.");
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { day, today: expenses.today(), schools: require(__hooks + "/studio_school_share.js").overview(e.app, day) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/school-share/rate", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const saved = require(__hooks + "/studio_school_share.js").setRate(e.app, e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/school-share/pay", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const saved = require(__hooks + "/studio_school_share.js").pay(e.app, account, e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));
