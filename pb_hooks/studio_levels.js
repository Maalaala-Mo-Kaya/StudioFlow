// Packages for some school levels only (College, Senior High, or any level the schools have).
//
// Levels are per school ("College" at two schools are two records), so a package names level
// *kinds*: the level's name made comparable (studio_levels.levelKey, mirrored in
// src/utils/levelKinds.ts). "College" → college, "Senior High School" / "SHS" / "Grade 12" → shs,
// anything else its own name in lower case ("elementary", "graduate school").
// packages.levels / add_ons.levels = [] (or missing) means every level. An add-on with levels is for
// school clients of those levels only (its price is set for them), never for walk-in clients.

function levelKey(name) {
  const key = String(name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!key) return "";
  if (key === "college" || key === "tertiary") return "college";
  if (/^(?:senior high(?: school)?(?: shs)?|shs)(?: (?:grade )?(?:11|12))?$/.test(key) || /^grade (?:11|12)$/.test(key)) return "shs";
  return key;
}

/**
 * Whether two level names mean the same level at one school ("College" / "Tertiary"). "Grade 11" and
 * "Grade 12" are both Senior High but are two levels: different grade numbers never clash.
 */
function sameLevel(a, b) {
  const key = levelKey(a);
  if (!key || key !== levelKey(b)) return false;
  const grade = (name) => (String(name).match(/\d+/) || [])[0];
  return !grade(a) || !grade(b) || grade(a) === grade(b);
}

/** The level kinds a package (or add-on) is for ([] = every level). */
function packageLevels(pkg) {
  let value = [];
  try { value = JSON.parse(pkg.getString("levels") || "[]"); } catch (_) { value = []; }
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item) : [];
}

/** Cleans what an admin sends: unique level keys, at most 20; none for walk-in-only packages. */
function cleanLevels(value, clientKind) {
  if (clientKind === "walkin") return [];
  const list = Array.isArray(value) ? value : [];
  const keys = [];
  for (const item of list) {
    const key = levelKey(item);
    if (key && key.length <= 60 && !keys.includes(key)) keys.push(key);
  }
  return keys.slice(0, 20);
}

/** The level kinds the kiosk doesn't take right now (studio_settings.kiosk_levels_off). */
function levelsOff(app) {
  const settings = app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
  if (!settings) return [];
  let value = [];
  try { value = JSON.parse(settings.getString("kiosk_levels_off") || "[]"); } catch (_) { value = []; }
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item) : [];
}

/** Cleans a package record's levels before it is saved. */
function cleanRecord(record) {
  let value = [];
  try { value = JSON.parse(record.getString("levels") || "[]"); } catch (_) { value = []; }
  record.set("levels", cleanLevels(value, record.getString("client_kind")));
}

/** The level kind of a school level record ("" when there is none). */
function kindOf(app, levelId) {
  if (!levelId) return "";
  try { return levelKey(app.findRecordById("levels", levelId).getString("name")); } catch (_) { return ""; }
}

/** Whether `pkg` is offered to a client of school level `levelId` (true when the package has no levels). */
function offeredToLevel(app, pkg, levelId) {
  const levels = packageLevels(pkg);
  if (!levels.length) return true;
  let level = null;
  try { level = app.findRecordById("levels", levelId); } catch (_) { return false; }
  return levels.includes(levelKey(level.getString("name")));
}

/** "College or Senior High": the names of a package's levels, for messages. */
function levelNames(app, keys) {
  const names = new Map();
  for (const record of app.findAllRecords("levels")) {
    const key = levelKey(record.getString("name"));
    if (keys.includes(key) && !names.has(key)) names.set(key, record.getString("name").trim());
  }
  return keys.map((key) => names.get(key) || key).join(" or ");
}

module.exports = { cleanLevels, cleanRecord, kindOf, levelKey, levelNames, levelsOff, offeredToLevel, packageLevels, sameLevel };
