// School mode (was "Today's school(s)"): studio_settings.kiosk_schools = { ids, at, levels, walkin }.
// While ids are set, the registration catalog offers only those schools and a guest can register for no
// other. `levels` = { <school id>: [level kinds] } limits a school to those level kinds (no entry = all of
// its levels; School mode then ignores the global kiosk_levels_off for it). `walkin` keeps the Walk-in
// card on while School mode is on (off by default: the mode is for those schools only).
// An archived or deleted school stays in the list on purpose: a list with no usable school means no
// school at the kiosk, never silently every school again.

function read(record) {
  let value = null;
  try { value = JSON.parse(record.getString("kiosk_schools") || "null"); } catch (_) { value = null; }
  const ids = value && Array.isArray(value.ids) ? value.ids.filter((id) => typeof id === "string" && id) : [];
  const unique = [...new Set(ids)].slice(0, 50);
  const { cleanLevels } = require(__hooks + "/studio_levels.js");
  const levels = {};
  const given = value && value.levels && typeof value.levels === "object" && !Array.isArray(value.levels) ? value.levels : {};
  for (const id of unique) {
    const keys = cleanLevels(given[id], "school");
    if (keys.length) levels[id] = keys;
  }
  return { ids: unique, at: String((value && value.at) || ""), levels, walkin: !!(value && value.walkin) };
}

function settingsOf(app) {
  return app.findRecordsByFilter("studio_settings", "key = 'main'", "", 1, 0)[0];
}

/**
 * School mode as saved, or null while it is off. It also does nothing while School / Graduation is
 * switched off: it would hide Walk-in too and leave the kiosk taking nobody. The saved schools stay.
 */
function mode(app) {
  const settings = settingsOf(app);
  const value = settings && settings.getBool("school_enabled") ? read(settings) : null;
  return value && value.ids.length ? value : null;
}

/** The ids the kiosk is limited to, or null when it takes every school. */
function limit(app) {
  const current = mode(app);
  return current ? new Set(current.ids) : null;
}

/**
 * Whether the kiosk takes this level kind at this school. School mode's own list for the school wins;
 * otherwise the global switches (kiosk_levels_off) apply, as before School mode had levels.
 */
function levelAllowed(app, schoolId, key) {
  const own = (mode(app)?.levels || {})[schoolId];
  if (own) return own.includes(key);
  return !require(__hooks + "/studio_levels.js").levelsOff(app).includes(key);
}

/** Whether Walk-in is offered at the kiosk: its own switch, and School mode's Walk-in choice while on. */
function walkinShown(app) {
  const settings = settingsOf(app);
  if (!settings || !settings.getBool("walkin_enabled")) return false;
  const current = mode(app);
  return !current || current.walkin;
}

module.exports = { limit, read, mode, levelAllowed, walkinShown };
