/// <reference path="../pb_data/types.d.ts" />

// Admin → DEV CON (rules in studio_devcon.js). Admin only; the wipe also needs the admin's own
// password and the typed confirmation phrase.

routerAdd("GET", "/api/studioflow/devcon/summary", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, require(__hooks + "/studio_devcon.js").summary(e.app));
}, $apis.requireAuth("users"));

// Chooser photo limit override: { on: true | false }. While on, the chooser may select any number
// of photos (the package's photo selection limit is ignored).
routerAdd("POST", "/api/studioflow/devcon/chooser-override", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const on = (e.requestInfo().body || {}).on;
  if (typeof on !== "boolean") throw new BadRequestError("Send on: true or false.");
  const settings = e.app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  if (!settings) throw new NotFoundError("Studio settings were not found. Restart the server so the latest update is applied.");
  settings.set("chooser_unlimited", on);
  e.app.save(settings);
  e.app.logger().info("DEV CON: chooser photo limit override " + (on ? "ON" : "OFF"), "by", account.getString("username"));
  require(__hooks + "/studio_admin_events.js").record(e.app, account, "devcon_switch", "Chooser photo limit override " + (on ? "ON" : "OFF"),
    on ? "Clients may choose any number of photos." : "The package photo limits apply again.");
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, { chooserUnlimited: on });
}, $apis.requireAuth("users"));

// MUA station switch: { off: true | false }. While off, clients with makeup or grooming skip the MUA
// queue (studio_mua_station.js); turning it off also releases the clients already waiting there.
routerAdd("POST", "/api/studioflow/devcon/mua-station", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const off = (e.requestInfo().body || {}).off;
  if (typeof off !== "boolean") throw new BadRequestError("Send off: true or false.");
  const released = require(__hooks + "/studio_mua_station.js").setStationOff(e.app, off);
  e.app.logger().info("DEV CON: MUA station " + (off ? "OFF" : "ON"), "by", account.getString("username"), "released", released);
  require(__hooks + "/studio_admin_events.js").record(e.app, account, "devcon_switch", "MUA station " + (off ? "OFF" : "ON"),
    off ? "Clients with makeup skip the MUA queue" + (released ? " (" + released + " released from it)" : "") + "." : "The MUA queue is used again.");
  require(__hooks + "/studio_station_events.js").notify(e.app);
  return e.json(200, { muaStationOff: off, released });
}, $apis.requireAuth("users"));

// Delete ONE client's record (even a released one): search first, then delete with the admin's password.
routerAdd("GET", "/api/studioflow/devcon/clients", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  e.response.header().set("Cache-Control", "private, no-store");
  const query = e.request.url.query().get("q") || "";
  return e.json(200, { items: require(__hooks + "/studio_devcon.js").findClients(e.app, query) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/devcon/delete-client", (e) => {
  const devcon = require(__hooks + "/studio_devcon.js");
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const body = e.requestInfo().body || {};
  const refuse = (message) => {
    require(__hooks + "/studio_admin_events.js").record(e.app, account, "devcon_wipe_refused", "Delete one client refused", message + " Nothing was deleted.");
    throw new BadRequestError(message + " Nothing was deleted.");
  };
  const password = typeof body.password === "string" ? body.password : "";
  if (!password || !account.validatePassword(password)) {
    e.app.logger().warn("DEV CON: wrong admin password (one client)", "by", account.getString("username"));
    refuse("Wrong admin password.");
  }
  if (String(body.confirm || "").trim() !== devcon.clientConfirmPhrase) refuse('Type "' + devcon.clientConfirmPhrase + '" to confirm.');
  if (typeof body.id !== "string" || !body.id) throw new BadRequestError("Choose the client to delete.");
  return e.json(200, devcon.deleteClient(e, body.id, { photos: body.photos === true }));
}, $apis.requireAuth("users"));

// Job order numbers of clients deleted above: list them, and mark one to be given to the next new job order.
routerAdd("GET", "/api/studioflow/devcon/job-numbers", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { items: require(__hooks + "/studio_devcon.js").deletedJobNumbers(e.app) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/devcon/job-numbers", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const body = e.requestInfo().body || {};
  if (typeof body.reuse !== "boolean") throw new BadRequestError("Send reuse: true or false.");
  const devcon = require(__hooks + "/studio_devcon.js");
  const changed = devcon.reuseJobNumber(e.app, account, body.number, body.reuse);
  return e.json(200, { item: changed, items: devcon.deletedJobNumbers(e.app) });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/devcon/wipe-clients", (e) => {
  const devcon = require(__hooks + "/studio_devcon.js");
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const body = e.requestInfo().body || {};
  const password = typeof body.password === "string" ? body.password : "";
  if (!password || !account.validatePassword(password)) {
    e.app.logger().warn("DEV CON: wrong admin password", "by", account.getString("username"));
    require(__hooks + "/studio_admin_events.js").record(e.app, account, "devcon_wipe_refused", "Delete all client records refused", "Wrong admin password. Nothing was deleted.");
    throw new BadRequestError("Wrong admin password. Nothing was deleted.");
  }
  if (String(body.confirm || "").trim() !== devcon.confirmPhrase) {
    require(__hooks + "/studio_admin_events.js").record(e.app, account, "devcon_wipe_refused", "Delete all client records refused", "The confirmation phrase was not typed. Nothing was deleted.");
    throw new BadRequestError('Type "' + devcon.confirmPhrase + '" to confirm. Nothing was deleted.');
  }
  return e.json(200, devcon.wipe(e, { photos: body.photos === true }));
}, $apis.requireAuth("users"));
