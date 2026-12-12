/// <reference path="../pb_data/types.d.ts" />

// The automatic add-on (Wardrobe) has a studio share now, but orders sold while it was 0 froze that
// 0 in their add-on snapshot, so the exports gave the whole price to the MUA team. This gives those
// orders the add-on's current share. Only a line that is still MUA with a share of 0 is changed;
// a line sold with another share keeps it, and cancelled orders are included (they keep their lines).
// Written with SQL, so no record hook runs. The down step leaves the shares as they are.
migrate((app) => {
  const items = arrayOf(new DynamicModel({ id: "", amount: 0, studio_share: 0 }));
  app.db().newQuery(`SELECT id, amount, studio_share FROM add_ons
    WHERE default_when_no_mua = 1 AND studio_share > 0`).all(items);
  if (!items.length) return;
  const share = new Map(items.map((item) => [item.id, Math.min(item.studio_share, item.amount)]));
  const rows = arrayOf(new DynamicModel({ id: "", add_ons: "" }));
  app.db().newQuery("SELECT id, add_ons FROM registrations WHERE add_ons LIKE '%\"studio_share\"%'").all(rows);
  for (const row of rows) {
    let lines;
    try { lines = JSON.parse(row.add_ons || "[]"); } catch (_) { continue; }
    if (!Array.isArray(lines)) continue;
    let changed = false;
    for (const line of lines) {
      if (!line || line.revenue_category !== "mua" || !share.has(line.id)) continue;
      if (Number(line.studio_share) !== 0) continue;
      line.studio_share = Math.min(share.get(line.id), Number(line.amount) || 0);
      changed = true;
    }
    if (!changed) continue;
    app.db().newQuery("UPDATE registrations SET add_ons = {:value} WHERE id = {:id}")
      .bind({ id: row.id, value: JSON.stringify(lines) }).execute();
  }
}, () => {
  // Nothing to undo: the old 0 shares are not kept.
});
