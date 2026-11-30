/// <reference path="../pb_data/types.d.ts" />

// Photo Floor: every filed shot gets a name of its own and goes to the client it was taken of.
//
// shot_origins now records RAW files too, and for each filed file:
// - kind: "photo" or "raw".
// - stem: the file name without its shot type label and extension, lower case. No two shots of a
//   client share a stem (the import adds _2, _3… when two cameras use the same file number), so a
//   photo and its RAW twin are matched exactly and a new shot never takes over a deleted one's owner.
// - file: the name it was filed under. source_name: the camera's own file name (stem, lower case),
//   used to give a RAW the same name as its photo when they arrive one after the other.
// - fingerprint: size + hash of the start and end of the file. The same file sent again (Photo
//   Sender and Auto-send both on, a card picked again) is recognised and kept once.
//
// camera_stations (server-owned, hidden):
// - link_log: [{ at, reg, started, task, photographer }] each time the camera's client changes
//   (reg "" = no client), so a shot goes to the client that was linked when it was taken.
// - shot_type_log: [{ at, code }] each change of the camera's shot type, so a shot gets the type
//   that was on when it was taken.
migrate((app) => {
  const origins = app.findCollectionByNameOrId("shot_origins");
  const add = (field) => { if (!origins.fields.getByName(field.name)) origins.fields.add(field); };
  add(new TextField({ name: "kind", max: 10 }));
  add(new TextField({ name: "stem", max: 300 }));
  add(new TextField({ name: "file", max: 300 }));
  add(new TextField({ name: "source_name", max: 300 }));
  add(new TextField({ name: "fingerprint", max: 100 }));
  add(new NumberField({ name: "size", onlyInt: true, min: 0 }));
  origins.addIndex("idx_shot_origins_fingerprint", false, "registration, fingerprint", "");
  origins.addIndex("idx_shot_origins_stem", false, "registration, stem", "");
  app.save(origins);

  const stations = app.findCollectionByNameOrId("camera_stations");
  for (const name of ["link_log", "shot_type_log"]) {
    if (!stations.fields.getByName(name)) stations.fields.add(new JSONField({ name, hidden: true, maxSize: 200000 }));
  }
  app.save(stations);
}, (app) => {
  const origins = app.findCollectionByNameOrId("shot_origins");
  origins.removeIndex("idx_shot_origins_fingerprint");
  origins.removeIndex("idx_shot_origins_stem");
  for (const name of ["kind", "stem", "file", "source_name", "fingerprint", "size"]) origins.fields.removeByName(name);
  app.save(origins);
  const stations = app.findCollectionByNameOrId("camera_stations");
  for (const name of ["link_log", "shot_type_log"]) stations.fields.removeByName(name);
  app.save(stations);
});
