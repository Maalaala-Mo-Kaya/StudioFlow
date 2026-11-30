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
  const row = dayClose.report(e.app, day, day, account.id).rows[0] || null;
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, {
    day, today: now, earliest: dayClose.addDays(now, -dayClose.CLOSE_BACK_DAYS), methods: dayClose.METHODS,
    cashierName: require(__hooks + "/studio_ledger.js").actorName(account), row,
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
  return e.json(200, dayClose.report(e.app, from, to, ""));
}, $apis.requireAuth("users"));
