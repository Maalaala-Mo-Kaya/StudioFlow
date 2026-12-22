const { addOnCents, cents, includedCents, savedAddOns } = require(__hooks + "/studio_pricing.js");
const { json } = require(__hooks + "/studio_workflow.js");
const { actorName, assertDiscountChangeable, readReason } = require(__hooks + "/studio_ledger.js");

function terms(record, subtotal) {
  const packageLine = json(record, "package_snapshot");
  const addOns = savedAddOns(record);
  const fees = cents(record.getFloat("other_fees"));
  // Makeup included in the package is carved out of the package price into the MUA part.
  const packageAmount = subtotal - addOnCents(addOns) - fees - includedCents(addOns);
  const result = { studio: fees, mua: 0, unallocated: 0 };
  for (const [category, amount] of [[packageLine?.revenue_category, packageAmount],
    ...addOns.map((item) => [item.revenue_category, cents(item.amount)])]) {
    const key = category === "studio" || category === "mua" ? category : "unallocated";
    result[key] += amount;
  }
  // Inconsistent legacy line items need documentary review of the whole subtotal.
  return Object.values(result).some((value) => value < 0)
    ? { studio: 0, mua: 0, unallocated: subtotal }
    : result;
}

/** A saved discount given as a rate ("10%"), not a peso amount: it is worked out again when the order is repriced. */
function isRate(discount) {
  return !discount.fixed && Number.isInteger(discount.percentage) && discount.percentage > 0 && discount.percentage <= 100;
}

/**
 * What paid retakes added to the order (centavos, order_changes kind "retake_fee"), at most its other
 * fees. A retake fee is never discounted: a discount is worked out on the Studio charges without it.
 */
function retakeCents(record) {
  const history = json(record, "order_changes");
  const total = (Array.isArray(history) ? history : []).reduce((sum, change) => change?.kind === "retake_fee" && change.fees
    ? sum + Math.max(0, cents(change.fees.to) - cents(change.fees.from)) : sum, 0);
  return Math.min(total, cents(record.getFloat("other_fees")));
}

/**
 * The discount after the order's items changed (centavos; mirrored by refitDiscount in src/utils/revenue.ts).
 * A rate: that rate of the new Studio charges (less `exempt`, the retake fees), rounded to the whole
 * peso. A fixed amount: kept, at most those charges. Null when nothing is left. The change is noted on
 * the discount (`refit`).
 */
function refit(discount, charges, actor, exempt = 0) {
  const before = (discount.studio || 0) + (discount.mua || 0);
  const base = Math.max(0, charges.studio - exempt);
  const studio = isRate(discount) && !charges.unallocated
    ? Math.round(base * discount.percentage / 10000) * 100
    : Math.min(discount.studio || 0, base);
  if (studio === before && !discount.mua) return discount;
  if (!studio) return null;
  return {
    ...discount, studio, mua: 0,
    refit: { from: before, to: studio, by: actor(), at: new Date().toISOString(), capped: !isRate(discount) },
  };
}

function changes(e, original, subtotal, itemsChanged, record = e.record, body = e.requestInfo().body || {}) {
  const hasReview = Object.hasOwn(body, "review_mua_amount");
  const hasDiscount = Object.hasOwn(body, "order_discount");
  // The cashier's Edit has the admin's rights over the job order (studio_cashier_edits.js).
  const admin = e.hasSuperuserAuth() || e.auth?.getString("role") === "admin" || require(__hooks + "/studio_cashier_edits.js").isCashierEdit(e);
  if (hasReview && !admin) throw new ForbiddenError("Only administrators can review revenue.");
  if (hasDiscount && !admin && e.auth?.getString("role") !== "cashier") throw new ForbiddenError("Only cashiers and administrators can grant discounts.");
  if (hasDiscount) assertDiscountChangeable(original);
  let review = itemsChanged ? null : json(original, "revenue_review");
  let charges = terms(record, subtotal);
  const savedTerms = json(original, "revenue_terms");
  const previousDiscount = json(original, "revenue_discount");
  if (charges.unallocated > 0 && savedTerms && savedTerms.unallocated === 0
    && savedTerms.studio + savedTerms.mua + (previousDiscount?.studio || 0) + (previousDiscount?.mua || 0) === subtotal) {
    charges = {
      studio: savedTerms.studio + (previousDiscount?.studio || 0),
      mua: savedTerms.mua + (previousDiscount?.mua || 0),
      unallocated: 0,
    };
  }
  const actor = () => e.auth ? actorName(e.auth) : "Superuser";
  if (hasReview) {
    if (charges.unallocated <= 0) throw new BadRequestError("This order has no charges that need review.");
    const amount = body.review_mua_amount;
    const mua = typeof amount === "number" ? cents(amount) : -1;
    if (!Number.isFinite(amount) || mua < charges.mua || mua > charges.mua + charges.unallocated) {
      throw new BadRequestError("Enter a verified MUA subtotal within the unclassified charges.");
    }
    review = { mua, reason: readReason(body.review_revenue_reason), by: actor(), at: new Date().toISOString() };
  }
  if (review) charges = { studio: subtotal - review.mua, mua: review.mua, unallocated: 0 };

  let discount = json(original, "revenue_discount");
  // The order's items changed (package, add-ons, fees): the discount follows the new Studio charges.
  // A percentage is worked out again; a fixed amount stays, lowered to the Studio charges when they
  // are now less (it could otherwise never fit, and a discount can't be edited once paid).
  // Retake fees are never discounted (retakeCents).
  const exempt = retakeCents(record);
  if (itemsChanged && discount && !hasDiscount) discount = refit(discount, charges, actor, exempt);
  if (hasDiscount) {
    let values = body.order_discount;
    const percentage = values?.percentage;
    if (percentage !== undefined) {
      if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100 || (percentage > 0 && charges.unallocated)) {
        throw new BadRequestError("Enter a whole percentage from 0 to 100 on an order with classified charges.");
      }
      // Whole pesos (rounded to the nearest peso): payments are whole pesos, so a credit with centavos
      // (50% of ₱3,845 = ₱1,922.50) would leave a balance that can never be paid exactly.
      const credit = (charge) => Math.round(charge * percentage / 10000);
      values = { ...values, studio: credit(Math.max(0, charges.studio - exempt)), mua: 0 };
    }
    if (!values || !Number.isFinite(values.studio) || values.studio < 0) {
      throw new BadRequestError("Enter a nonnegative whole-peso Studio discount.");
    }
    // MUA services are never discounted: the artists are paid from the full price (less the
    // studio share), so a discount always comes out of the Studio charges.
    if (values.mua !== undefined && values.mua !== null && values.mua !== 0) {
      throw new BadRequestError("MUA services can't be discounted. Give the discount on the Studio charges.");
    }
    values = { ...values, mua: 0 };
    const { studio, mua } = values;
    discount = studio || mua ? {
      studio: cents(studio), mua: cents(mua), percentage: percentage ?? (subtotal ? (cents(studio) + cents(mua)) * 100 / subtotal : 0),
      // A peso amount (not a rate): prints and exports say "Fixed amount" instead of a worked-out percentage.
      ...(percentage === undefined ? { fixed: true } : {}),
      reason: readReason(values.reason), by: actor(), byId: e.auth?.id || "", at: new Date().toISOString(),
    } : null;
  }
  if ((discount?.studio || 0) > charges.studio || (discount?.mua || 0) > charges.mua) {
    throw new BadRequestError("Each discount must fit the verified charges in its category. Review or adjust the discount first.");
  }
  // Changing the discount of an order that already has money on it can lead to cash being given back.
  if (hasDiscount && e.auth?.getString("role") === "cashier"
    && cents(original.getFloat("paid_amount")) + cents(original.getFloat("refunded_amount")) > 0
    && (discount?.studio || 0) !== (previousDiscount?.studio || 0)) {
    require(__hooks + "/studio_money_rights.js").assertAllowed(e.app, e.auth, "change the discount of a paid order");
  }
  record.set("revenue_review", review);
  record.set("revenue_discount", discount);
  record.set("revenue_terms", {
    ...charges,
    studio: charges.studio - (discount?.studio || 0),
    mua: charges.mua - (discount?.mua || 0),
  });
  return subtotal - (discount?.studio || 0) - (discount?.mua || 0);
}

module.exports = { changes, isRate, refit, retakeCents, terms };
