// Camera hot-folder import.
//
// Each camera station watches one server folder: the output folder of the
// camera's tethering or Wi-Fi transfer software. While the photographer has a
// client linked to the station, every finished photo that lands in that folder
// is moved into the client's photo folder (photos in the job folder itself,
// RAW files in its RAW subfolder).
//
// Safety rules:
// - A file is claimed by renaming it into <watch>/.studioflow-importing/<job id>/.
//   Windows refuses that rename while the camera software or a copy is still
//   writing the file, so half-written photos are never moved.
// - Files already in the folder when a session starts are left alone ("waiting")
//   until someone explicitly sends them to the current client.
// - A file that was claimed but not delivered (crash, offline drive) stays in
//   the staging folder and is delivered to the same job order on the next scan.
const storage = require(__hooks + "/studio_photo_storage.js");
const workflow = require(__hooks + "/studio_workflow.js");
const photography = require(__hooks + "/studio_photography.js");

const stagingName = ".studioflow-importing";
const rawFormats = new Set([
  ".3fr", ".arw", ".cr2", ".cr3", ".crw", ".dng", ".erf", ".iiq", ".kdc", ".mef", ".mos",
  ".nef", ".nrw", ".orf", ".pef", ".raf", ".rw2", ".rwl", ".sr2", ".srf", ".srw", ".x3f",
]);
const settleMs = 2000;
const finishQuietMs = 8000;
const lockMs = 2 * 60 * 1000;
const maxDepth = 4;
const maxFilesPerScan = 300;
const sessionFields = [
  "active_registration", "session_started", "session_imported", "session_skip",
  "waiting_count", "last_scan", "last_import", "last_error", "scan_lock",
  "session_task", "session_photographer", "session_finishing", "shot_type", "link_log", "shot_type_log",
];
const taskPrefix = (task, photographer) => "sf-" + task + "-" + photographer + "-";
// Lets the integration test exercise the cross-drive copy path on one drive.
const forceCopy = () => $os.getenv("STUDIOFLOW_IMPORT_COPY") === "1";

function text(error) {
  return String(error?.message || error).replace(/^(?:Go)?Error:\s*/, "").slice(0, 300);
}

function now() {
  return new DateTime().string();
}

function normalize(path) {
  const clean = $filepath.clean(path).toLowerCase().replace(/\\/g, "/");
  return clean.endsWith("/") ? clean : clean + "/";
}

function isWithin(child, parent) {
  return normalize(child).startsWith(normalize(parent));
}

function validateWatchFolder(app, value, selfId) {
  const raw = String(value || "").trim();
  if (!raw) throw new BadRequestError("Choose the camera output folder.");
  if (!$filepath.isAbs(raw)) {
    throw new BadRequestError("Use a full folder path on the server PC, such as C:\\StudioFlow_Incoming\\Camera1.");
  }
  const path = $filepath.clean(raw);
  if ($filepath.dir(path) === path) throw new BadRequestError("Choose a folder, not a whole drive.");
  let info;
  try { info = $os.stat(path); } catch (_) {
    throw new BadRequestError("This folder does not exist on the server PC: " + path);
  }
  if (!info.isDir()) throw new BadRequestError("This path is a file, not a folder: " + path);
  const photos = storage.basePath();
  if (isWithin(path, photos) || isWithin(photos, path)) {
    throw new BadRequestError("The camera folder must be separate from the client photo folders (" + photos + ").");
  }
  for (const name of ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"]) {
    const system = $os.getenv(name);
    if (system && isWithin(path, system)) throw new BadRequestError("System folders cannot be used as a camera folder.");
  }
  for (const other of app.findRecordsByFilter("camera_stations", "id != {:id}", "", 0, 0, { id: selfId || "" })) {
    const folder = other.getString("watch_folder");
    if (folder && (isWithin(path, folder) || isWithin(folder, path))) {
      throw new BadRequestError('The camera "' + other.getString("name") + '" already watches this folder.');
    }
  }
  return path;
}

// Photos (and RAW files when enabled) in the watch folder, oldest first.
function candidates(station) {
  const deep = station.getBool("include_subfolders");
  const raw = station.getBool("import_raw");
  const found = [];
  const walk = (dir, rel, depth) => {
    let entries;
    try { entries = $os.readDir(dir); } catch (error) {
      throw error;
    }
    for (const entry of entries) {
      const name = entry.name();
      if (/^[.~$]/.test(name)) continue;
      const abs = $filepath.join(dir, name);
      const path = rel ? rel + "/" + name : name;
      if (entry.isDir()) {
        if (deep && depth < maxDepth) walk(abs, path, depth + 1);
        continue;
      }
      if (!entry.type().isRegular()) continue;
      const ext = $filepath.ext(name).toLowerCase();
      const kind = storage.formats[ext] ? "photo" : raw && rawFormats.has(ext) ? "raw" : "";
      if (!kind) continue;
      const info = entry.info();
      const modified = info.modTime().unixMilli();
      found.push({ abs, dir, name, path, kind, size: info.size(), modified, key: [path.toLowerCase(), info.size(), modified].join("|") });
    }
  };
  walk(station.getString("watch_folder"), "", 0);
  return found.sort((a, b) => a.modified - b.modified || (a.path < b.path ? -1 : Number(a.path > b.path)));
}

function exists(path) {
  try { $os.stat(path); return true; } catch (_) { return false; }
}

function copyInto(source, student, rel) {
  const partial = rel + ".studioflow-partial";
  if (storage.statEntry(student, partial)) student.remove(partial);
  const sourceDir = $os.openRoot($filepath.dir(source));
  try {
    const input = sourceDir.open($filepath.base(source));
    try {
      const size = input.stat().size();
      // O_WRONLY | O_CREATE | O_EXCL: never overwrite an existing file.
      const output = student.openFile(partial, 0x1 | 0x40 | 0x80, 0o640);
      try {
        const chunk = 1024 * 1024;
        for (let offset = 0; offset < size; offset += chunk) {
          const buffer = new Uint8Array(Math.min(chunk, size - offset));
          input.readAt(buffer, offset);
          output.writeAt(buffer, offset);
        }
        output.sync();
      } finally { output.close(); }
      if (student.stat(partial).size() !== size) throw new Error("The copied photo is incomplete.");
    } finally { input.close(); }
  } finally { sourceDir.close(); }
  if (storage.statEntry(student, rel)) throw new Error("A photo with the same name appeared during the import.");
  student.rename(partial, rel);
}

// Moves one claimed (staged) file into the client's folder, under a name no other shot of the client
// has (studio_shot_files.js). `source` ({ station, photographer }) is recorded in shot_origins, so
// each photographer reviews only their own shots. Returns { rel, duplicate }: `duplicate` when the
// same file was already filed for the client (the staged copy is then removed).
// Who took a staged shot, kept beside it (<staged>.sfowner) until it is filed. A shot whose filing failed
// is resumed by a later scan, possibly while another photographer is linked: it is still credited to the
// one who took it, not to whoever happens to be on the camera then.
const ownerSuffix = ".sfowner";
function stageOwner(staged, source) {
  if (!source?.photographer) return;
  try { $os.writeFile(staged + ownerSuffix, JSON.stringify({ station: source.station || "", photographer: source.photographer }), 0o640); } catch (_) { /* resumed under the current link */ }
}
function stagedOwner(staged, fallback) {
  try {
    const saved = JSON.parse(toString($os.readFile(staged + ownerSuffix), 300));
    if (saved && typeof saved.photographer === "string" && saved.photographer) {
      return { station: typeof saved.station === "string" && saved.station ? saved.station : fallback?.station || "", photographer: saved.photographer };
    }
  } catch (_) { /* none (older staged shots) */ }
  return fallback;
}
function dropStagedOwner(staged) { try { $os.remove(staged + ownerSuffix); } catch (_) { /* none */ } }

function deliver(app, staged, registration, source) {
  const files = require(__hooks + "/studio_shot_files.js");
  const name = $filepath.base(staged);
  const kind = storage.formats[$filepath.ext(name).toLowerCase()] ? "photo" : "raw";
  const folder = storage.photoFolder(app, registration);
  let student = storage.openStudent(folder, true);
  if (!student) throw new Error("The client folder could not be opened.");
  // The selection folders are made once (provision lists the client's whole folder: not per shot).
  if (!storage.statEntry(student, "Unselected") || !storage.statEntry(student, folder.split("/").pop())) {
    student.close();
    storage.provision(folder);
    student = storage.openStudent(folder, true);
    if (!student) throw new Error("The client folder could not be opened.");
  }
  try {
    if (kind === "raw") student.mkdirAll("RAW", 0o750);
    const size = $os.stat(staged).size();
    const plan = files.reserve(app, registration.id, student, folder, {
      name, kind, fingerprint: files.fingerprint(staged), size,
      camera: source?.station || "", photographer: source?.photographer || "",
      keepName: /^sf-(?:primary|[a-z0-9]{12})-[a-z0-9]{15}-[a-z0-9]{20}-/.test(name),
    });
    if (plan.duplicate) {
      $os.remove(staged);
      dropStagedOwner(staged);
      return { rel: plan.rel, duplicate: true };
    }
    place(student, folder, staged, plan.rel);
    dropStagedOwner(staged);
    forgetPhotoCount(app, registration.id);
    return { rel: plan.rel, duplicate: false };
  } finally { student.close(); }
}

// Moves the staged file to `rel` (free: reserved by studio_shot_files.js), never overwriting.
function place(student, folder, staged, rel) {
  if (storage.statEntry(student, rel)) {
    // Publishing is atomic. A retry after publishing but before deleting the staged
    // copy must not make another gallery image.
    if (student.stat(rel).size() !== $os.stat(staged).size()) throw new Error("The imported photo conflicts with its staged copy.");
    $os.remove(staged);
    return;
  }
  let moved = false;
  if (!forceCopy()) {
    try {
      $os.rename(staged, $filepath.join(storage.displayPath(folder), ...rel.split("/")));
      moved = true;
    } catch (_) {
      // Different drive (or network share): fall back to copy + verify + delete.
    }
  }
  if (!moved) {
    copyInto(staged, student, rel);
    $os.remove(staged);
  }
}

// Claims a file from the watch folder and delivers it. Returns "imported",
// "busy" (still being written, retry later) or "skipped" (not a valid photo).
// A photo gets a shot type in its name (studio_shot_types.js): the one it already carries (the
// Photo Floor's auto-send tags each shot with the type that was on when it was taken), or else
// `shotType`, the camera's current type. RAW files are never tagged.
function importFile(app, watch, file, registration, prefix, shotType, source) {
  if (!storage.usableName(file.name)) return "skipped";
  if (file.kind === "photo") {
    let valid;
    try {
      const dir = $os.openRoot(file.dir);
      try { valid = !!storage.photoMime(dir, file.name, dir.stat(file.name)); } finally { dir.close(); }
    } catch (_) {
      return "busy";
    }
    if (!valid) return "skipped";
  }
  const stageDir = $filepath.join(watch, stagingName, registration.id);
  $os.mkdirAll(stageDir, 0o750);
  const types = require(__hooks + "/studio_shot_types.js");
  const tag = file.kind === "photo" ? types.tagOf(file.name) || shotType || "" : "";
  const plain = types.untagged(file.name);
  const ext = $filepath.ext(plain);
  const stem = plain.slice(0, plain.length - ext.length);
  const safeStem = stem.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 75) || "photo";
  const name = types.tagged(prefix ? prefix + $security.randomStringWithAlphabet(20, "abcdefghijklmnopqrstuvwxyz0123456789") + "-" + safeStem + ext : plain, tag);
  let staged = $filepath.join(stageDir, name);
  const nameExt = $filepath.ext(name);
  const nameStem = name.slice(0, name.length - nameExt.length);
  for (let n = 2; exists(staged); n++) staged = $filepath.join(stageDir, nameStem + "_" + n + nameExt);
  try { $os.rename(file.abs, staged); } catch (_) {
    return "busy";
  }
  stageOwner(staged, source);
  return deliver(app, staged, registration, source).duplicate ? "duplicate" : "imported";
}

// Finishes imports that were claimed but not delivered. Returns counts per job id.
function resumeStaged(app, watch, activeId, errors, source) {
  const counts = {};
  const root = $filepath.join(watch, stagingName);
  let jobs;
  try { jobs = $os.readDir(root); } catch (error) {
    if (!storage.isMissing(error)) throw error;
    return counts;
  }
  for (const job of jobs) {
    if (!job.isDir()) continue;
    const dir = $filepath.join(root, job.name());
    const fail = (message) => {
      if (!activeId || activeId === job.name()) errors.push(message);
      else app.logger().warn("Camera import is holding photos for another order", "registration", job.name(), "error", message);
    };
    let registration;
    try { registration = app.findRecordById("registrations", job.name()); } catch (_) {
      fail("Photos for a removed job order are held in " + dir + ".");
      continue;
    }
    let entries;
    try { entries = $os.readDir(dir); } catch (error) { fail(text(error)); continue; }
    for (const entry of entries) {
      if (!entry.type().isRegular() || entry.name().endsWith(".studioflow-partial") || entry.name().endsWith(ownerSuffix)) continue;
      try {
        const file = $filepath.join(dir, entry.name());
        if (!deliver(app, file, registration, stagedOwner(file, source)).duplicate) {
          counts[registration.id] = (counts[registration.id] || 0) + 1;
        }
      } catch (error) {
        fail(entry.name() + ": " + text(error));
      }
    }
    try { $os.remove(dir); } catch (_) { /* not empty yet */ }
  }
  return counts;
}

// Files a camera's last shots before it leaves a client. A scan that is already running holds the
// lock (scan returns false): wait for it (a few seconds at most) and scan again, so the camera never
// unlinks or switches with the last shots still in its folder (the next client's session would skip them).
function flushScan(app, id) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (scan(app, id, true)) return true;
    sleep(50);
  }
  return false;
}

// One pass over a station's folder. `flush` ignores the settle delay, used when
// a session ends so the last shots still reach the client who was on set. `ready`: files (lower-case
// paths in the watch folder) known to be complete, filed without the settle delay: a shot the
// server itself has just written from an upload (studio_camera_sender.js).
function scan(app, id, flush = false, ready = null) {
  const started = Date.now();
  const lock = app.db().newQuery(
    "UPDATE camera_stations SET scan_lock = {:now} WHERE id = {:id} AND (scan_lock IS NULL OR scan_lock < {:stale})",
  ).bind({ now: started, id, stale: started - lockMs }).execute();
  if (lock.rowsAffected() !== 1) return false;

  let imported = 0;
  let waiting = 0;
  let registrationId = "";
  let unlink = false;
  let resolved = false;
  const errors = [];
  try {
    const station = app.findRecordById("camera_stations", id);
    if (station.getBool("enabled")) {
      const watch = station.getString("watch_folder");
      registrationId = station.getString("active_registration");
      const taskId = station.getString("session_task");
      const photographerId = station.getString("session_photographer");
      const prefix = taskId ? taskPrefix(taskId, photographerId) : "";
      const source = { station: id, photographer: photographerId };
      const resumed = resumeStaged(app, watch, registrationId, errors, source);
      imported += resumed[registrationId] || 0;

      let files = [];
      try { files = candidates(station); } catch (_) {
        errors.push("The camera folder cannot be read: " + watch);
      }
      let registration = null;
      if (registrationId) {
        try { registration = app.findRecordById("registrations", registrationId); } catch (_) { /* removed */ }
        if (!registration || (!taskId && ["cancelled", "released"].includes(registration.getString("status")))) {
          errors.push("The linked client is no longer on the photo floor. Link the next client.");
          unlink = true;
          registration = null;
        }
      }
      if (!registration) {
        waiting = files.length;
      } else {
        const skip = new Set(workflow.json(station, "session_skip") || []);
        let backlog = false;
        let processed = 0;
        for (const file of files) {
          if (skip.has(file.key)) { waiting++; continue; }
          if (processed >= maxFilesPerScan) { backlog = true; break; }
          if (!ready?.has(file.path.toLowerCase()) && (!flush || taskId) && (file.size <= 0 || started - file.modified < settleMs)) {
            backlog = true;
            continue;
          }
          processed++;
          try {
            const result = importFile(app, watch, file, registration, prefix, station.getString("shot_type"), source);
            if (result === "imported") imported++;
            else if (result === "duplicate") { /* the same file was filed for this client before */ }
            else if (result === "busy") backlog = true;
            else if (taskId) errors.push(file.name + ": The camera file is not a readable photo.");
          } catch (error) {
            errors.push(file.name + ": " + text(error));
          }
        }
        const assigned = taskId && photography.active(photography.data(registration))
          .some((task) => task.id === taskId && task.photographerId === photographerId);
        const retiring = taskId && (!assigned || !photography.eligible(registration));
        const finishing = station.getInt("session_finishing");
        if (retiring && !finishing) {
          app.db().newQuery("UPDATE camera_stations SET session_finishing = {:time} WHERE id = {:id} AND session_finishing = 0")
            .bind({ id, time: Date.now() }).execute();
        }
        if (taskId && finishing) {
          if (imported || backlog || errors.length) {
            app.db().newQuery("UPDATE camera_stations SET session_finishing = {:time} WHERE id = {:id} AND scan_lock = {:lock}")
              .bind({ id, time: Date.now(), lock: started }).execute();
          } else if (started - finishing >= finishQuietMs) {
            resolved = finishTask(app, station, prefix);
            if (!resolved) errors.push("Waiting for a readable photo for this session.");
          }
        }
      }
    }
  } catch (error) {
    errors.push(text(error));
  } finally {
    const time = now();
    app.db().newQuery(`UPDATE camera_stations SET
        scan_lock = 0, last_scan = {:time}, waiting_count = {:waiting}, last_error = {:error},
        session_imported = CASE WHEN {:reg} != '' AND active_registration = {:reg} THEN COALESCE(session_imported, 0) + {:count} ELSE session_imported END,
        last_import = CASE WHEN {:count} > 0 THEN {:time} ELSE last_import END,
        session_photographer = CASE WHEN {:unlink} AND active_registration = {:reg} THEN '' ELSE session_photographer END,
        active_registration = CASE WHEN {:unlink} AND active_registration = {:reg} THEN '' ELSE active_registration END
      WHERE id = {:id} AND scan_lock = {:lock}`).bind({
      id, time, waiting, error: errors.slice(0, 3).join(" | ").slice(0, 1000),
      reg: registrationId, count: imported, unlink: unlink ? 1 : 0, lock: started,
    }).execute();
  }
  // The client changed (an unlink here, a finished session) or a change was missed: record it.
  logLink(app, id);
  // A finished link is a workflow change; new shots only concern the camera screens.
  const events = require(__hooks + "/studio_station_events.js");
  if (unlink || resolved) events.notify(app);
  else if (imported) events.notifyCamera(app);
  return true;
}

function scanAll(app) {
  for (const station of app.findRecordsByFilter("camera_stations", "enabled = true", "", 0, 0)) {
    try { scan(app, station.id); } catch (error) {
      app.logger().warn("Camera import scan failed", "station", station.id, "error", text(error));
    }
  }
}

function findStation(app, id) {
  try { return app.findRecordById("camera_stations", id); } catch (_) {
    throw new NotFoundError("Camera station not found.");
  }
}

// How many photos are in a client's folders, for the "N in client folder" line. Counted from the folder
// listings by file extension (no photo is opened: inventory() reads every header, about 0.4 s for 800
// shots, and this runs for every camera status, each laptop's scan every 4 s), and remembered for a few
// seconds per client. Shots filed a moment ago may show a moment late.
const countKeepMs = 3000;
const countKey = (registrationId) => "photoCount:" + registrationId;
/** A client's photos changed (filed, deleted, moved, added): the next status counts again. */
function forgetPhotoCount(app, registrationId) { app.store().remove(countKey(registrationId)); }
function photoCount(app, registration) {
  const key = countKey(registration.id);
  // Kept as text ("<ms>|<count>", empty count = unknown), like the photo shapes in the same store.
  const saved = String(app.store().get(key) || "").split("|");
  if (saved.length === 2 && Date.now() - Number(saved[0]) < countKeepMs) return saved[1] === "" ? null : Number(saved[1]);
  let count = null;
  try {
    const folder = storage.photoFolder(app, registration);
    const root = storage.openStudent(folder);
    if (!root) count = 0;
    else {
      try {
        count = 0;
        for (const directoryName of ["", ...Object.values(storage.photoDirectories(root, folder))]) {
          const info = directoryName ? storage.statEntry(root, directoryName) : true;
          if (!info || (directoryName && !info.isDir())) continue;
          const dir = root.open(directoryName || ".");
          try {
            for (const entry of dir.readDir(-1)) {
              const name = entry.name();
              if (entry.type().isRegular() && storage.usableName(name) && storage.formats[$filepath.ext(name).toLowerCase()]) count++;
            }
          } finally { dir.close(); }
        }
      } finally { root.close(); }
    }
  } catch (_) {
    count = null;
  }
  app.store().set(key, Date.now() + "|" + (count === null ? "" : count));
  return count;
}

// Auto-send (the Photo Floor page on the tethering laptop) has this file written into
// the watch folder every few seconds. Its age comes from the file's modification time
// on this PC, so the laptop's clock doesn't matter. Dot names are never imported.
const senderFile = ".studioflow-sender.json";
const senderText = (value, max = 200) => typeof value === "string" ? value.slice(0, max) : "";
const senderCount = (value) => Number.isInteger(value) && value >= 0 ? value : null;

function sender(watch) {
  let info;
  try { info = $os.stat($filepath.join(watch, senderFile)); } catch (_) { return null; }
  if (!info.mode().isRegular() || info.size() > 16384) return null;
  const seenAgo = Math.max(0, Math.round((Date.now() - info.modTime().unixMilli()) / 1000));
  let data = {};
  try { data = JSON.parse(toString($os.readFile($filepath.join(watch, senderFile)))) || {}; } catch (_) { /* being rewritten */ }
  const sentAgo = senderCount(data.lastSentSecondsAgo);
  return {
    host: senderText(data.host, 80),
    source: senderText(data.source, 300),
    seenAgo,
    lastSentName: senderText(data.lastSentName, 200),
    lastSentAgo: sentAgo === null ? null : sentAgo + seenAgo,
    waiting: senderCount(data.waiting),
    error: senderText(data.error, 300),
    // "upload": the sender sends over HTTP (studio_camera_sender.js); "share": into a shared folder.
    // "browser": the Photo Floor page's auto-send (studio_camera_sender.js, staff login).
    via: data.via === "upload" || data.via === "browser" ? data.via : "share",
    // Auto-send's shots still to be checked on the laptop, per client (studio_photography_done.js).
    review: data.review && typeof data.review === "object" && !Array.isArray(data.review) ? data.review : {},
    // Shots of each client still on the laptop waiting to be sent (Wi-Fi down, server busy).
    unsent: data.unsent && typeof data.unsent === "object" && !Array.isArray(data.unsent) ? data.unsent : {},
  };
}

function status(app, station) {
  const watch = station.getString("watch_folder");
  let folderOk = false;
  try { folderOk = $os.stat(watch).isDir(); } catch (_) { /* offline or removed */ }
  let client = null;
  const registrationId = station.getString("active_registration");
  if (registrationId) {
    try {
      const registration = app.findRecordById("registrations", registrationId);
      let folder = "";
      try { folder = storage.displayPath(storage.photoFolder(app, registration)); } catch (_) { /* shown without a path */ }
      client = { ...workflow.summary(app, registration), photoCount: photoCount(app, registration), folder };
    } catch (_) { /* removed */ }
  }
  return {
    id: station.id,
    name: station.getString("name"),
    photographerName: photographerName(app, station),
    watchFolder: watch,
    enabled: station.getBool("enabled"),
    includeSubfolders: station.getBool("include_subfolders"),
    importRaw: station.getBool("import_raw"),
    folderOk,
    client,
    taskId: station.getString("session_task"),
    photographerId: station.getString("session_photographer"),
    finishing: !!station.getInt("session_finishing"),
    sessionStarted: station.getString("session_started"),
    sessionImported: station.getInt("session_imported"),
    shotType: station.getString("shot_type"),
    waiting: station.getInt("waiting_count"),
    lastScan: station.getString("last_scan"),
    lastImport: station.getString("last_import"),
    lastError: station.getString("last_error"),
    sender: folderOk ? sender(watch) : null,
    // Late shots of clients who can't take photos any more, kept on the server (never filed elsewhere).
    parked: folderOk ? parkedCount(watch) : 0,
    parkedFolder: $filepath.join(watch, parkedName),
  };
}

// A client another camera is linked to is refused unless the photographer says to shoot them too
// (`options.join`: both cameras then file to the client), so a wrong tap doesn't mix up two
// photographers' shots. The admin may take over (`options.takeover`): the other camera files
// its last shots to the client and is unlinked first. Assigned photography sessions are not used on
// the floor any more: their clients are linked like everyone else.
function startSession(app, id, registrationId, photographerId, options = {}) {
  const before = findStation(app, id);
  if (!before.getBool("enabled")) throw new BadRequestError("This camera is turned off in Admin → Camera Import.");
  let registration;
  try { registration = app.findRecordById("registrations", registrationId || ""); } catch (_) {
    throw new NotFoundError("Registration not found.");
  }
  if (registration.getString("status") === "done_shooting") {
    throw new BadRequestError("Photography for this client is done. Press Re-shoot on the Done list first.");
  }
  if (!["paid", "shooting"].includes(registration.getString("status")) || !require(__hooks + "/studio_workflow.js").paymentEligible(registration)) {
    throw new BadRequestError("Only paid clients on the photo floor can receive camera photos.");
  }
  if (before.getString("session_task")) {
    throw new ApiError(409, "This camera is still in an assigned photography session. End it first.");
  }
  if (before.getString("active_registration") === registration.id) return;
  if (options.takeover) {
    for (const other of app.findRecordsByFilter("camera_stations", "active_registration = {:reg} && id != {:id}", "", 0, 0, { reg: registration.id, id })) {
      if (other.getString("session_task")) throw new ApiError(409, other.getString("name") + " is in an assigned photography session with this client.");
      endSession(app, other.id, registration.id);
    }
  }
  // The previous client's last shots go to them before the camera switches.
  if (before.getString("active_registration")) flushScan(app, id);
  const station = findStation(app, id);
  let skip = [];
  try { skip = candidates(station).map((file) => file.key); } catch (_) { /* reported by the next scan */ }
  // A scan (every 4 s while a Photo Floor is open, and each uploaded shot) holds the camera's scan lock
  // for a moment. Selecting a client waits for it a little instead of failing with "camera is busy"
  // (during a burst of shots that happened often). A lock older than `lockMs` is a dead scan's, free.
  for (let attempt = 0; ; attempt++) {
    let linked = false;
    workflow.withRegistration(app, registration.id, (tx, current) => {
      // Checked under the client's lock: two photographers selecting the same client at once can't both get them.
      const other = tx.findRecordsByFilter("camera_stations", "active_registration = {:reg} && id != {:id}", "", 1, 0, { reg: current.id, id })[0];
      if (other && !options.join) throw new ApiError(409, beingShot(tx, current, other));
      const stamp = Date.now();
      const result = tx.db().newQuery(`UPDATE camera_stations SET active_registration = {:reg}, session_started = {:time},
          session_photographer = {:user}, session_imported = 0, session_skip = {:skip}, waiting_count = {:waiting}, last_error = ''
          WHERE id = {:id} AND enabled = true AND watch_folder = {:folder} AND session_task = '' AND active_registration = {:before}
            AND (active_registration = '' OR session_photographer = '' OR session_photographer = {:user})
            AND (scan_lock IS NULL OR scan_lock = 0 OR scan_lock < {:stale})`)
        .bind({ id, reg: current.id, user: photographerId, before: before.getString("active_registration"), folder: station.getString("watch_folder"),
          time: now(), skip: JSON.stringify(skip), waiting: skip.length, stale: stamp - lockMs }).execute();
      linked = result.rowsAffected() > 0;
    });
    if (linked) break;
    // Why not: a scan still running (wait and try again), or the camera really changed under us.
    const current = findStation(app, id);
    const scanning = Number(current.getInt("scan_lock")) > 0;
    // A photographer is the camera's owner only while a client is linked: with nobody linked, a name left
    // in session_photographer (a session that ended without clearing it) must not lock everyone else out.
    const heldByOther = !!current.getString("active_registration") && !!current.getString("session_photographer")
      && current.getString("session_photographer") !== photographerId;
    const changed = current.getString("active_registration") !== before.getString("active_registration")
      || !current.getBool("enabled") || current.getString("session_task") || heldByOther;
    if (changed || !scanning || attempt >= 60) {
      throw new ApiError(409, heldByOther
        ? "This camera is in use by " + (photographerName(app, current) || "another photographer") + ". Ask them to return their client to the queue first."
        : "The camera is busy. Check its active session and try again.");
    }
    sleep(50);
  }
  logLink(app, id);
  // Switching straight from one client to the next: the previous client was shot here.
  const previous = before.getString("active_registration");
  if (previous && previous !== registration.id && station.getString("active_registration") === previous) {
    recordVisit(app, previous, { id: station.id, name: station.getString("name") }, station.getString("session_photographer"), station.getInt("session_imported"));
  }
  require(__hooks + "/studio_station_events.js").notify(app);
}

/** The name of the photographer linked to the camera ("" when none or the account was removed). */
function photographerName(app, station) {
  const id = station.getString("session_photographer");
  if (!id) return "";
  try {
    const user = app.findRecordById("users", id);
    return user.getString("name") || user.getString("username");
  } catch (_) { return ""; }
}

/** "JUAN is being shot by Ana on Camera 1." */
function beingShot(app, registration, station) {
  const who = photographerName(app, station);
  const name = [registration.getString("given_name"), registration.getString("family_name")].filter(Boolean).join(" ") || "This client";
  return name + " is being shot" + (who ? " by " + who : "") + " on " + station.getString("name") + ". Select them again to shoot them too, or pick another client.";
}

function endSession(app, id, registrationId) {
  const station = findStation(app, id);
  const active = station.getString("active_registration");
  if (!active || (registrationId && registrationId !== active)) return;
  if (station.getString("session_task")) throw new ApiError(409, "Use Mark Done to finish the assigned camera session.");
  flushScan(app, id);
  const flushed = findStation(app, id);
  const ended = app.db().newQuery(`UPDATE camera_stations SET active_registration = '', session_photographer = '', session_skip = '[]'
      WHERE id = {:id} AND active_registration = {:reg} AND session_task = ''`).bind({ id, reg: active }).execute();
  logLink(app, id);
  // Recorded after unlinking: saving the client runs the "client finished" hook, which must not
  // find this camera still linked.
  if (ended.rowsAffected() === 1 && flushed.getString("active_registration") === active) {
    recordVisit(app, active, { id: flushed.id, name: flushed.getString("name") }, flushed.getString("session_photographer"), flushed.getInt("session_imported"));
  }
  require(__hooks + "/studio_station_events.js").notify(app);
}

// registrations.floor_visits: one entry per camera and photographer that shot this client, so the
// Photo Floor shows where a client has already been (solo, group...) and in any order.
/**
 * How many of the client's photos from each camera are still kept (not in _DELETED), from
 * shot_origins: { <camera id or "card">: count }. Null when the folder can't be read.
 */
function keptByCamera(app, record) {
  let root = null;
  try { root = storage.openStudent(storage.photoFolder(app, record), false); } catch (_) { return null; }
  if (!root) return null;
  const counts = {};
  try {
    for (const origin of app.findRecordsByFilter("shot_origins", "registration = {:reg} && kind != 'raw'", "", 0, 0, { reg: record.id })) {
      const file = origin.getString("file");
      if (!file || storage.statEntry(root, "_DELETED/" + file)) continue;
      const camera = origin.getString("camera");
      counts[camera] = (counts[camera] || 0) + 1;
    }
  } finally { root.close(); }
  return counts;
}

/**
 * Sets each floor visit's `kept` (its camera's photos not deleted): a camera whose shots were all
 * deleted no longer counts as having shot the client, so its Photo Floor shows them in the Waiting
 * Queue again instead of Shot here. Returns whether anything changed (the caller saves).
 */
function refreshKept(app, record) {
  const saved = workflow.json(record, "floor_visits");
  const visits = Array.isArray(saved) ? saved : [];
  if (!visits.length) return false;
  const counts = keptByCamera(app, record);
  if (!counts) return false;
  let changed = false;
  for (const visit of visits) {
    const kept = counts[visit.camera] || 0;
    if (visit.kept !== kept) { visit.kept = kept; changed = true; }
  }
  if (changed) record.set("floor_visits", visits);
  return changed;
}

function recordVisit(app, registrationId, source, photographerId, shots) {
  if (!(shots > 0)) return;
  let photographerName = "";
  try {
    const user = app.findRecordById("users", photographerId);
    photographerName = user.getString("name") || user.getString("username");
  } catch (_) { /* removed or no account */ }
  try {
    workflow.withRegistration(app, registrationId, (tx, record) => {
      const saved = workflow.json(record, "floor_visits");
      const visits = Array.isArray(saved) ? saved : [];
      const at = new Date().toISOString();
      const same = visits.find((visit) => visit.camera === source.id && visit.photographer === photographerId);
      if (same) Object.assign(same, { cameraName: source.name, photographerName, shots: (same.shots || 0) + shots, at });
      else visits.push({ camera: source.id, cameraName: source.name, photographer: photographerId, photographerName, shots, at });
      record.set("floor_visits", visits.slice(-20));
      // Shots deleted during the session don't count: kept per camera.
      refreshKept(tx, record);
      tx.save(record);
    });
  } catch (error) {
    app.logger().warn("Camera import: could not record the floor visit", "registration", registrationId, "error", text(error));
  }
}

// Sends the files that were waiting when the session started to the current client.
function claimWaiting(app, id, photographerId) {
  const station = findStation(app, id);
  if (!station.getString("active_registration")) throw new BadRequestError("Link a client to this camera first.");
  const changed = app.db().newQuery(`UPDATE camera_stations SET session_skip = '[]',
    session_finishing = CASE WHEN session_finishing > 0 THEN {:now} ELSE 0 END
    WHERE id = {:id} AND active_registration = {:reg} AND session_started = {:started}
      AND (session_photographer = '' OR session_photographer = {:user})`).bind({
    id, reg: station.getString("active_registration"), user: photographerId, started: station.getString("session_started"), now: Date.now(),
  }).execute();
  if (!changed.rowsAffected()) throw new ApiError(409, "The camera's active session changed.");
  scan(app, id, true);
}

function linkTask(tx, id, record, task, account) {
  const station = findStation(tx, id);
  if (!station.getBool("enabled")) throw new BadRequestError("Select an enabled camera.");
  if (station.getString("active_registration") === record.id && station.getString("session_task") === task.id
    && station.getString("session_photographer") === account.id) return;
  if (station.getString("active_registration")) throw new ApiError(409, "Finish the current camera session before linking the next client.");
  if (tx.findRecordsByFilter("camera_stations", "active_registration = {:reg} && session_task = {:task} && session_photographer = {:user}",
    "", 1, 0, { reg: record.id, task: task.id, user: account.id }).length) {
    throw new ApiError(409, "This session is already linked to another camera.");
  }
  let skip;
  try { skip = candidates(station).map((file) => file.key); } catch (_) {
    throw new ApiError(409, "The camera output folder cannot be read.");
  }
  const result = tx.db().newQuery(`UPDATE camera_stations SET active_registration = {:reg}, session_started = {:time},
    session_task = {:task}, session_photographer = {:user}, session_finishing = 0,
    session_imported = 0, session_skip = {:skip}, waiting_count = {:waiting}, last_error = ''
    WHERE id = {:id} AND scan_lock = 0`)
    .bind({ id, reg: record.id, task: task.id, user: account.id, time: now(), skip: JSON.stringify(skip), waiting: skip.length }).execute();
  if (!result.rowsAffected()) throw new ApiError(409, "The camera is scanning. Try selecting the session again.");
  logLink(tx, id);
}

function finishTask(app, station, prefix) {
  return workflow.withRegistration(app, station.getString("active_registration"), (tx, record) => {
    const current = findStation(tx, station.id);
    if (current.getInt("scan_lock") !== station.getInt("scan_lock")
      || current.getInt("session_finishing") !== station.getInt("session_finishing")) return false;
    const plan = photography.data(record);
    const task = photography.active(plan).find((entry) => entry.id === station.getString("session_task")
      && entry.photographerId === station.getString("session_photographer"));
    if (task?.finishingAt && record.getString("status") !== "cancelled") {
      const folder = storage.photoFolder(tx, record);
      const root = storage.openStudent(folder);
      if (!root) return false;
      try {
        if (!storage.inventory(root, folder).some((file) => task.adoptedCamera || file.name.startsWith(prefix))) return false;
      } finally { root.close(); }
      task.status = "completed";
      task.completedAt = new Date().toISOString();
      delete task.finishingAt;
      if (workflow.json(record, "photo_selection") || workflow.json(record, "photo_pending")?.request) {
        plan.selectionReview = task.id;
      }
      record.set("photography", plan);
      tx.save(record);
    } else if (task && task.status !== "completed") {
      task.status = "pending";
      delete task.finishingAt;
      record.set("photography", plan);
      tx.save(record);
    }
    tx.db().newQuery(`UPDATE camera_stations SET active_registration = '', session_task = '', session_photographer = '',
      session_finishing = 0, session_skip = '[]' WHERE id = {:id}`).bind({ id: station.id }).execute();
    logLink(tx, station.id);
    return true;
  });
}

function browse(path) {
  if (!path) {
    const folders = [];
    for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const drive = letter + ":\\";
      try { if ($os.stat(drive).isDir()) folders.push({ name: drive, path: drive }); } catch (_) { /* no drive */ }
    }
    if (!folders.length) folders.push({ name: "/", path: "/" });
    return { path: "", parent: null, folders };
  }
  if (!$filepath.isAbs(path)) throw new BadRequestError("Use a full folder path.");
  const clean = $filepath.clean(path);
  let entries;
  try { entries = $os.readDir(clean); } catch (_) {
    throw new NotFoundError("This folder cannot be opened on the server PC: " + clean);
  }
  const folders = entries
    .filter((entry) => entry.isDir() && !/^[.$]/.test(entry.name()))
    .map((entry) => ({ name: entry.name(), path: $filepath.join(clean, entry.name()) }))
    .sort((a, b) => a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)
    .slice(0, 1000);
  const parent = $filepath.dir(clean);
  return { path: clean, parent: parent === clean ? "" : parent, folders };
}

function createFolder(parent, name) {
  const clean = String(name || "").trim();
  if (!storage.usableName(clean)) throw new BadRequestError("Use a folder name without \\ / : * ? \" < > |.");
  const base = browse(parent).path;
  if (!base) throw new BadRequestError("Open a drive or folder first.");
  const path = $filepath.join(base, clean);
  if (exists(path)) throw new BadRequestError("A folder with this name already exists.");
  $os.mkdir(path, 0o750);
  return browse(path);
}

// --- When each shot was taken: the camera's client and shot type at that moment -------------------
//
// link_log and shot_type_log (server-owned, hidden) keep each change with its time on this PC. A
// sender that says how long ago a shot was taken (X-Shot-Time and X-Sender-Now, both on the laptop's
// clock, so the laptop's clock being off doesn't matter) gets it filed to the client that was linked
// then, with the type that was on then, however late the shot arrives.
const logKeepMs = 12 * 3600 * 1000;
const logMax = 300;
/** A shot taken this long before a client was linked (while no client was) is that client's. */
const linkGraceMs = 5000;

function readLog(station, field) {
  const value = workflow.json(station, field);
  return Array.isArray(value) ? value.filter((entry) => entry && Number.isFinite(entry.at)) : [];
}

// Old entries go, but the last one before the cutoff stays: it says what was on at the cutoff.
function prune(log, now) {
  let first = 0;
  while (first + 1 < log.length && log[first + 1].at < now - logKeepMs) first++;
  return log.slice(Math.max(first, log.length - logMax));
}

// The entry of `log` in force at `time` (log oldest first), or null before the first one.
function entryAt(log, time) {
  let found = -1;
  for (let i = 0; i < log.length && log[i].at <= time; i++) found = i;
  return { entry: found >= 0 ? log[found] : null, next: log[found + 1] || null };
}

function currentLink(station) {
  const reg = station.getBool("enabled") ? station.getString("active_registration") : "";
  return reg ? {
    reg, started: station.getString("session_started"), task: station.getString("session_task"),
    photographer: station.getString("session_photographer"),
  } : { reg: "", started: "", task: "", photographer: "" };
}

// Adds the camera's current client to link_log when it changed. Called after every change of the
// link (start, end, a photography session, an unlink by a scan) and by each scan, as a safety net.
function logged(station) {
  const log = readLog(station, "link_log");
  const link = currentLink(station);
  const last = log[log.length - 1];
  const same = last ? last.reg === link.reg && last.started === link.started && last.task === link.task : !link.reg;
  return { log, link, last, same };
}

function logLink(app, id) {
  try {
    // Most calls (each scan) change nothing: look first, without a write lock.
    if (logged(app.findRecordById("camera_stations", id)).same) return;
    app.runInTransaction((tx) => {
      tx.db().newQuery("UPDATE camera_stations SET id = id WHERE id = {:id}").bind({ id }).execute();
      const { log, link, last, same } = logged(tx.findRecordById("camera_stations", id));
      if (same) return;
      const now = Date.now();
      // The first entry: a link already on before this was recorded counts from its start.
      const since = !last && link.reg ? parseTime(link.started) : null;
      log.push({ at: since !== null && since < now ? since : now, ...link });
      tx.db().newQuery("UPDATE camera_stations SET link_log = {:log} WHERE id = {:id}")
        .bind({ id, log: JSON.stringify(prune(log, now)) }).execute();
    });
  } catch (error) {
    app.logger().warn("Camera import: could not record the camera's client change", "station", id, "error", text(error));
  }
}

function parseTime(value) {
  const ms = Date.parse(String(value || "").replace(" ", "T"));
  return Number.isFinite(ms) ? ms : null;
}

// The camera's last time with this client (ms on this PC): { start, end }, end = the start of the
// next entry in link_log. null when it never had them in the log, or still has them.
function linkSpanFor(station, registrationId) {
  const log = readLog(station, "link_log");
  for (let i = log.length - 1; i >= 0; i--) {
    if (log[i].reg !== registrationId) continue;
    if (!log[i + 1]) return null;
    let first = i;
    while (first > 0 && log[first - 1].reg === registrationId) first--;
    return { start: log[first].at, end: log[i + 1].at };
  }
  return null;
}

// The link the camera had at `time` (ms on this PC), or null when no client was linked then.
function clientAt(station, time) {
  const log = readLog(station, "link_log");
  if (!log.length) {
    // Nothing recorded yet: the current link, from its start.
    const link = currentLink(station);
    const since = parseTime(link.started);
    return link.reg && since !== null && time >= since - linkGraceMs ? link : null;
  }
  let { entry, next } = entryAt(log, time);
  if (!entry && log[0].reg) {
    // Before the first record: the first link, when it had already started then.
    const since = parseTime(log[0].started);
    if (since !== null && time >= since - linkGraceMs) entry = log[0];
  }
  if ((!entry || !entry.reg) && next?.reg && next.at - time <= linkGraceMs) entry = next;
  return entry?.reg ? entry : null;
}

// The camera's shot type at `time`.
function typeAt(station, time) {
  const log = readLog(station, "shot_type_log");
  if (!log.length) return station.getString("shot_type");
  const { entry } = entryAt(log, time);
  return entry ? String(entry.code || "") : String(log[0].code || "");
}

// The shot type the camera's next shots get ("" = none). Any photographer or admin on the floor.
function setShotType(app, id, code) {
  findStation(app, id);
  const value = require(__hooks + "/studio_shot_types.js").checkCode(app, code);
  app.runInTransaction((tx) => {
    tx.db().newQuery("UPDATE camera_stations SET id = id WHERE id = {:id}").bind({ id }).execute();
    const station = tx.findRecordById("camera_stations", id);
    const log = readLog(station, "shot_type_log");
    const now = Date.now();
    // What was on before the first recorded change.
    if (!log.length) log.push({ at: 0, code: station.getString("shot_type") });
    if (log[log.length - 1].code !== value) log.push({ at: now, code: value });
    tx.db().newQuery("UPDATE camera_stations SET shot_type = {:code}, shot_type_log = {:log} WHERE id = {:id}")
      .bind({ id, code: value, log: JSON.stringify(prune(log, now)) }).execute();
  });
}

// Runs `work` holding the camera's scan lock (so a scan never claims the same file), waiting a
// little for a running scan. Returns { done: false } when the lock stayed busy.
function withScanLock(app, id, work, attempts = 50) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const lock = Date.now();
    const taken = app.db().newQuery(
      "UPDATE camera_stations SET scan_lock = {:now} WHERE id = {:id} AND (scan_lock IS NULL OR scan_lock < {:stale})",
    ).bind({ now: lock, id, stale: lock - lockMs }).execute();
    if (taken.rowsAffected() === 1) {
      try { return { done: true, value: work() }; } finally {
        app.db().newQuery("UPDATE camera_stations SET scan_lock = 0 WHERE id = {:id} AND scan_lock = {:lock}").bind({ id, lock }).execute();
      }
    }
    sleep(40);
  }
  return { done: false };
}

const parkedName = ".studioflow-parked";

// Shots of a client who can't take photos any more (left the floor, Chooser started): kept on the
// server in <watch>/.studioflow-parked/<job id>/ for the admin, never filed into another client.
function park(watch, partial, regId, name) {
  const dir = $filepath.join(watch, parkedName, regId || "unknown");
  $os.mkdirAll(dir, 0o750);
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  let target = $filepath.join(dir, name);
  for (let n = 2; exists(target); n++) target = $filepath.join(dir, stem + "_" + n + ext);
  $os.rename(partial, target);
  return $filepath.base(target);
}

function parkedCount(watch) {
  let count = 0;
  try {
    for (const job of $os.readDir($filepath.join(watch, parkedName))) {
      if (!job.isDir()) continue;
      try { count += $os.readDir($filepath.join(watch, parkedName, job.name())).filter((entry) => entry.type().isRegular()).length; } catch (_) { /* gone */ }
    }
  } catch (_) { /* none */ }
  return count;
}

/**
 * Files an uploaded shot (written whole at `partial`, a dot name in the watch folder) to the client
 * the camera was linked to when it was taken (`shotTime`, ms on this PC), or to `options.forClient`
 * (the camera's current client: the photographer chose to send shots taken before the link).
 * Returns { status: "saved" | "already" | "unassigned", name, parked? }; for "unassigned" (no client
 * was linked when it was taken) `partial` is left for the caller. `options.whenUnassigned`:
 * "refuse" (Auto-send keeps the shot on the laptop) or "wait" (left for the caller to publish as a
 * waiting file of the camera).
 */
function fileUpload(app, id, partial, name, shotTime, options) {
  const types = require(__hooks + "/studio_shot_types.js");
  const station = findStation(app, id);
  const watch = station.getString("watch_folder");
  const photo = !!storage.formats[$filepath.ext(name).toLowerCase()];
  let link;
  if (options.forClient) {
    link = currentLink(station);
    if (link.reg !== options.forClient) {
      throw new ApiError(409, "This camera's client changed before the shot was sent. It waits on the laptop.");
    }
  } else {
    link = shotTime === null ? null : clientAt(station, shotTime);
  }
  // The type it was taken with (a photo that doesn't carry one already). RAW files are never tagged.
  const at = shotTime === null ? Date.now() : shotTime;
  const fileName = photo ? (types.tagOf(name) ? name : types.tagged(name, typeAt(station, at))) : types.untagged(name);
  if (!link) return { status: "unassigned", name: fileName };

  let registration = null;
  try { registration = app.findRecordById("registrations", link.reg); } catch (_) { /* removed */ }
  const current = currentLink(station);
  const isCurrent = current.reg === link.reg && current.started === link.started;
  // A selection being saved takes a moment: the sender tries again instead of the shot being parked.
  if (registration && !isCurrent && workflow.json(registration, "photo_pending")) {
    throw new ApiError(503, "The client's photos are being saved. The shot is sent again in a moment.");
  }
  const block = !registration ? "removed"
    : isCurrent ? "" : require(__hooks + "/studio_shoot_review.js").uploadBlock(registration);
  if (block) {
    const saved = park(watch, partial, link.reg, fileName);
    app.logger().warn("Camera import: a late shot was kept on the server", "station", id, "registration", link.reg, "file", saved, "reason", block);
    return { status: "saved", name: saved, parked: true };
  }

  // Staged under the job like a scan's claim: a scan that finds it later still files it to this client.
  const stageDir = $filepath.join(watch, stagingName, registration.id);
  $os.mkdirAll(stageDir, 0o750);
  const prefix = link.task ? taskPrefix(link.task, link.photographer) : "";
  const plain = types.untagged(fileName);
  const ext = $filepath.ext(plain);
  const stem = plain.slice(0, plain.length - ext.length);
  const safeStem = stem.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 75) || "photo";
  const stagedName = types.tagged(prefix ? prefix + $security.randomStringWithAlphabet(20, "abcdefghijklmnopqrstuvwxyz0123456789") + "-" + safeStem + ext : plain, photo ? types.tagOf(fileName) : "");
  let staged = $filepath.join(stageDir, stagedName);
  const stagedExt = $filepath.ext(stagedName);
  const stagedStem = stagedName.slice(0, stagedName.length - stagedExt.length);
  for (let n = 2; exists(staged); n++) staged = $filepath.join(stageDir, stagedStem + "_" + n + stagedExt);
  $os.rename(partial, staged);
  if (photo) {
    let valid = false;
    try {
      const dir = $os.openRoot(stageDir);
      try { valid = !!storage.photoMime(dir, $filepath.base(staged), dir.stat($filepath.base(staged))); } finally { dir.close(); }
    } catch (_) { /* below */ }
    if (!valid) {
      try { $os.remove(staged); } catch (_) { /* gone */ }
      throw new BadRequestError(name + " is not a readable photo.");
    }
  }
  const source = { station: id, photographer: link.photographer || options.uploader || "" };
  stageOwner(staged, source);
  const filed = withScanLock(app, id, () => deliver(app, staged, registration, source));
  if (!filed.done) {
    // A long scan holds the camera: that scan (or the next) files it from the staging folder.
    return { status: "saved", name: $filepath.base(staged) };
  }
  const result = filed.value;
  if (!result.duplicate && isCurrent) {
    const time = now();
    app.db().newQuery(`UPDATE camera_stations SET session_imported = COALESCE(session_imported, 0) + 1, last_import = {:time},
        session_finishing = CASE WHEN session_finishing > 0 THEN {:ms} ELSE session_finishing END
      WHERE id = {:id} AND active_registration = {:reg} AND session_started = {:started}`)
      .bind({ id, time, ms: Date.now(), reg: link.reg, started: link.started }).execute();
  }
  require(__hooks + "/studio_station_events.js").notifyCamera(app);
  // registration: where it was filed, so Auto-send can send the shot's preview there.
  return { status: result.duplicate ? "already" : "saved", name: result.rel.split("/").pop(), registration: registration.id };
}

// --- Late shots kept on the server (admin) ---------------------------------------------------------
//
// A shot whose client could no longer take photos (closed order, Chooser or production started) is
// kept in <watch>/.studioflow-parked/<job id>/. The admin lists them and either adds one to that
// client after all, or sets it aside (moved to <watch>/.studioflow-set-aside/<job id>/: never deleted).
const setAsideName = ".studioflow-set-aside";

function clientLabel(registration) {
  if (!registration) return null;
  const name = [registration.getString("given_name"), registration.getString("family_name")].filter(Boolean).join(" ");
  return { id: registration.id, name, jobOrderNo: registration.getString("job_order_no"), status: registration.getString("status") };
}

// Why a kept shot can't be added to its client now ("" = it can). The admin may add a shot after the
// Chooser or production started (their decision); a closed order or a selection being saved can't.
function addBlock(registration) {
  if (!registration) return "The job order was removed.";
  if (["cancelled", "released"].includes(registration.getString("status"))) return "This job order is closed (" + registration.getString("status") + ").";
  if (workflow.json(registration, "photo_pending")) return "The client's photos are being updated. Try again in a moment.";
  return "";
}

function listParked(app) {
  const shots = [];
  for (const station of app.findRecordsByFilter("camera_stations", "", "name", 0, 0)) {
    const root = $filepath.join(station.getString("watch_folder"), parkedName);
    let jobs = [];
    try { jobs = $os.readDir(root); } catch (_) { continue; }
    for (const job of jobs) {
      if (!job.isDir()) continue;
      let registration = null;
      try { registration = app.findRecordById("registrations", job.name()); } catch (_) { /* removed */ }
      let files = [];
      try { files = $os.readDir($filepath.join(root, job.name())); } catch (_) { continue; }
      for (const file of files) {
        if (!file.type().isRegular() || /^[.~$]/.test(file.name())) continue;
        const info = file.info();
        shots.push({
          station: station.id, stationName: station.getString("name"), registration: job.name(), client: clientLabel(registration),
          name: file.name(), size: info.size(), modified: new Date(info.modTime().unixMilli()).toISOString(),
          block: addBlock(registration),
        });
      }
    }
  }
  return shots.sort((a, b) => a.modified < b.modified ? 1 : -1);
}

function freeIn(dir, name) {
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  let target = $filepath.join(dir, name);
  for (let n = 2; exists(target); n++) target = $filepath.join(dir, stem + "_" + n + ext);
  return target;
}

/** Adds a kept late shot to its client after all ("add"), or sets it aside ("set-aside"). Admin only. */
function resolveParked(app, stationId, registrationId, name, action) {
  if (!/^[a-z0-9]{15}$/.test(String(registrationId || "")) || !storage.usableName(String(name || "")) || /[\\/]/.test(name) || /^[.~$]/.test(name)) {
    throw new BadRequestError("Choose a kept shot.");
  }
  const station = findStation(app, stationId);
  const watch = station.getString("watch_folder");
  const source = $filepath.join(watch, parkedName, registrationId, name);
  try { if (!$os.stat(source).mode().isRegular()) throw new Error("not a file"); } catch (_) {
    throw new NotFoundError("This shot is no longer kept on the server. Reload the list.");
  }
  let result;
  if (action === "set-aside") {
    const dir = $filepath.join(watch, setAsideName, registrationId);
    $os.mkdirAll(dir, 0o750);
    const target = freeIn(dir, name);
    $os.rename(source, target);
    result = { status: "set-aside", name: $filepath.base(target), folder: dir };
  } else if (action === "add") {
    let registration = null;
    try { registration = app.findRecordById("registrations", registrationId); } catch (_) { /* removed */ }
    const block = addBlock(registration);
    if (block) throw new ApiError(409, block);
    if (storage.formats[$filepath.ext(name).toLowerCase()]) {
      let valid = false;
      try {
        const dir = $os.openRoot($filepath.dir(source));
        try { valid = !!storage.photoMime(dir, name, dir.stat(name)); } finally { dir.close(); }
      } catch (_) { /* below */ }
      if (!valid) throw new BadRequestError(name + " is not a readable photo.");
    }
    const stageDir = $filepath.join(watch, stagingName, registrationId);
    $os.mkdirAll(stageDir, 0o750);
    const staged = freeIn(stageDir, name);
    $os.rename(source, staged);
    // Who took it isn't known any more: any photographer may review it.
    const filed = withScanLock(app, stationId, () => deliver(app, staged, registration, { station: stationId, photographer: "" }));
    result = filed.done
      ? { status: filed.value.duplicate ? "already" : "added", name: filed.value.rel.split("/").pop() }
      : { status: "added", name: $filepath.base(staged) };
    app.logger().info("Camera import: a kept late shot was added to its client", "registration", registrationId, "file", result.name);
  } else {
    throw new BadRequestError("Unknown action.");
  }
  try { $os.remove($filepath.join(watch, parkedName, registrationId)); } catch (_) { /* not empty yet */ }
  require(__hooks + "/studio_station_events.js").notify(app);
  return result;
}


module.exports = {
  photographerName, sender, linkSpanFor, forgetPhotoCount,
  setShotType, browse, claimWaiting, clientAt, createFolder, endSession, fileUpload, findStation, listParked, logLink, parkedCount,
  rawFormats, recordVisit, refreshKept, resolveParked, scan, scanAll, sessionFields, startSession, status, typeAt, validateWatchFolder, linkTask,
};
