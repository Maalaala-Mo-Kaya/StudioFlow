/// <reference path="../pb_data/types.d.ts" />

// Who may give money back at the counter (studio_money_rights.js). The switch is off by default: every
// cashier may refund and change a paid order's discount. When on, only the cashiers the admin ticks may.
migrate((app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  settings.fields.add(new BoolField({ name: "cashier_money_restricted" }));
  app.save(settings);
  const users = app.findCollectionByNameOrId("users");
  users.fields.add(new BoolField({ name: "money_allowed" }));
  app.save(users);
}, (app) => {
  const settings = app.findCollectionByNameOrId("studio_settings");
  settings.fields.removeByName("cashier_money_restricted");
  app.save(settings);
  const users = app.findCollectionByNameOrId("users");
  users.fields.removeByName("money_allowed");
  app.save(users);
});
