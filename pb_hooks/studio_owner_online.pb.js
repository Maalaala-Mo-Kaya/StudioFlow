/// <reference path="../pb_data/types.d.ts" />
// The owner's website (Firebase) gets the studio's figures and Excel files from the owner sync on
// the studio PC (scripts/owner-sync). The sync signs in with an admin account and reads the same data
// as the Admin screens; nothing online can change StudioFlow. It reports how it is doing here, and
// Admin → Owner Online shows it. The report is kept in studio_settings.owner_sync_status (hidden).

routerAdd("POST", "/api/studioflow/owner-online/status", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  workflow.staff(e.app, e.auth, ["admin"]);
  const body = e.requestInfo().body || {};
  const text = (value, max) => String(value ?? "").slice(0, max);
  const count = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.floor(Number(value)) : 0);
  const report = {
    at: new Date().toISOString(), by: e.auth.getString("username") || e.auth.id,
    host: text(body.host, 80), project: text(body.project, 80), online: body.online === true, error: text(body.error, 300),
    summaryAt: text(body.summaryAt, 40), filesAt: text(body.filesAt, 40),
    pending: count(body.pending), sentFiles: count(body.sentFiles), sentBytes: count(body.sentBytes),
  };
  const settings = e.app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  if (!settings) throw new NotFoundError("Studio settings were not found. Restart the server so the latest update is applied.");
  settings.set("owner_sync_status", report);
  e.app.save(settings);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/studioflow/owner-online/status", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  workflow.staff(e.app, e.auth, ["admin"]);
  const settings = e.app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  let report = null;
  try { report = settings ? JSON.parse(settings.getString("owner_sync_status") || "null") : null; } catch (_) { report = null; }
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { report, now: new Date().toISOString() });
}, $apis.requireAuth("users"));
