/// <reference path="../pb_data/types.d.ts" />

// Packages and add-ons made for some schools only: packages.schools / add_ons.schools (school ids;
// empty = every school), and organizations.own_packages_only (the school gets no general packages).
// Rules in pb_hooks/studio_school_offer.js.
migrate((app) => {
  for (const name of ["packages", "add_ons"]) {
    const collection = app.findCollectionByNameOrId(name);
    if (!collection.fields.getByName("schools")) collection.fields.add(new JSONField({ name: "schools", maxSize: 4096 }));
    app.save(collection);
  }
  const schools = app.findCollectionByNameOrId("organizations");
  if (!schools.fields.getByName("own_packages_only")) schools.fields.add(new BoolField({ name: "own_packages_only" }));
  app.save(schools);
}, (app) => {
  for (const [name, field] of [["packages", "schools"], ["add_ons", "schools"], ["organizations", "own_packages_only"]]) {
    const collection = app.findCollectionByNameOrId(name);
    collection.fields.removeByName(field);
    app.save(collection);
  }
});
