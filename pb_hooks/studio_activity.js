// Admin → Activity log: who did what, when, with money and orders, for a range of Manila days.
// Nothing is stored for it: it reads the records the studio already keeps (payments and their voids,
// refunds, each order's change history, cancellations and restores, releases, retakes, priority
// corrections, cashier edits, expenses and their voids, cash taken from the drawer, cashier day closes). So it costs no storage,
// and there is nothing to delete: those records are the studio's money trail and stay as they are.
const workflow = require(__hooks + "/studio_workflow.js");

/** At most this many events in one answer (newest first); a narrower range shows the rest. */
const maxEvents = 3000;

const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
/** Manila midnight of `day` in UTC, ISO ("2026-12-04T16:00:00.000Z"). */
const startOf = (day) => new Date(Date.parse(day + "T00:00:00+08:00")).toISOString();
const nextDay = (day) => new Date(Date.parse(day + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
/** PocketBase's own datetime fields use a space ("2026-12-04 16:00:00.000Z"). */
const pbTime = (iso) => iso.replace("T", " ");
const iso = (value) => String(value || "").replace(" ", "T");
/** "₱1,234.50" (the server's JavaScript has no locale formatting). */
function peso(amount) {
  const value = Math.round(Math.abs(Number(amount) || 0) * 100);
  const whole = String(Math.floor(value / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (Number(amount) < 0 ? "−" : "") + "₱" + whole + "." + String(value % 100).padStart(2, "0");
}

function list(app, collection, filter, params) {
  try { return app.findRecordsByFilter(collection, filter, "", 0, 0, params); } catch (_) { return []; }
}

function activity(app, auth, from, to, kind) {
  workflow.staff(app, auth, ["admin"]);
  if (!dayPattern.test(from) || !dayPattern.test(to) || from > to) throw new BadRequestError("Choose a date range.");
  const a = startOf(from);
  const b = startOf(nextDay(to));
  const range = { a: pbTime(a), b: pbTime(b) };
  const inRange = (at) => { const value = iso(at); return value >= a && value < b; };
  const events = [];
  const regs = new Map();
  const regOf = (id) => {
    if (!id) return null;
    if (!regs.has(id)) { try { regs.set(id, app.findRecordById("registrations", id)); } catch (_) { regs.set(id, null); } }
    return regs.get(id);
  };
  const client = (reg) => reg ? {
    registration: reg.id, jobOrder: reg.getString("job_order_no"),
    client: [reg.getString("family_name"), reg.getString("given_name")].filter(Boolean).join(", "),
  } : {};
  const push = (event) => events.push(event);

  // Money: payments taken, voided; refunds given.
  for (const p of list(app, "payments", "created >= {:a} && created < {:b}", range)) {
    push({ at: iso(p.getString("created")), kind: "money", title: "Payment received", amount: p.getFloat("amount"),
      detail: [p.getString("receipt_no"), p.getString("payment_type") === "initial" ? "Downpayment" : p.getString("payment_type") === "full" ? "Full payment" : "Additional payment",
        p.getString("payment_method").toUpperCase(), p.getString("remarks")].filter(Boolean).join(" · "),
      by: p.getString("cashier_name"), ...client(regOf(p.getString("registration"))) });
  }
  for (const p of list(app, "payments", "voided_at >= {:a} && voided_at < {:b}", range)) {
    push({ at: iso(p.getString("voided_at")), kind: "money", title: "Payment voided", amount: -p.getFloat("amount"),
      detail: [p.getString("receipt_no"), p.getString("void_reason")].filter(Boolean).join(" · "),
      by: p.getString("voided_by"), ...client(regOf(p.getString("registration"))) });
  }
  // Voids that were undone: the void and the unvoid, from the payment's history.
  for (const p of list(app, "payments", "void_history != null && void_history != '[]'", {})) {
    const about = [p.getString("receipt_no")];
    for (const entry of workflow.json(p, "void_history") || []) {
      if (inRange(entry.voidedAt)) {
        push({ at: iso(entry.voidedAt), kind: "money", title: "Payment voided", amount: -p.getFloat("amount"),
          detail: about.concat(entry.voidReason).filter(Boolean).join(" · "), by: entry.voidedBy, ...client(regOf(p.getString("registration"))) });
      }
      if (inRange(entry.unvoidedAt)) {
        push({ at: iso(entry.unvoidedAt), kind: "money", title: "Payment unvoided", amount: p.getFloat("amount"),
          detail: about.concat(entry.unvoidReason).filter(Boolean).join(" · "), by: entry.unvoidedBy, ...client(regOf(p.getString("registration"))) });
      }
    }
  }
  for (const r of list(app, "refunds", "created >= {:a} && created < {:b}", range)) {
    push({ at: iso(r.getString("created")), kind: "money", title: "Refund given", amount: -r.getFloat("amount"),
      detail: [r.getString("refund_no"), r.getString("method").toUpperCase(), r.getString("reason")].filter(Boolean).join(" · "),
      by: r.getString("refunded_by"), ...client(regOf(r.getString("registration"))) });
  }

  // A voided refund left `refunds`: show when it was given and when it was voided.
  for (const v of list(app, "voided_refunds", "(refunded_at >= {:a} && refunded_at < {:b}) || (voided_at >= {:a} && voided_at < {:b})", range)) {
    const about = [v.getString("refund_no"), v.getString("method").toUpperCase()];
    const who = client(regOf(v.getString("registration")));
    if (inRange(v.getString("refunded_at"))) {
      push({ at: iso(v.getString("refunded_at")), kind: "money", title: "Refund given", amount: -v.getFloat("amount"),
        detail: about.concat(v.getString("reason")).filter(Boolean).join(" · "), by: v.getString("refunded_by"), ...who });
    }
    if (inRange(v.getString("voided_at"))) {
      push({ at: iso(v.getString("voided_at")), kind: "money", title: "Refund voided", amount: v.getFloat("amount"),
        detail: about.concat(v.getString("void_reason")).filter(Boolean).join(" · "), by: v.getString("voided_by"), ...who });
    }
  }

  // Orders: each order's own history (items, discounts, retake fees, counter prices, MUA fixes),
  // cancellations, restores, releases, retakes and priority corrections.
  const rows = arrayOf(new DynamicModel({ id: "" }));
  app.db().newQuery(`SELECT id FROM registrations WHERE
      (cancelled_at >= {:a} AND cancelled_at < {:b}) OR (restored_at >= {:a} AND restored_at < {:b})
      OR (replace(released_at, 'T', ' ') >= {:a} AND replace(released_at, 'T', ' ') < {:b})
      OR (json_valid(release_history) AND EXISTS (SELECT 1 FROM json_each(release_history) j
        WHERE (json_extract(j.value, '$.releasedAt') >= {:ia} AND json_extract(j.value, '$.releasedAt') < {:ib})
          OR (json_extract(j.value, '$.undoneAt') >= {:ia} AND json_extract(j.value, '$.undoneAt') < {:ib})))
      OR (json_valid(order_changes) AND EXISTS (SELECT 1 FROM json_each(order_changes) j
        WHERE json_extract(j.value, '$.at') >= {:ia} AND json_extract(j.value, '$.at') < {:ib}))
      OR (json_valid(photo_reshoots) AND EXISTS (SELECT 1 FROM json_each(photo_reshoots) j
        WHERE json_extract(j.value, '$.at') >= {:ia} AND json_extract(j.value, '$.at') < {:ib}))
      OR (json_valid(priority_changes) AND EXISTS (SELECT 1 FROM json_each(priority_changes) j
        WHERE json_extract(j.value, '$.at') >= {:ia} AND json_extract(j.value, '$.at') < {:ib}))`)
    .bind({ a: range.a, b: range.b, ia: a, ib: b }).all(rows);
  const ids = rows.map((row) => row.id);
  for (let i = 0; i < ids.length; i += 500) {
    for (const reg of app.findRecordsByIds("registrations", ids.slice(i, i + 500))) {
      regs.set(reg.id, reg);
      const who = client(reg);
      if (inRange(reg.getString("cancelled_at"))) {
        push({ at: iso(reg.getString("cancelled_at")), kind: "order", title: "Job order cancelled", detail: reg.getString("cancel_reason"),
          by: reg.getString("cancelled_by"), ...who });
      }
      if (inRange(reg.getString("restored_at"))) {
        push({ at: iso(reg.getString("restored_at")), kind: "order", title: "Job order restored", detail: "", by: reg.getString("restored_by"), ...who });
      }
      if (inRange(reg.getString("released_at"))) {
        push({ at: iso(reg.getString("released_at")), kind: "order", title: "Released to client", detail: reg.getString("claimed_by") ? "Claimed by " + reg.getString("claimed_by") : "",
          by: "", ...who });
      }
      for (const undone of workflow.json(reg, "release_history") || []) {
        if (inRange(undone.releasedAt)) {
          push({ at: iso(undone.releasedAt), kind: "order", title: "Released to client", detail: undone.claimedBy ? "Claimed by " + undone.claimedBy : "", by: "", ...who });
        }
        if (inRange(undone.undoneAt)) {
          push({ at: iso(undone.undoneAt), kind: "order", title: "Release undone", detail: undone.reason, by: undone.undoneBy, ...who });
        }
      }
      for (const change of workflow.json(reg, "order_changes") || []) {
        if (!change || !inRange(change.at)) continue;
        const parts = [
          ...(change.added || []).map((item) => "+ " + item.name + " " + peso(item.amount)),
          ...(change.removed || []).map((item) => "− " + item.name + " " + peso(item.amount)),
          change.package ? "Package " + (change.package.from || "—") + " → " + change.package.to : "",
          change.fees ? "Fees " + peso(change.fees.from) + " → " + peso(change.fees.to) : "",
          change.item ? change.item.name + (change.item.from === null || change.item.from === undefined ? " priced " : " " + peso(change.item.from) + " → ") + peso(change.item.to) + (change.item.detail ? " (" + change.item.detail + ")" : "") : "",
          change.discount ? "Discount " + peso(change.discount.from) + " → " + peso(change.discount.to) : "",
          change.reason ? "Reason: " + change.reason : "",
        ].filter(Boolean);
        const titles = { discount: "Discount changed", retake_fee: "Retake fee charged", counter_price: "Counter price set", mua_billing_fix: "MUA billing fixed" };
        push({ at: iso(change.at), kind: "order", title: titles[change.kind] || "Order items changed",
          amount: Math.round(((change.total_after || 0) - (change.total_before || 0)) * 100) / 100,
          detail: parts.join(" · ") + (parts.length ? " · " : "") + "Total " + peso(change.total_before) + " → " + peso(change.total_after),
          by: change.by || "", ...who });
      }
      for (const retake of workflow.json(reg, "photo_reshoots") || []) {
        if (!retake || !inRange(retake.at)) continue;
        push({ at: iso(retake.at), kind: "order", title: retake.kind === "paid_retake" ? (retake.paid === false ? "Free retake" : "Paid retake") : "Re-shoot",
          detail: [retake.reason, retake.fee ? "Fee " + peso(retake.fee) : ""].filter(Boolean).join(" · "), by: retake.by_name || "", ...who });
      }
      for (const change of workflow.json(reg, "priority_changes") || []) {
        if (!change || !inRange(change.at)) continue;
        push({ at: iso(change.at), kind: "order", title: "Priority number changed",
          detail: "#" + (change.from ?? "—") + " → #" + (change.to ?? "—") + (change.swapped_with ? " (swapped with " + (change.swapped_with.name || "another client") + ")" : ""), by: change.by || "", ...who });
      }
    }
  }
  // The Edit popup's own log ([{ field, before, after }]): who changed which fields. Money fields read
  // as pesos; long values are cut. (Item and discount changes are also in the order history above.)
  const label = (field) => String(field).replace(/_/g, " ");
  const shown = (field, value) => {
    if (value === null || value === undefined || value === "") return "—";
    if (["total_amount", "balance", "paid_amount", "other_fees"].includes(field) && typeof value === "number") return peso(value);
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    return text.length > 40 ? text.slice(0, 40) + "…" : text;
  };
  for (const edit of list(app, "cashier_registration_edits", "created >= {:a} && created < {:b}", range)) {
    const changes = workflow.json(edit, "changes");
    const lines = (Array.isArray(changes) ? changes : []).filter((change) => change && change.field)
      .map((change) => label(change.field) + " " + shown(change.field, change.before) + " → " + shown(change.field, change.after));
    push({ at: iso(edit.getString("created")), kind: "order",
      title: edit.getString("role") === "admin" ? "Client edited (admin)" : "Client edited (cashier)",
      detail: lines.slice(0, 10).join(" · ") + (lines.length > 10 ? " · +" + (lines.length - 10) + " more" : ""),
      by: edit.getString("actor_name"), ...client(regOf(edit.getString("registration"))) });
  }

  // The admin's actions on the system (admin_events): DEV CON wipes and switches, storage cleanups.
  for (const event of list(app, "admin_events", "created >= {:a} && created < {:b}", range)) {
    push({ at: iso(event.getString("created")), kind: "system", title: event.getString("title"), detail: event.getString("detail"),
      by: event.getString("by") });
  }

  // Expenses and day closes.
  for (const x of list(app, "expenses", "created >= {:a} && created < {:b}", range)) {
    push({ at: iso(x.getString("created")), kind: "expense", title: x.getString("worker") ? "Wage paid" : x.getString("share_key") ? "School share paid" : "Expense recorded", amount: -x.getFloat("amount"),
      detail: [x.getString("expense_no"), x.getString("description"), x.getString("category_name"), x.getString("paid_from") === "drawer" ? "From the drawer" : "Paid outside"].filter(Boolean).join(" · "),
      by: x.getString("recorded_by") });
  }
  for (const x of list(app, "expenses", "voided_at >= {:a} && voided_at < {:b}", range)) {
    push({ at: iso(x.getString("voided_at")), kind: "expense", title: "Expense voided", amount: x.getFloat("amount"),
      detail: [x.getString("expense_no"), x.getString("description"), x.getString("void_reason")].filter(Boolean).join(" · "), by: x.getString("voided_by") });
  }
  // Cash someone took from the cashier (not an expense).
  for (const x of list(app, "cash_takes", "created >= {:a} && created < {:b}", range)) {
    push({ at: iso(x.getString("created")), kind: "money", title: x.getString("pool_day") ? "Makeup staff share given" : "Cash taken from the cashier", amount: -x.getFloat("amount"),
      detail: [x.getString("take_no"), "Taken by " + x.getString("taken_by"), x.getString("reason"), x.getString("paid_from") === "drawer" ? "From the drawer" : "Not from a drawer"].filter(Boolean).join(" · "),
      by: x.getString("recorded_by") });
  }
  for (const x of list(app, "cash_takes", "voided_at >= {:a} && voided_at < {:b}", range)) {
    push({ at: iso(x.getString("voided_at")), kind: "money", title: "Cash taken: voided", amount: x.getFloat("amount"),
      detail: [x.getString("take_no"), "Taken by " + x.getString("taken_by"), x.getString("void_reason")].filter(Boolean).join(" · "), by: x.getString("voided_by") });
  }
  for (const c of list(app, "cashier_day_closes", "created >= {:a} && created < {:b}", range)) {
    const difference = c.getFloat("difference");
    push({ at: iso(c.getString("created")), kind: "money", title: c.getInt("recount") ? "Day close recounted" : "Day closed",
      detail: [c.getString("close_no"), "Day " + c.getString("day"), difference ? "Off by " + peso(difference) : "Matched", c.getString("note")].filter(Boolean).join(" · "),
      by: c.getString("cashier_name") });
  }

  const wanted = ["money", "order", "expense", "system"].includes(kind) ? events.filter((event) => event.kind === kind) : events;
  wanted.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
  return { from, to, total: wanted.length, events: wanted.slice(0, maxEvents), truncated: wanted.length > maxEvents };
}

module.exports = { activity };
