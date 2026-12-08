/// <reference path="../pb_data/types.d.ts" />

// Unvoid: a payment voided by mistake can be counted again (POST /api/studioflow/payments/:id/unvoid,
// studio_ledger.pb.js). The void it undoes is kept here, so who voided and who unvoided stay on record:
// [{ voidedAt, voidedBy, voidReason, unvoidedAt, unvoidedBy, unvoidReason }]. Server-owned.
migrate((app) => {
  const payments = app.findCollectionByNameOrId("payments");
  payments.fields.add(new JSONField({ name: "void_history", maxSize: 200000 }));
  app.save(payments);
}, (app) => {
  const payments = app.findCollectionByNameOrId("payments");
  payments.fields.removeByName("void_history");
  app.save(payments);
});
