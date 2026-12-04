/// <reference path="../pb_data/types.d.ts" />

// Cashier day close: blind count (Admin → Cashier Day Close switch).
// - studio_settings.day_close_blind: while on, a cashier's Close my day doesn't show what the system
//   expects until they have saved a count for that day (studio_day_close.js). Off by default.
migrate((app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  if (!settings.fields.getByName("day_close_blind")) settings.fields.add(new BoolField({ name: "day_close_blind" }));
  app.save(settings);
}, (app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  settings.fields.removeByName("day_close_blind");
  app.save(settings);
});
