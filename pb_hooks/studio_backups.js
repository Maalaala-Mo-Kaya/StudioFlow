/// <reference path="../pb_data/types.d.ts" />

// Automatic database backups (load with require(__hooks + "/studio_backups.js") inside a handler).
// PocketBase zips pb_data (database and uploaded files, not the photo folders) into pb_data/backups.
// One backup on the first check of each studio day and one more from 5 PM, so a day's work is kept even
// when the PC is switched off at night (a fixed-time schedule would never run then). The last 14 of each
// are kept. Backups made by hand or by DEV CON are never removed here.

const KEEP = 14;
const EVENING_HOUR = 17;
const DAILY = "studioflow_daily_";
const EVENING = "studioflow_evening_";
const MANUAL = "studioflow_manual_";

/** The studio's clock (Asia/Manila, UTC+8). */
const studioNow = () => new Date(Date.now() + 8 * 3600000).toISOString();

function list(app) {
  const fsys = app.newBackupsFilesystem();
  try {
    return (fsys.list("") || []).filter((file) => /\.zip$/.test(file.key))
      .map((file) => ({ name: file.key, size: file.size, at: new Date(file.modTime.unixMilli()).toISOString() }))
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  } finally { fsys.close(); }
}

function remove(app, names) {
  if (!names.length) return;
  const fsys = app.newBackupsFilesystem();
  try { for (const name of names) fsys.delete(name); } finally { fsys.close(); }
}

/** Makes today's backup if it is missing, then drops the oldest ones. Returns the name made, or "". */
function ensure(app) {
  const now = studioNow();
  const day = now.slice(0, 10);
  const existing = new Set(list(app).map((file) => file.name));
  let name = DAILY + day + ".zip";
  if (existing.has(name)) {
    if (Number(now.slice(11, 13)) < EVENING_HOUR) return "";
    name = EVENING + day + ".zip";
    if (existing.has(name)) return "";
  }
  app.createBackup(new Context(), name);
  for (const prefix of [DAILY, EVENING]) {
    // The date is in the name, so the names sort oldest first.
    remove(app, list(app).map((file) => file.name).filter((file) => file.startsWith(prefix)).sort().slice(0, -KEEP));
  }
  return name;
}

/** The admin's "Back up now". */
function now(app) {
  const name = MANUAL + studioNow().slice(0, 19).replace(/[-:]/g, "").replace("T", "_") + ".zip";
  try {
    app.createBackup(new Context(), name);
  } catch (error) {
    throw new BadRequestError("The backup could not be made: " + String(error?.message || error));
  }
  return name;
}

function status(app) {
  return { backups: list(app), folder: $filepath.join(app.dataDir(), "backups") };
}

module.exports = { ensure, now, status };
