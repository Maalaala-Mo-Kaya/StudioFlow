/// <reference path="../pb_data/types.d.ts" />

// Ledger check: every job order's saved paid / refunded / balance against its receipts (payments that
// count, minus refunds). The Clients Directory shows the saved figures, the Settlement & Ledger the
// receipts; they must agree. Every money route keeps them in step (studio_ledger.js applyTotals), so a
// difference comes from older data or a change made outside the app (the PocketBase dashboard).
//
// GET  /api/studioflow/ledger-check              (admin) -> { checked, mismatches: [...] }
// POST /api/studioflow/ledger-check/recalculate  (admin) -> { checked, fixed: [...] }
//      Rewrites the saved figures from the receipts (applyTotals), one order at a time under its lock.

routerAdd("GET", "/api/studioflow/ledger-check", (e) => {
  require(__hooks + "/studio_workflow.js").staff(e.app, e.auth, ["admin"]);
  return e.json(200, require(__hooks + "/studio_ledger.js").mismatches(e.app));
}, $apis.requireAuth("users"));

routerAdd("POST", "/api/studioflow/ledger-check/recalculate", (e) => {
  const workflow = require(__hooks + "/studio_workflow.js");
  const ledger = require(__hooks + "/studio_ledger.js");
  workflow.staff(e.app, e.auth, ["admin"]);
  const { checked, mismatches } = ledger.mismatches(e.app);
  const fixed = [];
  for (const one of mismatches) {
    workflow.withRegistration(e.app, one.id, (tx, reg) => {
      const before = { paid: reg.getFloat("paid_amount"), refunded: reg.getFloat("refunded_amount"), balance: reg.getFloat("balance"), status: reg.getString("payment_status") };
      ledger.applyTotals(reg, ledger.ledger(tx, reg));
      tx.save(reg);
      fixed.push({
        ...one, before,
        after: { paid: reg.getFloat("paid_amount"), refunded: reg.getFloat("refunded_amount"), balance: reg.getFloat("balance"), status: reg.getString("payment_status") },
      });
    });
  }
  if (fixed.length) {
    console.log(`Ledger check: recalculated ${fixed.length} job order(s) from their receipts: ${fixed.map((one) => one.jobOrder || one.id).join(", ")}`);
    require(__hooks + "/studio_station_events.js").notify(e.app);
  }
  return e.json(200, { checked, fixed });
}, $apis.requireAuth("users"));
