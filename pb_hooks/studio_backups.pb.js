/// <reference path="../pb_data/types.d.ts" />

// Automatic backups (studio_backups.js): checked every 10 minutes while the server runs.
// Admin → Storage lists them and can make one at once.

cronAdd("studioflow_backup", "*/10 * * * *", () => {
  try {
    require(__hooks + "/studio_backups.js").ensure($app);
  } catch (error) {
    // The next check tries again.
    $app.logger().error("Automatic backup failed", "error", String(error));
  }
});

routerAdd("GET", "/api/studioflow/backups", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  return e.json(200, require(__hooks + "/studio_backups.js").status(e.app));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/backups", (e) => {
  const account = require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  const backups = require(__hooks + "/studio_backups.js");
  const name = backups.now(e.app);
  require(__hooks + "/studio_admin_events.js").record(e.app, account, "backup", "Backup made", name, { name });
  return e.json(200, backups.status(e.app));
}, $apis.requireAuth("users"));
