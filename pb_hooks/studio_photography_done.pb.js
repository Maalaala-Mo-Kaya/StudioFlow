/// <reference path="../pb_data/types.d.ts" />

// The Chooser closes a client's photography ({ done: true }), or puts them back on the Photo Floor
// ({ done: false }). Admin or chooser; a photographer may mark one done (Mark done). `force: true` closes even though an offline laptop may still
// hold shots of the client (they are kept on the server when they arrive). Rules in studio_photography_done.js.
routerAdd("POST", "/api/studioflow/photography-done/{id}", (e) => {
  const body = e.requestInfo().body || {};
  if (typeof body.done !== "boolean") throw new BadRequestError("Say whether the client is done (done: true or false).");
  // `laptop` { station, held }: Mark done's own report from the camera's laptop (see setDone).
  const laptop = body.laptop && typeof body.laptop.station === "string" && Number.isInteger(body.laptop.held) && body.laptop.held >= 0
    ? { station: body.laptop.station, held: body.laptop.held } : null;
  return e.json(200, require(__hooks + "/studio_photography_done.js").setDone(e.app, e.request.pathValue("id"), e.auth, body.done,
    body.force === true, laptop, typeof body.reason === "string" ? body.reason : ""));
}, $apis.requireAuth("users"));

// A client already done with photography and with no photo in their folder: record that they picked by
// hand, with the reason (Chooser or admin). studio_photography_done.js pickByHand.
routerAdd("POST", "/api/studioflow/chooser/{id}/pick-by-hand", (e) => {
  const body = e.requestInfo().body || {};
  return e.json(200, require(__hooks + "/studio_photography_done.js").pickByHand(e.app, e.request.pathValue("id"), e.auth,
    typeof body.reason === "string" ? body.reason : ""));
}, $apis.requireAuth("users"));
