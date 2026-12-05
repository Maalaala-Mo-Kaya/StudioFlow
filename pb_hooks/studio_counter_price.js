// Add-ons priced at the counter (add_ons.counter_priced: big frames of different kinds). The client
// may tick one at the kiosk, or the cashier adds it; on the order it is ₱0 and unpriced until the
// cashier types its price and, optionally, which frame it is (`detail`). Both can be changed again
// while the order is open; after release only the note. No payment is taken while one is unpriced
// (job_order.pb.js). Each price set or changed reprices the order like an admin's Edit (the discount
// follows through studio_revenue.js, balance from the receipts) and is logged in order_changes
// (kind "counter_price").
const workflow = require(__hooks + "/studio_workflow.js");

/** The highest price accepted (whole pesos): a typo guard. */
const maxPrice = 1000000;
const maxDetail = 120;

function items(record) {
  const value = workflow.json(record, "add_ons");
  return Array.isArray(value) ? value : [];
}

/** The order's counter-priced add-ons still waiting for their price. */
function unpriced(record) {
  return items(record).filter((item) => item && item.counter_priced && !item.priced);
}

function setPrice(app, id, auth, body) {
  const addOnId = String(body?.addOn || "");
  const detail = String(body?.detail ?? "").replace(/\s+/g, " ").trim();
  if (detail.length > maxDetail) throw new BadRequestError(`Keep the note under ${maxDetail} characters.`);
  const amount = Number(body?.amount);
  if (!Number.isInteger(amount) || amount < 0 || amount > maxPrice) {
    // (The server's JavaScript has no locale formatting: toLocaleString("en-US") throws.)
    throw new BadRequestError("Enter the price in whole pesos (₱0 to ₱1,000,000).");
  }
  const result = workflow.withRegistration(app, id, (tx, record) => {
    const account = workflow.staff(tx, auth, ["cashier", "admin"]);
    const status = record.getString("status");
    if (status === "cancelled") throw new ApiError(409, "This job order is cancelled. Restore it first.");
    const list = items(record);
    const index = list.findIndex((item) => item && item.id === addOnId && item.counter_priced);
    if (index < 0) throw new NotFoundError("That add-on is not on this order, or is not priced at the counter.");
    const item = list[index];
    const { cents } = require(__hooks + "/studio_pricing.js");
    const before = cents(item.amount);
    const priceChanged = !item.priced || before !== amount * 100;
    if (status === "released" && priceChanged) {
      throw new ApiError(409, "This order was already released: its price can't change. Only the note can.");
    }
    if (!priceChanged && (item.detail || "") === detail) return { changed: false };
    list[index] = { ...item, amount, priced: true, detail };
    record.set("add_ons", list);
    if (priceChanged) {
      const ledger = require(__hooks + "/studio_ledger.js");
      const original = record.original();
      const discount = workflow.json(original, "revenue_discount");
      const subtotal = cents(original.getFloat("total_amount")) + (discount?.studio || 0) + (discount?.mua || 0)
        - before + amount * 100;
      // The same rules as an admin's Edit of the order's items (no discount or review change here).
      const event = { record, auth, app: tx, hasSuperuserAuth: () => false, requestInfo: () => ({ body: {} }) };
      const total = require(__hooks + "/studio_revenue.js").changes(event, original, subtotal, true);
      record.set("total_amount", total / 100);
      ledger.applyTotals(record, ledger.ledger(tx, record));
      const creditOf = (value) => ((value?.studio || 0) + (value?.mua || 0)) / 100;
      const creditBefore = creditOf(discount);
      const creditAfter = creditOf(workflow.json(record, "revenue_discount"));
      const history = workflow.json(original, "order_changes");
      record.set("order_changes", [...(Array.isArray(history) ? history : []), {
        at: new Date().toISOString(), by: ledger.actorName(account), kind: "counter_price",
        // The first price reads like an item added (the next receipt lists it); a change does not.
        added: item.priced ? [] : [{ name: detail ? `${item.name} (${detail})` : item.name, amount }],
        removed: [],
        item: { name: item.name, from: item.priced ? before / 100 : null, to: amount, detail },
        ...(creditBefore !== creditAfter ? { discount: { from: creditBefore, to: creditAfter } } : {}),
        total_before: original.getFloat("total_amount"), total_after: record.getFloat("total_amount"),
      }]);
    }
    tx.save(record);
    return { changed: true, total: record.getFloat("total_amount"), balance: record.getFloat("balance") };
  });
  if (result.changed) require(__hooks + "/studio_station_events.js").notify(app);
  return result;
}

module.exports = { setPrice, unpriced };
