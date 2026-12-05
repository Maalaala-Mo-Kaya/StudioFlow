/// <reference path="../pb_data/types.d.ts" />

// admin_events are kept for good (studio_admin_events.js): even the dashboard can't delete one.
onRecordDelete(() => {
  throw new BadRequestError("Admin events are kept for good and can't be deleted.");
}, "admin_events");

onRecordUpdate(() => {
  throw new BadRequestError("Admin events can't be changed.");
}, "admin_events");
