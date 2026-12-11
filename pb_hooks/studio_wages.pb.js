/// <reference path="../pb_data/types.d.ts" />
// Wages (rules in studio_wages.js). Cashier → Expense → Wage; Admin → Expenses → Pay wages. A wage
// payment is an expense, so it is listed, totalled and voided with the other expenses.

routerAdd("GET", "/api/studioflow/wages", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { today: require(__hooks + "/studio_expenses.js").today(), workers: require(__hooks + "/studio_wages.js").overview(e.app) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/wages/pay", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const saved = require(__hooks + "/studio_wages.js").pay(e.app, account, e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

// Someone already paid stays on the list (turn them off instead).
onRecordDeleteRequest((e) => {
  const paid = e.app.findRecordsByFilter("expenses", "worker = {:id}", "", 1, 0, { id: e.record.id }).length;
  if (paid) throw new BadRequestError("This person has wage payments on record. Turn them off instead.");
  e.next();
}, "wage_workers");

// Names: trimmed, not empty, one entry each.
onRecordCreateRequest((e) => {
  e.record.set("name", String(e.record.getString("name")).trim().replace(/\s+/g, " "));
  if (!e.record.getString("name")) throw new BadRequestError("Write the name.");
  e.next();
}, "wage_workers");
onRecordUpdateRequest((e) => {
  e.record.set("name", String(e.record.getString("name")).trim().replace(/\s+/g, " "));
  if (!e.record.getString("name")) throw new BadRequestError("Write the name.");
  e.next();
}, "wage_workers");
