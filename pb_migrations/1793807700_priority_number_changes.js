/// <reference path="../pb_data/types.d.ts" />

// registrations.priority_changes: every correction of the client's priority number after it was set
// (POST /api/studioflow/registrations/:id/priority-number, pb_hooks/studio_priority.pb.js):
// [{ at, by, by_id, from, to, day, swapped_with?: { id, name, job_order_no } }].
// Server-owned (studio_registration.pb.js refuses it in a request).
migrate((app) => {
  const registrations = app.findCollectionByNameOrId("registrations");
  if (!registrations.fields.getByName("priority_changes")) {
    registrations.fields.add(new JSONField({ name: "priority_changes", maxSize: 20000 }));
    app.save(registrations);
  }
}, (app) => {
  const registrations = app.findCollectionByNameOrId("registrations");
  registrations.fields.removeByName("priority_changes");
  app.save(registrations);
});
