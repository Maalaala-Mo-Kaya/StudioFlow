/// <reference path="../pb_data/types.d.ts" />

// packages.levels: the school level kinds a package is for (pb_hooks/studio_levels.js), e.g.
// ["shs"] or ["college"]. Empty = every level (all packages so far). The kiosk asks the client's
// level first when the levels have different packages, and the server refuses a package not for
// the client's level.
migrate((app) => {
  const packages = app.findCollectionByNameOrId("packages");
  if (!packages.fields.getByName("levels")) packages.fields.add(new JSONField({ name: "levels", maxSize: 4096 }));
  app.save(packages);
}, (app) => {
  const packages = app.findCollectionByNameOrId("packages");
  packages.fields.removeByName("levels");
  app.save(packages);
});
