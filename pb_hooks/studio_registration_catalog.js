// Bump when the deployed public form's requirements or built-in terms change.
const FORM_REVISION = 13; // 13: a resubmit shows what was saved; 12: no past event date; 11: every free add-on of a package goes on the order; 10: makeup included in a package; 9: add-ons for one gender; 8: School mode (levels per school, Walk-in choice); 7: school-only packages and add-ons; 6: today's school(s); 5: levels with no course; 3: the section is required (picked from the course's sections when set); 4: add-ons priced at the counter
const TOPIC = "studioflow-registration-catalog";
const COLLECTIONS = ["packages", "add_ons", "organizations", "levels", "courses", "school_courses", "studio_settings", "session_types"];

function project(record, fields) {
  const values = record.publicExport();
  return Object.fromEntries(["id", ...fields].map((field) => [field, values[field]]));
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function configuration(app) {
  const workflow = require(__hooks + "/studio_workflow.js");
  const list = (collection, filter, sort) => app.findRecordsByFilter(collection, filter, sort, 0, 0);
  // Items for some schools only are offered just for today's school(s); none on All schools.
  const schoolOffer = require(__hooks + "/studio_school_offer.js");
  const today = require(__hooks + "/studio_kiosk_schools.js").limit(app);
  const sellable = (collection, source, fields) => list(collection, "is_active = true", "created,id")
    .filter((item) => {
      const ids = schoolOffer.schoolsOf(item);
      return !ids.length || (!!today && ids.some((id) => today.has(id)));
    })
    .map((item) => ({ ...project(item, fields), requires_mua: !!workflow.serviceRequirement(item, source) }));
  const settings = list("studio_settings", "key = 'main'", "id")[0];
  // School levels the kiosk doesn't take right now (Admin → Client Types & Sessions): their levels,
  // and schools left with no level on, are not offered.
  const levelRules = require(__hooks + "/studio_levels.js");
  const off = new Set(levelRules.levelsOff(app));
  // School mode (studio_kiosk_schools.js): a school with its own level list takes just those kinds
  // (the global switches don't apply to it); the others follow the global switches.
  const schoolMode = require(__hooks + "/studio_kiosk_schools.js").mode(app);
  const levelOpen = (level) => {
    const key = levelRules.levelKey(level.name);
    const own = schoolMode?.levels?.[level.organization];
    return own ? own.includes(key) : !off.has(key);
  };
  // School mode: only its schools are offered.
  const allSchools = list("organizations", "is_active = true", "name,id")
    .map((record) => project(record, today ? ["name", "code", "is_active", "own_packages_only"] : ["name", "code", "is_active"]))
    .filter((school) => !today || today.has(school.id));
  const activeSchools = new Set(allSchools.map(({ id }) => id));
  const levelsOn = list("levels", "", "order,name,id").map((record) => ({
    ...project(record, ["name", "organization", "no_course"]), sections: require(__hooks + "/studio_sections.js").listOf(record),
  }))
    .filter((level) => activeSchools.has(level.organization) && levelOpen(level));
  const openLevels = new Set(levelsOn.map(({ id }) => id));
  const courses = new Map(list("courses", "", "name,id").map((record) => [record.id, project(record, ["name", "code"])]));
  const schoolCourses = list("school_courses", "", "course_id.name,id").map((record) => {
    const assignment = project(record, ["school_id", "level", "course_id"]);
    assignment.sections = require(__hooks + "/studio_sections.js").listOf(record);
    return { ...assignment, expand: { course_id: courses.get(assignment.course_id) } };
  }).filter((assignment) => activeSchools.has(assignment.school_id) && openLevels.has(assignment.level) && assignment.expand.course_id);
  // Only levels with a course (or that have none to pick: no_course), and schools with such a level: a student who picks a level
  // with nothing to choose under it would be stuck (Admin → Schools & Courses says so on the school).
  const taught = new Set(schoolCourses.map((assignment) => assignment.level));
  const levels = levelsOn.filter((level) => level.no_course || taught.has(level.id));
  const organizations = allSchools.filter((school) => levels.some((level) => level.organization === school.id));

  // The level kinds at the active schools (studio_levels.js) that are on, in the schools' level order,
  // each named as most schools name it: the kiosk asks "College or Senior High?" with these.
  const kinds = new Map();
  for (const level of levels) {
    const key = levelRules.levelKey(level.name);
    if (!key) continue;
    if (!kinds.has(key)) kinds.set(key, { key, names: new Map() });
    const names = kinds.get(key).names;
    const name = String(level.name).trim();
    names.set(name, (names.get(name) || 0) + 1);
  }
  const levelKinds = [...kinds.values()].map(({ key, names }) => ({
    key, label: [...names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
  }));

  const data = {
    // Today's school has nothing to offer (archived, or no courses yet): no school card at all.
    schoolEnabled: (settings ? settings.getBool("school_enabled") : true) && (!today || organizations.length > 0),
    kioskSchools: !!today,
    // School mode hides Walk-in unless the admin kept it on (studio_kiosk_schools.js walkinShown).
    walkinEnabled: !!settings?.getBool("walkin_enabled") && (!schoolMode || schoolMode.walkin),
    walkinTerms: settings ? workflow.json(settings, "walkin_terms") : null,
    organizations,
    levels,
    levelKinds,
    schoolCourses,
    sessionTypes: list("session_types", "is_active = true", "order,name,id")
      .map((record) => project(record, ["name", "code", "on_location", "is_active"])),
    packages: sellable("packages", "package", [
      "collectionId", "collectionName", "name", "code", "amount", "description", "tagline", "client_kind",
      "inclusions", "freebies", "option_groups", "photo_selection_limit", "free_add_ons", "structure", "photos", "is_active", "levels", "schools",
    ]),
    addOns: sellable("add_ons", "add_on", [
      "name", "code", "amount", "client_kind", "default_when_no_mua", "catalog_item", "revenue_category", "is_active", "levels", "counter_priced", "schools", "gender",
    ]),
  };
  return { ...data, version: $security.sha256(JSON.stringify(canonical([FORM_REVISION, data]))) };
}

module.exports = { configuration, COLLECTIONS, TOPIC };
