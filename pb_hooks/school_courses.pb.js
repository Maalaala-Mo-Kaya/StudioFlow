/// <reference path="../pb_data/types.d.ts" />

routerAdd("POST", "/api/studioflow/school-courses", (e) => {
  if (e.auth.getString("role") !== "admin" || e.auth.getBool("disabled")) {
    throw new ForbiddenError("Only administrators can assign school courses.");
  }

  const input = new DynamicModel({ schoolId: "", levelId: "", levelName: "", courseId: "", name: "", code: "" });
  e.bindBody(input);
  const cleanName = (value) => value.trim().replace(/\s+/g, " ");
  const nameKey = (value) => cleanName(value).toLowerCase();
  const name = cleanName(input.name);
  const code = input.code.trim().toUpperCase();
  // levelId picks an existing level (any school's, used as a template); levelName adds a new
  // level such as "Elementary" or "Graduate School" to the school.
  const newLevelName = cleanName(input.levelName);
  if (!input.schoolId || (!input.levelId && !newLevelName)) {
    throw new BadRequestError("Choose a school and academic level.");
  }
  if (newLevelName.length > 60) throw new BadRequestError("The academic level name is too long.");
  if (!name || (!input.courseId && !code)) {
    throw new BadRequestError("Enter a course name and code, or select an existing course.");
  }

  let assignment;
  e.app.runInTransaction((tx) => {
    const [school] = tx.findRecordsByFilter("organizations", "id = {:id}", "", 1, 0, { id: input.schoolId });
    const [template] = input.levelId
      ? tx.findRecordsByFilter("levels", "id = {:id}", "", 1, 0, { id: input.levelId })
      : [null];
    if (!school || (input.levelId && !template)) {
      throw new BadRequestError("Choose an available school and academic level.");
    }
    let course;
    if (input.courseId) {
      const matches = tx.findRecordsByFilter("courses", "id = {:id}", "", 1, 0, { id: input.courseId });
      course = matches[0];
      if (!course || nameKey(course.getString("name")) !== nameKey(name) || course.getString("code").trim().toUpperCase() !== code) {
        throw new BadRequestError("The selected course no longer matches these details. Refresh the catalog and select it again.");
      }
    } else {
      // Match manually entered text against the current catalog in the write transaction.
      // JS normalization also handles whitespace and case in legacy names beyond SQLite's ASCII lower().
      const catalog = tx.findAllRecords("courses");
      course = catalog.find((record) => record.getString("code").trim().toUpperCase() === code);
      if (course && nameKey(course.getString("name")) !== nameKey(name)) {
        throw new BadRequestError("This course code already belongs to a different course name.");
      }
      if (!course) {
        const sameName = catalog.filter((record) => nameKey(record.getString("name")) === nameKey(name));
        if (sameName.length === 1 && !sameName[0].getString("code").trim()) {
          course = sameName[0];
        } else if (sameName.length) {
          throw new BadRequestError("This course name already exists. Select it from the suggestions to reuse it.");
        }
      }
    }

    const levelName = template ? template.getString("name") : newLevelName;
    if (course) {
      const existing = tx.findRecordsByFilter(
        "school_courses", "school_id = {:school} && course_id = {:course}", "", 1, 0,
        { school: school.id, course: course.id },
      );
      if (existing.length) throw new BadRequestError("This course is already assigned to the selected school.");
      const assignedLevels = arrayOf(new DynamicModel({ name: "" }));
      tx.db().newQuery(
        "SELECT DISTINCT levels.name FROM school_courses JOIN levels ON levels.id = school_courses.level WHERE course_id = {:course}",
      ).bind({ course: course.id }).all(assignedLevels);
      // The same level under another name counts (College / Tertiary, SHS / Grade 12), as for packages.
      const { levelKey } = require(__hooks + "/studio_levels.js");
      if (assignedLevels.length && !assignedLevels.some((level) => levelKey(level.name) === levelKey(levelName))) {
        throw new BadRequestError("This course is not available for the selected academic level.");
      }
    } else {
      course = new Record(tx.findCollectionByNameOrId("courses"), { name, code });
      tx.save(course);
    }

    let level = template;
    if (!template || template.getString("organization") !== school.id) {
      const schoolLevels = tx.findRecordsByFilter(
        "levels", "organization = {:school}", "order,id", 0, 0, { school: school.id },
      );
      const localLevel = schoolLevels.find((record) => nameKey(record.getString("name")) === nameKey(levelName));
      // A brand-new level goes after the school's existing ones.
      const order = template ? template.getInt("order")
        : schoolLevels.reduce((max, record) => Math.max(max, record.getInt("order")), 0) + 1;
      if (localLevel && localLevel.getBool("no_course")) {
        throw new BadRequestError(`${localLevel.getString("name")} has no courses: its students pick only a section.`);
      }
      const twin = !localLevel && schoolLevels.find((record) =>
        require(__hooks + "/studio_levels.js").sameLevel(record.getString("name"), levelName));
      if (twin) {
        throw new BadRequestError(`This school already has that level: ${twin.getString("name")}. Add the course there.`);
      }
      level = localLevel || new Record(tx.findCollectionByNameOrId("levels"), {
        organization: school.id, name: levelName, order,
      });
      if (!localLevel) tx.save(level);
    }

    assignment = new Record(tx.findCollectionByNameOrId("school_courses"), {
      school_id: school.id, course_id: course.id, level: level.id,
    });
    tx.save(assignment);
  });
  return e.json(201, assignment);
}, $apis.requireAuth("users"));

// The sections of a course at a school and level (studio_sections.js): the kiosk lists them, so every
// client of a section is filed the same way in FOR EDITS. Admin only; registrations keep theirs.
routerAdd("POST", "/api/studioflow/school-courses/{id}/sections", (e) => {
  if (e.auth.getString("role") !== "admin" || e.auth.getBool("disabled")) {
    throw new ForbiddenError("Only administrators can set the sections of a course.");
  }
  const body = e.requestInfo().body || {};
  const sections = require(__hooks + "/studio_sections.js").cleanList(body.sections);
  let assignment;
  try { assignment = e.app.findRecordById("school_courses", e.request.pathValue("id")); } catch (_) {
    throw new NotFoundError("This course is no longer assigned to the school.");
  }
  assignment.set("sections", sections);
  e.app.save(assignment);
  return e.json(200, assignment);
}, $apis.requireAuth("users"));

// A school that job orders or roster entries point at stays: deleting it would blank their school (and
// cascade away its levels). Archiving (Active off) is the way to stop offering it.
onRecordDeleteRequest((e) => {
  const count = (table) => {
    const row = new DynamicModel({ n: 0 });
    e.app.db().newQuery("SELECT COUNT(*) AS n FROM " + table + " WHERE organization = {:id}").bind({ id: e.record.id }).one(row);
    return row.n;
  };
  const orders = count("registrations");
  const roster = count("master_lists");
  if (orders || roster) {
    const what = orders ? `${orders} job order${orders === 1 ? "" : "s"}` : `${roster} master roster entr${roster === 1 ? "y" : "ies"}`;
    throw new ApiError(409, `Cannot delete ${e.record.getString("name")}: it has ${what}. Archive it instead (click Active).`);
  }
  return e.next();
}, "organizations");

// Remove a level from its school (Schools & Courses → Levels & courses). Its course links go with it.
// Refused while a job order or a roster still points at the level, so nothing sold or listed loses it.
routerAdd("POST", "/api/studioflow/levels/{id}/remove", (e) => {
  if (e.auth.getString("role") !== "admin" || e.auth.getBool("disabled")) {
    throw new ForbiddenError("Only administrators can remove a level.");
  }
  let level;
  try { level = e.app.findRecordById("levels", e.request.pathValue("id")); } catch (_) {
    throw new NotFoundError("This level no longer exists.");
  }
  const count = (table) => {
    const row = new DynamicModel({ n: 0 });
    e.app.db().newQuery("SELECT COUNT(*) AS n FROM " + table + " WHERE level = {:level}")
      .bind({ level: level.id }).one(row);
    return row.n;
  };
  const orders = count("registrations");
  if (orders > 0) {
    throw new BadRequestError("Cannot remove " + level.getString("name") + ": " + orders + " job order" + (orders === 1 ? "" : "s") + " use it. Rename it instead, or remove its courses so students can no longer pick it.");
  }
  const roster = count("master_lists");
  if (roster > 0) {
    throw new BadRequestError("Cannot remove " + level.getString("name") + ": " + roster + " master roster entr" + (roster === 1 ? "y uses" : "ies use") + " it. Delete those first.");
  }
  e.app.runInTransaction((tx) => {
    for (const link of tx.findRecordsByFilter("school_courses", "level = {:level}", "", 0, 0, { level: level.id })) tx.delete(link);
    tx.delete(tx.findRecordById("levels", level.id));
  });
  return e.json(200, { removed: level.id });
}, $apis.requireAuth("users"));

// A level with no courses (Elementary, Junior High…) can't be made by adding its first course, so it
// is added here. Admin only.
routerAdd("POST", "/api/studioflow/levels", (e) => {
  if (e.auth.getString("role") !== "admin" || e.auth.getBool("disabled")) {
    throw new ForbiddenError("Only administrators can add a level.");
  }
  const body = e.requestInfo().body || {};
  const name = String(body.name || "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 60) throw new BadRequestError("Enter the level name, up to 60 characters.");
  let level;
  e.app.runInTransaction((tx) => {
    const [school] = tx.findRecordsByFilter("organizations", "id = {:id}", "", 1, 0, { id: String(body.schoolId || "") });
    if (!school) throw new BadRequestError("Choose an available school.");
    const levels = tx.findRecordsByFilter("levels", "organization = {:school}", "order,id", 0, 0, { school: school.id });
    const { sameLevel } = require(__hooks + "/studio_levels.js");
    const twin = levels.find((item) => item.getString("name").trim().toLowerCase() === name.toLowerCase()
      || sameLevel(item.getString("name"), name));
    if (twin) throw new BadRequestError(`This school already has that level: ${twin.getString("name")}.`);
    level = new Record(tx.findCollectionByNameOrId("levels"), {
      organization: school.id, name, no_course: true,
      order: levels.reduce((max, record) => Math.max(max, record.getInt("order")), 0) + 1,
    });
    tx.save(level);
  });
  return e.json(201, level);
}, $apis.requireAuth("users"));

// A level's name, whether its students pick a course, and the sections of one that has none. Admin only.
routerAdd("POST", "/api/studioflow/levels/{id}/settings", (e) => {
  if (e.auth.getString("role") !== "admin" || e.auth.getBool("disabled")) {
    throw new ForbiddenError("Only administrators can change a level.");
  }
  const body = e.requestInfo().body || {};
  let level;
  try { level = e.app.findRecordById("levels", e.request.pathValue("id")); } catch (_) {
    throw new NotFoundError("This level no longer exists.");
  }
  if (typeof body.noCourse === "boolean") {
    if (body.noCourse && e.app.findRecordsByFilter("school_courses", "level = {:level}", "", 1, 0, { level: level.id }).length) {
      throw new BadRequestError("Remove this level's courses first.");
    }
    level.set("no_course", body.noCourse);
  }
  if (body.sections !== undefined) level.set("sections", require(__hooks + "/studio_sections.js").cleanList(body.sections));
  e.app.runInTransaction((tx) => {
    if (body.name !== undefined) {
      const { levelKey, sameLevel } = require(__hooks + "/studio_levels.js");
      const name = String(body.name).trim().replace(/\s+/g, " ");
      if (!levelKey(name) || name.length > 60) throw new BadRequestError("Enter the level name, up to 60 characters.");
      const school = level.getString("organization");
      const others = tx.findRecordsByFilter("levels", "organization = {:school} && id != {:id}", "", 0, 0, { school, id: level.id });
      // A pair that already clashed (made before this rule) may still have its capitals fixed.
      const taken = others.find((other) => other.getString("name").trim().toLowerCase() === name.toLowerCase()
        || (sameLevel(other.getString("name"), name) && !sameLevel(other.getString("name"), level.getString("name"))));
      if (taken) throw new BadRequestError("This school already has that level: " + taken.getString("name") + ".");
      // School mode lists a school's levels by kind: a new kind takes the old one's place there.
      const before = levelKey(level.getString("name"));
      const after = levelKey(name);
      if (before !== after) {
        const [settings] = tx.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0);
        const saved = settings && require(__hooks + "/studio_kiosk_schools.js").read(settings);
        if (saved?.levels[school]?.includes(before)) {
          // Another level of the old kind (Grade 12 beside Grade 11) stays listed.
          const kept = others.some((other) => levelKey(other.getString("name")) === before);
          saved.levels[school] = [...saved.levels[school].filter((key) => (key !== before || kept) && key !== after), after];
          settings.set("kiosk_schools", saved);
          tx.save(settings);
        }
      }
      level.set("name", name);
    }
    tx.save(level);
  });
  return e.json(200, level);
}, $apis.requireAuth("users"));
