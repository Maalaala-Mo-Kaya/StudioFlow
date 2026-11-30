/// <reference path="../pb_data/types.d.ts" />

// Studio expenses (pb_hooks/studio_expenses.js):
// - expense_categories: the admin's list (Food, Necessities…), ordered, turned off instead of deleted
//   once used.
// - expenses: one money-out record (EX-000001…), saved by the expenses route only and never deleted;
//   a mistake is voided with a reason and the row stays. `paid_from` 'drawer' = cash from the
//   recording cashier's drawer (their day close expects that much less cash); 'outside' = paid by the
//   admin / owner from outside the drawers.
migrate((app) => {
  const staff = "@request.auth.disabled = false && (@request.auth.role = 'admin' || @request.auth.role = 'cashier')";
  const admin = "@request.auth.disabled = false && @request.auth.role = 'admin'";
  const categories = new Collection({
    name: "expense_categories", type: "base",
    listRule: staff, viewRule: staff, createRule: admin, updateRule: admin, deleteRule: admin,
  });
  categories.fields.add(
    new TextField({ name: "name", required: true, max: 60 }),
    new NumberField({ name: "sort", onlyInt: true }),
    new BoolField({ name: "is_active" }),
    new AutodateField({ name: "created", onCreate: true }),
    new AutodateField({ name: "updated", onCreate: true, onUpdate: true }),
  );
  categories.addIndex("idx_expense_categories_name", true, "LOWER(TRIM(`name`))", "");
  app.save(categories);

  const defaults = [
    "Food & Meals", "Necessities & Supplies", "Printing & Frame Supplies", "Utilities (electric, water, internet)",
    "Rent", "Salaries & Wages", "Transportation", "Equipment & Repairs", "Marketing", "Other",
  ];
  defaults.forEach((name, index) => {
    app.save(new Record(categories, { name, sort: (index + 1) * 10, is_active: true }));
  });

  const expenses = new Collection({
    name: "expenses", type: "base",
    listRule: "@request.auth.disabled = false && (@request.auth.role = 'admin' || (@request.auth.role = 'cashier' && recorded_by_id = @request.auth.id))",
    viewRule: "@request.auth.disabled = false && (@request.auth.role = 'admin' || (@request.auth.role = 'cashier' && recorded_by_id = @request.auth.id))",
    createRule: null, updateRule: null, deleteRule: null,
  });
  expenses.fields.add(
    new TextField({ name: "expense_no", required: true, max: 20 }),
    // Manila day the money went out (YYYY-MM-DD).
    new TextField({ name: "spent_on", required: true, max: 10 }),
    new TextField({ name: "category", max: 30 }),
    new TextField({ name: "category_name", required: true, max: 60 }),
    new TextField({ name: "description", required: true, max: 200 }),
    new NumberField({ name: "amount", required: true }),
    new SelectField({ name: "paid_from", required: true, maxSelect: 1, values: ["drawer", "outside"] }),
    new TextField({ name: "payee", max: 120 }),
    new TextField({ name: "reference", max: 60 }),
    new TextField({ name: "note", max: 500 }),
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
  expenses.addIndex("idx_expenses_no", true, "`expense_no`", "");
  expenses.addIndex("idx_expenses_client_key", true, "`client_key`", "`client_key` != ''");
  expenses.addIndex("idx_expenses_day", false, "`spent_on`", "");
  app.save(expenses);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("expenses"));
  app.delete(app.findCollectionByNameOrId("expense_categories"));
});
