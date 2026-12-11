/// <reference path="../pb_data/types.d.ts" />

// Wages (pb_hooks/studio_wages.js):
// - wage_workers: the admin's staff list, each with a daily rate; turned off instead of deleted once paid.
// - expenses.worker / expenses.wage: a wage payment is an ordinary expense (so totals, the day close and
//   the Excel files count it) that also keeps who was paid and the days, rate, allowance and deduction.
migrate((app) => {
  const staff = "@request.auth.disabled = false && (@request.auth.role = 'admin' || @request.auth.role = 'cashier')";
  const admin = "@request.auth.disabled = false && @request.auth.role = 'admin'";
  const workers = new Collection({
    name: "wage_workers", type: "base",
    listRule: staff, viewRule: staff, createRule: admin, updateRule: admin, deleteRule: admin,
  });
  workers.fields.add(
    new TextField({ name: "name", required: true, max: 80 }),
    new NumberField({ name: "daily_rate", required: true, min: 0, max: 100000 }),
    new BoolField({ name: "is_active" }),
    new AutodateField({ name: "created", onCreate: true }),
    new AutodateField({ name: "updated", onCreate: true, onUpdate: true }),
  );
  workers.addIndex("idx_wage_workers_name", true, "LOWER(TRIM(`name`))", "");
  app.save(workers);

  const expenses = app.findCollectionByNameOrId("expenses");
  expenses.fields.add(new TextField({ name: "worker", max: 30 }), new JSONField({ name: "wage", maxSize: 2000 }));
  expenses.addIndex("idx_expenses_worker", false, "`worker`", "`worker` != ''");
  app.save(expenses);
}, (app) => {
  const expenses = app.findCollectionByNameOrId("expenses");
  expenses.removeIndex("idx_expenses_worker");
  expenses.fields.removeByName("worker");
  expenses.fields.removeByName("wage");
  app.save(expenses);
  app.delete(app.findCollectionByNameOrId("wage_workers"));
});
