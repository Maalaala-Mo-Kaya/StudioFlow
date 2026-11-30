/// <reference path="../pb_data/types.d.ts" />

// The receipt photo of an expense (proof of the money out). Uploaded through
// POST /api/studioflow/expenses/:id/receipt (studio_expenses.pb.js); protected: read with a file token.
migrate((app) => {
  const expenses = app.findCollectionByNameOrId("expenses");
  expenses.fields.add(new FileField({
    name: "receipt", maxSelect: 1, maxSize: 8 * 1024 * 1024, protected: true,
    mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"],
    thumbs: ["320x0"],
  }));
  app.save(expenses);
}, (app) => {
  const expenses = app.findCollectionByNameOrId("expenses");
  expenses.fields.removeByName("receipt");
  app.save(expenses);
});
