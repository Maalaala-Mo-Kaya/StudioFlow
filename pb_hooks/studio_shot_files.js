// The name each shot is filed under in a client's folder, and the same file never filed twice.
// Used by the camera import (studio_camera_import.js) and the card upload (studio_shoot_review.js).
//
// - Every shot of a client gets a stem of its own (the file name without its shot type label and
//   extension): when two cameras both shoot IMG_0001, the second becomes IMG_0001_2, in every
//   folder the shot can be in (job folder, RAW, _DELETED, selected, unselected) and in shot_origins.
//   A photo and its RAW twin get the same stem, so deleting one takes exactly its own twin, and a new
//   shot never takes over the owner of a deleted one.
// - Each filed file is recorded in shot_origins with a fingerprint (size + hash of its start and
//   end). The same file arriving again for the client (two senders on one laptop, a card picked
//   again) is recognised and kept once.
// - The name is reserved in the database (under a lock on the client's record) before the file is
//   moved, so two cameras filing at the same moment never pick the same name.
const storage = require(__hooks + "/studio_photo_storage.js");
const types = require(__hooks + "/studio_shot_types.js");

const sampleBytes = 64 * 1024;
/** A RAW and its photo arriving this far apart from the same camera are still one shot. */
const twinWindowMs = { camera: 30 * 60 * 1000, card: 12 * 3600 * 1000 };
const hexDigits = [];
for (let n = 0; n < 256; n++) hexDigits.push((n < 16 ? "0" : "") + n.toString(16));

function hexOf(file, offset, length) {
  const buffer = new Uint8Array(length);
  file.readAt(buffer, offset);
  const out = new Array(length);
  for (let i = 0; i < length; i++) out[i] = hexDigits[buffer[i]];
  return out.join("");
}

function sample(file) {
  const size = file.stat().size();
  if (size <= 0) return "0:";
  if (size <= sampleBytes * 2) return size + ":" + $security.sha256(hexOf(file, 0, size));
  return size + ":" + $security.sha256(hexOf(file, 0, sampleBytes) + hexOf(file, size - sampleBytes, sampleBytes));
}

/** The fingerprint of a file by its full path. */
function fingerprint(abs) {
  const dir = $os.openRoot($filepath.dir(abs));
  try {
    const file = dir.open($filepath.base(abs));
    try { return sample(file); } finally { file.close(); }
  } finally { dir.close(); }
}

/** The fingerprint of a file inside an opened folder (os.Root). */
function fingerprintIn(root, rel) {
  const file = root.open(rel);
  try { return sample(file); } finally { file.close(); }
}

const isPhoto = (name) => !!storage.formats[$filepath.ext(name).toLowerCase()];

/** The stem of a file name: no shot type label, no extension, lower case. */
function stemKey(name) {
  const plain = types.untagged(String(name).split("/").pop());
  const ext = $filepath.ext(plain);
  return plain.slice(0, plain.length - ext.length).toLowerCase();
}

/**
 * Every folder of a client where a shot can be (a photo and its RAW) that exists. Found by name, not
 * by listing the client's folder: the top of it holds every photo (hundreds for a big group).
 * Folder names are matched without case, like Windows (studio_photo_storage.js photoDirectories).
 */
function places(root, folder) {
  const selected = folder.split("/").pop();
  const dirs = ["", "RAW", "_DELETED", "_DELETED/RAW"];
  for (const group of [selected, "selected", "Unselected"]) dirs.push(group, group + "/RAW");
  const seen = new Set();
  return dirs.filter((dir) => {
    const key = dir.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return !dir || !!storage.statEntry(root, dir)?.isDir();
  });
}

// Glob characters taken literally ("\" is the path separator on Windows, so classes are used).
const literal = (text) => text.replace(/[*?[]/g, (char) => "[" + char + "]");

// A glob pattern matching `text` without case (Windows names), with glob characters taken literally.
function anyCase(text) {
  let out = "";
  for (const char of text) {
    const lower = char.toLowerCase();
    const upper = char.toUpperCase();
    out += lower !== upper ? "[" + lower + upper + "]" : literal(char);
  }
  return out;
}

/** The files (paths in the client's folder) whose stem is `stem`, in every place a shot can be. */
function withStem(root, folder, stem) {
  const base = storage.displayPath(folder);
  const found = [];
  for (const dir of places(root, folder)) {
    // Only names starting with the stem are read, by Go: the listing is not walked here.
    let matches = [];
    // (Go answers null, not an empty list, when nothing matches.)
    try { matches = $filepath.glob($filepath.join(literal(base), ...(dir ? dir.split("/").map(literal) : []), anyCase(stem) + "*")); } catch (_) { /* unreadable: none */ }
    for (const match of matches || []) {
      const name = $filepath.base(match);
      if (/^[.~$]/.test(name) || stemKey(name) !== stem) continue;
      const info = storage.statEntry(root, dir ? dir + "/" + name : name);
      if (info && info.mode().isRegular()) found.push(dir ? dir + "/" + name : name);
    }
  }
  return found;
}

/** The path of the client's file with this stem and kind, wherever it is now, or "". */
function locate(root, folder, stem, kind) {
  return withStem(root, folder, stem).find((path) => isPhoto(path) === (kind === "photo")) || "";
}

function createdMs(record) {
  try { return record.getDateTime("created").time().unixMilli(); } catch (_) { return 0; }
}

/**
 * Where a file arriving for a client goes. Returns { rel, duplicate } (rel: path in the client's
 * folder, "RAW/…" for RAW files). `duplicate`: the same file is already there; drop the new copy.
 * Otherwise the name is reserved (a shot_origins record) and the caller moves the file to `rel`,
 * which is free. `file`: { name (as it arrived, with its shot type label), kind ("photo" | "raw"),
 * fingerprint, size, camera (station id or "card"), photographer, keepName (a name that is already
 * unique: the attributed sf-… names of photography sessions) }.
 */
function reserve(app, registrationId, root, folder, file) {
  const sub = file.kind === "raw" ? "RAW/" : "";
  let result = null;
  app.runInTransaction((tx) => {
    tx.db().newQuery("UPDATE registrations SET id = id WHERE id = {:id}").bind({ id: registrationId }).execute();
    if (file.fingerprint) {
      const same = tx.findRecordsByFilter("shot_origins", "registration = {:reg} && fingerprint = {:fp} && kind = {:kind}",
        "-created", 1, 0, { reg: registrationId, fp: file.fingerprint, kind: file.kind })[0];
      if (same) {
        const found = locate(root, folder, same.getString("stem"), file.kind);
        // Filed before: this copy is the same file again.
        if (found) { result = { rel: found, duplicate: true }; return; }
        // Reserved by an earlier try whose move did not finish: file it under that name.
        if (same.getString("file")) { result = { rel: sub + same.getString("file"), duplicate: false, retry: true }; return; }
      }
    }
    const plain = types.untagged(file.name);
    const ext = $filepath.ext(plain);
    const sourceStem = plain.slice(0, plain.length - ext.length);
    const tag = file.kind === "photo" ? types.tagOf(file.name) : "";
    // Only the records needed (indexed by client), not every record of the client: filing stays as
    // fast for a client with hundreds of shots as for the first one.
    const find = (filter, params, sort = "", limit = 0) =>
      tx.findRecordsByFilter("shot_origins", "registration = {:reg} && " + filter, sort, limit, 0, { reg: registrationId, ...params });
    let stem = "";
    if (file.keepName) stem = sourceStem;
    else {
      // The twin (the RAW of a photo, or the photo of a RAW) of the same camera shot, filed a moment ago.
      const other = file.kind === "photo" ? "raw" : "photo";
      const window = file.camera === "card" ? twinWindowMs.card : twinWindowMs.camera;
      const now = Date.now();
      const twins = find("camera = {:cam} && kind = {:other} && source_name = {:src}",
        { cam: file.camera || "", other, src: sourceStem.toLowerCase() }, "-created", 5);
      for (const twin of twins) {
        if (now - createdMs(twin) > window) break;
        if (find("stem = {:stem} && kind = {:kind}", { stem: twin.getString("stem"), kind: file.kind }, "", 1).length) continue;
        const twinPlain = types.untagged(twin.getString("file"));
        stem = twinPlain.slice(0, twinPlain.length - $filepath.ext(twinPlain).length);
        break;
      }
      if (!stem) {
        // A stem is free when no record has it (records from before stems were recorded are few,
        // and none for clients filed since) and no file on disk has it (files filed before shot
        // names were recorded, or put there by hand).
        const legacy = new Set(find("stem = ''", {}).map((row) => stemKey(row.getString("shot"))));
        for (let n = 1; n < 10000 && !stem; n++) {
          const candidate = n === 1 ? sourceStem : sourceStem + "_" + n;
          const key = candidate.toLowerCase();
          if (!legacy.has(key) && !find("stem = {:stem}", { stem: key }, "", 1).length && !withStem(root, folder, key).length) stem = candidate;
        }
        if (!stem) throw new Error("No free file name for " + plain);
      }
    }
    const name = file.kind === "photo" ? types.tagged(stem + ext, tag) : stem + ext;
    if (storage.statEntry(root, sub + name)) {
      // An import replayed after it was published (an sf-… name keeps its name): the same file.
      if (file.fingerprint && fingerprintIn(root, sub + name) === file.fingerprint) { result = { rel: sub + name, duplicate: true }; return; }
      throw new Error("A file named " + name + " is already in the client's folder.");
    }
    const shot = types.originKey(name);
    // An older record of the same shot key (from before stems were recorded) is replaced.
    for (const row of find("shot = {:shot}", { shot })) tx.delete(row);
    const record = new Record(tx.findCollectionByNameOrId("shot_origins"));
    record.set("registration", registrationId);
    record.set("shot", shot);
    record.set("camera", file.camera || "");
    record.set("photographer", file.photographer || "");
    record.set("kind", file.kind);
    record.set("stem", stem.toLowerCase());
    record.set("file", name);
    record.set("source_name", sourceStem.toLowerCase());
    record.set("fingerprint", file.fingerprint || "");
    record.set("size", file.size || 0);
    tx.save(record);
    result = { rel: sub + name, duplicate: false, record: record.id };
  });
  return result;
}

/** Undoes a reservation whose file turned out unusable (not a readable photo). */
function release(app, recordId) {
  if (!recordId) return;
  try { app.delete(app.findRecordById("shot_origins", recordId)); } catch (_) { /* already gone */ }
}

/** After a retag rename: the record follows the file. */
function renamed(app, registrationId, from, to) {
  const rows = app.findRecordsByFilter("shot_origins", "registration = {:reg} && shot = {:shot}", "", 1, 0,
    { reg: registrationId, shot: types.originKey(from) });
  const row = rows[0];
  if (!row || !row.getString("file")) return;
  row.set("file", String(to).split("/").pop());
  app.save(row);
}

module.exports = { fingerprint, fingerprintIn, isPhoto, locate, places, release, renamed, reserve, stemKey, withStem };
