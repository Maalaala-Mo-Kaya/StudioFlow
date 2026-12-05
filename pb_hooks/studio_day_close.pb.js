/// <reference path="../pb_data/types.d.ts" />
// Cashier day close (rules in studio_day_close.js): the cashier's count at the end of the day beside
// what the payments and refunds say they should have. Cashiers see and close their own days; the admin
// sees everyone's (Admin → Analytics → Day Close) and so does the owner online.

// One cashier's day: the live figures for the signed-in account and their counts so far.
routerAdd("GET", "/api/studioflow/day-close", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const dayClose = require(__hooks + "/studio_day_close.js");
  const account = workflow.staff(e.app, e.auth, ["cashier", "admin"]);
  const now = dayClose.today();
  const day = e.request.url.query().get("day") || now;
  if (!dayClose.validDay(day) || day > now) throw new BadRequestError("Choose today or an earlier day.");
  let row = dayClose.report(e.app, day, day, account.id).rows[0] || null;
  // Blind count: a cashier sees the figures only once they have counted that day.
  const blind = account.getString("role") !== "admin" && dayClose.blindOn(e.app) && !(row && row.close);
  if (blind && row) row = dayClose.hideFigures(row);
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, {
    day, today: now, earliest: dayClose.addDays(now, -dayClose.CLOSE_BACK_DAYS), methods: dayClose.METHODS,
    cashierName: require(__hooks + "/studio_ledger.js").actorName(account), row, blind,
  });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/day-close", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const dayClose = require(__hooks + "/studio_day_close.js");
  const account = workflow.staff(e.app, e.auth, ["cashier", "admin"]);
  const saved = dayClose.close(e.app, account, e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

// The note of a count saved without one (a blind count that was off).
routerAdd("POST", "/api/studioflow/day-close/{id}/note", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const account = workflow.staff(e.app, e.auth, ["cashier", "admin"]);
  const saved = require(__hooks + "/studio_day_close.js").addNote(e.app, account, e.request.pathValue("id"), (e.requestInfo().body || {}).note);
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

// The blind count switch (admin): Admin → Analytics → Cashier Day Close.
routerAdd("POST", "/api/studioflow/day-close/blind", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const on = (e.requestInfo().body || {}).on;
  if (typeof on !== "boolean") throw new BadRequestError("Send on: true or false.");
  require(__hooks + "/studio_day_close.js").setBlind(e.app, on);
  e.app.logger().info("Day close blind count " + (on ? "ON" : "OFF"), "by", account.getString("username"));
  require(__hooks + "/studio_admin_events.js").record(e.app, account, "settings_switch", "Blind count " + (on ? "ON" : "OFF"),
    on ? "Cashiers count their drawer without seeing the expected figures." : "Cashiers see the expected figures when they count.");
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, { blind: on });
}, $apis.requireAuth("users"));

// Everyone's days, for the admin and the owner sync.
routerAdd("GET", "/api/studioflow/day-close/report", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const dayClose = require(__hooks + "/studio_day_close.js");
  workflow.staff(e.app, e.auth, ["admin"]);
  const query = e.request.url.query();
  const now = dayClose.today();
  const to = query.get("to") || now;
  const from = query.get("from") || dayClose.addDays(to, -30);
  if (!dayClose.validDay(from) || !dayClose.validDay(to) || from > to) throw new BadRequestError("Choose a valid period (From on or before To).");
  if (dayClose.addDays(from, 400) < to) throw new BadRequestError("Choose a period of at most 400 days.");
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { ...dayClose.report(e.app, from, to, ""), blind: dayClose.blindOn(e.app) });
}, $apis.requireAuth("users"));
