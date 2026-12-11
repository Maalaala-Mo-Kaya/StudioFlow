// Shoot gallery on the Photo Floor: while a client is on set, the photographer
// sees the shots the camera import has moved into the client's folder and can
// delete the ones that didn't come out well, before the Chooser sees them.
//
// Rules:
// - Deleting never removes a file from disk. The photo (and its RAW twin) moves
//   into <client folder>/_DELETED/, which the gallery inventory, the Chooser and
//   photo counts never read. Restore moves it back.
// - Only photos in the top of the job folder can be deleted. Photos already in
//   the selected / unselected folders (a re-shoot) are never touched.
// - Moves use an exclusive hard link + remove, so an existing file is never
//   overwritten (the same pattern as the Chooser's selection moves).
// - Viewing: admin or any photographer. Changes: admin, or the photographer
//   whose camera is linked to this client, until Mark Done.
const workflow = require(__hooks + "/studio_workflow.js");
const storage = require(__hooks + "/studio_photo_storage.js");

const trash = "_DELETED";
const trashRaw = trash + "/RAW";
const maxBatch = 200;
// Import prefix of an attributed shot: sf-<task>-<photographer>-<random>-<original stem>.
const importPrefix = /^(sf-(?:primary|[a-z0-9]{12})-[a-z0-9]{15}-)[a-z0-9]{20}-/;

function load(app, id) {
  try { return app.findRecordById("registrations", id); } catch (_) {
    throw new NotFoundError("Registration not found.");
  }
}

// Which shot a file is: the same key for a JPEG and the RAW the camera wrote with it (the
// JPEG's shot type label is left out: RAW files are never tagged).
function shotKey(raw) {
  const name = require(__hooks + "/studio_shot_types.js").untagged(raw);
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  const match = stem.match(importPrefix);
  return (match ? match[1] + stem.slice(match[0].length) : stem).toLowerCase();
}

function linkedStation(app, record, userId) {
  return app.findRecordsByFilter("camera_stations",
    "active_registration = {:reg} && session_photographer = {:user}", "", 1, 0,
    { reg: record.id, user: userId })[0] || null;
}

// Why the caller can't change this shoot, or "" when they can. The Photo Floor is shared: any
// photographer (or admin) may delete and restore shots, camera linked or not, until the Chooser or
// production starts (the same rule as adding photos from a card or a re-shoot).
function editBlock(app, record, account) {
  const block = uploadBlock(record);
  if (block) return block;
  // An assigned session that is syncing its last shots: wait for it, so a shot isn't deleted mid-move.
  const station = linkedStation(app, record, account.id);
  if (station && station.getInt("session_finishing")) return "Mark Done was clicked. The last shots are syncing.";
  return "";
}

function withFolder(app, record, create, work) {
  let folder;
  let root;
  try {
    folder = storage.photoFolder(app, record);
    root = storage.openStudent(folder, create);
  } catch (error) {
    if (error.status === 409) throw error;
    throw new ApiError(503, "Photo storage is temporarily unavailable.");
  }
  if (!root) return work(null, folder);
  try { return work(root, folder); } finally { root.close(); }
}

function readDirSafe(root, dir) {
  const info = storage.statEntry(root, dir);
  if (!info) return [];
  if (!info.isDir()) throw new ApiError(503, "The " + dir + " folder of this client is not a folder.");
  const handle = root.open(dir);
  try { return handle.readDir(-1); } finally { handle.close(); }
}

// The listing is asked for every few seconds by each open gallery, so a photo already known to be one
// (same path, size and time) is not opened again to read its header: the known ones are kept per client in
// the app store, as text, and only what this listing saw is kept.
const verifiedKey = (registrationId) => "photoVerified:" + registrationId;
function verifiedOpen(app, registrationId) {
  let old = {};
  try {
    const saved = JSON.parse(String(app.store().get(verifiedKey(registrationId)) || "{}"));
    if (saved && typeof saved === "object" && !Array.isArray(saved)) old = saved;
  } catch (_) { /* read again */ }
  return { id: registrationId, old, now: {} };
}
function verifiedKeep(app, verified) { app.store().set(verifiedKey(verified.id), JSON.stringify(verified.now)); }

// A file's time in milliseconds from its nanosecond text (a number can't hold the nanoseconds exactly).
const millis = (nano) => Number(String(nano).slice(0, -6) || 0);

function describe(path, name, file, origins) {
  const types = require(__hooks + "/studio_shot_types.js");
  const origin = origins?.get(types.originKey(name));
  return {
    id: $security.sha256(path),
    name,
    type: types.tagOf(name),
    // Where the shot came from: a camera id or "card" (with who uploaded it); "" when not recorded.
    camera: origin?.camera || "",
    by: origin?.photographer || "",
    byName: origin?.photographerName || "",
    size: file.size,
    modified: file.modified,
  };
}

function shots(root, folder, origins, verified) {
  if (!root) return { photos: [], deleted: [] };
  let photos;
  try {
    photos = storage.inventory(root, folder, verified).filter((item) => item.group === "");
  } catch (_) {
    throw new ApiError(503, "The photo folder could not be read. Try again after storage is available.");
  }
  // The listing already holds each photo's size and time: no second look at the file.
  const kept = photos.map((item) => describe(item.path, item.name, { size: item.fingerprint[0], modified: millis(item.fingerprint[1]) }, origins));
  const deleted = [];
  for (const entry of readDirSafe(root, trash)) {
    const name = entry.name();
    if (!storage.usableName(name) || !entry.type().isRegular() || !storage.formats[$filepath.ext(name).toLowerCase()]) continue;
    const path = trash + "/" + name;
    const info = storage.statEntry(root, path);
    const stamp = info ? info.size() + ":" + info.modTime().unixNano().toString() : "";
    if (!(verified && verified.old[path] === stamp) && !storage.photoMime(root, path, info)) continue;
    if (verified) verified.now[path] = stamp;
    deleted.push(describe(path, name, { size: info.size(), modified: Math.floor(info.modTime().unixMilli()) }, origins));
  }
  const newest = (a, b) => b.modified - a.modified || (a.name < b.name ? -1 : Number(a.name > b.name));
  return { photos: kept.sort(newest), deleted: deleted.sort(newest) };
}

function list(app, id, auth) {
  const account = workflow.staff(app, auth, ["admin", "photographer"]);
  const record = load(app, id);
  const block = editBlock(app, record, account);
  const origins = require(__hooks + "/studio_shot_types.js").origins(app, record.id);
  const verified = verifiedOpen(app, record.id);
  const result = withFolder(app, record, false, (root, folder) => shots(root, folder, origins, verified));
  verifiedKeep(app, verified);
  const packageTypes = require(__hooks + "/studio_shot_types.js").packageCodes(app, record);
  return { ...result, packageTypes, canEdit: !block, reason: block };
}

// Checks a photo the client sent: the name must be a plain file name and the id its path's hash.
function resolve(root, dir, photo) {
  const name = String(photo?.name || "");
  const path = dir ? dir + "/" + name : name;
  if (!storage.usableName(name) || $security.sha256(path) !== String(photo?.id || "")) {
    throw new NotFoundError("Photo not found.");
  }
  if (!storage.photoMime(root, path, storage.statEntry(root, path))) throw new NotFoundError("Photo not found: " + name);
  return { name, path };
}

// --- Previews ---------------------------------------------------------------------------------
// A small copy of each shot (about 1600 px JPEG, made by the browser: Auto-send right after sending
// the shot, or the Photo Floor after its first full download), kept in <client folder>/.previews/.
// The gallery tiles and the one-by-one review ask for it (?preview=1), so a laptop no longer opens
// dozens of full-size camera photos (about 100 MB each once decoded) and the Wi-Fi carries ~300 KB
// per shot instead of the whole file. Named by the shot (shotKey): a retype, delete or restore keeps
// it. A dot folder: the Chooser, FOR EDITS and the photo lists never see it.
const previewDir = ".previews";
const maxPreviewBytes = 3 << 20;

function previewPath(name) {
  return previewDir + "/" + shotKey(name).replace(/[^a-z0-9._-]+/g, "_").slice(0, 150) + ".jpg";
}

// Opens one shot and hands it to `send(file, mime, preview)` while the folder is still open.
// `preview`: its small copy when there is one ("yes"); otherwise the shot itself ("none").
function image(app, id, auth, photoId, name, deleted, send, preview = false) {
  workflow.staff(app, auth, ["admin", "photographer"]);
  const record = load(app, id);
  return withFolder(app, record, false, (root) => {
    if (!root) throw new NotFoundError("Photo not found.");
    const { path } = resolve(root, deleted ? trash : "", { id: photoId, name });
    if (preview) {
      const small = previewPath(name);
      const info = storage.statEntry(root, small);
      if (info?.mode().isRegular() && info.size() > 0) {
        const file = root.open(small);
        try { return send(file, "image/jpeg", "yes"); } finally { file.close(); }
      }
    }
    const mime = storage.photoMime(root, path, storage.statEntry(root, path));
    const file = root.open(path);
    try {
      if (!file.stat().mode().isRegular()) throw new NotFoundError("Photo not found.");
      return send(file, mime, preview ? "none" : "");
    } finally { file.close(); }
  });
}

// Saves a shot's preview (raw JPEG body; ?name=<shot file name>, &deleted=1 for one in _DELETED).
// Admin or photographer. The shot must be in the client's folder; a newer preview replaces the old.
function savePreview(e) {
  workflow.staff(e.app, e.auth, ["admin", "photographer"]);
  const record = load(e.app, e.request.pathValue("id"));
  const query = e.request.url.query();
  const name = String(query.get("name") || "");
  const dir = query.get("deleted") === "1" ? trash : "";
  const size = e.request.contentLength;
  if (!(size > 0) || size > maxPreviewBytes) throw new ApiError(413, "A preview must be a small JPEG (up to 3 MB).");
  return withFolder(e.app, record, false, (root) => {
    if (!root) throw new NotFoundError("Photo not found.");
    const path = dir ? dir + "/" + name : name;
    if (!storage.usableName(name) || /[\\/]/.test(name) || !storage.photoMime(root, path, storage.statEntry(root, path))) {
      throw new NotFoundError("Photo not found: " + name.slice(0, 120));
    }
    root.mkdirAll(previewDir, 0o750);
    const target = previewPath(name);
    const partial = target + "." + $security.randomStringWithAlphabet(12, "abcdefghijklmnopqrstuvwxyz0123456789") + ".part";
    try {
      // O_WRONLY | O_CREATE | O_EXCL.
      const file = root.openFile(partial, 0x1 | 0x40 | 0x80, 0o640);
      let written = 0;
      try {
        written = file.readFrom(e.request.body);
        file.sync();
      } finally { file.close(); }
      if (written !== size) throw new BadRequestError("The preview arrived incomplete.");
      const head = new Uint8Array(3);
      const check = root.open(partial);
      try { check.readAt(head, 0); } finally { check.close(); }
      if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) throw new BadRequestError("A preview must be a JPEG.");
      if (storage.statEntry(root, target)) root.remove(target);
      root.rename(partial, target);
    } finally {
      try { root.remove(partial); } catch (_) { /* renamed or never made */ }
    }
    return { status: "saved", bytes: size };
  });
}

// A file name in `dir` that is free, keeping the original name when possible.
function freeName(root, dir, name) {
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 10000; n++) {
    const candidate = n === 1 ? name : stem + "_" + n + ext;
    if (!storage.statEntry(root, dir ? dir + "/" + candidate : candidate)) return candidate;
  }
  throw new Error("No free file name for " + name);
}

// Moves one file between folders of the client root without ever overwriting.
function moveFile(root, from, toDir, name) {
  const target = freeName(root, toDir, name);
  const to = toDir ? toDir + "/" + target : target;
  root.link(from, to);
  root.remove(from);
  return target;
}

function rawTwins(root, dir, key) {
  return readDirSafe(root, dir)
    .filter((entry) => entry.type().isRegular() && storage.usableName(entry.name())
      && !storage.formats[$filepath.ext(entry.name()).toLowerCase()] && shotKey(entry.name()) === key)
    .map((entry) => entry.name());
}

function change(app, id, auth, photos, restore) {
  if (!Array.isArray(photos) || !photos.length) throw new BadRequestError("Choose at least one photo.");
  if (photos.length > maxBatch) throw new BadRequestError("Choose at most " + maxBatch + " photos at a time.");
  const result = workflow.withRegistration(app, id, (tx, record) => {
    const account = workflow.staff(tx, auth, ["admin", "photographer"]);
    const block = editBlock(tx, record, account);
    if (block) throw new ApiError(409, block);
    return withFolder(tx, record, true, (root, folder) => {
      if (!root) throw new ApiError(503, "The client's photo folder is not available.");
      const from = restore ? trash : "";
      const to = restore ? "" : trash;
      const unique = [...new Map(photos.map((photo) => [String(photo?.id || ""), photo])).values()];
      const checked = unique.map((photo) => resolve(root, from, photo));
      const types = require(__hooks + "/studio_shot_types.js");
      const known = types.origins(tx, record.id);
      for (const photo of checked) types.checkOwner(known, account, photo.name);
      root.mkdirAll(restore ? "RAW" : trashRaw, 0o750);
      const moved = [];
      try {
        for (const photo of checked) {
          const name = moveFile(root, photo.path, to, photo.name);
          for (const raw of rawTwins(root, restore ? trashRaw : "RAW", shotKey(photo.name))) {
            moveFile(root, (restore ? trashRaw : "RAW") + "/" + raw, restore ? "RAW" : trashRaw, raw);
          }
          moved.push(name);
        }
      } catch (error) {
        app.logger().warn("Shoot review move failed", "registration", record.id, "error", String(error));
        throw new ApiError(503, "Some photos could not be moved (" + moved.length + " of " + checked.length + " done). Try again.");
      }
      // A camera whose shots of this client are now all deleted (or restored) moves them between the
      // Waiting Queue and Shot here on its Photo Floor (floor_visits[].kept).
      if (require(__hooks + "/studio_camera_import.js").refreshKept(tx, record)) tx.save(record);
      require(__hooks + "/studio_camera_import.js").forgetPhotoCount(tx, record.id);
      const verified = verifiedOpen(tx, record.id);
      const listing = shots(root, folder, require(__hooks + "/studio_shot_types.js").origins(tx, record.id), verified);
      verifiedKeep(tx, verified);
      return { moved, ...listing, canEdit: true, reason: "" };
    });
  });
  require(__hooks + "/studio_station_events.js").notifyCamera(app);
  return result;
}

/**
 * This camera's latest shots across every client, newest first (shot_origins), for finding shots that
 * went to the wrong client fast: only photos still at the top of a client's folder (not deleted, not
 * chosen), each with its client. Admin or photographer.
 */
function recentShots(app, auth, stationId, rawLimit) {
  workflow.staff(app, auth, ["admin", "photographer"]);
  if (!stationId) throw new BadRequestError("Choose the camera.");
  const limit = Math.min(Math.max(Number(rawLimit) || 60, 1), 200);
  const rows = app.findRecordsByFilter("shot_origins", "camera = {:cam} && kind != 'raw'", "-created", limit * 2, 0, { cam: stationId });
  const byClient = new Map();
  for (const row of rows) {
    const id = row.getString("registration");
    if (!byClient.has(id)) byClient.set(id, []);
    byClient.get(id).push(row);
  }
  const shots = [];
  for (const [id, list] of byClient) {
    let record;
    try { record = app.findRecordById("registrations", id); } catch (_) { continue; }
    const client = {
      registration: id, client: [record.getString("family_name"), record.getString("given_name")].filter(Boolean).join(", "),
      jobOrder: record.getString("job_order_no"), queueNumber: record.getInt("queue_number"), canMove: !uploadBlock(record),
    };
    withFolder(app, record, false, (root) => {
      if (!root) return;
      for (const row of list) {
        const name = row.getString("file");
        const info = name ? storage.statEntry(root, name) : null;
        if (!info || !info.mode().isRegular()) continue;
        shots.push({ ...client, id: $security.sha256(name), name, size: info.size(), modified: Math.floor(info.modTime().unixMilli()),
          byName: "", by: row.getString("photographer") });
      }
    });
  }
  shots.sort((a, b) => b.modified - a.modified);
  return { shots: shots.slice(0, limit) };
}

// Shots filed to the wrong client (the photographer forgot to select the next client, so the camera
// still had the previous one) moved to the client they belong to, on the Photo Floor's "Get shots
// from another client". Each photo goes with its RAW twins and its small preview, under a name
// reserved in the target (studio_shot_files.reserve: never overwriting), keeping its origin (camera,
// photographer); files are renamed on the same drive, never copied or erased. The photographer who
// took them or an admin; both clients must still take photos (uploadBlock / editBlock). Both clients'
// floor visits follow (refreshKept on the source; the target gets the visit of each camera).
function move(app, id, auth, photos, toId) {
  if (!Array.isArray(photos) || !photos.length) throw new BadRequestError("Choose at least one photo.");
  if (photos.length > maxBatch) throw new BadRequestError("Choose at most " + maxBatch + " photos at a time.");
  const to = String(toId || "");
  if (!to || to === id) throw new BadRequestError("Choose the client these shots belong to.");
  const files = require(__hooks + "/studio_shot_files.js");
  const types = require(__hooks + "/studio_shot_types.js");
  const cameraImport = require(__hooks + "/studio_camera_import.js");
  const visits = new Map();
  const result = workflow.withRegistration(app, id, (tx, record) => {
    const account = workflow.staff(tx, auth, ["admin", "photographer"]);
    const block = editBlock(tx, record, account);
    if (block) throw new ApiError(409, block);
    let target;
    try { target = tx.findRecordById("registrations", to); } catch (_) { throw new NotFoundError("That client was not found."); }
    const targetBlock = uploadBlock(target);
    if (targetBlock) throw new ApiError(409, "These shots can't go to that client: " + targetBlock);
    return withFolder(tx, record, false, (root, folder) => {
      if (!root) throw new ApiError(503, "The client's photo folder is not available.");
      return withFolder(tx, target, true, (targetRoot, targetFolder) => {
        if (!targetRoot) throw new ApiError(503, "The other client's photo folder is not available.");
        const known = types.origins(tx, record.id);
        const unique = [...new Map(photos.map((photo) => [String(photo?.id || ""), photo])).values()];
        const checked = unique.map((photo) => resolve(root, "", photo));
        for (const photo of checked) types.checkOwner(known, account, photo.name);
        const fromAbs = storage.displayPath(folder);
        const toAbs = storage.displayPath(targetFolder);
        const absolute = (base, rel) => $filepath.join(base, ...String(rel).split("/"));
        $os.mkdirAll($filepath.join(toAbs, "RAW"), 0o750);
        const moved = [];
        let failure = null;
        const place = (rel, kind, origin) => {
          const name = rel.split("/").pop();
          const plan = files.reserve(tx, target.id, targetRoot, targetFolder, {
            name, kind, camera: origin.camera, photographer: origin.photographer,
            fingerprint: files.fingerprintIn(root, rel), size: storage.statEntry(root, rel).size(),
          });
          // The same file is already with the target (moved before): the extra copy goes to the
          // source's _DELETED, never erased.
          if (plan.duplicate) moveFile(root, rel, kind === "raw" ? trashRaw : trash, name);
          else $os.rename(absolute(fromAbs, rel), absolute(toAbs, plan.rel));
          return plan.rel.split("/").pop();
        };
        try {
          for (const photo of checked) {
            const row = tx.findRecordsByFilter("shot_origins", "registration = {:reg} && shot = {:shot}", "", 1, 0,
              { reg: record.id, shot: types.originKey(photo.name) })[0];
            const origin = { camera: row ? row.getString("camera") : "", photographer: row ? row.getString("photographer") : "" };
            const key = shotKey(photo.name);
            const raws = rawTwins(root, "RAW", key);
            const newName = place(photo.path, "photo", origin);
            // The photo is the target's now: the source's records of it go at once, so a failure on its
            // RAW twin below can't leave records pointing at a file that is no longer there.
            if (row) {
              const stem = row.getString("stem");
              const owned = stem ? tx.findRecordsByFilter("shot_origins", "registration = {:reg} && stem = {:stem}", "", 0, 0, { reg: record.id, stem }) : [row];
              for (const old of owned) tx.delete(old);
            }
            moved.push(newName);
            const visit = visits.get(origin.camera) || { photographer: origin.photographer, count: 0 };
            visit.count++;
            visits.set(origin.camera, visit);
            for (const raw of raws) place("RAW/" + raw, "raw", origin);
            // Its small preview follows, under the new shot's key.
            const preview = previewDir + "/" + key + ".jpg";
            if (storage.statEntry(root, preview)) {
              $os.mkdirAll($filepath.join(toAbs, previewDir), 0o750);
              try { $os.rename(absolute(fromAbs, preview), absolute(toAbs, previewDir + "/" + shotKey(newName) + ".jpg")); } catch (_) { /* made again */ }
            }
          }
        } catch (error) {
          // Files already renamed into the target can't be put back by a rolled-back transaction, so
          // when some moved, what was done is kept (records, visits) and the failure is reported after
          // it is saved; only when nothing moved is the whole request refused as before.
          app.logger().warn("Moving shots to another client failed", "from", record.id, "to", target.id, "error", String(error));
          if (!moved.length) {
            if (error?.status) throw error;
            throw new ApiError(503, "The shots could not be moved. Try again: nothing is lost.");
          }
          failure = (error?.status ? String(error.message || error) + " " : "")
            + moved.length + " of " + checked.length + " shot" + (checked.length === 1 ? "" : "s") + " moved; select the rest and try again: nothing is lost.";
        }
        if (cameraImport.refreshKept(tx, record)) tx.save(record);
        cameraImport.forgetPhotoCount(tx, record.id);
        cameraImport.forgetPhotoCount(tx, target.id);
        return { moved, failure, to: target.id, toName: [target.getString("family_name"), target.getString("given_name")].filter(Boolean).join(", ") };
      });
    });
  });
  // The target's visit of each camera (its Shot here), outside the source's lock: a new visit, or, when
  // that camera already shot them (shots moved back), only its kept count again.
  for (const [camera, visit] of visits) {
    if (!camera) continue;
    const already = (workflow.json(app.findRecordById("registrations", result.to), "floor_visits") || [])
      .some((entry) => entry && entry.camera === camera);
    if (already) {
      workflow.withRegistration(app, result.to, (tx, record) => { if (cameraImport.refreshKept(tx, record)) tx.save(record); });
      continue;
    }
    let name = "Card upload";
    if (camera !== "card") { try { name = app.findRecordById("camera_stations", camera).getString("name"); } catch (_) { name = "Camera"; } }
    cameraImport.recordVisit(app, result.to, { id: camera, name }, visit.photographer, visit.count);
  }
  require(__hooks + "/studio_station_events.js").notifyCamera(app);
  if (result.failure) throw new ApiError(503, result.failure);
  return result;
}

// A name free in the job folder and both selection folders (as the camera import does), so a
// later Chooser move never meets the same name.
function freeAcross(root, folder, name) {
  const groups = ["", ...Object.values(storage.photoDirectories(root, folder))];
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 10000; n++) {
    const candidate = n === 1 ? name : stem + "_" + n + ext;
    if (groups.every((group) => !storage.statEntry(root, group ? group + "/" + candidate : candidate))) return candidate;
  }
  throw new Error("No free file name for " + name);
}

// Sets the shot type of one kept shot (renames it; the RAW twin keeps its name). Same rules as delete.
function retag(app, id, auth, photo, rawCode) {
  const types = require(__hooks + "/studio_shot_types.js");
  const code = types.checkCode(app, rawCode);
  const result = workflow.withRegistration(app, id, (tx, record) => {
    const account = workflow.staff(tx, auth, ["admin", "photographer"]);
    const block = editBlock(tx, record, account);
    if (block) throw new ApiError(409, block);
    return withFolder(tx, record, false, (root, folder) => {
      if (!root) throw new ApiError(503, "The client's photo folder is not available.");
      const shot = resolve(root, "", photo);
      types.checkOwner(types.origins(tx, record.id), account, shot.name);
      let name = shot.name;
      if (types.tagOf(name) !== code) {
        name = freeAcross(root, folder, types.tagged(shot.name, code));
        try {
          root.link(shot.path, name);
          root.remove(shot.path);
        } catch (error) {
          app.logger().warn("Shot type change failed", "registration", record.id, "error", String(error));
          throw new ApiError(503, "The shot type could not be changed. Try again.");
        }
        require(__hooks + "/studio_shot_files.js").renamed(tx, record.id, shot.name, name);
      }
      const verified = verifiedOpen(tx, record.id);
      const listing = shots(root, folder, types.origins(tx, record.id), verified);
      verifiedKeep(tx, verified);
      return { renamed: name, ...listing, canEdit: true, reason: "" };
    });
  });
  require(__hooks + "/studio_station_events.js").notifyCamera(app);
  return result;
}

// Re-shoot: any photographer (or admin) puts a finished client back on set at any time, to take more
// shots into the same folder: also after the client has chosen, after the photos were sent to edits
// and after production started. Nothing of the client's choice is touched: the photos picked stay
// picked (and in FOR EDITS), and they may add new ones, which the next send brings along. A framed /
// ready order goes back to In production, so it leaves Ready for Pickup until an admin marks it ready
// again. Only released and cancelled orders are closed. Each re-shoot is logged in
// registrations.photo_reshoots.
// The reason is optional (photographers re-shoot freely); it is still logged when given.
function reshoot(app, id, auth, rawReason, taskId) {
  const reason = String(rawReason || "").trim() || "Re-shoot";
  if (reason.length > 300) throw new BadRequestError("Keep the reason under 300 characters.");
  const photography = require(__hooks + "/studio_photography.js");
  workflow.staff(app, auth, ["admin", "photographer"]);
  // A selection left half-saved (the Chooser's tab closed mid-transfer) is finished first.
  let stuck = "";
  try { require(__hooks + "/studio_photo_selection.js").recover(app, id); } catch (error) { stuck = String(error?.message || error); }
  const result = workflow.withRegistration(app, id, (tx, record) => {
    const account = workflow.staff(tx, auth, ["admin", "photographer"]);
    const status = record.getString("status");
    if (status === "released" || status === "cancelled") {
      throw new ApiError(409, "Released and cancelled orders can't be re-shot.");
    }
    if (workflow.json(record, "photo_pending")) {
      throw new ApiError(409, "The client's photo selection is being saved. Try again in a moment."
        + (stuck ? " It could not be finished: " + stuck + " Ask the admin to check this client's photo folders." : ""));
    }
    const plan = photography.data(record);
    const sessions = photography.active(plan);
    // Orders with photography sessions: one session can be named; otherwise all finished ones reopen.
    let task = null;
    if (taskId) {
      task = sessions.find((entry) => entry.id === String(taskId));
      if (!task) throw new NotFoundError("Photography session not found.");
      if (task.status !== "completed") throw new ApiError(409, "This session isn't finished yet.");
      if (tx.findRecordsByFilter("camera_stations", "active_registration = {:reg} && session_task = {:task}", "", 1, 0,
        { reg: record.id, task: task.id }).length) {
        throw new ApiError(409, "This session's photos are still syncing. Try again in a moment.");
      }
    } else if (!(workflow.finishedShoot.includes(status) && record.getBool("shoot_completed"))) {
      throw new ApiError(409, "This client is already on the Photo Floor: just select them.");
    }
    const photos = withFolder(tx, record, false, (root, folder) => {
      if (!root) return 0;
      try { return storage.inventory(root, folder).length; } catch (_) {
        throw new ApiError(503, "The photo folder could not be read. Try again after storage is available.");
      }
    });
    const log = workflow.json(record, "photo_reshoots");
    record.set("photo_reshoots", [...(Array.isArray(log) ? log : []), {
      at: new Date().toISOString(),
      by: account.id,
      by_name: account.getString("name") || account.getString("username"),
      role: account.getString("role"),
      reason,
      photos,
      ...(task ? { task: task.id, task_name: task.name, photographer: task.photographerName || "" } : {}),
    }]);
    // The reopened sessions are outstanding again; applyStatus (onRecordUpdate) then moves a finished
    // order back to shooting.
    for (const entry of task ? [task] : sessions) {
      if (entry.status !== "completed") continue;
      entry.status = "pending";
      entry.reshoots = (entry.reshoots || 0) + 1;
      delete entry.completedAt;
      delete entry.finishingAt;
    }
    // Back on the floor: the earlier "closed" mark must not file them under that day in Done.
    if (plan && !task) delete plan.closed;
    if (plan) record.set("photography", plan);
    if (!task) {
      record.set("status", "shooting");
      record.set("shoot_completed", false);
      const photoStatus = record.getString("photo_status");
      if (photoStatus === "shot_raw") record.set("photo_status", "pending_shoot");
      if (photoStatus === "ready_to_print") record.set("photo_status", "client_selected");
    }
    if (["framed", "ready_for_pickup"].includes(record.getString("framing_status"))) {
      record.set("framing_status", "in_production");
    }
    tx.save(record);
    return { status: record.getString("status"), photos, task: task ? task.id : "" };
  });
  require(__hooks + "/studio_station_events.js").notify(app);
  return result;
}

/** The highest retake fee accepted (whole pesos): a typo guard. */
const maxRetakeFee = 100000;

/**
 * A paid retake's fee, added to the order's other fees in the same save, priced exactly like the
 * admin's Edit (registration_billing.pb.js): the discount follows (studio_revenue.js), balance and
 * payment status come from the receipts (studio_ledger.js), and order_changes records it
 * (kind "retake_fee"), so the cashier sees the balance to collect and the next receipt says
 * "Retake fee". Release needs a zero balance, so the fee is paid before the photos leave.
 */
function chargeRetake(tx, record, auth, account, fee, reason) {
  const { cents } = require(__hooks + "/studio_pricing.js");
  const ledger = require(__hooks + "/studio_ledger.js");
  const original = record.original();
  const before = cents(original.getFloat("other_fees"));
  record.set("other_fees", (before + fee * 100) / 100);
  const discount = workflow.json(original, "revenue_discount");
  const subtotal = cents(original.getFloat("total_amount")) + (discount?.studio || 0) + (discount?.mua || 0) + fee * 100;
  // The same rules as an admin's Edit of other fees (no request body: no discount or review change).
  // Logged first: a retake fee is never discounted (studio_revenue.retakeCents reads this entry).
  const history = workflow.json(original, "order_changes");
  const change = {
    at: new Date().toISOString(), by: ledger.actorName(account), kind: "retake_fee", reason,
    added: [], removed: [], fees: { from: before / 100, to: before / 100 + fee },
    total_before: original.getFloat("total_amount"), total_after: 0,
  };
  record.set("order_changes", [...(Array.isArray(history) ? history : []), change]);
  const event = { record, auth, app: tx, hasSuperuserAuth: () => false, requestInfo: () => ({ body: {} }) };
  const total = require(__hooks + "/studio_revenue.js").changes(event, original, subtotal, true);
  record.set("total_amount", total / 100);
  ledger.applyTotals(record, ledger.ledger(tx, record));
  const creditOf = (value) => ((value?.studio || 0) + (value?.mua || 0)) / 100;
  const creditBefore = creditOf(discount);
  const creditAfter = creditOf(workflow.json(record, "revenue_discount"));
  change.total_after = record.getFloat("total_amount");
  if (creditBefore !== creditAfter) change.discount = { from: creditBefore, to: creditAfter };
  record.set("order_changes", [...(Array.isArray(history) ? history : []), change]);
}

// Retake (admin only): after the Chooser has picked (or production started), the client goes back
// to the photographers. Every photography session reopens, the saved Chooser selection is cleared
// and production goes back to the start. The photos the client chose stay where they are (their
// selected folder, or FOR EDITS when they were sent: `for_edits` is kept with `retake`), so the
// Chooser shows them as picked next to the new shots and the client may keep or change them; the
// next send to edits goes to a new dated folder and brings the kept ones along (studio_edits.js).
// `paid`: the client pays `fee` (whole pesos), added to the order (chargeRetake); a free retake
// (the studio's fault) charges nothing.
function retake(app, id, auth, rawReason, rawPaid, rawFee) {
  const reason = String(rawReason || "").trim();
  if (!reason) throw new BadRequestError("Write why the client is having a retake.");
  if (reason.length > 300) throw new BadRequestError("Keep the reason under 300 characters.");
  const paid = rawPaid !== false;
  const fee = paid ? Number(rawFee) : 0;
  if (paid && (!Number.isInteger(fee) || fee < 1 || fee > maxRetakeFee)) {
    // (The server's JavaScript has no locale formatting: toLocaleString("en-US") throws.)
    throw new BadRequestError("Enter the retake fee in whole pesos (₱1 to ₱100,000), or choose a free retake.");
  }
  const photography = require(__hooks + "/studio_photography.js");
  const result = workflow.withRegistration(app, id, (tx, record) => {
    const account = workflow.staff(tx, auth, ["admin"]);
    const status = record.getString("status");
    if (!["done_shooting", "completed", "ready_for_pickup"].includes(status) || !record.getBool("shoot_completed")) {
      throw new ApiError(409, status === "released" || status === "cancelled"
        ? "Released and cancelled orders can't have a retake."
        : "Only a client whose photography is finished can have a paid retake.");
    }
    if (workflow.json(record, "photo_pending")) throw new ApiError(409, "The Chooser's selection is still being saved. Try again in a moment.");
    if (workflow.json(record, "for_edits")?.pending) {
      throw new ApiError(409, "A send to edits for this client did not finish. Open For Edits and send again first.");
    }
    if (record.getFloat("photo_edit_until") > Date.now()) {
      throw new ApiError(409, "The Chooser has this client open right now. Try again when they're done.");
    }
    if (tx.findRecordsByFilter("camera_stations", "active_registration = {:reg}", "", 1, 0, { reg: record.id }).length) {
      throw new ApiError(409, "A camera is still linked to this client. Try again in a moment.");
    }
    const photos = withFolder(tx, record, false, (root, folder) => {
      if (!root) return 0;
      try { return storage.inventory(root, folder).length; } catch (_) {
        throw new ApiError(503, "The photo folder could not be read. Try again after storage is available.");
      }
    });
    const hadSelection = !!workflow.json(record, "photo_selection");
    const plan = photography.data(record);
    const sessions = photography.active(plan);
    for (const task of sessions) {
      task.status = "pending";
      task.reshoots = (task.reshoots || 0) + 1;
      delete task.completedAt;
      delete task.finishingAt;
    }
    if (plan) {
      delete plan.selectionReview;
      delete plan.closed;
      record.set("photography", plan);
    }
    const log = workflow.json(record, "photo_reshoots");
    record.set("photo_reshoots", [...(Array.isArray(log) ? log : []), {
      kind: "paid_retake",
      at: new Date().toISOString(),
      by: account.id,
      by_name: account.getString("name") || account.getString("username"),
      role: "admin",
      reason,
      photos,
      status_before: status,
      production_before: record.getString("framing_status"),
      had_selection: hadSelection,
      paid,
      fee,
      ...(sessions.length ? { tasks: sessions.map((task) => task.name) } : {}),
    }]);
    if (paid) chargeRetake(tx, record, auth, account, fee, reason);
    record.set("photo_selection", null);
    record.set("photo_edit_until", 0);
    // The earlier picks stay where they are and stay picked in the Chooser. Ones cut to FOR EDITS are
    // listed from its folder (`for_edits` kept); `retake` sends the next selection to a new dated
    // folder, with the kept picks moved along. A folder of copies (older sends) is left behind.
    const sent = workflow.json(record, "for_edits");
    record.set("for_edits", sent?.moved ? { ...sent, retake: new Date().toISOString() } : null);
    record.set("framing_status", "");
    record.set("photo_status", "pending_shoot");
    if (!sessions.length) {
      record.set("status", "shooting");
      record.set("shoot_completed", false);
    }
    // With sessions, applyStatus (onRecordUpdate) moves the finished order back to shooting.
    tx.save(record);
    return {
      status: record.getString("status"), photos, sessions: sessions.length, paid, fee,
      total: record.getFloat("total_amount"), balance: record.getFloat("balance"),
    };
  });
  require(__hooks + "/studio_station_events.js").notify(app);
  return result;
}

// Card upload: photos shot untethered (to the camera's memory card) are added straight to a client
// from the Photo Floor, whichever camera is or isn't linked. Any photographer or admin, while the
// client is paid and on the floor or done shooting, and only until the Chooser starts (like a
// re-shoot). Files arrive one per request, streamed to disk under a dot name, size-checked, then
// published under a free name (photos at the top of the job folder, RAW files in RAW/). A file
// already in the client's folders with the same name and size is skipped, so a whole card can be
// picked again and only the new shots are added.
const maxUploadBytes = 1 << 30;

// Photos are added while the client is on the Photo Floor, also while the Chooser already shows them
// (the client sees their photos as they are taken). Photography closes when the Chooser marks the
// client done (studio_photography_done.js: status done_shooting); after that a retake goes through
// the admin.
function uploadBlock(record) {
  const status = record.getString("status");
  if (["cancelled", "released"].includes(status)) return "This job order is closed.";
  if (workflow.finishedShoot.includes(status)) return photographyClosed;
  if (!["paid", "shooting"].includes(status) || !workflow.paymentEligible(record)) {
    return "Only paid clients on the Photo Floor can receive photos.";
  }
  if (workflow.json(record, "photo_pending")) return "The gallery is being updated. Try again in a moment.";
  return "";
}

const photographyClosed = "Photography for this client is done. Press Re-shoot (Done list) to add photos.";

function upload(e) {
  const account = workflow.staff(e.app, e.auth, ["admin", "photographer"]);
  const record = load(e.app, e.request.pathValue("id"));
  const block = uploadBlock(record);
  if (block) throw new ApiError(409, block);
  const raws = require(__hooks + "/studio_camera_import.js").rawFormats;
  const types = require(__hooks + "/studio_shot_types.js");
  const name = types.untagged(String(e.request.url.query().get("name") || "").trim());
  const code = types.checkCode(e.app, e.request.url.query().get("type"));
  const ext = $filepath.ext(name).toLowerCase();
  const photo = !!storage.formats[ext];
  if (!storage.usableName(name) || /[\\/]/.test(name) || /^[.~$]/.test(name) || !(photo || raws.has(ext))) {
    throw new BadRequestError("Only photo and RAW files can be added: " + name.slice(0, 120));
  }
  const size = e.request.contentLength;
  if (!(size > 0)) throw new BadRequestError("The file is empty: " + name);
  if (size > maxUploadBytes) throw new ApiError(413, "This file is too large: " + name);

  let folder;
  try {
    folder = storage.photoFolder(e.app, record);
    storage.provision(folder);
  } catch (error) {
    if (error.status === 409) throw error;
    throw new ApiError(503, "Photo storage is temporarily unavailable.");
  }
  return withFolder(e.app, record, true, (root) => {
    if (!root) throw new ApiError(503, "The client's photo folder is not available.");
    const dir = photo ? "" : "RAW";
    if (dir) root.mkdirAll(dir, 0o750);
    const partial = (dir ? dir + "/" : "") + ".sf-card-" + $security.randomStringWithAlphabet(16, "abcdefghijklmnopqrstuvwxyz0123456789") + ".part";
    let written = 0;
    try {
      // O_WRONLY | O_CREATE | O_EXCL.
      const file = root.openFile(partial, 0x1 | 0x40 | 0x80, 0o640);
      try {
        written = file.readFrom(e.request.body);
        file.sync();
      } finally { file.close(); }
      if (written !== size) throw new BadRequestError("The upload of " + name + " was incomplete. Try again.");
      // The same shot already here (top, RAW, selection folders or _DELETED), whatever its shot type
      // label: skip it, so a card picked again adds only the new shots. Checked only after the whole
      // file was read: answering before that makes the server drop the connection mid-upload.
      // Found by name (a glob on the stem in each place), not by listing the client's folders for every
      // file: a card of hundreds of shots into a client with hundreds already would grow with the square.
      const files = require(__hooks + "/studio_shot_files.js");
      for (const path of files.withStem(root, folder, files.stemKey(name))) {
        const found = path.split("/").pop();
        if (types.untagged(found).toLowerCase() !== name.toLowerCase()) continue;
        const info = storage.statEntry(root, path);
        if (info && info.size() === size) return { status: "already", name: found };
      }
      // A name no other shot of the client has, the same as its RAW / photo twin's, reserved before the
      // file appears (studio_shot_files.js). The same file uploaded again (found by its content) is skipped.
      const plan = files.reserve(e.app, record.id, root, folder, {
        name: photo ? types.tagged(name, code) : name, kind: photo ? "photo" : "raw",
        fingerprint: files.fingerprintIn(root, partial), size, camera: "card", photographer: account.id,
      });
      if (plan.duplicate) return { status: "already", name: plan.rel.split("/").pop() };
      const target = plan.rel;
      const saved = target.split("/").pop();
      if (!storage.statEntry(root, target)) root.link(partial, target);
      // Check the picture itself under its real extension before it is kept.
      if (photo && !storage.photoMime(root, target, storage.statEntry(root, target))) {
        root.remove(target);
        files.release(e.app, plan.record);
        throw new BadRequestError(name + " is not a readable photo.");
      }
      require(__hooks + "/studio_camera_import.js").forgetPhotoCount(e.app, record.id);
      e.app.logger().info("Card upload", "registration", record.id, "file", target, "by", account.getString("username"));
      return { status: "saved", name: saved };
    } finally {
      try { root.remove(partial); } catch (_) { /* already gone */ }
    }
  });
}

// After a batch: one floor badge ("Card upload · <photographer> · N shots") and a station refresh.
function uploadDone(app, id, auth, count) {
  const account = workflow.staff(app, auth, ["admin", "photographer"]);
  load(app, id);
  const shots = Number.isInteger(count) && count > 0 && count <= 10000 ? count : 0;
  require(__hooks + "/studio_camera_import.js").recordVisit(app, id, { id: "card", name: "Card upload" }, account.id, shots);
  require(__hooks + "/studio_station_events.js").notify(app);
  return { recorded: shots };
}

module.exports = { change, move, recentShots, image, list, previewPath, reshoot, retag, retake, savePreview, shotKey, trash, upload, uploadBlock, uploadDone };
