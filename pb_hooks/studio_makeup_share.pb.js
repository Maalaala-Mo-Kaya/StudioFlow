/// <reference path="../pb_data/types.d.ts" />
// The staff share from makeup (rules in studio_makeup_share.js). Cashier → Cash taken → Makeup share;
// Admin → Expenses → Cash taken → Makeup share.

routerAdd("GET", "/api/studioflow/makeup-share", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const expenses = require(__hooks + "/studio_expenses.js");
  const day = e.request.url.query().get("day") || expenses.today();
  if (!expenses.validDay(day)) throw new BadRequestError("Choose a valid day.");
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { day, ...require(__hooks + "/studio_makeup_share.js").overview(e.app, day) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/makeup-share", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const saved = require(__hooks + "/studio_makeup_share.js").give(e.app, account, e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, { rows: saved });
}, $apis.requireAuth("users"));
