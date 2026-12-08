/// <reference path="../pb_data/types.d.ts" />

// The cashier money switch (rules in studio_money_rights.js).
routerAdd("GET", "/api/studioflow/money-rights", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["cashier", "admin"]);
  return e.json(200, require(__hooks + "/studio_money_rights.js").status(e.app, account));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/money-rights", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  return e.json(200, require(__hooks + "/studio_money_rights.js").change(e.app, account, e.requestInfo().body || {}));
}, $apis.requireAuth("users"), $apis.bodyLimit(4096));
