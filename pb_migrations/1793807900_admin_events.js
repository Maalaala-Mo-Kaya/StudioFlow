/// <reference path="../pb_data/types.d.ts" />

// admin_events: what the admin does to the system itself, kept for good and shown in Admin → Activity
// Log: DEV CON (deleting every client record, its refused attempts, the chooser limit and MUA station
// switches), Storage (cleanup moves and deleted cleanup days) and the blind count switch. Written by
// the server only (pb_hooks/studio_admin_events.js); no API can create, change or delete one, and
// DEV CON's wipe never touches it (it is not client data), so a wipe stays on record.
migrate((app) => {
  const events = new Collection({
    name: "admin_events", type: "base",
    listRule: null, viewRule: null, createRule: null, updateRule: null, deleteRule: null,
  });
  events.fields.add(
    // devcon_wipe, devcon_wipe_refused, devcon_switch, storage_cleanup, storage_emptied, settings_switch…
    new TextField({ name: "kind", required: true, max: 40 }),
    new TextField({ name: "title", required: true, max: 120 }),
    new TextField({ name: "detail", max: 2000 }),
    new TextField({ name: "by", max: 120 }),
    new TextField({ name: "by_id", max: 30 }),
    new JSONField({ name: "data", maxSize: 20000 }),
    new AutodateField({ name: "created", onCreate: true }),
    new AutodateField({ name: "updated", onCreate: true, onUpdate: true }),
  );
  events.addIndex("idx_admin_events_created", false, "`created`", "");
  app.save(events);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("admin_events"));
});
