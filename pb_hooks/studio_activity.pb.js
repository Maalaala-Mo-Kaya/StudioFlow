/// <reference path="../pb_data/types.d.ts" />

// Admin → Activity log (rules in studio_activity.js): GET ?from=YYYY-MM-DD&to=YYYY-MM-DD&kind=money|order|expense|system
// (Manila days). Reads existing records only; nothing is stored for it.
routerAdd("GET", "/api/studioflow/activity", (e) => {
  const query = e.request.url.query();
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, require(__hooks + "/studio_activity.js").activity(e.app, e.auth, query.get("from"), query.get("to"), query.get("kind")));
}, $apis.requireAuth("users"));
