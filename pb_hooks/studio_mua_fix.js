// MUA billing fix (admin override): correct the MUA add-ons of a job order that was already paid,
// photographed, made up or even released (the cashier charged the wrong makeup service, or the
// client switched services). It changes what was charged only:
// - Only MUA add-ons (revenue category "mua") may be added, removed or swapped; the package, other
//   fees and Studio add-ons stay as they are. A reason is required and kept in order_changes.
// - The client is never moved: no return to the MUA queue, no status change, no production reset.
// - Money follows the normal rules (registration_billing.pb.js re-prices the order): a lower total
//   leaves the client overpaid (Refund in the ledger), a higher one a balance (the cashier collects).
// - The MUA services on the order follow the new add-ons. A makeup already done keeps its completion
//   (and the artist's pay, adjusted in MUA Performance if the service done differs). Makeup that was
//   never done through the station (none on the order before) is marked as done without an artist
//   (makeup_skipped), so the client stays on the floor and its money is listed with the shared MUA money.
// Used by registration_billing.pb.js (prices and checks) and studio_registration.pb.js (services).
const reasonMax = 300;

/** The fix asked for in a request: { reason } or null. Throws when it is malformed or not allowed. */
function requested(e) {
  const body = e.requestInfo().body || {};
  if (!Object.hasOwn(body, "mua_billing_fix")) return null;
  if (body.mua_billing_fix !== true) throw new BadRequestError("Invalid MUA billing fix.");
  if (!e.hasSuperuserAuth() && e.auth?.getString("role") !== "admin" && !require(__hooks + "/studio_cashier_edits.js").isCashierEdit(e)) {
    throw new ForbiddenError("Only administrators and the cashier's Edit can fix the MUA services of a paid order.");
  }
  const reason = String(body.mua_billing_reason ?? "").replace(/\s+/g, " ").trim();
  if (reason.length < 3) throw new BadRequestError("Say why the MUA services are being fixed (for example: the cashier charged the wrong service).");
  return { reason: reason.slice(0, reasonMax) };
}

function isMua(app, item) {
  if (item?.revenue_category === "mua") return true;
  if (!item?.id) return false;
  try {
    const record = app.findRecordById("add_ons", item.id);
    return record.getString("revenue_category") === "mua" || record.getBool("requires_mua");
  } catch (_) {
    return false;
  }
}

/** Refuses a fix that changes anything but MUA add-ons. */
function checkItems(app, { previous, next, packageChanged, feesChanged, status }) {
  if (status === "cancelled") throw new BadRequestError("This order is cancelled. Restore it before fixing its MUA services.");
  if (packageChanged || feesChanged) {
    throw new BadRequestError("A MUA billing fix changes only MUA add-ons. Save the package or fee change on its own.");
  }
  const key = (item) => item?.id ?? item?.name;
  const before = new Set(previous.map(key));
  const after = new Set(next.map(key));
  const changed = [...next.filter((item) => !before.has(key(item))), ...previous.filter((item) => !after.has(key(item)))];
  if (!changed.length) throw new BadRequestError("Change the MUA add-ons to fix (add, remove or swap one).");
  const other = changed.find((item) => !isMua(app, item));
  if (other) throw new BadRequestError(`"${other.name}" is not an MUA add-on. A MUA billing fix changes only MUA add-ons.`);
}

/**
 * The MUA services of the fixed order (studio_registration.pb.js). `record`: the order as it will be
 * saved (add-ons priced, automatic add-on adjusted); `current`: as it is now.
 */
function applyServices(app, record, current) {
  const workflow = require(__hooks + "/studio_workflow.js");
  const saved = workflow.makeupServices(current);
  const services = workflow.purchasedServices(app, record, current);
  if (JSON.stringify(services) === JSON.stringify(saved)) return;
  const state = current.getString("makeup_state");
  const real = (list) => list.filter((service) => !service.defaultService);
  if (workflow.activeMakeup.includes(state) && !real(services).length) {
    throw new ApiError(409, "An artist is working on this client now. Release the MUA assignment before removing all makeup services.");
  }
  workflow.saveMakeupServices(record, services);
  record.set("makeup_version", current.getInt("makeup_version") + 1);
  // Makeup that was never done through the station: done without an artist, so the client stays
  // where they are (not pulled into the MUA queue) and the money is shared MUA money.
  if (real(services).length && !real(saved).length && state !== "completed" && !workflow.activeMakeup.includes(state)) {
    record.set("makeup_state", "completed");
    record.set("makeup_skipped", true);
  }
  // No makeup left for a client still waiting in the MUA queue: they go on to the photographers.
  require(__hooks + "/studio_numbering.js").handoffToPhotography(app, record);
}

module.exports = { applyServices, checkItems, requested };
