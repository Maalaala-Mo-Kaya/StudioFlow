/// <reference path="../pb_data/types.d.ts" />

// Priority numbers at the counter (rules in studio_numbering.js).

// Is this number free? The cashier's live check while typing (payment popup, Change priority).
// ?number=45 [&id=<registration>: that client's own day and not themselves]
routerAdd("GET", "/api/studioflow/priority-number/check", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  workflow.staff(e.app, e.auth, ["cashier", "admin"]);
  const query = e.request.url.query();
  const value = Number(query.get("number"));
  if (!Number.isInteger(value) || value < 1 || value > 9999) throw new BadRequestError("Enter a whole number from 1 to 9999.");
  const id = String(query.get("id") || "").slice(0, 32);
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { number: value, ...require(__hooks + "/studio_numbering.js").checkPriority(e.app, value, id) });
}, $apis.requireAuth("users"));

// Correct a client's priority number: { number, swapWith?: <the other client's id> }.
routerAdd("POST", "/api/studioflow/registrations/{id}/priority-number", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const numbering = require(__hooks + "/studio_numbering.js");
  const body = e.requestInfo().body || {};
  workflow.staff(e.app, e.auth, ["cashier", "admin"]);
  const value = Number(body.number);
  const swapWith = typeof body.swapWith === "string" ? body.swapWith : "";
  const result = workflow.withRegistration(e.app, e.request.pathValue("id"), (tx, record) => {
    const actor = workflow.staff(tx, e.auth, ["cashier", "admin"]);
    const outcome = numbering.changePriorityNumber(tx, record, value, actor, swapWith);
    return outcome.taken ? outcome : { ...outcome, registration: tx.findRecordById("registrations", record.id) };
  });
  if (result.taken) return e.json(409, { status: 409, message: result.message, data: {}, holder: result.taken });
  numbering.exposeNumbers(result.registration);
  return e.json(200, result);
}, $apis.requireAuth("users"));
