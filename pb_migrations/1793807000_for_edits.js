/// <reference path="../pb_data/types.d.ts" />

// registrations.for_edits: when the client's chosen photos were last sent to the central FOR EDITS
// folder (SEND TO EDITS, pb_hooks/studio_edits.js): { at, by, by_name, count, key, folder }.
// Server-owned (studio_registration.pb.js refuses it in a request).
migrate((app) => {
  const registrations = app.findCollectionByNameOrId("registrations");
  if (!registrations.fields.getByName("for_edits")) {
    registrations.fields.add(new JSONField({ name: "for_edits", maxSize: 4000 }));
    app.save(registrations);
  }
}, (app) => {
  const registrations = app.findCollectionByNameOrId("registrations");
  registrations.fields.removeByName("for_edits");
  app.save(registrations);
});
