// FOR EDITS: after a client has chosen their photos, the chooser or an admin presses SEND TO EDITS and
// a copy of the chosen photos goes into one central folder for the editor:
//   <STUDIOFLOW_PHOTOS_ROOT>/FOR EDITS/<client folder name>/   (e.g. FOR EDITS/00018_CANDO_MANUEL_M/)
// with EDITOR_NOTES.txt (the client's notes per photo). The client's own folders are never touched.
// - Real copies (never hard links: editing a linked file would change the original too), written under
//   a partial name and renamed when whole. A copy already there is never replaced (the editor may have
//   worked on it), so sending again only adds what is new.
// - A photo the client no longer picks (a new selection after sending) is moved into
//   _NO_LONGER_SELECTED/ inside that folder, never deleted; picked again, it comes back.
// - registrations.for_edits (server-owned): { at, by, by_name, count, key, folder }; `key` is the
//   selection that was sent, so the list can say when the client chose again since ("changed").
const workflow = require(__hooks + "/studio_workflow.js");
const storage = require(__hooks + "/studio_photo_storage.js");

const editsFolder = "FOR EDITS";
const noLongerSelected = "_NO_LONGER_SELECTED";
const notesFile = "EDITOR_NOTES.txt";

function exists(root, rel) {
  return !!storage.statEntry(root, rel);
}

// Copies `from` (in `source`) to `to` (in `target`), both os.Root folders. Never overwrites.
function copyAcross(source, from, target, to) {
  const partial = to + ".studioflow-partial";
  if (exists(target, partial)) target.remove(partial);
  const input = source.open(from);
  try {
    const size = input.stat().size();
    // O_WRONLY | O_CREATE | O_EXCL.
    const output = target.openFile(partial, 0x1 | 0x40 | 0x80, 0o640);
    try {
      const chunk = 1024 * 1024;
      for (let offset = 0; offset < size; offset += chunk) {
        const buffer = new Uint8Array(Math.min(chunk, size - offset));
        input.readAt(buffer, offset);
        output.writeAt(buffer, offset);
      }
      output.sync();
    } finally { output.close(); }
    if (target.stat(partial).size() !== size) throw new Error("The copy of " + from + " is incomplete.");
  } finally { input.close(); }
  if (exists(target, to)) {
    target.remove(partial);
    return;
  }
  target.rename(partial, to);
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

const keyOf = (selection) => $security.sha256(JSON.stringify(selection.map(([path]) => String(path))));

/** Why this client's photos can't be sent now ("" = they can). */
function sendBlock(record) {
  if (record.getString("status") === "cancelled") return "This job order is cancelled.";
  if (!record.getString("photo_folder")) return "This client has no photo folder yet.";
  if (workflow.json(record, "photo_pending")) return "The client's photos are being saved. Try again in a moment.";
  if (record.getFloat("photo_edit_until") > Date.now()) return "The client is still choosing. Send to edits once the selection is confirmed.";
  if (!selectionOf(record).length) return "The client hasn't chosen any photos yet.";
  return "";
}

function displayFolder(leaf) {
  return $filepath.join(storage.basePath(), editsFolder, leaf);
}

/** Sends the client's chosen photos to FOR EDITS. Admin or chooser. */
function send(app, id, auth) {
  const account = workflow.staff(app, auth, ["admin", "chooser"]);
  let record;
  try { record = app.findRecordById("registrations", id); } catch (_) { throw new NotFoundError("Registration not found."); }
  const block = sendBlock(record);
  if (block) throw new ApiError(409, block);
  const selection = selectionOf(record);
  const folder = record.getString("photo_folder");
  const leaf = folder.split("/").pop().toUpperCase();
  const client = storage.openStudent(folder);
  if (!client) throw new ApiError(503, "The client's photo folder is not available.");
  let base = null;
  let copied = 0;
  let kept = 0;
  try {
    const basePath = storage.basePath();
    $os.mkdirAll($filepath.join(basePath, editsFolder, leaf), 0o750);
    base = $os.openRoot($filepath.join(basePath, editsFolder, leaf));
    const chosen = new Set();
    for (const [path] of selection) {
      const name = String(path).split("/").pop();
      chosen.add(name.toLowerCase());
      if (exists(base, name)) { kept++; continue; }
      // Picked again: bring back the copy set aside earlier, with whatever the editor did to it.
      const aside = noLongerSelected + "/" + name;
      if (storage.statEntry(base, aside)?.mode().isRegular()) {
        base.rename(aside, name);
        kept++;
        continue;
      }
      if (!storage.statEntry(client, path)?.mode().isRegular()) {
        throw new ApiError(409, "A chosen photo is missing from the client's folder (" + name + "). Open the client in the Chooser and check the selection.");
      }
      copyAcross(client, path, base, name);
      copied++;
    }
    // No longer picked: set aside, never deleted.
    const listing = base.open(".");
    let entries;
    try { entries = listing.readDir(-1); } finally { listing.close(); }
    for (const entry of entries) {
      const name = entry.name();
      if (!entry.type().isRegular() || !storage.formats[$filepath.ext(name).toLowerCase()] || chosen.has(name.toLowerCase())) continue;
      moveAside(base, name, noLongerSelected, name);
    }
    if (storage.statEntry(base, noLongerSelected)?.isDir()) {
      const handle = base.open(noLongerSelected);
      let left;
      try { left = handle.readDir(-1).length; } finally { handle.close(); }
      if (!left) base.remove(noLongerSelected);
    }
    // The client's notes for the editor, always the latest.
    const notes = storage.photoDirectories(client, folder).selected + "/" + notesFile;
    if (exists(base, notesFile)) base.remove(notesFile);
    if (exists(client, notes)) copyAcross(client, notes, base, notesFile);
  } catch (error) {
    if (error?.status) throw error;
    app.logger().warn("Send to edits failed", "registration", id, "error", String(error));
    throw new ApiError(503, "The photos could not all be copied to FOR EDITS (" + String(error?.message || error).slice(0, 200) + "). Try again: what was copied is kept.");
  } finally {
    client.close();
    if (base) base.close();
  }
  const sent = {
    at: new Date().toISOString(), by: account.id, by_name: account.getString("name") || account.getString("username"),
    count: selection.length, key: keyOf(selection), folder: leaf,
  };
  workflow.withRegistration(app, id, (tx, current) => {
    current.set("for_edits", sent);
    tx.save(current);
  });
  require(__hooks + "/studio_station_events.js").notify(app);
  return { ...sent, copied, kept, path: displayFolder(leaf) };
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
      const state = !sent ? "ready" : sent.key === keyOf(selection) ? "sent" : "changed";
      const summary = workflow.summary(app, record);
      items.push({
        id: record.id, name: [record.getString("family_name"), [record.getString("given_name"), record.getString("middle_name")].filter(Boolean).join(" ")].filter(Boolean).join(", "),
        jobOrderNo: record.getString("job_order_no"), school: summary.school || "", course: summary.course || "", packageName: summary.packageName || "",
        selectedCount: selection.length, state, block: sendBlock(record),
        sent: sent ? { at: sent.at, byName: sent.by_name || "", count: sent.count || 0, path: displayFolder(sent.folder || "") } : null,
        chosenAt: record.getString("updated"),
      });
    }
  }
  return {
    items: items.sort((a, b) => (a.state === b.state ? (a.chosenAt < b.chosenAt ? 1 : -1) : ["ready", "changed", "sent"].indexOf(a.state) - ["ready", "changed", "sent"].indexOf(b.state))),
    root: $filepath.join(storage.basePath(), editsFolder),
  };
}

module.exports = { editsFolder, list, send, sendBlock };
