/// <reference path="../pb_data/types.d.ts" />

// Client names are saved in CAPITALS (registration_validation.pb.js does it on every create and
// edit from now on). This turns the names already saved into capitals too, so the lists, receipts,
// Excel files and folders show every client the same way. JavaScript's toUpperCase is used, not
// SQLite's upper(), which leaves letters such as ñ as they are. Written with SQL, so no record hook
// (and no workflow check) runs for it. The old spelling can't be told apart afterwards: the down
// step leaves the names as they are.
migrate((app) => {
  const rows = arrayOf(new DynamicModel({ id: "", family_name: "", given_name: "", middle_name: "" }));
  app.db().newQuery("SELECT id, family_name, given_name, middle_name FROM registrations").all(rows);
  for (const row of rows) {
    const next = {
      family_name: String(row.family_name || "").toUpperCase(),
      given_name: String(row.given_name || "").toUpperCase(),
      middle_name: String(row.middle_name || "").toUpperCase(),
    };
    if (next.family_name === row.family_name && next.given_name === row.given_name && next.middle_name === row.middle_name) continue;
    app.db().newQuery(`UPDATE registrations SET family_name = {:family}, given_name = {:given}, middle_name = {:middle}
      WHERE id = {:id}`).bind({ id: row.id, family: next.family_name, given: next.given_name, middle: next.middle_name }).execute();
  }
}, () => {
  // The old spelling is not kept: nothing to undo.
});
