/// <reference path="../pb_data/types.d.ts" />

// The automatic no-makeup add-on may now be one per gender (and per school level): a male one and a female
// one are both on. The old unique indexes allowed a single active default per client type, which made that
// impossible. The overlap rule (same clients, same gender, same levels) stays in registration_billing.pb.js
// (onRecordValidate on add_ons), which is what refuses two defaults for the same clients.
migrate((app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  for (const kind of ["school", "walkin"]) addOns.removeIndex("idx_addon_default_" + kind);
  app.save(addOns);
}, (app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  for (const kind of ["school", "walkin"]) {
    addOns.addIndex("idx_addon_default_" + kind, true, "default_when_no_mua",
      `is_active = 1 AND default_when_no_mua = 1 AND client_kind IN ('', 'both', '${kind}')`);
  }
  app.save(addOns);
});
