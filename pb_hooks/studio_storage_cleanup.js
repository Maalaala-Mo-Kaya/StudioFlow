// Storage cleanup (Admin → Storage): frees the photo drive of what isn't needed once a client is done
// with photos. Photos are moved (never copied) everywhere else, so these are the only extras:
// - deleted:  the shots photographers deleted (<client>/_DELETED, with its RAW folder);
// - previews: the small copies the Photo Floor and Chooser show (<client>/.previews);
// - unpicked: the photos the client didn't choose (top of the client folder and Unselected).
//   Only for clients who have chosen (a saved selection, or photos sent to edits); never the
//   chosen ones (the selected folder, FOR EDITS) and never RAW files.
// Which clients: the ones the Chooser marked done (photography.closed, studio_photography_done.js)
// on the day asked for (Manila time), still done now and not cancelled.
// Nothing is erased: files are MOVED (same drive, a rename) into
//   <STUDIOFLOW_PHOTOS_ROOT>/_CLEANUP/<day>/<client folder>/{_DELETED, PREVIEWS, UNPICKED}/
// which the owner can copy to an external drive or empty. A name already there gets _2, _3…
// Each cleanup is recorded on the order (photography.cleanup).
const workflow = require(__hooks + "/studio_workflow.js");
const storage = require(__hooks + "/studio_photo_storage.js");

const kinds = ["deleted", "previews", "unpicked"];
const archiveName = "_CLEANUP";
const targets = { deleted: "_DELETED", previews: "PREVIEWS", unpicked: "UNPICKED" };

function archiveRoot() {
  return $filepath.join(storage.basePath(), archiveName);
}

function readDir(dir) {
  try { return $os.readDir(dir); } catch (_) { return []; }
}

/** Files under `dir` (recursive): { files, bytes }. */
function measure(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readDir(dir)) {
    const path = $filepath.join(dir, entry.name());
    if (entry.isDir()) {
      const inner = measure(path);
      files += inner.files;
      bytes += inner.bytes;
    } else if (entry.type().isRegular()) {
      files++;
      try { bytes += entry.info().size(); } catch (_) { /* gone */ }
    }
  }
  return { files, bytes };
}

/** The photo files in `dir` itself (not its folders). */
function photosIn(dir) {
  const list = [];
  for (const entry of readDir(dir)) {
    const name = entry.name();
    if (!entry.type().isRegular() || !storage.usableName(name) || !storage.formats[$filepath.ext(name).toLowerCase()]) continue;
    let size = 0;
    try { size = entry.info().size(); } catch (_) { /* gone */ }
    list.push({ path: $filepath.join(dir, name), name, size });
  }
  return list;
}

function freePath(dir, name) {
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 10000; n++) {
    const candidate = $filepath.join(dir, n === 1 ? name : stem + "_" + n + ext);
    try { $os.stat(candidate); } catch (_) { return candidate; }
  }
  throw new Error("No free name for " + name);
}

/** Moves every file under `from` into `to` (keeping sub-folders), then removes the emptied folders. */
function moveTree(from, to) {
  let moved = 0;
  $os.mkdirAll(to, 0o750);
  for (const entry of readDir(from)) {
    const path = $filepath.join(from, entry.name());
    if (entry.isDir()) {
      moved += moveTree(path, $filepath.join(to, entry.name()));
      try { $os.remove(path); } catch (_) { /* not empty: something was added meanwhile */ }
    } else if (entry.type().isRegular()) {
      $os.rename(path, freePath(to, entry.name()));
      moved++;
    }
  }
  return moved;
}

function chosen(record) {
  const selection = workflow.json(record, "photo_selection");
  const sent = workflow.json(record, "for_edits");
  return (Array.isArray(selection) && selection.length > 0) || !!(sent && sent.moved);
}

/** The clients the Chooser marked done on `day` (Manila), still done now. */
function clientsOf(app, day) {
  const rows = arrayOf(new DynamicModel({ id: "" }));
  app.db().newQuery(`SELECT id FROM registrations WHERE status != 'cancelled' AND json_valid(photography)
    AND json_extract(photography, '$.closed.at') IS NOT NULL`).all(rows);
  const manilaDay = require(__hooks + "/studio_numbering.js").manilaDay;
  const list = [];
  for (let i = 0; i < rows.length; i += 500) {
    for (const record of app.findRecordsByIds("registrations", rows.slice(i, i + 500).map((row) => row.id))) {
      const closed = workflow.json(record, "photography")?.closed;
      if (closed?.at && manilaDay(closed.at) === day && workflow.photographyComplete(record)) list.push(record);
    }
  }
  return list;
}

/** What could be freed for one client: sizes per kind, or why a kind is kept. */
function scan(app, record) {
  const summary = workflow.summary(app, record);
  const item = { id: record.id, name: summary.name, jobOrder: summary.jobOrder, school: summary.school || "", kinds: {}, kept: {} };
  const folder = record.getString("photo_folder");
  if (!folder) { item.skip = "No photo folder."; return item; }
  const base = storage.displayPath(folder);
  try { if (!$os.stat(base).isDir()) throw new Error("not a folder"); } catch (_) { item.skip = "The photo folder can't be found."; return item; }
  item.folder = base;
  item.kinds.deleted = measure($filepath.join(base, "_DELETED"));
  item.kinds.previews = measure($filepath.join(base, ".previews"));
  if (workflow.json(record, "photo_pending") || record.getFloat("photo_edit_until") > Date.now()) {
    item.kept.unpicked = "The client has the Chooser open.";
  } else if (!chosen(record)) {
    item.kept.unpicked = "No photos chosen yet.";
  } else {
    let root = null;
    let unselected = "";
    try {
      root = storage.openStudent(folder);
      if (root) unselected = storage.photoDirectories(root, folder).unselected;
    } catch (_) { /* below */ } finally { if (root) root.close(); }
    const files = [...photosIn(base), ...(unselected ? photosIn($filepath.join(base, ...unselected.split("/"))) : [])];
    item.kinds.unpicked = { files: files.length, bytes: files.reduce((sum, file) => sum + file.size, 0) };
  }
  return item;
}

function preview(app, auth, day) {
  workflow.staff(app, auth, ["admin"]);
  const clients = clientsOf(app, day).map((record) => scan(app, record));
  const totals = {};
  for (const kind of kinds) {
    totals[kind] = clients.reduce((sum, client) => ({
      files: sum.files + (client.kinds[kind]?.files || 0), bytes: sum.bytes + (client.kinds[kind]?.bytes || 0),
    }), { files: 0, bytes: 0 });
  }
  return { day, clients, totals, archive: $filepath.join(archiveRoot(), day) };
}

function clean(app, auth, day, wanted, password) {
  const account = workflow.staff(app, auth, ["admin"]);
  if (!password || !account.validatePassword(password)) throw new BadRequestError("Wrong admin password. Nothing was moved.");
  const chosenKinds = kinds.filter((kind) => wanted.includes(kind));
  if (!chosenKinds.length) throw new BadRequestError("Choose what to clean up.");
  const results = [];
  for (const candidate of clientsOf(app, day)) {
    // Under the client's lock: the Chooser can't open them while their files move.
    const result = workflow.withRegistration(app, candidate.id, (tx, record) => {
      if (!workflow.photographyComplete(record)) return null;
      const item = scan(tx, record);
      if (item.skip) return { id: record.id, name: item.name, skip: item.skip };
      const target = $filepath.join(archiveRoot(), day, item.folder.split(/[\\/]/).pop());
      const moved = {};
      for (const kind of chosenKinds) {
        if (!item.kinds[kind]?.files) continue;
        const into = $filepath.join(target, targets[kind]);
        if (kind === "deleted" || kind === "previews") {
          const from = $filepath.join(item.folder, kind === "deleted" ? "_DELETED" : ".previews");
          moved[kind] = moveTree(from, into);
          // The emptied folder goes too (it is made again when needed).
          try { $os.remove(from); } catch (_) { /* not empty: something was added meanwhile */ }
        }
        else {
          let root = null;
          let unselected = "";
          try {
            root = storage.openStudent(record.getString("photo_folder"));
            if (root) unselected = storage.photoDirectories(root, record.getString("photo_folder")).unselected;
          } finally { if (root) root.close(); }
          $os.mkdirAll(into, 0o750);
          const files = [...photosIn(item.folder), ...(unselected ? photosIn($filepath.join(item.folder, ...unselected.split("/"))) : [])];
          for (const file of files) $os.rename(file.path, freePath(into, file.name));
          moved.unpicked = files.length;
        }
      }
      const bytes = chosenKinds.reduce((sum, kind) => sum + (moved[kind] ? item.kinds[kind].bytes : 0), 0);
      const plan = workflow.json(record, "photography") || { sources: {}, tasks: [] };
      plan.cleanup = [...(Array.isArray(plan.cleanup) ? plan.cleanup : []), {
        at: new Date().toISOString(), by: account.id, by_name: account.getString("name") || account.getString("username"),
        moved, bytes, folder: target,
      }];
      record.set("photography", plan);
      tx.save(record);
      return { id: record.id, name: item.name, moved, bytes, kept: item.kept };
    });
    if (result) results.push(result);
  }
  app.logger().info("Storage cleanup", "day", day, "kinds", chosenKinds.join(","), "clients", results.length, "by", account.getString("username"));
  const movedBytes = results.reduce((sum, item) => sum + (item.bytes || 0), 0);
  if (results.length) {
    require(__hooks + "/studio_admin_events.js").record(app, account, "storage_cleanup", "Storage cleanup",
      "Clients done on " + day + " · " + results.length + " client" + (results.length === 1 ? "" : "s") + " · " + chosenKinds.join(", ")
        + " · " + Math.round(movedBytes / 1048576 * 10) / 10 + " MB moved to _CLEANUP", { day, kinds: chosenKinds, clients: results.length, bytes: movedBytes });
  }
  return { day, clients: results, bytes: results.reduce((sum, item) => sum + (item.bytes || 0), 0), archive: $filepath.join(archiveRoot(), day) };
}

// The _CLEANUP folder itself: one folder per day cleaned (<photo root>/_CLEANUP/<YYYY-MM-DD>/). The
// admin may empty the days older than N days for good (admin password): the only place StudioFlow
// erases photos, and only what Clean up moved there. Anything else in _CLEANUP is left alone.
const dayFolder = /^\d{4}-\d{2}-\d{2}$/;

/** `day` minus `days` (YYYY-MM-DD). */
function daysBefore(day, days) {
  return new Date(Date.parse(day + "T00:00:00Z") - days * 86400000).toISOString().slice(0, 10);
}

function archiveDays() {
  const today = require(__hooks + "/studio_numbering.js").manilaDay();
  return readDir(archiveRoot())
    .filter((entry) => entry.isDir() && dayFolder.test(entry.name()))
    .map((entry) => {
      const day = entry.name();
      const size = measure($filepath.join(archiveRoot(), day));
      const age = Math.round((Date.parse(today + "T00:00:00Z") - Date.parse(day + "T00:00:00Z")) / 86400000);
      return { day, files: size.files, bytes: size.bytes, age };
    })
    .sort((a, b) => (a.day < b.day ? -1 : 1));
}

/** What the _CLEANUP folder holds, per day. Admin. */
function archive(app, auth) {
  workflow.staff(app, auth, ["admin"]);
  const days = archiveDays();
  return {
    path: archiveRoot(), days,
    files: days.reduce((sum, item) => sum + item.files, 0), bytes: days.reduce((sum, item) => sum + item.bytes, 0),
  };
}

/**
 * Erases _CLEANUP day folders for good (admin password): the `days` picked (YYYY-MM-DD), or else every
 * day at least `olderThan` days old (0 = every day, today too).
 */
function emptyArchive(app, auth, rawOlderThan, password, rawDays) {
  const account = workflow.staff(app, auth, ["admin"]);
  if (!password || !account.validatePassword(password)) throw new BadRequestError("Wrong admin password. Nothing was deleted.");
  let wanted;
  if (Array.isArray(rawDays)) {
    const days = rawDays.map(String);
    if (!days.length || days.some((day) => !dayFolder.test(day))) throw new BadRequestError("Pick the days to delete.");
    wanted = (entry) => days.includes(entry.day);
  } else {
    const olderThan = Number(rawOlderThan);
    if (!Number.isInteger(olderThan) || olderThan < 0 || olderThan > 3650) throw new BadRequestError("Enter a number of days (0 or more).");
    const cutoff = daysBefore(require(__hooks + "/studio_numbering.js").manilaDay(), olderThan);
    wanted = (entry) => entry.day <= cutoff;
  }
  const removed = [];
  const failed = [];
  let bytes = 0;
  for (const item of archiveDays().filter(wanted)) {
    try {
      $os.removeAll($filepath.join(archiveRoot(), item.day));
      removed.push(item.day);
      bytes += item.bytes;
    } catch (error) {
      failed.push(item.day);
      app.logger().warn("Emptying a cleanup folder failed", "day", item.day, "error", String(error));
    }
  }
  app.logger().info("Cleanup folders emptied", "by", account.id, "days", removed.join(","), "bytes", bytes);
  if (removed.length) {
    require(__hooks + "/studio_admin_events.js").record(app, account, "storage_emptied", "Cleanup days deleted for good",
      removed.join(", ") + " · " + Math.round(bytes / 1048576 * 10) / 10 + " MB" + (failed.length ? " · not deleted: " + failed.join(", ") : ""), { removed, failed, bytes });
  }
  return { removed, failed, bytes };
}

module.exports = { archive, clean, emptyArchive, kinds, preview };
