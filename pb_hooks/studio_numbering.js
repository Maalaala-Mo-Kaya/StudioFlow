// Call inside the same write transaction as the payment or queue handoff.
function next(app, scope) {
  const value = new DynamicModel({ last_number: 0 });
  app.db().newQuery(`INSERT INTO studio_number_sequences (scope, last_number) VALUES ({:scope}, 1)
    ON CONFLICT(scope) DO UPDATE SET last_number = last_number + 1 RETURNING last_number`)
    .bind({ scope }).one(value);
  return value.last_number;
}

// DEV CON → Reuse job order numbers: a deleted client's number the admin marked reusable waits as a
// 'reuse:<number>' row in studio_number_sequences (which the wipe and the handover reset also empty).
// The next job order takes the lowest one; with none, the counter issues as always.
function takeReusable(app) {
  const rows = arrayOf(new DynamicModel({ last_number: 0 }));
  app.db().newQuery(`DELETE FROM studio_number_sequences WHERE scope = (
      SELECT scope FROM studio_number_sequences WHERE scope LIKE 'reuse:%' ORDER BY last_number LIMIT 1) RETURNING last_number`).all(rows);
  return rows.length ? rows[0].last_number : 0;
}

function issueJobOrder(app, record) {
  if (record.getString("job_order_no")) return false;
  record.set("job_order_no", String(takeReusable(app) || next(app, "job_order")).padStart(5, "0"));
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

/** Who holds a number, as the stations show it ({ id, name, jobOrder }). */
function holderInfo(holder) {
  return {
    id: holder.id,
    name: [holder.given_name, holder.family_name].filter(Boolean).join(" ") || "another client",
    jobOrder: holder.job_order_no || "",
  };
}

/**
 * Is a priority number free on the day it would belong to (the client's own day once numbered,
 * otherwise today)? For the cashier's live check while typing. { day, free, holder?, next? } (next: the
 * number after the highest given that day, offered when the typed one is taken).
 */
function checkPriority(app, value, id) {
  let day = manilaDay();
  if (id) {
    try { day = app.findRecordById("registrations", id).getString("queue_day") || day; } catch (_) { /* a new order: today */ }
  }
  const holder = priorityHolder(app, day, value, id || "");
  return { day, free: !holder, ...(holder ? { holder: holderInfo(holder), next: nextPriorityNumber(app, day) } : {}) };
}

/**
 * Corrects a client's priority number (the cashier typed the wrong stub). Numbers are labels, not
 * places: nobody else's number moves. A number another active client holds that day is refused
 * (409 with `holder`) unless `swapWith` names that client: then the two numbers are exchanged.
 * Every change is logged in `priority_changes` on both orders. Call inside withRegistration.
 */
function changePriorityNumber(tx, record, value, actor, swapWith) {
  if (!Number.isInteger(value) || value < 1 || value > 9999) {
    throw new BadRequestError("Enter the priority number (a whole number from 1 to 9999).");
  }
  const status = record.getString("status");
  if (status === "cancelled" || status === "released") throw new ApiError(409, "This order is closed: its priority number can't change.");
  const current = record.getInt("queue_number");
  if (!current && !record.getString("job_order_no")) {
    throw new ApiError(409, "This client has no priority number yet: type it when you collect the first payment.");
  }
  const day = record.getString("queue_day") || manilaDay();
  if (value === current) return { changed: false, day };
  const by = actor.getString("name") || actor.getString("username") || actor.id;
  const at = new Date().toISOString();
  const log = (target, entry) => {
    const list = require(__hooks + "/studio_workflow.js").json(target, "priority_changes");
    target.set("priority_changes", [...(Array.isArray(list) ? list : []), { at, by, by_id: actor.id, day, ...entry }].slice(-50));
  };
  const save = (target) => {
    try {
      tx.save(target);
    } catch (error) {
      if (/queue_day|queue_number|unique/i.test(String(error && error.message || error))) {
        throw new ApiError(409, `Priority number ${value} was just given to another client. Enter another number.`);
      }
      throw error;
    }
  };

  const holder = priorityHolder(tx, day, value, record.id);
  if (holder && swapWith !== holder.id) {
    // Nothing saved yet: the route answers 409 with who holds it (an ApiError can't carry it).
    const info = holderInfo(holder);
    return { taken: info, message: `Priority number ${value} is already given to ${info.name}${info.jobOrder ? " (job order " + info.jobOrder + ")" : ""} today.` };
  }
  if (holder) {
    if (!current) throw new ApiError(409, "This client has no number to give in exchange. Choose a free number.");
    // Lock the other order too, then exchange through 0 (the unique index allows one holder at a time).
    tx.db().newQuery("UPDATE registrations SET id = id WHERE id = {:id}").bind({ id: holder.id }).execute();
    const other = tx.findRecordById("registrations", holder.id);
    if (other.getInt("queue_number") !== value || other.getString("queue_day") !== day) {
      throw new ApiError(409, "The other client's number just changed. Check again.");
    }
    const mine = { id: record.id, name: [record.getString("given_name"), record.getString("family_name")].filter(Boolean).join(" "), job_order_no: record.getString("job_order_no") };
    other.set("queue_number", 0);
    save(other);
    record.set("queue_number", value);
    record.set("queue_day", day);
    log(record, { from: current, to: value, swapped_with: { id: holder.id, name: holderInfo(holder).name, job_order_no: holder.job_order_no } });
    save(record);
    other.set("queue_number", current);
    log(other, { from: value, to: current, swapped_with: mine });
    save(other);
    return { changed: true, day, swapped: holderInfo(holder) };
  }
  record.set("queue_number", value);
  record.set("queue_day", day);
  log(record, { from: current, to: value });
  save(record);
  return { changed: true, day };
}

/**
 * The order clients are taken in at the stations: by priority number. Clients with a number first,
 * an earlier studio day first, then the lower number; then the older order. Mirrored by
 * `byPriority` in src/utils/priority.ts.
 */
function comparePriority(a, b) {
  const numberA = a.getInt("queue_number");
  const numberB = b.getInt("queue_number");
  if (!numberA !== !numberB) return numberA ? -1 : 1;
  const dayA = a.getString("queue_day");
  const dayB = b.getString("queue_day");
  if (dayA !== dayB) return dayA < dayB ? -1 : 1;
  if (numberA !== numberB) return numberA - numberB;
  const createdA = a.getString("created");
  const createdB = b.getString("created");
  return createdA < createdB ? -1 : createdA > createdB ? 1 : (a.id < b.id ? -1 : 1);
}

module.exports = {
  changePriorityNumber, checkPriority, comparePriority, exposeNumbers, handoffToPhotography, issueJobOrder,
  keepPriorityFree, manilaDay, priorityHolder, setPriorityNumber,
};
