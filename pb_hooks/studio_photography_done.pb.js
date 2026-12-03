/// <reference path="../pb_data/types.d.ts" />

// The Chooser closes a client's photography ({ done: true }), or puts them back on the Photo Floor
// ({ done: false }). Admin or chooser. Rules in studio_photography_done.js.
routerAdd("POST", "/api/studioflow/photography-done/{id}", (e) => {
  const body = e.requestInfo().body || {};
  if (typeof body.done !== "boolean") throw new BadRequestError("Say whether the client is done (done: true or false).");
  return e.json(200, require(__hooks + "/studio_photography_done.js").setDone(e.app, e.request.pathValue("id"), e.auth, body.done));
}, $apis.requireAuth("users"));
