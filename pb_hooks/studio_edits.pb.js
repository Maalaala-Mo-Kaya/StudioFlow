/// <reference path="../pb_data/types.d.ts" />
// FOR EDITS (studio_edits.js): the chosen photos cut (moved) to one folder for the editor.

routerAdd("GET", "/api/studioflow/for-edits", (e) => {
  const edits = require(__hooks + "/studio_edits.js");
  return e.json(200, edits.list(e.app, e.auth));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/for-edits/{id}/send", (e) => {
  const edits = require(__hooks + "/studio_edits.js");
  return e.json(200, edits.send(e.app, e.request.pathValue("id"), e.auth));
}, $apis.requireAuth("users"));

// View photos, once they were cut to FOR EDITS: the files in the client's FOR EDITS folder.
routerAdd("GET", "/api/studioflow/for-edits/{id}", (e) => {
  const edits = require(__hooks + "/studio_edits.js");
  return e.json(200, edits.photos(e.app, e.request.pathValue("id"), e.auth));
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/studioflow/for-edits/{id}/image/{photo}", (e) => {
  const edits = require(__hooks + "/studio_edits.js");
  const query = e.request.url.query();
  const photo = edits.openPhoto(e.app, e.request.pathValue("id"), e.auth, e.request.pathValue("photo"), query.get("name"));
  try {
    const file = photo.root.open(photo.name);
    try {
      e.response.header().set("Cache-Control", "private, no-store");
      e.response.header().set("X-Content-Type-Options", "nosniff");
      return e.stream(200, photo.mime, file);
    } finally { file.close(); }
  } finally { photo.root.close(); }
}, $apis.requireAuth("users"));
