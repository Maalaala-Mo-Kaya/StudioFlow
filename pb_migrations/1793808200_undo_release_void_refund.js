/// <reference path="../pb_data/types.d.ts" />

// Two corrections an admin can make, both kept on record.
// - registrations.release_history: releases that were undone (released by mistake, or the client brought
//   it back): [{ releasedAt, claimedBy, undoneAt, undoneBy, reason }].
// - voided_refunds: refunds recorded by mistake (the money never left). The refund moves here out of
//   `refunds`, so everything that adds up refunds stops counting it. Written by the server only.
migrate((app) => {
  const registrations = app.findCollectionByNameOrId("registrations");
  if (!registrations.fields.getByName("release_history")) {
    registrations.fields.add(new JSONField({ name: "release_history", maxSize: 20000 }));
  }
  app.save(registrations);

  const admin = "@request.auth.role = 'admin' && @request.auth.disabled = false";
  const voided = new Collection({
    type: "base", name: "voided_refunds",
    listRule: admin, viewRule: admin, createRule: null, updateRule: null, deleteRule: null,
  });
  voided.fields.add(
    new TextField({ name: "registration", required: true, max: 30 }),
    new TextField({ name: "refund_id", required: true, max: 30 }),
    new TextField({ name: "refund_no", max: 20 }),
    new NumberField({ name: "amount" }),
    new TextField({ name: "method", max: 20 }),
    new TextField({ name: "reason", max: 500 }),
    new TextField({ name: "client_key", max: 64 }),
    new TextField({ name: "refunded_by", max: 120 }),
    new TextField({ name: "refunded_by_id", max: 30 }),
    new DateField({ name: "refunded_at" }),
    // The signed slip's file stays in storage under the old refund's folder.
    new TextField({ name: "signature_file", max: 300 }),
    new TextField({ name: "signed_witness", max: 120 }),
    new DateField({ name: "voided_at" }),
    new TextField({ name: "voided_by", max: 120 }),
    new TextField({ name: "void_reason", max: 500 }),
    new AutodateField({ name: "created", onCreate: true }),
  );
  voided.addIndex("idx_voided_refunds_registration", false, "registration", "");
  voided.addIndex("idx_voided_refunds_refunded_at", false, "refunded_at", "");
  app.save(voided);
}, (app) => {
  app.delete(app.findCollectionByNameOrId("voided_refunds"));
  const registrations = app.findCollectionByNameOrId("registrations");
  registrations.fields.removeByName("release_history");
  app.save(registrations);
});
