// Sections of a course (school_courses.sections, migration 1793807200), mirrored in
// src/utils/sections.ts. A school client must give their section: one of the course's sections when
// the admin set any (Schools & Courses), otherwise typed. Saved in CAPITALS, so "4a" and "4A" file
// into the same FOR EDITS folder (studio_edits.js).
const maxLength = 40;
const maxSections = 200;

/** "  4-a " → "4-A". */
function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().toUpperCase();
}

/** The admin's list, cleaned: capitals, no repeats, in the order given. Throws on a bad list. */
function cleanList(list) {
  if (!Array.isArray(list)) throw new BadRequestError("Send the sections as a list.");
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const name = clean(entry);
    if (!name || seen.has(name)) continue;
    if (name.length > maxLength) throw new BadRequestError(`Keep each section under ${maxLength} characters.`);
    if (/[<>:"/\\|?*\x00-\x1F]/.test(name)) throw new BadRequestError(`"${name}" can't be a folder name. Leave out < > : " / \\ | ? *`);
    seen.add(name);
    out.push(name);
  }
  if (out.length > maxSections) throw new BadRequestError(`A course can have up to ${maxSections} sections.`);
  return out;
}

function listOf(record) {
  try {
    const value = JSON.parse(record.getString("sections") || "[]");
    return Array.isArray(value) ? value.map(clean).filter(Boolean) : [];
  } catch (_) {
    return [];
  }
}

/** Whether students of this level have no course or strand to pick (levels.no_course). */
function courseFree(app, level) {
  if (!level) return false;
  try { return app.findRecordById("levels", level).getBool("no_course"); } catch (_) { return false; }
}

/**
 * The course's sections at this school and level, or the level's own when it has no courses
 * ([] = none set, or no such course).
 */
function sectionsFor(app, school, level, course) {
  if (courseFree(app, level)) return listOf(app.findRecordById("levels", level));
  if (!school || !level || !course) return [];
  const [assignment] = app.findRecordsByFilter("school_courses",
    "school_id = {:school} && level = {:level} && course_id = {:course}", "", 1, 0, { school, level, course });
  return assignment ? listOf(assignment) : [];
}

/**
 * Checks a school client's section and saves it as written in the course's list (or in capitals).
 * Returns the problem ("" = fine). Walk-in clients have none.
 */
function check(app, record) {
  if ((record.getString("client_kind") || "school") !== "school") {
    record.set("section", "");
    return "";
  }
  const section = clean(record.getString("section"));
  if (!section) return "Enter your section.";
  if (section.length > maxLength) return `Keep the section under ${maxLength} characters.`;
  if (/[<>:"/\\|?*\x00-\x1F]/.test(section)) return "Leave out < > : \" / \\ | ? * in the section.";
  const list = sectionsFor(app, record.getString("organization"), record.getString("level"), record.getString("course"));
  if (list.length && !list.includes(section)) return "Choose your section from the list.";
  record.set("section", section);
  return "";
}

module.exports = { check, clean, cleanList, courseFree, listOf, maxLength, sectionsFor };
