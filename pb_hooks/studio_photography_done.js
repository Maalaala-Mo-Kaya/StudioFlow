// Photography is closed by the Photo Chooser, not by the photographer (there is no Mark Done any
// more). The photographer just selects the next client; the client stays on the Photo Floor, may be
// shot again on any camera, and sees their photos in the Chooser as they are taken. After the client
// has chosen and the photos were sent to edits, the Chooser asks "Is <client> done?":
// - done: status done_shooting (shoot_completed follows), photo_status at least shot_raw, every
//   assigned photography session marked completed. The client leaves the Photo Floor lists; new
//   shots of them are parked (studio_shoot_review.js uploadBlock). Refused while a camera is still
//   linked to the client, or while a laptop still holds shots of them to check or to send (Auto-send's
//   heartbeat, `review` / `unsent`), or went offline while its camera had them (`laptopShots`), so
//   no shot is left behind. An offline laptop may be passed over on purpose (`force`).
// - not done (undo, admin or chooser): back on the floor (status shooting), before production only.
// Recorded in registrations.photography.closed { at, by, by_name } (or reopened).
const workflow = require(__hooks + "/studio_workflow.js");

/** A laptop not heard from for this long is offline (as the Photo Floor shows it). */
const silentAfterS = 30;
/** What a laptop said is kept in mind this long (the camera's link log keeps 12 h too). */
const rememberMs = 12 * 3600 * 1000;
/**
 * After a camera leaves a client, its laptop gets this long to report what it still holds. (Mark done
 * on that laptop doesn't wait for it: it sends its own count, `report` in setDone.)
 */
const reportGraceMs = 15000;

/**
 * Laptops (Auto-send) that hold, or may hold, shots of this client:
 * - shots still to check or still to send (Wi-Fi down, server busy), per its last heartbeat;
 * - a laptop that was sending while its camera had this client and has not been heard from since
 *   (it went offline while shooting them: the server can't know what it still holds). A laptop not
 *   heard from during that time (closed, Auto-send not used then) is not counted.
 * `hard`: the laptop is online, so the photographer can deal with them now. Otherwise the laptop is
 * offline: closing anyway is allowed (`force`), and its late shots are kept on the server.
 * Only each camera's sender status file and link log are read.
 */
function laptopShots(app, registrationId, report) {
  const camera = require(__hooks + "/studio_camera_import.js");
  const found = [];
  const now = Date.now();
  for (const station of app.findRecordsByFilter("camera_stations", "enabled = true", "", 0, 0)) {
    // The laptop asking to close reported for itself just now (Mark done): its count, not its last heartbeat.
    if (report && report.station === station.id) {
      if (report.held > 0) {
        found.push({ camera: cameraName(app, station), count: report.held, silent: false, minutes: 0, hard: true });
      }
      continue;
    }
    const sender = camera.sender(station.getString("watch_folder"));
    if (!sender || sender.via !== "browser") continue;
    const heardAt = now - sender.seenAgo * 1000;
    if (now - heardAt > rememberMs) continue;
    const count = (Number(sender.review[registrationId]) || 0) + (Number(sender.unsent?.[registrationId]) || 0);
    const span = camera.linkSpanFor(station, registrationId);
    const unheard = !!span && now - span.end < rememberMs && heardAt >= span.start - 60000 && heardAt < span.end + reportGraceMs;
    if (!count && !unheard) continue;
    const silent = sender.seenAgo > silentAfterS;
    found.push({ camera: cameraName(app, station), count, silent, minutes: Math.round(sender.seenAgo / 60), hard: !silent });
  }
  return found;
}

/** Why closing waits, in words the Chooser can pass on. */
function laptopMessage(found) {
  return found.map((item) => {
    if (!item.silent) {
      return item.count
        ? `${item.count} shot${item.count === 1 ? "" : "s"} of this client ${item.count === 1 ? "is" : "are"} still on ${item.camera}'s laptop (to check or to send). Ask the photographer to check them and wait until they are sent.`
        : `${item.camera} just moved off this client and its laptop is still sending. Try again in a few seconds.`;
    }
    const since = item.minutes >= 1 ? `${item.minutes} min` : "a moment";
    return `${item.camera}'s laptop has not been heard from for ${since} (Wi-Fi down, asleep or closed)`
      + (item.count ? ` and still had ${item.count} shot${item.count === 1 ? "" : "s"} of this client to send.` : " and may still hold shots of this client.")
      + " Get it back on the Wi-Fi so they are sent";
  }).join(" ");
}

function cameraName(app, station) {
  const who = require(__hooks + "/studio_camera_import.js").photographerName(app, station);
  return station.getString("name") + (who ? " (" + who + ")" : "");
}

/**
 * `report` { station, held }: Mark done on the Photo Floor, sent by the laptop of that camera right after
 * it sent the client's last shots and moved off them: its own count of the client's shots it still holds.
 * It stands in for that laptop's heartbeat (no waiting for the next one); 0 closes at once, more refuses.
 */
function setDone(app, id, auth, done, force = false, report = null) {
  // The photographer may mark a client done (Mark done on the Photo Floor, after their camera moved
  // off them); putting one back on the floor stays with the Chooser and the admin (a photographer
  // re-shoots through the re-shoot route instead).
  const account = workflow.staff(app, auth, done ? ["admin", "chooser", "photographer"] : ["admin", "chooser"]);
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
      // Shots of this client still on a laptop (or a laptop that went offline while shooting them).
      // An offline laptop may be passed over on purpose (force): its late shots are then kept on the
      // server for the admin (Camera Import → Late shots kept on the server), never lost.
      const waiting = laptopShots(tx, record.id, report).filter((item) => item.hard || !force);
      if (waiting.length) {
        const offline = waiting.every((item) => !item.hard);
        throw new ApiError(409, laptopMessage(waiting) + (offline
          ? ", or close anyway: shots that arrive later are kept on the server for the admin (Camera Import → Late shots)."
          : ""), offline ? { laptopOffline: new ValidationError("laptop_offline", "A laptop that may hold shots of this client is offline.") } : {});
      }
      // Assigned sessions are closed with the rest (they are not used on the Photo Floor any more).
      const now = new Date().toISOString();
      for (const task of plan.tasks || []) {
        if (task.removedAt || task.status === "completed") continue;
        task.status = "completed";
        task.completedAt = now;
        delete task.finishingAt;
      }
      // The Chooser (or admin) closing a client whose folder holds no photo: they took their pictures
      // by hand, so the client counts as already picked (the server looks, nothing is taken on trust).
      // Kept inside `closed`, so a re-shoot or retake (which clear it) puts them back to "not yet".
      const byHand = ["admin", "chooser"].includes(account.getString("role"))
        && require(__hooks + "/studio_photo_selection.js").photoCount(tx, record) === 0;
      plan.closed = { at: now, by: account.id, by_name: name, ...(byHand ? { noPhotos: true } : {}) };
      record.set("photography", plan);
      record.set("status", "done_shooting");
      if (["", "pending_shoot"].includes(record.getString("photo_status"))) record.set("photo_status", "shot_raw");
      tx.save(record);
      return { done: true, ...(byHand ? { noPhotos: true } : {}) };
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
