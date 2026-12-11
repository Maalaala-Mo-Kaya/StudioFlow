/// <reference path="../pb_data/types.d.ts" />

// Cash taken from the cashier (pb_hooks/studio_cash_takes.js): someone takes money from the drawer
// (the owner, a family member, a worker). It is not an expense: it never counts against sales, it only
// lowers what the drawer should hold (`paid_from` 'drawer'; 'outside' = recorded by the admin for
// money that didn't come from a drawer). Numbered CT-000001, saved by the route only, never deleted;
// a mistake is voided with a reason and the row stays.
migrate((app) => {
  const own = "@request.auth.disabled = false && (@request.auth.role = 'admin' || (@request.auth.role = 'cashier' && recorded_by_id = @request.auth.id))";
  const takes = new Collection({
    name: "cash_takes", type: "base",
    listRule: own, viewRule: own, createRule: null, updateRule: null, deleteRule: null,
  });
  takes.fields.add(
    new TextField({ name: "take_no", required: true, max: 20 }),
    // Manila day the money was taken (YYYY-MM-DD).
    new TextField({ name: "taken_on", required: true, max: 10 }),
    new TextField({ name: "taken_by", required: true, max: 120 }),
    new TextField({ name: "reason", required: true, max: 200 }),
    new NumberField({ name: "amount", required: true }),
    new SelectField({ name: "paid_from", required: true, maxSelect: 1, values: ["drawer", "outside"] }),
    new TextField({ name: "recorded_by_id", required: true, max: 30 }),
    new TextField({ name: "recorded_by", max: 120 }),
    new TextField({ name: "recorded_role", max: 20 }),
    new BoolField({ name: "voided" }),
    new TextField({ name: "void_reason", max: 500 }),
    new TextField({ name: "voided_by", max: 120 }),
    new TextField({ name: "voided_at", max: 40 }),
    new TextField({ name: "client_key", max: 100 }),
    new AutodateField({ name: "created", onCreate: true }),
    new AutodateField({ name: "updated", onCreate: true, onUpdate: true }),
  );
  takes.addIndex("idx_cash_takes_no", true, "`take_no`", "");
  takes.addIndex("idx_cash_takes_client_key", true, "`client_key`", "`client_key` != ''");
  takes.addIndex("idx_cash_takes_day", false, "`taken_on`", "");
  app.save(takes);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("cash_takes"));
});
