/// <reference path="../pb_data/types.d.ts" />
// Saving today's school(s) (studio_kiosk_schools.js) cleans the list and stamps when it was set.
onRecordUpdateRequest((e) => {
  if (Object.hasOwn(e.requestInfo().body || {}, "kiosk_schools")) {
    const { ids } = require(__hooks + "/studio_kiosk_schools.js").read(e.record);
    e.record.set("kiosk_schools", { ids, at: ids.length ? new Date().toISOString() : "" });
  }
  e.next();
}, "studio_settings");

// Packages and add-ons for some schools only (studio_school_offer.js), cleaned on every admin save.
onRecordCreateRequest((e) => {
  require(__hooks + "/studio_school_offer.js").cleanRecord(e.record);
  e.next();
}, "packages", "add_ons");
onRecordUpdateRequest((e) => {
  require(__hooks + "/studio_school_offer.js").cleanRecord(e.record);
  e.next();
}, "packages", "add_ons");
