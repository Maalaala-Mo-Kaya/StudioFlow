/// <reference path="../pb_data/types.d.ts" />

// The per-student school share (pb_hooks/studio_school_share.js):
// - organizations.share_per_student: pesos per student, set by the admin. Hidden, because schools are
//   publicly readable (the kiosk lists them).
// - expenses.share_key / share: a share payment is an ordinary expense that also keeps the school, the
//   pictorial day, the number of students and the rate.
migrate((app) => {
  const schools = app.findCollectionByNameOrId("organizations");
  schools.fields.add(new NumberField({ name: "share_per_student", hidden: true, min: 0, max: 100000 }));
  app.save(schools);

  const expenses = app.findCollectionByNameOrId("expenses");
  expenses.fields.add(new TextField({ name: "share_key", max: 60 }), new JSONField({ name: "share", maxSize: 2000 }));
  expenses.addIndex("idx_expenses_share", false, "`share_key`", "`share_key` != ''");
  app.save(expenses);
}, (app) => {
  const expenses = app.findCollectionByNameOrId("expenses");
  expenses.removeIndex("idx_expenses_share");
  expenses.fields.removeByName("share_key");
  expenses.fields.removeByName("share");
  app.save(expenses);
  const schools = app.findCollectionByNameOrId("organizations");
  schools.fields.removeByName("share_per_student");
  app.save(schools);
});
