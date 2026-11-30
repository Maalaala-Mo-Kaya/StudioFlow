/// <reference path="../pb_data/types.d.ts" />
// Studio expenses (rules in studio_expenses.js). Admin and cashiers record; a cashier's expense is
// cash from their drawer and comes off their day close. Admin → Analytics → Expenses and the master
// Overall Excel (EXPENSES sheet) show them.

routerAdd("GET", "/api/studioflow/expenses", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const expenses = require(__hooks + "/studio_expenses.js");
  const account = workflow.staff(e.app, e.auth, ["admin", "cashier"]);
  const query = e.request.url.query();
  const from = query.get("from") || "";
  const to = query.get("to") || "";
  if ((from && !expenses.validDay(from)) || (to && !expenses.validDay(to)) || (from && to && from > to)) {
    throw new BadRequestError("Choose a valid period (From on or before To).");
  }
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { today: expenses.today(), rows: expenses.list(e.app, account, from, to) });
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/studioflow/expenses/suggestions", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { items: require(__hooks + "/studio_expenses.js").suggestions(e.app) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/expenses", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const saved = require(__hooks + "/studio_expenses.js").create(e.app, account, e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/expenses/{id}/void", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  const saved = require(__hooks + "/studio_expenses.js").voidExpense(e.app, account, e.request.pathValue("id"), e.requestInfo().body || {});
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"));

// The receipt photo (multipart field "receipt"), after the expense is saved.
routerAdd("POST", "/api/studioflow/expenses/{id}/receipt", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin", "cashier"]);
  let files = [];
  try { files = e.findUploadedFiles("receipt") || []; } catch (_) { files = []; }
  if (!files.length || !files[0]) throw new BadRequestError("Choose the receipt photo.");
  const saved = require(__hooks + "/studio_expenses.js").attachReceipt(e.app, account, e.request.pathValue("id"), files[0]);
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, saved);
}, $apis.requireAuth("users"), $apis.bodyLimit(9 << 20));

// Expenses are never deleted (voided instead), even by a superuser in the dashboard.
onRecordDelete((e) => {
  throw new BadRequestError("Expenses are kept on record. Void it instead.");
}, "expenses");

// A category already used on an expense can't be deleted: turn it off instead.
onRecordDeleteRequest((e) => {
  const used = e.app.findRecordsByFilter("expenses", "category = {:id}", "", 1, 0, { id: e.record.id }).length;
  if (used) throw new BadRequestError("This category is used on expenses. Turn it off instead.");
  e.next();
}, "expense_categories");

// Category names: trimmed, not empty. Renaming one keeps the name saved on earlier expenses.
onRecordCreateRequest((e) => {
  e.record.set("name", String(e.record.getString("name")).trim().replace(/\s+/g, " "));
  if (!e.record.getString("name")) throw new BadRequestError("Write the category name.");
  e.next();
}, "expense_categories");
onRecordUpdateRequest((e) => {
  e.record.set("name", String(e.record.getString("name")).trim().replace(/\s+/g, " "));
  if (!e.record.getString("name")) throw new BadRequestError("Write the category name.");
  e.next();
}, "expense_categories");
