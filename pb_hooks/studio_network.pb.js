/// <reference path="../pb_data/types.d.ts" />

// Admin → QR Code Generator → This server: the PC's LAN addresses and its Wi-Fi (studio_network.js).
routerAdd("GET", "/api/studioflow/network", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  require(__hooks + "/studio_qr.js").noStore(e);
  const network = require(__hooks + "/studio_network.js");
  return e.json(200, {
    addresses: network.addresses(),
    lastIp: network.lastIp(e.app),
    wifi: network.wifi(),
  });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/network/wifi", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  require(__hooks + "/studio_qr.js").noStore(e);
  const body = e.requestInfo().body || {};
  return e.json(200, require(__hooks + "/studio_network.js").profile(body.profile));
}, $apis.requireAuth("users"), $apis.bodyLimit(2048));
