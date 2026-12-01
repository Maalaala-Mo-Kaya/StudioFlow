/// <reference path="../pb_data/types.d.ts" />

// The cashier types the client's priority (queue) number at the first payment: the number on the
// stub handed to the client, so it is never confused with the job order number.
//
// registrations.queue_day (server-owned): the Manila day the number belongs to (YYYY-MM-DD). No two
// active (not cancelled) clients share a number on the same day: the hooks refuse it with a clear
// message, and this unique index catches two cashiers saving at the same moment.
// queue_issued_at now means only "ready for photos since" (payment, or makeup done): the Photo Floor
// keeps its arrival order.
migrate((app) => {
  const registrations = app.findCollectionByNameOrId("registrations");
  if (!registrations.fields.getByName("queue_day")) {
    registrations.fields.add(new TextField({ name: "queue_day", max: 10 }));
  }
  app.save(registrations);
  // Numbers given before this change: their day is the day they were issued (Manila time).
  app.db().newQuery(`UPDATE registrations SET queue_day = date(queue_issued_at, '+8 hours')
    WHERE queue_number > 0 AND COALESCE(queue_day, '') = '' AND date(queue_issued_at, '+8 hours') IS NOT NULL`).execute();
  const fresh = app.findCollectionByNameOrId("registrations");
  fresh.addIndex("idx_registration_queue_day", true, "queue_day, queue_number",
    "queue_number > 0 AND queue_day != '' AND status != 'cancelled'");
  app.save(fresh);
}, (app) => {
  const registrations = app.findCollectionByNameOrId("registrations");
  registrations.removeIndex("idx_registration_queue_day");
  registrations.fields.removeByName("queue_day");
  app.save(registrations);
});
