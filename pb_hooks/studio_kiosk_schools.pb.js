/// <reference path="../pb_data/types.d.ts" />
// Saving School mode (studio_kiosk_schools.js) cleans it (schools, their levels, Walk-in) and stamps when it was set.
onRecordUpdateRequest((e) => {
  if (Object.hasOwn(e.requestInfo().body || {}, "kiosk_schools")) {
    const { ids, levels, walkin } = require(__hooks + "/studio_kiosk_schools.js").read(e.record);
    // Off (no schools): nothing else is kept.
    e.record.set("kiosk_schools", ids.length
      ? { ids, at: new Date().toISOString(), levels, walkin }
      : { ids, at: "" });
  }
  e.next();
}, "studio_settings");

// Packages and add-ons for some schools only (studio_school_offer.js), cleaned on every admin save.
onRecordCreateRequest((e) => {
  require(__hooks + "/studio_school_offer.js").cleanRecord(e.record);
  if (e.record.collection().name === "packages") require(__hooks + "/studio_pricing.js").cleanFreeAddOns(e.app, e.record);
  e.next();
}, "packages", "add_ons");
onRecordUpdateRequest((e) => {
  require(__hooks + "/studio_school_offer.js").cleanRecord(e.record);
  if (e.record.collection().name === "packages") require(__hooks + "/studio_pricing.js").cleanFreeAddOns(e.app, e.record);
  e.next();
}, "packages", "add_ons");
