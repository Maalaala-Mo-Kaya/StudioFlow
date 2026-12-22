/// <reference path="../pb_data/types.d.ts" />

// Client list for the Photo Chooser. Filters (all optional, combined):
//   q          search: name, student ID, job order, school, course, walk-in company or session
//   done       "selected" (a selection was confirmed) | "not_selected"
//   school     an organization id, or "walkin" for walk-in clients
//   course     a course id (school) or session type id (walk-in)
//   selection  one exact selection state (awaiting, in_progress, completed, needs_review, recovering)
//   day        YYYY-MM-DD: job orders created that studio day (Manila time), e.g. today's
// Photographed clients are listed, and clients still on the Photo Floor once they have a shot: the
// client sees their photos as they are taken (the Chooser marks them done, studio_photography_done.js).
// `counts` gives the number of clients per selection filter for the current search, school and course.
routerAdd("GET", "/api/studioflow/chooser", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const selection = require(__hooks + "/studio_photo_selection.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const params = e.request.url.query();
  // "#45" asks for priority number 45 exactly (not #145 or #450); other words search the text.
  const typed = params.get("q").trim().slice(0, 100);
  const priority = (typed.match(/(?:^|\s)#(\d{1,4})(?=\s|$)/) || [])[1] || "";
  const rest = typed.replace(/(?:^|\s)#\d{1,4}(?=\s|$)/, " ").trim();
  // A number on its own (up to 5 digits) is that whole number: priority 1 or job order 00001, or a
  // student ID starting with it; not every client whose text holds a 1 (as the stations' search does).
  const number = /^\d{1,5}$/.test(rest) ? rest : "";
  const q = number ? "" : rest;
  const state = params.get("selection");
  const done = ["selected", "not_selected"].includes(params.get("done")) ? params.get("done") : "";
  const school = params.get("school").trim().slice(0, 40);
  const course = params.get("course").trim().slice(0, 40);
  // day: job orders created on that studio day (Asia/Manila, UTC+8), YYYY-MM-DD.
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get("day")) ? params.get("day") : "";
  const dayStart = day ? Date.parse(day + "T00:00:00Z") - 8 * 3600000 : NaN;
  if (day && !Number.isFinite(dayStart)) throw new BadRequestError("Invalid date.");
  const utc = (ms) => new Date(ms).toISOString().replace("T", " ");
  const from_ = day ? utc(dayStart) : "";
  const to_ = day ? utc(dayStart + 24 * 3600000) : "";
  const page = Math.max(1, Math.min(1000000, parseInt(params.get("page"), 10) || 1));
  const escaped = "%" + q.toLowerCase().replace(/[\\%_]/g, "\\$&").replace(/\s+/g, "%") + "%";
  const from = `
    FROM registrations r
    LEFT JOIN organizations o ON o.id = r.organization
    LEFT JOIN courses c ON c.id = r.course
    LEFT JOIN session_types s ON s.id = r.session_type
    WHERE r.status != 'cancelled'
    AND ((r.shoot_completed = true AND r.status IN ('done_shooting','completed','ready_for_pickup','released'))
      OR (r.status IN ('paid','shooting') AND (COALESCE(r.queue_issued_at, '') != '' OR EXISTS (SELECT 1 FROM shot_origins so WHERE so.registration = r.id))))
    AND ({:q} = '' OR lower(
        r.given_name || ' ' || r.middle_name || ' ' || r.family_name || ' ' ||
        r.family_name || ' ' || r.given_name || ' ' || r.student_id || ' ' || r.job_order_no || ' ' ||
        CASE WHEN r.queue_number > 0 THEN r.queue_number || ' ' ELSE '' END ||
        COALESCE(o.name,'') || ' ' || COALESCE(o.code,'') || ' ' ||
        COALESCE(c.name,'') || ' ' || COALESCE(c.code,'') || ' ' ||
        COALESCE(r.client_org,'') || ' ' || COALESCE(s.name,'') || ' ' || COALESCE(s.code,'')
      ) LIKE {:pattern} ESCAPE '\\')
    AND ({:priority} = '' OR r.queue_number = CAST({:priority} AS INTEGER))
    AND ({:number} = '' OR r.queue_number = CAST({:number} AS INTEGER)
      OR (r.job_order_no != '' AND CAST(r.job_order_no AS INTEGER) = CAST({:number} AS INTEGER))
      OR r.student_id LIKE {:number} || '%')
    AND ({:school} = '' OR ({:school} = 'walkin' AND r.client_kind = 'walkin')
      OR ({:school} != 'walkin' AND r.client_kind != 'walkin' AND r.organization = {:school}))
    AND ({:course} = '' OR r.course = {:course} OR r.session_type = {:course})
    AND ({:dayFrom} = '' OR (r.created >= {:dayFrom} AND r.created < {:dayTo}))`;
  const bind = { q, priority, number, pattern: escaped, school, course, dayFrom: from_, dayTo: to_ };
  // An order can keep its previous selection and still need a review after a new shoot.
  // A client closed with "Done with photos" while their folder held none chose by hand: counted as
  // already picked too (photography.closed.noPhotos, studio_photography_done.js).
  const CHOOSER_SAVED = "((COALESCE(r.photo_selection, '') NOT IN ('', 'null', '[]')"
    + " AND (CASE WHEN json_valid(r.photography) THEN COALESCE(json_extract(r.photography, '$.selectionReview'), '') ELSE '' END) = '')"
    + " OR (CASE WHEN json_valid(r.photography) THEN COALESCE(json_extract(r.photography, '$.closed.noPhotos'), 0) ELSE 0 END) = 1)";

  // Today's clients first, each day in priority-number order; clients without a number after the
  // numbered ones of their day.
  const PRIORITY_ORDER = "COALESCE(r.queue_day, '') = '', r.queue_day DESC, r.queue_number = 0, r.queue_number, r.created DESC, r.id";

  const tally = new DynamicModel({ total: 0, selected: 0 });
  e.app.db().newQuery(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN ${CHOOSER_SAVED} THEN 1 ELSE 0 END), 0) AS selected ${from}`)
    .bind(bind).one(tally);

  const doneFilter = done === "selected" ? ` AND ${CHOOSER_SAVED}` : done === "not_selected" ? ` AND NOT (${CHOOSER_SAVED})` : "";
  const rows = arrayOf(new DynamicModel({ id: "" }));
  e.app.db().newQuery(`SELECT r.id ${from}${doneFilter} ORDER BY ${PRIORITY_ORDER} LIMIT {:limit} OFFSET {:offset}`)
    .bind({ ...bind, limit: state ? -1 : 25, offset: state ? 0 : (page - 1) * 24 }).all(rows);
  const summarize = ({ id }) => selection.listItem(e.app, e.app.findRecordById("registrations", id));
  let items;
  if (state) {
    const matched = [];
    const start = (page - 1) * 24;
    for (const row of rows) {
      const item = summarize(row);
      if (item.selectionState === state) matched.push(item);
      if (matched.length > start + 24) break;
    }
    items = matched.slice(start, start + 25);
  } else {
    items = rows.slice(0, 24).map(summarize);
  }
  return e.json(200, {
    items: items.slice(0, 24),
    hasMore: (state ? items.length : rows.length) > 24,
    counts: { all: tally.total, selected: tally.selected, notSelected: tally.total - tally.selected },
  });
}, $apis.requireAuth("users"));

// The Chooser's record for a studio day (Manila), or for every day when `day` is empty: how many
// clients picked, how many were closed with no photos (picked by hand), how many were sent to edits.
// Not narrowed by the list's school / course / search filters. Times are the ISO strings saved in the
// order's JSON fields (a "T" between date and time), so the day's bounds are ISO strings too.
//   picked    photography.chosen.at (when the selection was saved); selections saved before that was
//             kept count by the day they were sent to edits (for_edits.at), else under All days only
//   byHand    photography.closed.at of a client closed with no photos (closed.noPhotos)
//   sent      for_edits.at: the latest send (a re-send moves it), only sends that finished
routerAdd("GET", "/api/studioflow/chooser-summary", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(e.request.url.query().get("day")) ? e.request.url.query().get("day") : "";
  const dayStart = day ? Date.parse(day + "T00:00:00Z") - 8 * 3600000 : NaN;
  if (day && !Number.isFinite(dayStart)) throw new BadRequestError("Invalid date.");
  const bind = day ? { from: new Date(dayStart).toISOString(), to: new Date(dayStart + 24 * 3600000).toISOString() } : { from: "", to: "" };
  const plan = "(CASE WHEN json_valid(r.photography) THEN r.photography ELSE '{}' END)";
  const edits = "(CASE WHEN json_valid(r.for_edits) THEN r.for_edits ELSE '{}' END)";
  const within = (time) => `({:from} = '' OR (${time} >= {:from} AND ${time} < {:to}))`;
  const pickedAt = `COALESCE(NULLIF(json_extract(${plan}, '$.chosen.at'), ''), json_extract(${edits}, '$.at'))`;
  const tally = new DynamicModel({ picked: 0, byHand: 0, sent: 0 });
  e.app.db().newQuery(`SELECT
      COALESCE(SUM(CASE WHEN COALESCE(r.photo_selection, '') NOT IN ('', 'null', '[]') AND ${within(pickedAt)} THEN 1 ELSE 0 END), 0) AS picked,
      COALESCE(SUM(CASE WHEN COALESCE(json_extract(${plan}, '$.closed.noPhotos'), 0) = 1
        AND ${within(`COALESCE(json_extract(${plan}, '$.closed.noPhotosAt'), json_extract(${plan}, '$.closed.at'))`)} THEN 1 ELSE 0 END), 0) AS byHand,
      COALESCE(SUM(CASE WHEN COALESCE(json_extract(${edits}, '$.moved'), 0) = 1 AND COALESCE(json_extract(${edits}, '$.pending'), 0) = 0
        AND ${within(`json_extract(${edits}, '$.at')`)} THEN 1 ELSE 0 END), 0) AS sent
    FROM registrations r WHERE r.status != 'cancelled'`).bind(bind).one(tally);
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { day, picked: tally.picked, byHand: tally.byHand, sent: tally.sent });
}, $apis.requireAuth("users"));

// Choices for the chooser's School / Course filters: every active school with all its courses,
// and Walk-in clients with their session types (when walk-ins are on or any exist). Each with
// the number of photographed clients (0 included). Inactive schools / courses / sessions that
// still have photographed clients are listed too, so their clients stay reachable.
routerAdd("GET", "/api/studioflow/chooser-filters", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const db = e.app.db();
  const photographed = `r.status != 'cancelled' AND ((r.shoot_completed = true AND r.status IN ('done_shooting','completed','ready_for_pickup','released'))
      OR (r.status IN ('paid','shooting') AND (COALESCE(r.queue_issued_at, '') != '' OR EXISTS (SELECT 1 FROM shot_origins so WHERE so.registration = r.id))))`;

  // Photographed clients per school + course, and per walk-in session.
  const counted = arrayOf(new DynamicModel({ school: "", course: "", clients: 0 }));
  db.newQuery(`
    SELECT CASE WHEN r.client_kind = 'walkin' THEN 'walkin' ELSE r.organization END AS school,
      CASE WHEN r.client_kind = 'walkin' THEN r.session_type ELSE r.course END AS course, COUNT(*) AS clients
    FROM registrations r WHERE ${photographed} GROUP BY 1, 2
  `).all(counted);
  const clientsIn = new Map();
  for (const row of counted) {
    clientsIn.set(row.school, (clientsIn.get(row.school) || 0) + row.clients);
    clientsIn.set(row.school + "/" + row.course, row.clients);
  }
  const label = (code, name) => code || name || "Unnamed";

  // Schools and their courses (school_courses links a course to a school and level).
  const schoolRows = arrayOf(new DynamicModel({ id: "", code: "", name: "", active: false }));
  db.newQuery("SELECT id, code, name, is_active AS active FROM organizations").all(schoolRows);
  const courseRows = arrayOf(new DynamicModel({ school: "", id: "", code: "", name: "" }));
  db.newQuery(`
    SELECT DISTINCT sc.school_id AS school, c.id AS id, c.code AS code, c.name AS name
    FROM school_courses sc JOIN courses c ON c.id = sc.course_id
  `).all(courseRows);
  const schools = [];
  for (const school of schoolRows) {
    const clients = clientsIn.get(school.id) || 0;
    if (!school.active && !clients) continue;
    const courses = new Map();
    for (const course of courseRows) {
      if (course.school === school.id) courses.set(course.id, { id: course.id, name: label(course.code, course.name), clients: clientsIn.get(school.id + "/" + course.id) || 0 });
    }
    // A course a client registered under but no longer linked to the school.
    for (const row of counted) {
      if (row.school === school.id && row.course && !courses.has(row.course)) {
        const course = workflow.catalogItem(e.app, "courses", row.course);
        courses.set(row.course, { id: row.course, name: label(course?.getString("code"), course?.getString("name")), clients: row.clients });
      }
    }
    schools.push({ id: school.id, name: label(school.code, school.name), walkin: false, clients,
      courses: [...courses.values()].sort((a, b) => a.name.localeCompare(b.name)) });
  }
  schools.sort((a, b) => a.name.localeCompare(b.name));

  // Walk-ins, with every active session type (and inactive ones that have clients).
  const settings = e.app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  const walkinClients = clientsIn.get("walkin") || 0;
  if (settings?.getBool("walkin_enabled") || walkinClients) {
    const sessions = arrayOf(new DynamicModel({ id: "", name: "", active: false }));
    db.newQuery("SELECT id, name, is_active AS active FROM session_types ORDER BY \"order\", name").all(sessions);
    schools.push({
      id: "walkin", name: "Walk-in clients", walkin: true, clients: walkinClients,
      courses: sessions
        .map((session) => ({ id: session.id, name: session.name, clients: clientsIn.get("walkin/" + session.id) || 0, active: session.active }))
        .filter((session) => session.active || session.clients)
        .map(({ id, name, clients }) => ({ id, name, clients })),
    });
  }
  e.response.header().set("Cache-Control", "private, no-store");
  return e.json(200, { schools });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/chooser/{id}/open", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const selection = require(__hooks + "/studio_photo_selection.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const id = e.request.pathValue("id");
  selection.queueMoves(e.app, id, e.auth, null);
  return e.json(200, selection.details(e.app, id));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/chooser/{id}/close", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const selection = require(__hooks + "/studio_photo_selection.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  selection.releaseOpen(e.app, e.request.pathValue("id"), e.auth);
  return e.json(200, { ok: true });
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/studioflow/chooser/{id}", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const selection = require(__hooks + "/studio_photo_selection.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const id = e.request.pathValue("id");
  selection.recover(e.app, id);
  return e.json(200, selection.details(e.app, id));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/chooser/{id}/confirm", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const selection = require(__hooks + "/studio_photo_selection.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const id = e.request.pathValue("id");
  // seen: the photos the client's gallery showed (new shots arriving meanwhile don't fail the confirm).
  const input = new DynamicModel({ version: "", requestId: "", selected: arrayOf(""), seen: arrayOf("") });
  e.bindBody(input);
  if (!/^[a-z0-9-]{15,80}$/i.test(input.requestId) || !input.version) throw new BadRequestError("A selection version and request ID are required.");
  // notes: { photo id: text } for selected photos, for the editor.
  const notes = (e.requestInfo().body || {}).notes;
  selection.queueMoves(e.app, id, e.auth, {
    version: input.version, requestId: input.requestId, selected: [...input.selected], seen: Array.from(input.seen || []), notes,
  });
  return e.json(200, selection.details(e.app, id));
}, $apis.requireAuth("users"));

// The Chooser overrides the shot type of one or several photos: { photos: [id], code } ("" = no type).
routerAdd("POST", "/api/studioflow/chooser/{id}/retag", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const body = e.requestInfo().body || {};
  return e.json(200, require(__hooks + "/studio_photo_selection.js").retag(e.app, e.request.pathValue("id"), e.auth, body.photos, body.code));
}, $apis.requireAuth("users"));

routerAdd("GET", "/api/studioflow/chooser/{id}/image/{photo}", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const selection = require(__hooks + "/studio_photo_selection.js");
  const storage = require(__hooks + "/studio_photo_storage.js");
  workflow.staff(e.app, e.auth, ["admin", "chooser"]);
  const record = e.app.findRecordById("registrations", e.request.pathValue("id"));
  if (workflow.json(record, "photo_pending")) throw new ApiError(409, "The gallery is being updated.");
  // ?preview=1: the photo's small copy (made on the Photo Floor, ~1600 px) when there is one, so the
  // Chooser's tiles and side-by-side views don't download each full-size original.
  if (e.request.url.query().get("preview") === "1") {
    const name = e.request.url.query().get("name");
    if (storage.usableName(name)) {
      const sent = selection.gallery(e.app, record, (root) => {
        const small = require(__hooks + "/studio_shoot_review.js").previewPath(name);
        const info = storage.statEntry(root, small);
        if (!info?.mode().isRegular() || !info.size()) return false;
        const file = root.open(small);
        try {
          e.response.header().set("Cache-Control", "private, no-store");
          e.response.header().set("X-Content-Type-Options", "nosniff");
          e.response.header().set("X-Preview", "yes");
          e.stream(200, "image/jpeg", file);
          return true;
        } finally { file.close(); }
      });
      if (sent) return;
    }
  }
  // A photo already sent to edits: from the client's FOR EDITS folder.
  if (e.request.url.query().get("group") === "sent") {
    if (!selection.canChoose(record)) throw new NotFoundError("Photo not found.");
    const name = e.request.url.query().get("name");
    const dir = require(__hooks + "/studio_edits.js").sentFolder(record);
    if (!dir || !storage.usableName(name) || $security.sha256("sent/" + name) !== e.request.pathValue("photo")) throw new NotFoundError("Photo not found.");
    const base = $os.openRoot(dir);
    try {
      const mime = storage.photoMime(base, name, storage.statEntry(base, name));
      if (!mime) throw new NotFoundError("Photo not found.");
      const file = base.open(name);
      try {
        e.response.header().set("Cache-Control", "private, no-store");
        e.response.header().set("X-Content-Type-Options", "nosniff");
        return e.stream(200, mime, file);
      } finally { file.close(); }
    } finally { base.close(); }
  }
  return selection.gallery(e.app, record, (root, folder) => {
    const query = e.request.url.query();
    const photo = storage.image(root, folder, query.get("group"), query.get("name"), e.request.pathValue("photo"));
    const file = root.open(photo.path);
    try {
      if (!file.stat().mode().isRegular()) throw new NotFoundError("Photo not found.");
      e.response.header().set("Cache-Control", "private, no-store");
      e.response.header().set("X-Content-Type-Options", "nosniff");
      return e.stream(200, photo.mime, file);
    } finally { file.close(); }
  });
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/photo-folder/{id}", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const storage = require(__hooks + "/studio_photo_storage.js");
  const path = workflow.withRegistration(e.app, e.request.pathValue("id"), (tx, record) => {
    const account = workflow.staff(tx, e.auth, ["admin", "photographer", "chooser"]);
    const chooser = account.getString("role") === "chooser";
    if (chooser && !require(__hooks + "/studio_photo_selection.js").canChoose(record)) {
      throw new ApiError(409, "This client has no photos to choose from yet.");
    }
    const folder = storage.photoFolder(tx, record);
    if (chooser) return storage.displayPath(folder);
    try { storage.provision(folder); } catch (_) {
      throw new ApiError(503, "The photo folder could not be created. Check the server's photo storage.");
    }
    if (record.getString("photo_folder") !== folder) {
      storage.setFolder(record, folder);
      tx.save(record);
    }
    return storage.displayPath(folder);
  });
  return e.json(200, { path });
}, $apis.requireAuth("users"));
