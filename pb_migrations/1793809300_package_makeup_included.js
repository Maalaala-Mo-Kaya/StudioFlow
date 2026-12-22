/// <reference path="../pb_data/types.d.ts" />

// packages.makeup_included: the package comes with one makeup service free (the client's gender decides
// which add-on, or the automatic no-makeup one). The value stays on the order's add-on line and is
// carved out of the package price into the MUA part (studio_pricing.markIncluded, studio_revenue.terms).
migrate((app) => {
  const packages = app.findCollectionByNameOrId("packages");
  if (!packages.fields.getByName("makeup_included")) packages.fields.add(new BoolField({ name: "makeup_included" }));
  app.save(packages);
}, (app) => {
  const packages = app.findCollectionByNameOrId("packages");
  packages.fields.removeByName("makeup_included");
  app.save(packages);
});
