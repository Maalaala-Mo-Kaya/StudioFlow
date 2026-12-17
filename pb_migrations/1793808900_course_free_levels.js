/// <reference path="../pb_data/types.d.ts" />

// Levels whose students pick only a section: levels.no_course, and the level's own section list
// (levels.sections), since those students have no course to hang it on. false (every level until the
// admin unticks "Students pick a ...") = students pick a course, strand or grade, as before.
migrate((app) => {
  const levels = app.findCollectionByNameOrId("levels");
  if (!levels.fields.getByName("no_course")) levels.fields.add(new BoolField({ name: "no_course" }));
  if (!levels.fields.getByName("sections")) levels.fields.add(new JSONField({ name: "sections", maxSize: 16384 }));
  app.save(levels);
}, (app) => {
  const levels = app.findCollectionByNameOrId("levels");
  levels.fields.removeByName("no_course");
  levels.fields.removeByName("sections");
  app.save(levels);
});
