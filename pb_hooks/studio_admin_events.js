// The admin's actions on the system itself (admin_events, migration 1793807900), for Admin → Activity
// Log: DEV CON wipes and switches, storage cleanups, settings switches. Kept for good: no API can
// change or delete one (studio_admin_events.pb.js refuses deletes) and DEV CON's wipe leaves the table
// alone. A failure to write one never stops the action it records.

/** Records one event. `account`: the staff record (or null). */
function record(app, account, kind, title, detail, data) {
  try {
    const collection = app.findCollectionByNameOrId("admin_events");
    const entry = new Record(collection);
    entry.set("kind", kind);
    entry.set("title", String(title).slice(0, 120));
    entry.set("detail", String(detail || "").slice(0, 2000));
    entry.set("by", account ? account.getString("name") || account.getString("username") || account.id : "");
    entry.set("by_id", account ? account.id : "");
    entry.set("data", data || null);
    app.save(entry);
  } catch (error) {
    app.logger().warn("Could not record an admin event", "kind", kind, "error", String(error));
  }
}

module.exports = { record };
