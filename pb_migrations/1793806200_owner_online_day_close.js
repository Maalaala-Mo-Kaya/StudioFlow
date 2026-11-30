/// <reference path="../pb_data/types.d.ts" />

// Cashier day close and the owner's online view:
// - cashier_day_closes: a cashier's end-of-day count (DC-000001…) beside what the payments and
//   refunds say they should have (pb_hooks/studio_day_close.js). Saved by the day-close route only and
//   never changed; a recount is a new record. The admin reads all, a cashier their own.
// - studio_settings.owner_sync_status (hidden): the owner sync program's last report
//   (scripts/owner-sync, shown in Admin → Owner Online).
// - Online registration was dropped before release. Servers that had its test migration
//   (1793806100) lose its fields here; on other servers there is nothing to remove.
migrate((app) => {
  const closes = new Collection({
    name: "cashier_day_closes", type: "base",
    listRule: "@request.auth.disabled = false && (@request.auth.role = 'admin' || (@request.auth.role = 'cashier' && cashier_id = @request.auth.id))",
    viewRule: "@request.auth.disabled = false && (@request.auth.role = 'admin' || (@request.auth.role = 'cashier' && cashier_id = @request.auth.id))",
    createRule: null, updateRule: null, deleteRule: null,
  });
  closes.fields.add(
    new TextField({ name: "close_no", required: true, max: 20 }),
    new TextField({ name: "day", required: true, max: 10 }),
    new TextField({ name: "cashier_id", required: true, max: 30 }),
    new TextField({ name: "cashier_name", max: 120 }),
    new NumberField({ name: "recount", onlyInt: true }),
    new NumberField({ name: "float" }),
    new JSONField({ name: "counted" }),
    new JSONField({ name: "expected" }),
    new JSONField({ name: "difference" }),
    new JSONField({ name: "detail" }),
    new TextField({ name: "note", max: 500 }),
    new AutodateField({ name: "created", onCreate: true }),
    new AutodateField({ name: "updated", onCreate: true, onUpdate: true }),
  );
  closes.addIndex("idx_cashier_day_closes_no", true, "`close_no`", "");
  closes.addIndex("idx_cashier_day_closes_day", false, "`day`, `cashier_id`", "");
  app.save(closes);

  const settings = app.findCollectionByNameOrId("studio_settings");
  if (!settings.fields.getByName("owner_sync_status")) settings.fields.add(new JSONField({ name: "owner_sync_status", hidden: true, maxSize: 65536 }));
  settings.fields.removeByName("online_sync_key");
  settings.fields.removeByName("online_sync_status");
  app.save(settings);

  const registrations = app.findCollectionByNameOrId("registrations");
  if (registrations.fields.getByName("online_ref")) {
    registrations.removeIndex("idx_registrations_online_ref");
    registrations.fields.removeByName("online_ref");
    registrations.fields.removeByName("online_submitted_at");
    app.save(registrations);
  }
}, (app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  settings.fields.removeByName("owner_sync_status");
  app.save(settings);
  app.delete(app.findCollectionByNameOrId("cashier_day_closes"));
});
