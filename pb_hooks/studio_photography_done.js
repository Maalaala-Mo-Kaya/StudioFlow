// Photography is closed by the Photo Chooser, not by the photographer (there is no Mark Done any
// more). The photographer just selects the next client; the client stays on the Photo Floor, may be
// shot again on any camera, and sees their photos in the Chooser as they are taken. After the client
// has chosen and the photos were sent to edits, the Chooser asks "Is <client> done?":
// - done: status done_shooting (shoot_completed follows), photo_status at least shot_raw, every
//   assigned photography session marked completed. The client leaves the Photo Floor lists; new
//   shots of them are parked (studio_shoot_review.js uploadBlock). Refused while a camera is still
//   linked to the client, or while a laptop still holds shots of them waiting to be checked
//   (Auto-send's heartbeat, `review`), so no shot is left behind.
// - not done (undo, admin or chooser): back on the floor (status shooting), before production only.
// Recorded in registrations.photography.closed { at, by, by_name } (or reopened).
const workflow = require(__hooks + "/studio_workflow.js");

/** Shots of this client still waiting to be checked on a laptop (Auto-send heartbeats heard in the last 2 min). */
function laptopShots(app, registrationId) {
  const camera = require(__hooks + "/studio_camera_import.js");
  const waiting = [];
  for (const station of app.findRecordsByFilter("camera_stations", "enabled = true", "", 0, 0)) {
    const status = camera.status(app, station);
    const count = status.sender && status.sender.seenAgo <= 120 ? status.sender.review?.[registrationId] || 0 : 0;
    if (count > 0) waiting.push({ camera: status.name, count });
  }
  return waiting;
}

function cameraName(app, station) {
  let who = "";
  try {
    const user = app.findRecordById("users", station.getString("session_photographer"));
    who = user.getString("name") || user.getString("username");
  } catch (_) { /* no photographer recorded */ }
  return station.getString("name") + (who ? " (" + who + ")" : "");
}

function setDone(app, id, auth, done) {
  const account = workflow.staff(app, auth, ["admin", "chooser"]);
  const name = account.getString("name") || account.getString("username");
  const result = workflow.withRegistration(app, id, (tx, record) => {
    const status = record.getString("status");
    if (status === "cancelled" || status === "released") throw new ApiError(409, "This job order is closed.");
    const plan = workflow.json(record, "photography") || { sources: {}, tasks: [] };
    if (done) {
      if (workflow.finishedShoot.includes(status)) return { done: true, already: true };
      if (!["paid", "shooting"].includes(status) || !workflow.paymentEligible(record)) {
        throw new ApiError(409, "Only paid clients on the Photo Floor can be marked done.");
      }
      const linked = tx.findRecordsByFilter("camera_stations", "active_registration = {:id}", "", 0, 0, { id: record.id });
      if (linked.length) {
        throw new ApiError(409, linked.map((station) => cameraName(tx, station)).join(", ")
          + (linked.length === 1 ? " is" : " are") + " still on this client. Ask the photographer to move to the next client first.");
      }
      const waiting = laptopShots(tx, record.id);
      if (waiting.length) {
        throw new ApiError(409, waiting.map((item) => item.count + " shot" + (item.count === 1 ? "" : "s") + " on " + item.camera + "'s laptop").join(", ")
          + " still wait to be checked by the photographer. Ask them to check the shots first.");
      }
      // Assigned sessions are closed with the rest (they are not used on the Photo Floor any more).
      const now = new Date().toISOString();
      for (const task of plan.tasks || []) {
        if (task.removedAt || task.status === "completed") continue;
        task.status = "completed";
        task.completedAt = now;
        delete task.finishingAt;
      }
      plan.closed = { at: now, by: account.id, by_name: name };
      record.set("photography", plan);
      record.set("status", "done_shooting");
      if (["", "pending_shoot"].includes(record.getString("photo_status"))) record.set("photo_status", "shot_raw");
      tx.save(record);
      return { done: true };
    }
    if (status !== "done_shooting") throw new ApiError(409, "This client is still on the Photo Floor.");
    if (!["", "none", "pending_framing"].includes(record.getString("framing_status"))) {
      throw new ApiError(409, "Production has started on this order, so it can't go back to the Photo Floor here.");
    }
    if (!workflow.paymentEligible(record)) throw new ApiError(409, "Only paid clients can go back to the Photo Floor.");
    // Back on the floor: its assigned sessions (if any) are open again, so the status can follow.
    for (const task of plan.tasks || []) {
      if (task.removedAt) continue;
      task.status = "pending";
      delete task.completedAt;
    }
    plan.reopened = { at: new Date().toISOString(), by: account.id, by_name: name };
    delete plan.closed;
    record.set("photography", plan);
    record.set("status", "shooting");
    if (record.getString("photo_status") === "shot_raw") record.set("photo_status", "pending_shoot");
    tx.save(record);
    return { done: false };
  });
  require(__hooks + "/studio_station_events.js").notify(app);
  return result;
}

module.exports = { laptopShots, setDone };
