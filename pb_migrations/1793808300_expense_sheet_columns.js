/// <reference path="../pb_data/types.d.ts" />

// The owner's expense book (src/features/expenses/expenseBook.ts) has four money columns: TOTAL WAGES,
// COM (commissions / shares), OPERATING EXPENSES and MISC EXPENSES. Each expense category says which
// column its expenses go to (`sheet_column`); the admin sets it in Expense categories.
// Existing categories: Salaries & Wages → wages, Other → misc, everything else → operating. Two
// categories the owner's book already uses are added when missing: Allowance (wages) and
// Commission / Shares (com).
migrate((app) => {
  const categories = app.findCollectionByNameOrId("expense_categories");
  categories.fields.add(new SelectField({ name: "sheet_column", maxSelect: 1, values: ["wages", "com", "operating", "misc"] }));
  app.save(categories);

  const columnFor = (name) => {
    const key = String(name).trim().toLowerCase();
    if (key === "salaries & wages" || key === "allowance") return "wages";
    if (key === "commission / shares") return "com";
    if (key === "other") return "misc";
    return "operating";
  };
  const existing = app.findRecordsByFilter("expense_categories", "id != ''", "sort", 0, 0);
  let top = 0;
  const names = new Set();
  for (const record of existing) {
    record.set("sheet_column", columnFor(record.getString("name")));
    app.save(record);
    top = Math.max(top, record.getInt("sort"));
    names.add(record.getString("name").trim().toLowerCase());
  }
  for (const name of ["Allowance", "Commission / Shares"]) {
    if (names.has(name.toLowerCase())) continue;
    top += 10;
    app.save(new Record(categories, { name, sort: top, is_active: true, sheet_column: columnFor(name) }));
  }
}, (app) => {
  const categories = app.findCollectionByNameOrId("expense_categories");
  categories.fields.removeByName("sheet_column");
  app.save(categories);
});
