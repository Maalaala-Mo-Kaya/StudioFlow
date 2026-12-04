/// <reference path="../pb_data/types.d.ts" />

// add_ons.studio_share: on an MUA add-on, the studio's share of its price in pesos (e.g. "Hair only"
// ₱100 with a studio share of ₱20: ₱20 stays with the studio, ₱80 is the MUA team's). 0 = none, and
// always 0 on Studio add-ons (registration_billing.pb.js cleans it). Copied into each order's add-on
// snapshot when sold (studio_pricing.snapshotAddOn), so a later change doesn't rewrite past orders.
// Shown on the Owner master list's MUA & SHARES page.
migrate((app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  if (!addOns.fields.getByName("studio_share")) addOns.fields.add(new NumberField({ name: "studio_share", min: 0 }));
  app.save(addOns);
}, (app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  addOns.fields.removeByName("studio_share");
  app.save(addOns);
});
