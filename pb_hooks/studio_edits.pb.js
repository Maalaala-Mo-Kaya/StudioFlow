/// <reference path="../pb_data/types.d.ts" />
// FOR EDITS (studio_edits.js): the chosen photos copied to one folder for the editor.

routerAdd("GET", "/api/studioflow/for-edits", (e) => {
  const edits = require(__hooks + "/studio_edits.js");
  return e.json(200, edits.list(e.app, e.auth));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/for-edits/{id}/send", (e) => {
  const edits = require(__hooks + "/studio_edits.js");
  return e.json(200, edits.send(e.app, e.request.pathValue("id"), e.auth));
}, $apis.requireAuth("users"));
