/// <reference path="../pb_data/types.d.ts" />

// studio_settings.kiosk_schools: the school(s) being photographed now, { ids, at } (Admin → Client
// Types & Sessions). The kiosk offers only those schools. No ids = every school.
migrate((app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  if (!settings.fields.getByName("kiosk_schools")) settings.fields.add(new JSONField({ name: "kiosk_schools", maxSize: 4096 }));
  app.save(settings);
}, (app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  settings.fields.removeByName("kiosk_schools");
  app.save(settings);
});
