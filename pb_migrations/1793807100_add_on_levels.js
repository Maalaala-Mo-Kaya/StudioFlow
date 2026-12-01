/// <reference path="../pb_data/types.d.ts" />

// add_ons.levels: the school level kinds an add-on is for (pb_hooks/studio_levels.js), e.g. ["shs"]
// for "Hair and make up (SHS) ₱150" next to ["college"] for "Hair and make up (College) ₱250".
// Empty = every level (all add-ons so far). An add-on with levels is offered only to school clients of
// those levels (kiosk, cashier, admin), never to walk-in clients, and the server refuses it for any
// other client. The automatic no-makeup add-on may also be set per level.
migrate((app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  if (!addOns.fields.getByName("levels")) addOns.fields.add(new JSONField({ name: "levels", maxSize: 4096 }));
  app.save(addOns);
}, (app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  addOns.fields.removeByName("levels");
  app.save(addOns);
});
