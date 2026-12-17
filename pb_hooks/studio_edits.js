// FOR EDITS: after a client has chosen their photos, the chooser or an admin presses SEND TO EDITS and
// the chosen photos are CUT (moved) out of the client's selected folder into one central folder for
// the editor:
//   <STUDIOFLOW_PHOTOS_ROOT>/FOR EDITS/<send date>/<SCHOOL>/<LEVEL>/<COURSE>/<SECTION>/<client folder name>/
//   e.g. FOR EDITS/2026-12-02/SAINT LOUIS COLLEGE/COLLEGE/BSCS/4A/00018_CANDO_MANUEL_M/
//   (walk-ins: <date>/WALK-IN/<SESSION>/…)
// with EDITOR_NOTES.txt (the client's notes per photo), moved too.
// - The date is the Manila day of the send. Both folders are under the photo root (one drive), so each
//   photo is renamed whole, never half-copied, and never deleted. The folder is saved on the order
//   (for_edits, { pending: true }) BEFORE anything moves: an interrupted send is finished by sending
//   again, into the same folder (photos already there count as moved).
// - Once sent, the client can still choose again (they may be shot more): the Chooser shows the photos
//   already in FOR EDITS as picked (`sentPhotos`, path "sent/<name>" in photo_selection). New picks are
//   sent into the SAME folder by the next send; a sent photo the client un-picks is moved back from
//   FOR EDITS into the client's unselected folder when the selection is saved (studio_photo_selection.js
//   `returns`). A paid retake (studio_shoot_review.js) clears for_edits, so the new picks go to a new
//   dated folder.
// - Clients sent before photos were cut (copied, FOR EDITS/<client>/) keep their folder: sending them
//   again moves their chosen photos there; a copy the editor may have worked on is never replaced (the
//   client's file goes to _ORIGINALS/), and photos no longer chosen move to _NO_LONGER_SELECTED/.
// - registrations.for_edits (server-owned): { at, by, by_name, count, key, folder, moved, pending? };
//   `key` is the selection that was sent.
const workflow = require(__hooks + "/studio_workflow.js");
const storage = require(__hooks + "/studio_photo_storage.js");

const editsFolder = "FOR EDITS";
const noLongerSelected = "_NO_LONGER_SELECTED";
const originals = "_ORIGINALS";
const notesFile = "EDITOR_NOTES.txt";

function exists(root, rel) {
  return !!storage.statEntry(root, rel);
}

function isFile(path) {
  try { return $os.stat(path).mode().isRegular(); } catch (_) { return false; }
}

/** A free name in `dir` (absolute) for `name`: name, then stem_2.ext, stem_3.ext… */
function freeName(dir, name) {
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  const taken = (path) => { try { $os.stat(path); return true; } catch (_) { return false; } };
  let target = $filepath.join(dir, name);
  for (let n = 2; taken(target); n++) target = $filepath.join(dir, stem + "_" + n + ext);
  return target;
}

function moveAside(root, from, dir, name) {
  root.mkdirAll(dir, 0o750);
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  let target = dir + "/" + name;
  for (let n = 2; exists(root, target); n++) target = dir + "/" + stem + "_" + n + ext;
  root.rename(from, target);
}

function selectionOf(record) {
  const selection = workflow.json(record, "photo_selection");
  return Array.isArray(selection) ? selection.filter((entry) => Array.isArray(entry) && entry[0]) : [];
}

// What was sent: the photos' names (a photo keeps its name from the client's folder to FOR EDITS).
// `legacyKeyOf`: keys saved before (full paths), still recognised.
const nameOf = (path) => String(path).split("/").pop().toLowerCase();
const keyOf = (selection) => $security.sha256(JSON.stringify(selection.map(([path]) => nameOf(path)).sort()));
const legacyKeyOf = (selection) => $security.sha256(JSON.stringify(selection.map(([path]) => String(path))));
const sameKey = (sent, selection) => !!sent?.key && (sent.key === keyOf(selection) || sent.key === legacyKeyOf(selection));

/** The order's chosen photos were cut to FOR EDITS (at least once). */
function sentAway(record) {
  const sent = workflow.json(record, "for_edits");
  return !!(sent && (sent.moved || sent.pending));
}

/** A send to edits is under way (or was interrupted): the selection waits until it is finished. */
function sending(record) {
  return !!workflow.json(record, "for_edits")?.pending;
}

/**
 * The photos already in the client's FOR EDITS folder, as the Chooser lists them: picked, group
 * "sent", path "sent/<name>" (ids never clash with the client folder's). Only for clients whose photos
 * were cut there (older copied folders keep the client's own selection).
 */
function sentPhotos(record) {
  const sent = workflow.json(record, "for_edits");
  if (!sent?.folder || !sent.moved) return [];
  let base;
  try { base = $os.openRoot(displayFolder(sent.folder)); } catch (_) { return []; }
  try {
    const listing = base.open(".");
    let entries;
    try { entries = listing.readDir(-1); } finally { listing.close(); }
    const list = [];
    for (const entry of entries) {
      const name = entry.name();
      if (!entry.type().isRegular() || !storage.usableName(name)) continue;
      const info = entry.info();
      const mime = storage.photoMime(base, name, info);
      if (!mime) continue;
      const path = "sent/" + name;
      list.push({ id: $security.sha256(path), path, name, mime, group: "sent", fingerprint: [info.size(), info.modTime().unixNano().toString()] });
    }
    return list.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  } finally { base.close(); }
}

/** The client's FOR EDITS folder on disk ("" when none). */
function sentFolder(record) {
  const sent = workflow.json(record, "for_edits");
  return sent?.folder && sent.moved ? displayFolder(sent.folder) : "";
}

/** Why this client's photos can't be sent now ("" = they can). */
function sendBlock(record) {
  if (record.getString("status") === "cancelled") return "This job order is cancelled.";
  if (!record.getString("photo_folder")) return "This client has no photo folder yet.";
  if (workflow.json(record, "photo_pending")) return "The client's photos are being saved. Try again in a moment.";
  if (record.getFloat("photo_edit_until") > Date.now()) return "The client is still choosing. Send to edits once the selection is confirmed.";
  const selection = selectionOf(record);
  if (!selection.length) return "The client hasn't chosen any photos yet.";
  const sent = workflow.json(record, "for_edits");
  // After a retake the selection is sent again, to a new dated folder, even when it did not change.
  if (sent?.retake) return "";
  if (sent?.moved && !sent.pending && sameKey(sent, selection)) return "These photos were already sent to edits.";
  if (!selection.some(([path]) => !String(path).startsWith("sent/")) && sent?.moved && !sent.pending) {
    return "Every chosen photo is already in FOR EDITS.";
  }
  return "";
}

function displayFolder(relative) {
  return $filepath.join(storage.basePath(), editsFolder, ...String(relative).split("/"));
}

/** Where a client's send goes, under FOR EDITS: date / school / level / course / section / client. */
function folderFor(app, record, leaf) {
  const day = require(__hooks + "/studio_numbering.js").manilaDay();
  const name = (collection, id, field) => {
    if (!id) return "";
    try { return app.findRecordById(collection, id).getString(field); } catch (_) { return ""; }
  };
  const part = (value, fallback) => storage.segment(String(value || "").replace(/\s+/g, " ").trim().toUpperCase() || fallback);
  if (record.getString("client_kind") === "walkin") {
    return [day, "WALK-IN", part(name("session_types", record.getString("session_type"), "name"), "NO SESSION"), leaf].join("/");
  }
  const course = record.getString("course");
  const school = record.getString("organization");
  return [
    day,
    part(name("organizations", school, "name") || name("organizations", school, "code"), "NO SCHOOL"),
    part(name("levels", record.getString("level"), "name"), "NO LEVEL"),
    // No course folder for a level that has none: the level is followed by the section.
    ...(!course && require(__hooks + "/studio_sections.js").courseFree(app, record.getString("level"))
      ? [] : [part(name("courses", course, "code") || name("courses", course, "name"), "NO COURSE")]),
    part(record.getString("section"), "NO SECTION"),
    leaf,
  ].join("/");
}

/** Cuts the client's chosen photos (and notes) to FOR EDITS. Admin or chooser. */
function send(app, id, auth) {
  const account = workflow.staff(app, auth, ["admin", "chooser"]);
  // Saved first, so an interrupted send is finished into the same folder.
  const plan = workflow.withRegistration(app, id, (tx, record) => {
    const block = sendBlock(record);
    if (block) throw new ApiError(409, block);
    const selection = selectionOf(record);
    const folder = record.getString("photo_folder");
    const before = workflow.json(record, "for_edits");
    const fresh = () => folderFor(tx, record, folder.split("/").pop().toUpperCase());
    let target;
    let previous = "";
    if (before?.pending) {
      // An interrupted send: finished into the same folder (from the same earlier folder).
      target = String(before.folder);
      previous = String(before.previous || "");
    } else if (before?.retake && before.moved && before.folder) {
      // The first send after a retake: a new dated folder, the picks kept from before moved into it.
      target = fresh();
      if (target !== String(before.folder)) previous = String(before.folder);
    } else {
      target = before?.folder ? String(before.folder) : fresh();
    }
    record.set("for_edits", { ...(before || {}), folder: target, pending: true, ...(previous ? { previous } : {}) });
    tx.save(record);
    return { selection, folder, target, before, previous };
  });
  const { selection, folder, target, before, previous } = plan;
  const client = storage.openStudent(folder);
  if (!client) throw new ApiError(503, "The client's photo folder is not available.");
  let base = null;
  let moved = 0;
  let already = 0;
  try {
    const clientPath = storage.displayPath(folder);
    const full = displayFolder(target);
    $os.mkdirAll(full, 0o750);
    base = $os.openRoot(full);
    const chosen = new Set();
    for (const [path] of selection) {
      const name = String(path).split("/").pop();
      chosen.add(name.toLowerCase());
      // Already in FOR EDITS from an earlier send (the client chose again and kept it). After a retake
      // it moves from the earlier dated folder into the new one, so the editor finds the whole set.
      if (String(path).startsWith("sent/")) {
        if (previous) {
          const to = $filepath.join(full, name);
          const from = $filepath.join(displayFolder(previous), name);
          if (!isFile(to)) {
            if (!isFile(from)) throw new ApiError(409, "A chosen photo is missing from FOR EDITS (" + name + "). Open the client in the Chooser and check the selection.");
            $os.rename(from, to);
            moved++;
            continue;
          }
        }
        already++;
        continue;
      }
      const from = $filepath.join(clientPath, ...String(path).split("/"));
      const to = $filepath.join(full, name);
      const there = isFile(to);
      if (!isFile(from)) {
        // Moved by an earlier (interrupted) send, or set aside earlier and picked again.
        if (there) { already++; continue; }
        if (storage.statEntry(base, noLongerSelected + "/" + name)?.mode().isRegular()) {
          base.rename(noLongerSelected + "/" + name, name);
          already++;
          continue;
        }
        throw new ApiError(409, "A chosen photo is missing from the client's folder (" + name + "). Open the client in the Chooser and check the selection.");
      }
      if (there) {
        // A copy from before photos were cut (the editor may have worked on it): keep it; the
        // client's file goes beside it, never replacing it.
        $os.mkdirAll($filepath.join(full, originals), 0o750);
        $os.rename(from, freeName($filepath.join(full, originals), name));
        already++;
        continue;
      }
      $os.rename(from, to);
      moved++;
    }
    // No longer picked (clients sent before photos were cut, whose FOR EDITS holds copies): set aside,
    // never deleted. Folders the photos were cut into give un-picked photos back when the selection is
    // saved instead (studio_photo_selection.js), so they are left alone here.
    if (before && !before.moved) {
      const listing = base.open(".");
      let entries;
      try { entries = listing.readDir(-1); } finally { listing.close(); }
      for (const entry of entries) {
        const name = entry.name();
        if (!entry.type().isRegular() || !storage.formats[$filepath.ext(name).toLowerCase()] || chosen.has(name.toLowerCase())) continue;
        moveAside(base, name, noLongerSelected, name);
      }
    }
    // The client's notes for the editor, always the latest; cut too.
    const notes = $filepath.join(clientPath, ...(storage.photoDirectories(client, folder).selected + "/" + notesFile).split("/"));
    if (isFile(notes)) {
      if (exists(base, notesFile)) base.remove(notesFile);
      $os.rename(notes, $filepath.join(full, notesFile));
    }
    if (previous) {
      // The earlier folder's notes come along when the client's folder had none, and the earlier
      // folder is removed once empty (a photo the editor left there keeps it).
      const oldNotes = $filepath.join(displayFolder(previous), notesFile);
      if (isFile(oldNotes) && !exists(base, notesFile)) $os.rename(oldNotes, $filepath.join(full, notesFile));
      try { $os.remove(displayFolder(previous)); } catch (_) { /* not empty: left as it is */ }
    }
  } catch (error) {
    if (error?.status) throw error;
    app.logger().warn("Send to edits failed", "registration", id, "error", String(error));
    throw new ApiError(503, "The photos could not all be moved to FOR EDITS (" + String(error?.message || error).slice(0, 200) + "). Send again to finish: nothing is lost.");
  } finally {
    client.close();
    if (base) base.close();
  }
  const sent = {
    at: new Date().toISOString(), by: account.id, by_name: account.getString("name") || account.getString("username"),
    count: selection.length, key: keyOf(selection), folder: target, moved: true,
  };
  workflow.withRegistration(app, id, (tx, current) => {
    current.set("for_edits", sent);
    tx.save(current);
  });
  require(__hooks + "/studio_station_events.js").notify(app);
  return { ...sent, copied: moved, moved, kept: already, path: displayFolder(target) };
}

/** Clients with chosen photos, for the For Edits screen (admin, chooser). */
function list(app, auth) {
  workflow.staff(app, auth, ["admin", "chooser"]);
  const rows = arrayOf(new DynamicModel({ id: "" }));
  app.db().newQuery(`SELECT id FROM registrations
    WHERE status != 'cancelled' AND photo_selection IS NOT NULL AND photo_selection NOT IN ('', 'null', '[]')`).all(rows);
  const ids = rows.map((row) => row.id);
  const items = [];
  for (let i = 0; i < ids.length; i += 500) {
    for (const record of app.findRecordsByIds("registrations", ids.slice(i, i + 500))) {
      const selection = selectionOf(record);
      if (!selection.length) continue;
      const sent = workflow.json(record, "for_edits");
      const done = sent && !sent.pending && sent.at;
      const state = !done ? "ready" : sent.retake ? "changed" : sameKey(sent, selection) || !selection.some(([path]) => !String(path).startsWith("sent/")) ? "sent" : "changed";
      const summary = workflow.summary(app, record);
      items.push({
        id: record.id, name: [record.getString("family_name"), [record.getString("given_name"), record.getString("middle_name")].filter(Boolean).join(" ")].filter(Boolean).join(", "),
        jobOrderNo: record.getString("job_order_no"), queueNumber: summary.queueNumber, queueDay: summary.queueDay,
        school: summary.school || "", course: summary.course || "", packageName: summary.packageName || "",
        selectedCount: selection.length, state, block: sendBlock(record),
        // Still on the Photo Floor: after a send the Chooser asks whether the client is done.
        onFloor: require(__hooks + "/studio_photo_selection.js").onFloor(record),
        sent: done ? { at: sent.at, byName: sent.by_name || "", count: sent.count || 0, path: displayFolder(sent.folder || ""), moved: !!sent.moved } : null,
        chosenAt: record.getString("updated"),
        // The studio day (Manila) the job order was made: the Chooser's day filter and Send all use it.
        day: new Date(Date.parse(record.getString("created").replace(" ", "T")) + 8 * 3600000).toISOString().slice(0, 10),
      });
    }
  }
  return {
    items: items.sort((a, b) => (a.state === b.state ? (a.chosenAt < b.chosenAt ? 1 : -1) : ["ready", "changed", "sent"].indexOf(a.state) - ["ready", "changed", "sent"].indexOf(b.state))),
    root: $filepath.join(storage.basePath(), editsFolder),
  };
}

/** The photos in a client's FOR EDITS folder (View photos once they were cut there). */
function photos(app, id, auth) {
  workflow.staff(app, auth, ["admin", "chooser"]);
  let record;
  try { record = app.findRecordById("registrations", id); } catch (_) { throw new NotFoundError("Registration not found."); }
  const sent = workflow.json(record, "for_edits");
  if (!sent?.folder) throw new NotFoundError("This client's photos were not sent to edits.");
  const saved = workflow.json(record, "photo_notes");
  const notes = new Map((Array.isArray(saved) ? saved : []).map((item) => [String(item.name || "").toLowerCase(), item.note]));
  let base;
  try { base = $os.openRoot(displayFolder(sent.folder)); } catch (_) { return { photos: [], path: displayFolder(sent.folder) }; }
  try {
    const listing = base.open(".");
    let entries;
    try { entries = listing.readDir(-1); } finally { listing.close(); }
    const list = [];
    for (const entry of entries) {
      const name = entry.name();
      if (!entry.type().isRegular() || !storage.usableName(name) || !storage.photoMime(base, name, entry.info())) continue;
      list.push({ id: $security.sha256(name), name, group: "edits", selected: true, note: notes.get(name.toLowerCase()) || "" });
    }
    return { photos: list.sort((a, b) => a.name.localeCompare(b.name)), path: displayFolder(sent.folder) };
  } finally { base.close(); }
}

/** One photo from a client's FOR EDITS folder, for streaming: { root, name, mime } (close root). */
function openPhoto(app, id, auth, photo, name) {
  workflow.staff(app, auth, ["admin", "chooser"]);
  let record;
  try { record = app.findRecordById("registrations", id); } catch (_) { throw new NotFoundError("Registration not found."); }
  const sent = workflow.json(record, "for_edits");
  if (!sent?.folder || !storage.usableName(name) || $security.sha256(name) !== photo) throw new NotFoundError("Photo not found.");
  let base;
  try { base = $os.openRoot(displayFolder(sent.folder)); } catch (_) { throw new NotFoundError("Photo not found."); }
  const mime = storage.photoMime(base, name, storage.statEntry(base, name));
  if (!mime) { base.close(); throw new NotFoundError("Photo not found."); }
  return { root: base, name, mime };
}

module.exports = { displayFolder, editsFolder, keyOf, list, openPhoto, photos, send, sendBlock, sending, sentAway, sentFolder, sentPhotos };
