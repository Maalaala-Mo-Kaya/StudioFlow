const workflow = require(__hooks + "/studio_workflow.js");
const storage = require(__hooks + "/studio_photo_storage.js");

// The Chooser opens a client once photographed, and also while they are still on the Photo Floor:
// the client sees their photos as they are taken (photography is closed by the Chooser later,
// studio_photography_done.js).
function onFloor(record) {
  return !workflow.photographyComplete(record) && ["paid", "shooting"].includes(record.getString("status"))
    && workflow.paymentEligible(record);
}

function canChoose(record) {
  return workflow.photographyComplete(record) || onFloor(record);
}

function gallery(app, record, callback) {
  if (!canChoose(record)) {
    throw new ApiError(409, "This client has no photos to choose from yet.");
  }
  let root;
  let folder;
  try {
    folder = storage.photoFolder(app, record);
    root = storage.openStudent(folder);
  } catch (error) {
    if (error.status === 409) throw error;
    throw new ApiError(503, "Photo storage is temporarily unavailable.");
  }
  if (!root) throw new NotFoundError("The photo folder is not available yet.");
  try { return callback(root, folder); } finally { root.close(); }
}

function readInventory(root, folder, verified) {
  try { return storage.inventory(root, folder, verified); } catch (_) {
    throw new ApiError(503, "The photo folder could not be read. Try again after storage is available.");
  }
}

/** The client's photos and the ones already sent to edits (group "sent", picked). */
function allPhotos(app, record, root, folder) {
  // Known photos are not opened again (storage.verifiedOpen): the Chooser lists a client every few seconds.
  const verified = storage.verifiedOpen(app, record.id);
  const photos = readInventory(root, folder, verified);
  storage.verifiedKeep(app, verified);
  return [...photos, ...require(__hooks + "/studio_edits.js").sentPhotos(record)];
}

// The same selection after a send to edits: the photos keep their names and sizes, not their paths.
const selectionKey = (list) => JSON.stringify(list
  .map(([path, fingerprint]) => [String(path).split("/").pop().toLowerCase(), Array.isArray(fingerprint) ? fingerprint[0] : null]).sort());
const byPath = ([a], [b]) => a < b ? -1 : Number(a > b);

// Sent photos the client un-picked come back from FOR EDITS into their unselected folder (never
// deleted, never over another file). One already back is skipped, so an interrupted save resumes.
function returnSent(root, folder, record, returns) {
  const from = require(__hooks + "/studio_edits.js").sentFolder(record);
  if (!from || !returns.length) return;
  const dir = storage.photoDirectories(root, folder).unselected;
  root.mkdirAll(dir, 0o750);
  const clientPath = storage.displayPath(folder);
  for (const item of returns) {
    const name = String(item?.name || "");
    if (!storage.usableName(name)) continue;
    const source = $filepath.join(from, name);
    let info;
    try { info = $os.stat(source); } catch (_) { continue; }
    if (!info.mode().isRegular()) continue;
    const ext = $filepath.ext(name);
    const stem = name.slice(0, name.length - ext.length);
    let target = name;
    for (let n = 2; storage.statEntry(root, dir + "/" + target); n++) target = stem + "_" + n + ext;
    $os.rename(source, $filepath.join(clientPath, ...(dir + "/" + target).split("/")));
  }
}

function version(record, photos) {
  return $security.sha256(JSON.stringify([
    record.getInt("photo_revision"),
    photos.map(({ path, fingerprint }) => [path, fingerprint]),
  ]));
}

// The limit the client bought (saved on the job order); older orders fall back to the package.
function packageLimit(app, record) {
  const sold = workflow.json(record, "package_snapshot")?.photo_selection_limit;
  if (Number.isInteger(sold) && sold >= 0) return sold;
  return workflow.catalogItem(app, "packages", record.getString("package"))?.getInt("photo_selection_limit") || 0;
}

// Admin → DEV CON override: the chooser may select any number of photos.
function limitOverridden(app) {
  return !!app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0]?.getBool("chooser_unlimited");
}

// 0 = no limit.
function selectionLimit(app, record) {
  return limitOverridden(app) ? 0 : packageLimit(app, record);
}

// Shot types (studio_shot_types.js): when the photos carry a type, the client picks by type.
// - With a photo limit, at most one photo of each type (the limit counts the rest).
// - Every type the package includes that has photos needs its pick, until the limit is used up.
// Photos without a type (older shoots) follow the limit only.
function checkTypes(app, record, photos, chosen, limit) {
  const types = require(__hooks + "/studio_shot_types.js");
  const typeOf = new Map(photos.map((photo) => [photo.id, types.tagOf(photo.name)]));
  if (![...typeOf.values()].some(Boolean)) return;
  const { types: list, packageTypes } = types.forClient(app, record);
  const label = (code) => list.find((type) => type.code === code)?.name || code;
  const counts = new Map();
  for (const id of chosen) {
    const code = typeOf.get(id);
    if (code) counts.set(code, (counts.get(code) || 0) + 1);
  }
  if (limit) {
    const doubled = [...counts].filter(([, count]) => count > 1).map(([code]) => label(code));
    if (doubled.length) throw new BadRequestError("Choose only one photo of each type: " + doubled.join(", ") + ".");
  }
  if (limit && chosen.size >= limit) return;
  const shot = new Set(typeOf.values());
  const missing = packageTypes.filter((code) => shot.has(code) && !counts.get(code)).map(label);
  if (missing.length) throw new BadRequestError("Choose one photo for each type in the package. Still to choose: " + missing.join(", ") + ".");
}

const noteMax = 500;
const notesFile = "EDITOR_NOTES.txt";

// The chooser's notes ({ photo id: text }) for the chosen photos only, trimmed, blanks dropped.
function cleanNotes(raw, chosen) {
  const notes = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return notes;
  for (const id of chosen) {
    const value = raw[id];
    if (typeof value !== "string") continue;
    const text = value.replace(/\r\n?/g, "\n").replace(/[\x00-\x09\x0B-\x1F\x7F]/g, " ").trim();
    if (text.length > noteMax) throw new BadRequestError("A photo note can be up to " + noteMax + " characters.");
    if (text) notes[id] = text;
  }
  return notes;
}

// <selected folder>/EDITOR_NOTES.txt: what the client asked for, per photo, for the editor.
// Removed when the selection has no notes. Best effort: the selection is saved either way.
function writeNotesFile(app, root, folder, record, notes) {
  try {
    putNotes(root, storage.photoDirectories(root, folder).selected + "/" + notesFile, record, notes);
    // Photos already in FOR EDITS: the editor sees the latest notes there at once.
    const sentDir = require(__hooks + "/studio_edits.js").sentFolder(record);
    if (sentDir) {
      $os.mkdirAll(sentDir, 0o750);
      const base = $os.openRoot(sentDir);
      try { putNotes(base, notesFile, record, notes); } finally { base.close(); }
    }
  } catch (error) {
    app.logger().warn("Editor notes file could not be written", "registration", record.id, "error", String(error));
  }
}

function putNotes(root, target, record, notes) {
  if (!notes.length) {
    if (storage.statEntry(root, target)) root.remove(target);
    return;
  }
  const name = ["given_name", "middle_name", "family_name"].map((field) => record.getString(field)).filter(Boolean).join(" ");
  const lines = [
    "EDITOR NOTES - Job Order " + (record.getString("job_order_no") || "-") + " - " + name,
    "Saved " + new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ") + " (Manila time)",
    "",
  ];
  for (const item of notes) {
    lines.push(item.name);
    for (const line of item.note.split("\n")) lines.push("    " + line);
    lines.push("");
  }
  const partial = target + ".studioflow-partial";
  root.writeFile(partial, lines.join("\r\n"), 0o640);
  if (storage.statEntry(root, target)) root.remove(target);
  root.rename(partial, target);
}

// The chosen photos reach the editor through SEND TO EDITS (studio_edits.js: one central FOR EDITS
// folder), no longer through an automatic copy inside each client folder. EDITING_* folders made
// before stay where they are (inventory and photoDirectories still skip them).

function describe(record, photos) {
  const selected = photos?.filter((photo) => photo.group === "selected" || photo.group === "sent");
  const saved = workflow.json(record, "photo_selection");
  let selectionState = "awaiting";
  if (workflow.json(record, "photo_pending")) selectionState = "recovering";
  else if (record.getFloat("photo_edit_until") > Date.now()) selectionState = "in_progress";
  else if (workflow.json(record, "photography")?.selectionReview
    || (saved && selected && selectionKey(saved) !== selectionKey(selected.map(({ path, fingerprint }) => [path, fingerprint])))) {
    selectionState = "needs_review";
  } else if (saved) selectionState = "completed";
  // Done with photos while the folder held none: the client chose by hand (copied from the folder), so
  // they count as already picked (set in studio_photography_done.js, cleared by a re-shoot).
  else if (workflow.json(record, "photography")?.closed?.noPhotos) selectionState = "done_no_photos";
  const hand = workflow.json(record, "photography")?.closed;
  const handPick = selectionState === "done_no_photos" && hand
    ? { reason: hand.reason || "", byName: hand.picked_by_name || hand.by_name || "", at: hand.noPhotosAt || hand.at || "" } : undefined;
  return { ...(handPick ? { handPick } : {}), selectionState, selectedCount: selected?.length ?? saved?.length ?? 0, unselectedCount: selected ? photos.length - selected.length : 0 };
}

function planMoves(root, folder, photos, chosen) {
  const directories = storage.photoDirectories(root, folder);
  for (const directory of Object.values(directories)) root.mkdirAll(directory, 0o750);
  const destinations = new Set();
  const moves = [];
  for (const photo of photos) {
    const group = chosen.has(photo.id) ? "selected" : "unselected";
    if (photo.group === group) continue;
    const extension = $filepath.ext(photo.name);
    const stem = photo.name.slice(0, -extension.length);
    let path = directories[group] + "/" + photo.name;
    for (let suffix = 2; destinations.has(path.toLowerCase()) || storage.statEntry(root, path); suffix++) {
      path = directories[group] + "/" + stem + "_" + suffix + extension;
    }
    destinations.add(path.toLowerCase());
    moves.push({ from: photo.path, to: path, fingerprint: photo.fingerprint });
  }
  return moves;
}

function sameBytes(root, from, to) {
  const first = root.open(from);
  try {
    const second = root.open(to);
    try {
      const size = first.stat().size();
      if (size !== second.stat().size()) return false;
      const left = new Uint8Array(64 * 1024);
      const right = new Uint8Array(left.length);
      for (let offset = 0; offset < size; offset += left.length) {
        const length = Math.min(left.length, size - offset);
        first.readAt(left.subarray(0, length), offset);
        second.readAt(right.subarray(0, length), offset);
        for (let i = 0; i < length; i++) {
          if (left[i] !== right[i]) return false;
        }
      }
      return true;
    } finally { second.close(); }
  } finally { first.close(); }
}

function matches(info, fingerprint) {
  return info?.mode().isRegular() && info.size() === fingerprint[0]
    && info.modTime().unixNano().toString() === fingerprint[1];
}

function applyMove(root, move) {
  const from = storage.statEntry(root, move.from);
  const to = storage.statEntry(root, move.to);
  if (from && !matches(from, move.fingerprint)) throw new Error("A source photo changed.");
  if (to && (!matches(to, move.fingerprint) || (from && !sameBytes(root, move.from, move.to)))) {
    throw new Error("The destination is occupied by a different file.");
  }
  if (!from) {
    if (!to) throw new Error("A photo is missing from both locations.");
    return;
  }
  // An exclusive same-volume link cannot replace an existing photograph. The
  // durable journal makes a crash between linking and removing recoverable.
  if (!to) root.link(move.from, move.to);
  root.remove(move.from);
}

function recover(app, id) {
  const record = app.findRecordById("registrations", id);
  if (!workflow.json(record, "photo_pending")) return;
  workflow.withRegistration(app, id, (tx, current) => {
    const pending = workflow.json(current, "photo_pending");
    if (!pending) return;
    // Use the already-bound directory so an administrative status change cannot strand the journal.
    let root;
    try {
      const folder = current.getString("photo_folder");
      root = storage.openStudent(folder);
      if (!root) throw new Error("The student folder is unavailable.");
      for (const group of Object.values(storage.photoDirectories(root, folder))) {
        if (!storage.statEntry(root, group)?.isDir()) throw new Error("A photo selection folder is missing or invalid.");
      }
      for (const move of pending.moves) applyMove(root, move);
      returnSent(root, folder, current, Array.isArray(pending.returns) ? pending.returns : []);
      if (pending.request) {
        // The picks already in FOR EDITS stay picked (they are not in the client's folder).
        const sentKept = (pending.selected || []).filter(([path]) => String(path).startsWith("sent/"));
        const selected = [...storage.inventory(root, folder).filter((item) => item.group === "selected")
          .map(({ path, fingerprint }) => [path, fingerprint]), ...sentKept].sort(byPath);
        if (JSON.stringify(selected) !== JSON.stringify(pending.selected)) {
          throw new Error("The selected folder changed during the transfer.");
        }
        current.set("photo_selection", selected);
        // When the client picked, and who saved it: the Chooser's day record counts picks by this time
        // (older selections have none: they count under All days, or by the day they were sent to edits).
        const plan = workflow.json(current, "photography") || { sources: {}, tasks: [] };
        if (plan.selectionReview && plan.selectionReview === pending.selectionReview) delete plan.selectionReview;
        let by = "";
        try { by = tx.findRecordById("users", pending.request.actor).getString("name"); } catch (_) { /* account gone */ }
        plan.chosen = { at: new Date().toISOString(), by: pending.request.actor, by_name: by };
        current.set("photography", plan);
        const notes = (Array.isArray(pending.notes) ? pending.notes : [])
          .filter((item) => selected.some(([path]) => path === item.path));
        current.set("photo_notes", notes);
        writeNotesFile(app, root, folder, current, notes);
        current.set("photo_last_request", pending.request);
        current.set("photo_revision", current.getInt("photo_revision") + 1);
        current.set("photo_edit_until", 0);
        if (current.getString("photo_status") !== "ready_to_print") current.set("photo_status", "client_selected");
      }
      current.set("photo_pending", null);
      tx.save(current);
    } catch (error) {
      app.logger().warn("Photo selection recovery failed", "registration", id, "error", String(error));
      throw new ApiError(503, "Photo transfer paused. Restore access to the original files and reopen the gallery to resume.");
    } finally { if (root) root.close(); }
  });
}

function queueMoves(app, id, auth, input) {
  recover(app, id);
  workflow.withRegistration(app, id, (tx, record) => {
    const account = workflow.staff(tx, auth, ["admin", "chooser"]);
    if (workflow.json(record, "photo_pending")) throw new ApiError(409, "Another photo transfer is running. Reopen this gallery to retry.");
    // Photos already sent to edits stay picked and can be un-picked (they come back); a send under
    // way is finished first.
    if (require(__hooks + "/studio_edits.js").sending(record)) {
      throw new ApiError(409, "This client's photos are being sent to edits. Try again in a moment.");
    }
    let request = null;
    const notes = input ? cleanNotes(input.notes, input.selected) : {};
    if (input) {
      const signature = $security.sha256(JSON.stringify([input.version, [...input.selected].sort(),
        Object.keys(notes).sort().map((id) => [id, notes[id]])]));
      request = { id: input.requestId, actor: account.id, signature };
      const previous = workflow.json(record, "photo_last_request");
      if (previous?.id === input.requestId && previous.actor === account.id) {
        if (previous.signature === signature) return;
        throw new ApiError(409, "This request ID was already used for a different selection.");
      }
    }
    gallery(tx, record, (root, folder) => {
      const photos = allPhotos(tx, record, root, folder);
      if (!photos.length) throw new NotFoundError("No supported photographs are available yet.");
      const chosen = input ? new Set(input.selected) : new Set(photos.filter((photo) => photo.group === "selected").map((photo) => photo.id));
      // The photos the client's gallery showed (`seen`): new shots that arrived since (still being
      // shot) don't make the confirm fail, and stay where they are.
      const seen = input && Array.isArray(input.seen) && input.seen.length ? new Set(input.seen.map(String)) : null;
      if (input) {
        if (version(record, photos) !== input.version
          && !(seen && photos.every((photo) => seen.has(photo.id) || photo.group === ""))) {
          throw new ApiError(409, "The photographs or selection changed. Reload the gallery before confirming again.");
        }
        if (!chosen.size || photos.filter((photo) => chosen.has(photo.id)).length !== chosen.size) {
          throw new BadRequestError("Select one or more photographs from this gallery.");
        }
        const limit = selectionLimit(tx, record);
        if (limit && chosen.size > limit) throw new BadRequestError("This package allows up to " + limit + " selected photographs.");
        checkTypes(tx, record, photos, chosen, limit);
      }
      // Photos in the client's folder only (sent ones come back through `returns`). While the client
      // is still on the Photo Floor, shots not picked stay at the top of the folder, where the
      // photographer's gallery shows them; once photography is done everything is sorted as before.
      const floor = onFloor(record);
      const movable = photos.filter((photo) => photo.group !== "sent" && (!seen || seen.has(photo.id))
        && !(floor && photo.group === "" && !chosen.has(photo.id)));
      const returns = input ? photos.filter((photo) => photo.group === "sent" && !chosen.has(photo.id)).map(({ name }) => ({ name })) : [];
      let moves;
      try { moves = planMoves(root, folder, movable, chosen); } catch (_) {
        throw new ApiError(503, "The photo folders are not writable. Check storage access and retry.");
      }
      storage.setFolder(record, folder);
      if (input || moves.length || returns.length) {
        const destinations = new Map(moves.map(({ from, to }) => [from, to]));
        const selected = photos.filter((photo) => chosen.has(photo.id))
          .map(({ path, fingerprint }) => [destinations.get(path) ?? path, fingerprint])
          .sort(([a], [b]) => a < b ? -1 : Number(a > b));
        const selectionReview = workflow.json(record, "photography")?.selectionReview;
        // Notes follow the photo to its path after the move.
        const noted = input ? photos.filter((photo) => notes[photo.id]).map((photo) => {
          const path = destinations.get(photo.path) ?? photo.path;
          return { path, name: path.split("/").pop(), note: notes[photo.id] };
        }) : undefined;
        record.set("photo_pending", { moves, returns, selected, request, selectionReview, ...(noted ? { notes: noted } : {}) });
      }
      if (!input) {
        record.set("photo_edit_until", Date.now() + 15 * 60 * 1000);
      }
      tx.save(record);
    });
  });
  recover(app, id);
}

// A name free in the job folder and both selection folders, so a retyped shot never meets another file.
function freeName(root, folder, name) {
  const groups = ["", ...Object.values(storage.photoDirectories(root, folder))];
  const ext = $filepath.ext(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 10000; n++) {
    const candidate = n === 1 ? name : stem + "_" + n + ext;
    if (groups.every((group) => !storage.statEntry(root, group ? group + "/" + candidate : candidate))) return candidate;
  }
  throw new Error("No free file name for " + name);
}

/**
 * The Chooser overrides the shot type of one or several photos at once ("" removes the type): each is
 * renamed in place (RAW twins keep their names, the type is not part of the shot key). Allowed on any
 * photo still in the client's folders, picked or not; a picked photo keeps its pick and its note (the
 * saved selection follows the new name). Photos already sent to edits are not touched.
 */
function retag(app, id, auth, ids, rawCode) {
  const types = require(__hooks + "/studio_shot_types.js");
  const code = types.checkCode(app, rawCode);
  if (!Array.isArray(ids) || !ids.length || ids.length > 300) throw new BadRequestError("Choose between 1 and 300 photographs.");
  recover(app, id);
  workflow.withRegistration(app, id, (tx, record) => {
    workflow.staff(tx, auth, ["admin", "chooser"]);
    if (workflow.json(record, "photo_pending")) throw new ApiError(409, "Another photo transfer is running. Reopen this gallery to retry.");
    if (require(__hooks + "/studio_edits.js").sending(record)) {
      throw new ApiError(409, "This client's photos are being sent to edits. Try again in a moment.");
    }
    gallery(tx, record, (root, folder) => {
      const wanted = new Set(ids.map(String));
      const chosen = allPhotos(tx, record, root, folder).filter((photo) => wanted.has(photo.id));
      if (chosen.length !== wanted.size) throw new ApiError(409, "The photographs changed. Reload the gallery and try again.");
      if (chosen.some((photo) => photo.group === "sent")) {
        throw new ApiError(409, "Photos already sent to edits can't be retyped here.");
      }
      const renames = new Map();
      try {
        for (const photo of chosen) {
          if (types.tagOf(photo.name) === code) continue;
          const dir = photo.path.slice(0, photo.path.length - photo.name.length);
          const name = freeName(root, folder, types.tagged(photo.name, code));
          try {
            root.link(photo.path, dir + name);
            root.remove(photo.path);
          } catch (error) {
            tx.logger().warn("Chooser shot type change failed", "registration", record.id, "error", String(error));
            throw new ApiError(503, "The shot type could not be changed. Try again.");
          }
          renames.set(photo.path, dir + name);
          require(__hooks + "/studio_shot_files.js").renamed(tx, record.id, photo.name, name);
        }
      } finally {
        // What was renamed stays renamed even if a later photo failed: the saved pick and note follow.
        if (renames.size) {
          const picks = workflow.json(record, "photo_selection");
          if (Array.isArray(picks)) record.set("photo_selection", picks.map((pick) => renames.has(pick[0]) ? [renames.get(pick[0]), ...pick.slice(1)] : pick));
          const notes = workflow.json(record, "photo_notes");
          if (Array.isArray(notes)) {
            record.set("photo_notes", notes.map((item) => renames.has(item.path)
              ? { ...item, path: renames.get(item.path), name: renames.get(item.path).split("/").pop() } : item));
          }
          tx.save(record);
        }
      }
    });
  });
  require(__hooks + "/studio_station_events.js").notifyCamera(app);
  return details(app, id);
}

function listItem(app, record) {
  const info = workflow.summary(app, record);
  if (workflow.json(record, "photo_pending")) return { ...info, availability: "recovering", ...describe(record) };
  // onFloor: still being shot (new photos keep arriving; the Chooser marks them done).
  const floor = onFloor(record);
  if (!canChoose(record)) return { ...info, onFloor: floor, availability: "pending_shoot", ...describe(record) };
  try {
    return gallery(app, record, (root, folder) => {
      const photos = allPhotos(app, record, root, folder);
      return { ...info, onFloor: floor, availability: photos.length ? "available" : "empty", ...describe(record, photos) };
    });
  } catch (error) {
    return { ...info, onFloor: floor, availability: error.status === 404 ? "missing" : "unavailable", ...describe(record) };
  }
}

function details(app, id) {
  return workflow.withRegistration(app, id, (tx, record) => gallery(tx, record, (root, folder) => {
    if (workflow.json(record, "photo_pending")) throw new ApiError(409, "The gallery is being updated.");
    const inventory = allPhotos(tx, record, root, folder);
    const saved = workflow.json(record, "photo_notes");
    // By name: a note follows its photo into FOR EDITS.
    const notes = new Map((Array.isArray(saved) ? saved : []).map((item) => [String(item.name || String(item.path).split("/").pop()).toLowerCase(), item.note]));
    const override = limitOverridden(tx);
    const types = require(__hooks + "/studio_shot_types.js");
    // Each photo's shape (portrait shots are shown side by side, landscape ones as big as they fit).
    const { shapeOf } = require(__hooks + "/studio_photo_shape.js");
    const sentDir = inventory.some((photo) => photo.group === "sent") ? require(__hooks + "/studio_edits.js").sentFolder(record) : "";
    let sentRoot = null;
    try { if (sentDir) sentRoot = $os.openRoot(sentDir); } catch (_) { sentRoot = null; }
    const shape = (photo) => {
      if (photo.group !== "sent") return shapeOf(tx, root, photo.path, photo.fingerprint.join(":"));
      return sentRoot ? shapeOf(tx, sentRoot, photo.name, "sent:" + photo.fingerprint.join(":")) : null;
    };
    try {
    return {
      ...types.forClient(tx, record),
      student: workflow.summary(tx, record),
      version: version(record, inventory),
      limit: override ? 0 : packageLimit(tx, record),
      packageLimit: packageLimit(tx, record),
      limitOverride: override,
      // The chosen photos were cut to FOR EDITS: the selection is closed (shown read-only).
      sentToEdits: require(__hooks + "/studio_edits.js").sentAway(record),
      onFloor: onFloor(record),
      photos: inventory.map((photo) => {
        const { id, name, group } = photo;
        const picked = group === "selected" || group === "sent";
        const size = shape(photo);
        return {
          id, name, group, selected: picked, note: picked ? notes.get(name.toLowerCase()) || "" : "", type: types.tagOf(name),
          ...(size ? { w: size.w, h: size.h } : {}),
        };
      }),
    };
    } finally { if (sentRoot) sentRoot.close(); }
  }));
}

// The Chooser closed the client's gallery without confirming: the "client is choosing" lock that
// opening set is lifted, so it doesn't block a retake or a send to edits for 15 minutes.
function releaseOpen(app, id, auth) {
  workflow.withRegistration(app, id, (tx, record) => {
    workflow.staff(tx, auth, ["admin", "chooser"]);
    if (workflow.json(record, "photo_pending")) return;
    if (record.getFloat("photo_edit_until") > 0) {
      record.set("photo_edit_until", 0);
      tx.save(record);
    }
  });
}

/**
 * How many photos the client's folder holds (the ones already sent to edits count): -1 when that can't
 * be told (storage unavailable), 0 for a folder that is empty or not there.
 */
function photoCount(app, record) {
  try { return gallery(app, record, (root, folder) => allPhotos(app, record, root, folder).length); } catch (error) {
    return error.status === 404 ? 0 : -1;
  }
}

module.exports = { canChoose, details, gallery, listItem, onFloor, photoCount, queueMoves, readInventory, recover, releaseOpen, retag };
