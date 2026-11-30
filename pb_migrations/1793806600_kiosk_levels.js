/// <reference path="../pb_data/types.d.ts" />

// studio_settings.kiosk_levels_off: school level kinds (pb_hooks/studio_levels.js, e.g. "shs") the
// kiosk does not take right now (Admin → Client Types & Sessions). Empty = every level, so a level a
// school adds later is on until switched off.
migrate((app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  if (!settings.fields.getByName("kiosk_levels_off")) settings.fields.add(new JSONField({ name: "kiosk_levels_off", maxSize: 4096 }));
  app.save(settings);
}, (app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  settings.fields.removeByName("kiosk_levels_off");
  app.save(settings);
});
