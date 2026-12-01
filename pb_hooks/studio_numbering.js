// Call inside the same write transaction as the payment or queue handoff.
function next(app, scope) {
  const value = new DynamicModel({ last_number: 0 });
  app.db().newQuery(`INSERT INTO studio_number_sequences (scope, last_number) VALUES ({:scope}, 1)
    ON CONFLICT(scope) DO UPDATE SET last_number = last_number + 1 RETURNING last_number`)
    .bind({ scope }).one(value);
  return value.last_number;
}

function issueJobOrder(app, record) {
  if (record.getString("job_order_no")) return false;
  record.set("job_order_no", String(next(app, "job_order")).padStart(5, "0"));
  return true;
}

/** The Manila (UTC+8) day of a time, YYYY-MM-DD: priority numbers start again each studio day. */
function manilaDay(timestamp = new Date().toISOString()) {
  return new Date(Date.parse(timestamp) + 8 * 3600000).toISOString().slice(0, 10);
}

/** Who already holds a priority number today (another active client), or null. */
function priorityHolder(app, day, number, exceptId) {
  const rows = arrayOf(new DynamicModel({ id: "", given_name: "", family_name: "", job_order_no: "" }));
  app.db().newQuery(`SELECT id, given_name, family_name, job_order_no FROM registrations
      WHERE queue_day = {:day} AND queue_number = {:number} AND status != 'cancelled' AND id != {:id} LIMIT 1`)
    .bind({ day, number, id: exceptId || "" }).all(rows);
  return rows[0] || null;
}

/**
 * The cashier's priority number (the stub handed to the client at the first payment). Whole number
 * 1–9999, not held by another active client today. Sets queue_number and queue_day; the client
 * joins the Photo Floor queue (queue_issued_at) when they are ready, by handoffToPhotography.
 */
function setPriorityNumber(app, record, value) {
  if (!Number.isInteger(value) || value < 1 || value > 9999) {
    throw new BadRequestError("Enter the client's priority number (a whole number from 1 to 9999).");
  }
  const day = manilaDay();
  const holder = priorityHolder(app, day, value, record.id);
  if (holder) {
    const who = [holder.given_name, holder.family_name].filter(Boolean).join(" ") || "another client";
    throw new ApiError(409, `Priority number ${value} is already given to ${who}${holder.job_order_no ? " (job order " + holder.job_order_no + ")" : ""} today. Check the stub and enter another number.`);
  }
  record.set("queue_number", value);
  record.set("queue_day", day);
}

/** Next free number of the day, for clients who reach the Photo Floor without a typed one. */
function nextPriorityNumber(app, day) {
  const value = new DynamicModel({ n: 0 });
  app.db().newQuery("SELECT COALESCE(MAX(queue_number), 0) AS n FROM registrations WHERE queue_day = {:day}")
    .bind({ day }).one(value);
  return value.n + 1;
}

/**
 * The client is ready for photos (paid, and makeup done or not needed): they join the Photo Floor
 * queue now (queue_issued_at, its arrival order). Their priority number is the one the cashier typed;
 * a client who has none (older orders, a settlement with no payment popup) gets the next free number.
 */
function handoffToPhotography(app, record, timestamp = new Date().toISOString()) {
  // MUA station off (DEV CON): makeup or grooming is skipped and the client goes to the photographers.
  require(__hooks + "/studio_mua_station.js").skipIfOff(app, record);
  if (record.getString("queue_issued_at") || !record.getString("job_order_no")
    || record.getString("status") !== "paid" || !require(__hooks + "/studio_workflow.js").paymentEligible(record)) return;
  const state = record.getString("makeup_state");
  if (state !== "completed" && (state || record.getString("makeup_service"))) return;

  if (!record.getInt("queue_number")) {
    const day = manilaDay(timestamp);
    record.set("queue_number", nextPriorityNumber(app, day));
    record.set("queue_day", day);
  }
  record.set("queue_issued_at", timestamp);
}

// PocketBase scalar fields store empty strings and zeroes. Expose absent
// numbers as null in API responses without changing storage or existing indexes.
function exposeNumbers(record) {
  if (!record.getString("job_order_no")) record.setRaw("job_order_no", null);
  if (!record.getInt("queue_number")) record.setRaw("queue_number", null);
}

/**
 * A cancelled order keeps its number, which another client may have been given since. On restore,
 * the order gets the next free number of that day instead (its place in the queue is kept).
 */
function keepPriorityFree(app, record) {
  const number = record.getInt("queue_number");
  const day = record.getString("queue_day");
  if (number && day && priorityHolder(app, day, number, record.id)) record.set("queue_number", nextPriorityNumber(app, day));
}

module.exports = { exposeNumbers, handoffToPhotography, issueJobOrder, keepPriorityFree, manilaDay, priorityHolder, setPriorityNumber };
