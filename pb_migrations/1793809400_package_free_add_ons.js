/// <reference path="../pb_data/types.d.ts" />

// packages.free_add_ons: ids of the MUA add-ons that come free with the package (e.g. the grooming add-on
// for men, the makeup add-on for women, the automatic no-makeup add-on). Replaces the makeup_included
// switch. The add-on keeps its value on the order; the package price carries it (studio_pricing.markIncluded).
migrate((app) => {
  const packages = app.findCollectionByNameOrId("packages");
  if (!packages.fields.getByName("free_add_ons")) packages.fields.add(new JSONField({ name: "free_add_ons", maxSize: 8192 }));
  packages.fields.removeByName("makeup_included");
  app.save(packages);
}, (app) => {
  const packages = app.findCollectionByNameOrId("packages");
  packages.fields.removeByName("free_add_ons");
  app.save(packages);
});
