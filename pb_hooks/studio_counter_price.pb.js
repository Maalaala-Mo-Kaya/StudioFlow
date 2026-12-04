/// <reference path="../pb_data/types.d.ts" />

// The cashier sets (or changes) the price and note of an add-on priced at the counter (a big frame):
// { addOn: <add-on id on the order>, amount: <whole pesos>, detail?: "20x24 gold, wood" }.
// Rules in studio_counter_price.js.
routerAdd("POST", "/api/studioflow/registrations/{id}/counter-price", (e) => {
  const body = e.requestInfo().body || {};
  return e.json(200, require(__hooks + "/studio_counter_price.js").setPrice(e.app, e.request.pathValue("id"), e.auth, body));
}, $apis.requireAuth("users"), $apis.bodyLimit(4096));
