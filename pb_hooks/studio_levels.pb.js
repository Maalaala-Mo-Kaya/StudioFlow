/// <reference path="../pb_data/types.d.ts" />
// packages.levels and add_ons.levels (rules in studio_levels.js): cleaned on every admin save; none on
// walk-in-only packages or add-ons.
// (Each handler runs in its own scope, so the rule is loaded inside it.)
onRecordCreateRequest((e) => {
  require(__hooks + "/studio_levels.js").cleanRecord(e.record);
  e.next();
}, "packages", "add_ons");
onRecordUpdateRequest((e) => {
  require(__hooks + "/studio_levels.js").cleanRecord(e.record);
  e.next();
}, "packages", "add_ons");

// Admin → Client Types & Sessions → School levels at the kiosk: level kinds switched off, cleaned.
onRecordUpdateRequest((e) => {
  let value = [];
  try { value = JSON.parse(e.record.getString("kiosk_levels_off") || "[]"); } catch (_) { value = []; }
  e.record.set("kiosk_levels_off", require(__hooks + "/studio_levels.js").cleanLevels(value, "school"));
  e.next();
}, "studio_settings");
