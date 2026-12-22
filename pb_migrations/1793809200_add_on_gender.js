/// <reference path="../pb_data/types.d.ts" />

// add_ons.gender: which clients an MUA add-on is for (male, female or both; empty = both), e.g. a
// grooming service for men next to a makeup service for women. Only MUA add-ons can be limited:
// the save hook (registration_billing.pb.js) keeps Studio add-ons on both. A client without a
// gender (older job orders) is offered the add-ons for both only; what an order already holds is kept.
migrate((app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  if (!addOns.fields.getByName("gender")) {
    addOns.fields.add(new SelectField({ name: "gender", values: ["both", "male", "female"], maxSelect: 1 }));
  }
  app.save(addOns);
  app.db().newQuery("UPDATE add_ons SET gender = 'both' WHERE gender = '' OR gender IS NULL").execute();
}, (app) => {
  const addOns = app.findCollectionByNameOrId("add_ons");
  addOns.fields.removeByName("gender");
  app.save(addOns);
});
