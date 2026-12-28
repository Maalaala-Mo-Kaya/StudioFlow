// DEV CON: wipe client records (test registrations) from the running server.
//
// Removes ONLY client data: job orders and everything recorded against them (payments, refunds,
// cashier confirmations, makeup logs and assignments, MUA payouts) plus their uploaded files
// (signatures). Job order and queue numbering start again at 00001 / #001, and receipt, refund and
// payout numbers follow (they count from the rows that remain). Camera stations keep their settings;
// only the linked-client session is cleared.
//
// Never touched: packages, add-ons, single items, saved poses, schools, courses, levels, rosters,
// session types, MUA services and team, studio settings, staff accounts, camera settings.
//
// A PocketBase backup (pb_data/backups, also in the dashboard under Settings → Backups) is made first.
// Client photo folders are moved aside next to the photo root, never deleted.
const storage = require(__hooks + "/studio_photo_storage.js");

// Order is for readability only (no SQL foreign keys between these tables).
const clientTables = [
  "refunds", "voided_refunds", "payments", "cashier_confirmations", "cashier_registration_edits", "mua_completions",
  "mua_assignment_events", "mua_payouts", "shot_origins", "cashier_day_closes", "expenses", "cash_takes", "registrations",
];
const keptTables = [
  "packages", "add_ons", "catalog_items", "item_packages", "organizations", "courses",
  "master_lists", "session_types", "users", "camera_stations", "expense_categories", "wage_workers",
];
const confirmPhrase = "DELETE ALL CLIENTS";

function count(app, name) {
  return app.hasTable(name) ? app.countRecords(name) : 0;
}

function stamp() {
  // Manila time, e.g. 20261123_101500.
  const iso = new Date(Date.now() + 8 * 3600000).toISOString();
  return iso.slice(0, 10).replace(/-/g, "") + "_" + iso.slice(11, 19).replace(/:/g, "");
}

function photoEntries() {
  try { return $os.readDir(storage.basePath()).filter((entry) => !/^[.$]/.test(entry.name())); } catch (_) {
    return [];
  }
}

function summary(app) {
  const clients = Object.fromEntries(clientTables.map((name) => [name, count(app, name)]));
  const kept = Object.fromEntries(keptTables.map((name) => [name, count(app, name)]));
  const settings = app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  return {
    clients, kept, photoRoot: storage.basePath(), photoFolders: photoEntries().length, confirmPhrase,
    chooserUnlimited: !!settings?.getBool("chooser_unlimited"),
    muaStationOff: !!settings?.getBool("mua_station_off"),
  };
}

// Moves every client folder out of the photo root into <root>_DEVCON_<stamp>. Returns where it went.
function movePhotosAside(when) {
  const root = storage.basePath();
  const entries = photoEntries();
  if (!entries.length) return { movedTo: "", moved: 0, failed: [] };
  const base = root.replace(/[\\/]+$/, "") + "_DEVCON_" + when;
  // Delete one client may have made the folder this same second, and a folder cannot be renamed onto one.
  const taken = (path) => { try { $os.stat(path); return true; } catch (_) { return false; } };
  let target = base;
  for (let n = 2; taken(target); n++) target = base + "_" + n;
  $os.mkdirAll(target, 0o750);
  let moved = 0;
  const failed = [];
  for (const entry of entries) {
    try {
      $os.rename($filepath.join(root, entry.name()), $filepath.join(target, entry.name()));
      moved++;
    } catch (error) {
      failed.push(entry.name() + ": " + String(error?.message || error).slice(0, 200));
    }
  }
  return { movedTo: target, moved, failed };
}

function wipe(e, options) {
  const app = e.app;
  const when = stamp();
  const before = summary(app);
  const backup = "devcon_before_reset_" + when + ".zip";
  try {
    app.createBackup(e.request.context(), backup);
  } catch (error) {
    throw new BadRequestError("The backup could not be made, so nothing was deleted: " + String(error?.message || error));
  }

  const collections = clientTables.filter((name) => app.hasTable(name)).map((name) => app.findCollectionByNameOrId(name));
  // Raw SQL on purpose: the record hooks refuse deleting payments and refunds, which is right for
  // the studio's real ledger but not for clearing test data.
  app.runInTransaction((tx) => {
    for (const collection of collections) tx.db().newQuery(`DELETE FROM "${collection.name}"`).execute();
    if (tx.hasTable("studio_number_sequences")) tx.db().newQuery("DELETE FROM studio_number_sequences").execute();
    if (tx.hasTable("camera_stations")) {
      tx.db().newQuery(`UPDATE camera_stations SET active_registration = '', session_started = '', session_imported = 0,
        session_skip = '[]', waiting_count = 0, last_import = '', last_error = '', scan_lock = 0`).execute();
      // Photography task sessions (added with the per-photographer tasks), when the columns exist.
      const columns = new Set(tx.tableColumns("camera_stations"));
      const extra = [["session_task", "''"], ["session_photographer", "''"], ["session_finishing", "0"], ["link_log", "'[]'"]]
        .filter(([name]) => columns.has(name)).map(([name, value]) => `${name} = ${value}`);
      if (extra.length) tx.db().newQuery(`UPDATE camera_stations SET ${extra.join(", ")}`).execute();
    }
  });

  // Uploaded files (signatures) live under storage/<collection id>/<record id>/.
  const fileErrors = [];
  const fsys = app.newFilesystem();
  try {
    for (const collection of collections) {
      for (const error of fsys.deletePrefix(collection.id + "/") || []) fileErrors.push(String(error));
    }
  } finally { fsys.close(); }

  // Drop the deleted rows from the database file (client personal data).
  try { app.vacuum(); } catch (_) { /* a busy database keeps the free pages; harmless */ }

  const photos = options.photos ? movePhotosAside(when) : null;
  require(__hooks + "/studio_station_events.js").notify(app);
  app.logger().warn("DEV CON: client records deleted", "by", e.auth.getString("username"), "backup", backup,
    "registrations", before.clients.registrations);
  // Kept for good in admin_events (not client data, so this wipe never removes it).
  const counted = Object.entries(before.clients).filter(([, n]) => n > 0).map(([name, n]) => n + " " + name.replace(/_/g, " "));
  require(__hooks + "/studio_admin_events.js").record(app, e.auth, "devcon_wipe", "All client records deleted (DEV CON)",
    [counted.length ? "Deleted " + counted.join(", ") : "Nothing to delete", "Backup " + backup,
      photos ? (photos.moved ? photos.moved + " photo folders moved to " + photos.movedTo : "No photo folders to move") : "Photos left in place"].join(" · "),
    { deleted: before.clients, backup, photos });
  return { deleted: before.clients, backup, photos, fileErrors: fileErrors.slice(0, 5), after: summary(app) };
}

const clientConfirmPhrase = "DELETE THIS CLIENT";

/** Job orders matching a search (name or job order number), newest first, for the DEV CON picker. */
function findClients(app, query) {
  const text = String(query || "").trim().toLowerCase();
  const rows = arrayOf(new DynamicModel({
    id: "", job_order_no: "", family_name: "", given_name: "", middle_name: "", status: "", payment_status: "",
    total_amount: 0, paid_amount: 0, created: "",
  }));
  const where = text
    ? "WHERE lower(family_name || ' ' || given_name || ' ' || middle_name || ' ' || given_name || ' ' || family_name || ' ' || job_order_no) LIKE {:q}"
    : "";
  app.db().newQuery(`SELECT id, job_order_no, family_name, given_name, middle_name, status, payment_status, total_amount,
    paid_amount, created FROM registrations ${where} ORDER BY created DESC LIMIT 25`)
    .bind({ q: "%" + text.replace(/[%_]/g, "") + "%" }).all(rows);
  return rows.map((row) => ({
    id: row.id, jobOrder: row.job_order_no,
    name: [row.family_name, row.given_name, row.middle_name].filter(Boolean).join(", "),
    status: row.status, paymentStatus: row.payment_status, total: row.total_amount, paid: row.paid_amount, created: row.created,
  }));
}

/** Tables that hold one client's rows, and the column that names the registration. */
const perClient = [
  ["refunds", "registration"], ["voided_refunds", "registration"], ["payments", "registration"],
  ["cashier_confirmations", "registration"], ["cashier_registration_edits", "registration"],
  ["shot_origins", "registration"], ["mua_completions", "job_id"], ["mua_assignment_events", "job_id"],
];

/**
 * Deletes ONE client (a test or mistaken job order, even a released one) with everything recorded
 * for them. A PocketBase backup is made first; the photo folder is moved aside, never deleted.
 * Refused when an artist payout that still counts includes the client's makeup (void it first).
 */
function deleteClient(e, id, options) {
  const app = e.app;
  let client;
  try { client = app.findRecordById("registrations", id); } catch (_) { throw new NotFoundError("This client no longer exists."); }
  const name = [client.getString("family_name"), client.getString("given_name")].filter(Boolean).join(", ");
  const jobOrder = client.getString("job_order_no");

  const paid = arrayOf(new DynamicModel({ n: 0 }));
  app.db().newQuery(`SELECT COUNT(*) AS n FROM mua_completions c JOIN mua_payouts p ON p.id = c.payout_id
    WHERE c.job_id = {:id} AND COALESCE(p.voided_at, '') = ''`).bind({ id }).all(paid);
  if (paid[0] && paid[0].n > 0) {
    throw new BadRequestError("Cannot delete " + name + ": an MUA payout that is not voided includes their makeup. Void that payout in Analytics → MUA Payouts first.");
  }

  const when = stamp();
  const backup = "devcon_before_client_delete_" + when + ".zip";
  try {
    app.createBackup(e.request.context(), backup);
  } catch (error) {
    throw new BadRequestError("The backup could not be made, so nothing was deleted: " + String(error?.message || error));
  }

  // Record ids first, so the uploaded files (signatures) can be removed after the rows.
  const filePrefixes = [];
  const counts = {};
  const tables = perClient.filter(([table]) => app.hasTable(table));
  for (const [table, column] of tables) {
    const rows = arrayOf(new DynamicModel({ id: "" }));
    app.db().newQuery(`SELECT id FROM "${table}" WHERE "${column}" = {:id}`).bind({ id }).all(rows);
    counts[table] = rows.length;
    if (rows.length) {
      const collection = app.findCollectionByNameOrId(table);
      for (const row of rows) filePrefixes.push(collection.id + "/" + row.id + "/");
    }
  }
  filePrefixes.push(app.findCollectionByNameOrId("registrations").id + "/" + id + "/");

  // Raw SQL on purpose: the ledger hooks refuse deleting payments and refunds.
  app.runInTransaction((tx) => {
    for (const [table, column] of tables) tx.db().newQuery(`DELETE FROM "${table}" WHERE "${column}" = {:id}`).bind({ id }).execute();
    if (tx.hasTable("camera_stations")) {
      tx.db().newQuery(`UPDATE camera_stations SET active_registration = '', session_started = '', session_imported = 0,
        session_skip = '[]', waiting_count = 0 WHERE active_registration = {:id}`).bind({ id }).execute();
    }
    tx.db().newQuery("DELETE FROM registrations WHERE id = {:id}").bind({ id }).execute();
  });

  const fileErrors = [];
  const fsys = app.newFilesystem();
  try {
    for (const prefix of filePrefixes) for (const error of fsys.deletePrefix(prefix) || []) fileErrors.push(String(error));
  } finally { fsys.close(); }

  let photos = null;
  const folder = client.getString("photo_folder");
  if (options.photos && folder) {
    const root = storage.basePath();
    const from = $filepath.join(root, folder);
    const to = $filepath.join(root.replace(/[\\/]+$/, "") + "_DEVCON_" + when, folder);
    try {
      $os.stat(from);
      $os.mkdirAll($filepath.dir(to), 0o750);
      $os.rename(from, to);
      photos = { movedTo: to };
    } catch (error) {
      photos = { movedTo: "", failed: String(error?.message || error).slice(0, 200) };
    }
  }

  require(__hooks + "/studio_station_events.js").notify(app);
  app.logger().warn("DEV CON: one client deleted", "by", e.auth.getString("username"), "client", name, "job", jobOrder, "backup", backup);
  const counted = Object.entries(counts).filter(([, n]) => n > 0).map(([table, n]) => n + " " + table.replace(/_/g, " "));
  require(__hooks + "/studio_admin_events.js").record(app, e.auth, "devcon_delete_client",
    "Client deleted (DEV CON): " + name + (jobOrder ? " · JO " + jobOrder : ""),
    ["Status " + client.getString("status"), counted.length ? "Also deleted " + counted.join(", ") : "No payments or logs", "Backup " + backup,
      photos ? (photos.movedTo ? "Photo folder moved to " + photos.movedTo : "Photo folder could not be moved") : "Photos left in place"].join(" · "),
    { id, name, jobOrder, deleted: counts, backup, photos });
  return { name, jobOrder, deleted: counts, backup, photos, fileErrors: fileErrors.slice(0, 5) };
}

/**
 * Job order numbers of clients deleted here (Delete one client), for the admin to hand out again. Read from
 * admin_events, so only numbers that are not on a job order now, and no higher than the counter has
 * reached (a wipe starts the counter over: its old numbers will be issued again by the counter itself).
 * `reuse`: waiting for the next new job order (a 'reuse:<number>' row, see studio_numbering.js).
 */
function deletedJobNumbers(app) {
  const rows = (sql, shape) => { const list = arrayOf(new DynamicModel(shape)); app.db().newQuery(sql).all(list); return list; };
  const reached = rows("SELECT last_number AS n FROM studio_number_sequences WHERE scope = 'job_order'", { n: 0 })[0]?.n || 0;
  const held = new Set(rows("SELECT job_order_no AS n FROM registrations WHERE job_order_no GLOB '[0-9]*'", { n: "" }).map((row) => Number(row.n)));
  const waiting = new Set(rows("SELECT last_number AS n FROM studio_number_sequences WHERE scope LIKE 'reuse:%'", { n: 0 }).map((row) => row.n));
  const found = new Map();
  for (const event of app.findRecordsByFilter("admin_events", "kind = 'devcon_delete_client'", "-created", 0, 0)) {
    const data = JSON.parse(event.getString("data") || "null");
    const number = Number(data?.jobOrder);
    if (!Number.isInteger(number) || number < 1 || number > reached || held.has(number) || found.has(number)) continue;
    found.set(number, {
      number: String(number).padStart(5, "0"), name: String(data.name || ""), deletedAt: event.getString("created"),
      deletedBy: event.getString("by"), reuse: waiting.has(number),
    });
  }
  return [...found.values()].sort((a, b) => a.number < b.number ? -1 : 1);
}

/** Marks one deleted job order number reusable (or takes it back). */
function reuseJobNumber(app, account, rawNumber, reuse) {
  const number = Number(rawNumber);
  const item = Number.isInteger(number) && deletedJobNumbers(app).find((entry) => Number(entry.number) === number);
  if (!item) throw new BadRequestError("That number is not a deleted client's job order number that can be used again.");
  if (item.reuse === reuse) return item;
  app.runInTransaction((tx) => {
    const query = reuse
      ? "INSERT OR IGNORE INTO studio_number_sequences (scope, last_number) VALUES ({:scope}, {:number})"
      : "DELETE FROM studio_number_sequences WHERE scope = {:scope}";
    tx.db().newQuery(query).bind({ scope: "reuse:" + item.number, number }).execute();
  });
  require(__hooks + "/studio_admin_events.js").record(app, account, "devcon_job_number",
    "Job order " + item.number + (reuse ? " set to be used again (DEV CON)" : " taken off the reuse list (DEV CON)"),
    reuse ? "The next new job order gets " + item.number + ". It was " + (item.name || "a deleted client") + "'s; any paper still carrying it is theirs." : "It stays unused.",
    { jobOrder: item.number, reuse });
  return { ...item, reuse };
}

module.exports = { confirmPhrase, clientConfirmPhrase, summary, wipe, findClients, deleteClient, deletedJobNumbers, reuseJobNumber };
