/// <reference path="../pb_data/types.d.ts" />

// Admin → Storage (rules in studio_storage_cleanup.js). GET shows what would be freed for the clients
// the Chooser marked done on ?day= (Manila, YYYY-MM-DD); POST { day, kinds, password } moves it to
// <photo root>/_CLEANUP/<day>/ (nothing is erased).
routerAdd("GET", "/api/studioflow/storage-cleanup", (e) => {
  const cleanup = require(__hooks + "/studio_storage_cleanup.js");
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, cleanup.preview(e.app, e.auth, (() => {
    const value = e.request.url.query().get("day");
    if (!value) return require(__hooks + "/studio_numbering.js").manilaDay();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestError("Choose a day.");
    return value;
  })()));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/storage-cleanup", (e) => {
  const cleanup = require(__hooks + "/studio_storage_cleanup.js");
  const body = e.requestInfo().body || {};
  const day = (() => {
    const value = String(body.day || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestError("Choose a day.");
    return value;
  })();
  const kinds = Array.isArray(body.kinds) ? body.kinds.map(String) : [];
  const password = typeof body.password === "string" ? body.password : "";
  return e.json(200, cleanup.clean(e.app, e.auth, day, kinds, password));
}, $apis.requireAuth("users"), $apis.bodyLimit(4096));

// The _CLEANUP folder: GET lists its day folders (size, age); POST { days | olderThan, password } erases the
// day folders at least `olderThan` days old, or the `days` picked, for good (admin password).
routerAdd("GET", "/api/studioflow/storage-cleanup/archive", (e) => {
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, require(__hooks + "/studio_storage_cleanup.js").archive(e.app, e.auth));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/storage-cleanup/archive/empty", (e) => {
  const body = e.requestInfo().body || {};
  const password = typeof body.password === "string" ? body.password : "";
  return e.json(200, require(__hooks + "/studio_storage_cleanup.js").emptyArchive(e.app, e.auth, body.olderThan, password, body.days));
}, $apis.requireAuth("users"), $apis.bodyLimit(4096));
