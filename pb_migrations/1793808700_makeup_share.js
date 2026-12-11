/// <reference path="../pb_data/types.d.ts" />

// The staff share from makeup (pb_hooks/studio_makeup_share.js): the studio's share of the makeup and
// grooming sold on a pictorial day, split among staff. It comes out of MUA money, which is not in
// Studio sales, so it is NOT an expense: each person's part is a cash_takes record (it comes off the
// drawer) that also keeps the pictorial day and how the pool was split.
migrate((app) => {
  const takes = app.findCollectionByNameOrId("cash_takes");
  takes.fields.add(new TextField({ name: "pool_day", max: 10 }), new JSONField({ name: "pool", maxSize: 2000 }));
  takes.addIndex("idx_cash_takes_pool", false, "`pool_day`", "`pool_day` != ''");
  app.save(takes);
}, (app) => {
  const takes = app.findCollectionByNameOrId("cash_takes");
  takes.removeIndex("idx_cash_takes_pool");
  takes.fields.removeByName("pool_day");
  takes.fields.removeByName("pool");
  app.save(takes);
});
