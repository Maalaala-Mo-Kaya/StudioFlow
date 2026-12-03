/// <reference path="../pb_data/types.d.ts" />
// Auto-send (the Photo Floor page) uploads and heartbeat, with the photographer's login (rules in studio_camera_sender.js).

routerAdd("POST", "/api/studioflow/camera-sender/{id}/upload", (e) => {
  return require(__hooks + "/studio_camera_sender.js").upload(e);
}, $apis.requireAuth("users"), $apis.bodyLimit(1 << 30));

routerAdd("POST", "/api/studioflow/camera-sender/{id}/status", (e) => {
  return require(__hooks + "/studio_camera_sender.js").heartbeat(e);
}, $apis.requireAuth("users"), $apis.bodyLimit(16384));

