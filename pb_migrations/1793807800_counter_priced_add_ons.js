/// <reference path="../pb_data/types.d.ts" />

// add_ons.counter_priced: an add-on whose price the cashier types for each client (big frames of
// different kinds). Its catalog price is 0; on an order its snapshot carries `counter_priced`,
// `priced` (false until the cashier sets it) and `detail` (the cashier's note, "20x24 gold, wood").
// The price is set and changed only through POST /api/studioflow/registrations/:id/counter-price
// (studio_counter_price.js); no payment is taken while one is unpriced (job_order.pb.js).
migrate((app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  if (!addOns.fields.getByName("counter_priced")) addOns.fields.add(new BoolField({ name: "counter_priced" }));
  app.save(addOns);
}, (app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  addOns.fields.removeByName("counter_priced");
  app.save(addOns);
});
