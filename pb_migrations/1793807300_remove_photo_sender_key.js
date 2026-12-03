/// <reference path="../pb_data/types.d.ts" />

// The installed Photo Sender was removed: the Photo Floor page's Auto-send sends the shots with the
// photographer's login. camera_stations.sender_key (its camera key, migration 1793805600) is dropped.
migrate((app) => {
  const stations = app.findCollectionByNameOrId("camera_stations");
  if (stations.fields.getByName("sender_key")) {
    stations.fields.removeByName("sender_key");
    app.save(stations);
  }
}, (app) => {
  const stations = app.findCollectionByNameOrId("camera_stations");
  if (!stations.fields.getByName("sender_key")) {
    stations.fields.add(new TextField({ name: "sender_key", hidden: true, max: 100 }));
    app.save(stations);
  }
});
