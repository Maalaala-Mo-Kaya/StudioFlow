/// <reference path="../pb_data/types.d.ts" />

// Job order pricing shared by the registration hooks (load with require(__hooks + "/studio_pricing.js") inside a handler).
// total_amount = package price + add-ons + other fees; every price comes from the catalog, never from the client.

const cents = (value) => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : 0);

/** The add-ons saved on a job order (an array, or [] for none / bad data). */
function savedAddOns(record) {
  try {
    const value = JSON.parse(record.getString("add_ons") || "null");
    return Array.isArray(value) ? value : [];
  } catch (_) {
    return [];
  }
}

/** Sum of add-on prices, in centavos. */
function addOnCents(items) {
  return items.reduce((sum, item) => sum + (item?.included ? 0 : cents(item?.amount)), 0);
}

/** Centavos of add-ons that come with the package (item.included): their value, not charged on top of it. */
function includedCents(items) {
  return items.reduce((sum, item) => sum + (item?.included ? cents(item.amount) : 0), 0);
}

/**
 * A package lists add-ons that come free with it (packages.free_add_ons, ids of MUA add-ons). An order's
 * line for one of them keeps its amount as the value (artist pay, studio share and exports read it); only
 * the total skips it (addOnCents) and the package price carries it (studio_revenue.terms).
 * Returns copies with `included` set or cleared to match the package.
 */
function markIncluded(items, packageLine) {
  const free = Array.isArray(packageLine?.free_add_ons) ? packageLine.free_add_ons : [];
  return items.map((item) => {
    const { included, ...rest } = item || {};
    return free.includes(item?.id) && item.revenue_category === "mua" ? { ...rest, included: true } : rest;
  });
}

/**
 * The free add-ons a package saves: unique ids of MUA add-ons that exist (a removed add-on, or one that
 * is no longer MUA, is dropped quietly: the builder can't show it to untick). The package price must
 * cover the most valuable one, since that value is carved out of it.
 */
function cleanFreeAddOns(app, record) {
  const ids = [];
  let most = 0;
  for (const id of [...new Set(readList(record.getString("free_add_ons")).filter((id) => typeof id === "string" && id))].slice(0, 20)) {
    let found = null;
    try { found = app.findRecordById("add_ons", id); } catch (_) { /* gone */ }
    if (!found || found.getString("revenue_category") !== "mua") continue;
    ids.push(id);
    most = Math.max(most, found.getFloat("amount"));
  }
  if (ids.length && record.getFloat("amount") < most) {
    throw new BadRequestError("The package price is lower than the value of its free add-on (" + most + "). The value comes out of the package price.");
  }
  record.set("free_add_ons", ids);
}

/**
 * Whether a catalog add-on is offered to this type of client ("school" | "walkin"; empty client type
 * means both) and, when `levelKind` is given (a school client's level kind, studio_levels.levelKey), to
 * that level: an add-on with levels (add_ons.levels) is for school clients of those levels only.
 * `levelKind` undefined skips the level check (callers that don't know the client).
 * `gender` ("male" | "female" | "" for a client with none): an add-on for one gender (add_ons.gender,
 * MUA add-ons only) is offered to that gender; undefined skips the check.
 */
function offeredTo(item, clientKind, levelKind, gender) {
  const kind = item.getString("client_kind") || "both";
  if (kind !== "both" && kind !== (clientKind || "school")) return false;
  const forGender = item.getString("gender") || "both";
  if (gender !== undefined && forGender !== "both" && forGender !== gender) return false;
  if (levelKind === undefined) return true;
  const levels = require(__hooks + "/studio_levels.js").packageLevels(item);
  if (!levels.length) return true;
  return (clientKind || "school") === "school" && levels.includes(levelKind);
}

/** The level kind of a job order's client ("" for walk-in clients or no level). */
function clientLevelKind(app, record) {
  if (record.getString("client_kind") === "walkin") return "";
  return require(__hooks + "/studio_levels.js").kindOf(app, record.getString("level"));
}

/**
 * The automatic add-ons for clients without makeup, for this client type and level: one made for the
 * client's level first, then one for every level.
 */
function defaultAddOns(app, clientKind, levelKind, gender) {
  const levels = require(__hooks + "/studio_levels.js");
  return app.findRecordsByFilter("add_ons", "is_active = true && default_when_no_mua = true", "", 0, 0)
    .filter((item) => offeredTo(item, clientKind, levelKind, gender))
    .sort((a, b) => levels.packageLevels(b).length - levels.packageLevels(a).length);
}

/**
 * The studio's share of a sold MUA add-on line in centavos: the share it was sold with, or, for orders
 * sold before shares were kept on them, the catalog's share now. Never more than the line.
 */
function studioShareCents(app, item) {
  if (item?.revenue_category !== "mua") return 0;
  const quantity = Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 1;
  let share = item.studio_share;
  if (!Number.isFinite(share)) {
    const [found] = app.findRecordsByFilter("add_ons", "id = {:id}", "", 1, 0, { id: item.id || "" });
    share = found ? found.getFloat("studio_share") : 0;
  }
  return Math.max(0, Math.min(cents(share || 0) * quantity, cents(item.amount) * quantity));
}

function snapshotAddOn(item) {
  const snapshot = {
    id: item.id, code: item.getString("code"), name: item.getString("name"), amount: item.getFloat("amount"),
    revenue_category: item.getString("revenue_category"),
  };
  // The studio's share of an MUA add-on, as it was when sold (0 included, so a later change in the
  // catalog never moves money on this order). Artists are paid the price minus it.
  if (snapshot.revenue_category === "mua") snapshot.studio_share = item.getFloat("studio_share") || 0;
  // Priced by the cashier for this client (studio_counter_price.js): ₱0 and unpriced until then.
  if (item.getBool("counter_priced")) Object.assign(snapshot, { amount: 0, counter_priced: true, priced: false, detail: "" });
  return snapshot;
}

/**
 * A package's inclusions (or freebies) as a list of text items (saved as a JSON array or a
 * JSON-encoded string).
 */
function packageInclusions(pkg, field = "inclusions") {
  const value = readList(pkg.getString(field));
  return value.filter((item) => typeof item === "string" && item.trim());
}

/** A JSON list (saved as an array or a JSON-encoded string); plain text is one item. */
function readList(text) {
  let value = text;
  for (let i = 0; i < 2 && typeof value === "string"; i++) {
    // Not JSON: an old record holding one plain-text inclusion.
    try { value = JSON.parse(value || "null"); } catch (_) { return value.trim() ? [value] : []; }
  }
  return Array.isArray(value) ? value : [];
}

/**
 * Inclusions can be plain items or titled sections with items inside, and a section may hold
 * sub-sections, three levels in all: ["Toga w/out cap", { title: "Frame and Prints", items: ["33 pcs
 * hard copy", { title: "Toga w/out cap", items: [{ title: "Colored", items: ["1 pc - 8R"] }] }] }]. Cleans text, drops empty
 * entries, and returns { items } or { problem }. Keep in step with src/utils/inclusions.ts.
 */
function cleanInclusions(raw, depth = 0) {
  const items = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (typeof entry === "string") {
      const text = entry.trim().replace(/\s+/g, " ");
      if (!text) continue;
      if (text.length > 200) return { problem: "Keep each inclusion under 200 characters." };
      items.push(text);
    } else if (entry && typeof entry === "object") {
      const title = typeof entry.title === "string" ? entry.title.trim().replace(/\s+/g, " ") : "";
      if (depth >= 3) return { problem: "Sections can hold sub-sections two levels deep, but not deeper than that." };
      const inner = cleanInclusions(entry.items, depth + 1);
      if (inner.problem) return inner;
      if (!title && !inner.items.length) continue;
      if (!title) return { problem: "Give each inclusion section a title, such as Frame and Prints." };
      if (title.length > 120) return { problem: "Keep section titles under 120 characters." };
      items.push({ title, items: inner.items });
    }
  }
  if (items.length > 100) return { problem: "A package can list up to 100 inclusions per level." };
  return { items };
}

/** A package's inclusions with their sections, cleaned (for the job order snapshot). */
function packageInclusionTree(pkg) {
  const cleaned = cleanInclusions(readList(pkg.getString("inclusions")));
  return cleaned.items || [];
}

/**
 * What the client bought, frozen on the job order: price, name and the package contents
 * (inclusions, freebies and photo selection limit), so later catalog edits don't change past orders.
 */
function snapshotPackage(pkg) {
  return {
    id: pkg.id, code: pkg.getString("code"), name: pkg.getString("name"), amount: pkg.getFloat("amount"),
    revenue_category: pkg.getString("revenue_category"), free_add_ons: readList(pkg.getString("free_add_ons")).filter((id) => typeof id === "string"),
    inclusions: packageInclusionTree(pkg), freebies: packageInclusions(pkg, "freebies"),
    photo_selection_limit: pkg.getInt("photo_selection_limit"),
  };
}

/**
 * Turns the client's add-on choices into catalog snapshots { id, code, name, amount }.
 * Add-ons already on the job order (`previous`) keep the price they were sold at; new ones must be
 * active catalog items offered to this type of client, and take today's price.
 * Unknown, inactive, repeated or wrong-client-type add-ons are refused.
 * `anyLevel` (the admin's MUA billing fix, studio_mua_fix.js): a school client may take an add-on made
 * for another school level (the same service at that level's price), to correct what was charged; it
 * also lifts the gender limit. `gender` (the client's, "" when none) limits add-ons made for one gender;
 * undefined skips that check.
 */
function priceAddOns(app, selections, previous = [], clientKind = "school", levelKind = "", { anyLevel = false, school, gender } = {}) {
  if (!Array.isArray(selections)) throw new BadRequestError("Invalid add-on selection.");
  const kept = new Map(previous.filter((item) => item?.id).map((item) => [item.id, item]));
  const legacy = previous.filter((item) => item && !item.id);
  let catalog = null;
  const used = new Set();
  return selections.map((selection) => {
    if (!selection || typeof selection !== "object") throw new BadRequestError("Invalid add-on selection.");
    const existing = selection.id ? kept.get(selection.id)
      : legacy.find((item) => selection.code ? item.code === selection.code : item.name === selection.name);
    if (existing) {
      const key = existing.id || "legacy:" + (existing.code || existing.name);
      if (used.has(key)) throw new BadRequestError("Each add-on can only be selected once.");
      used.add(key);
      return existing;
    }
    catalog ??= app.findAllRecords("add_ons");
    // Older registration clients submit a code or name instead of an id.
    const matches = catalog.filter((item) => (selection.id ? item.id === selection.id
      : selection.code ? item.getString("code") === selection.code : item.getString("name") === selection.name));
    const item = matches[0];
    if (matches.length !== 1 || !item.getBool("is_active")) {
      throw new BadRequestError("A selected add-on is no longer available. Refresh the form and try again.");
    }
    if (!offeredTo(item, clientKind)) {
      throw new BadRequestError(`"${item.getString("name")}" is not offered to ${clientKind === "walkin" ? "walk-in" : "school"} clients.`);
    }
    // An add-on for some school levels only (its price is set for them).
    if (!(anyLevel && clientKind === "school") && !offeredTo(item, clientKind, levelKind)) {
      const levels = require(__hooks + "/studio_levels.js");
      throw new BadRequestError(`"${item.getString("name")}" is for ${levels.levelNames(app, levels.packageLevels(item))} clients only. Choose the add-on for this client's level.`);
    }
    // An MUA add-on made for one gender (add_ons.gender).
    if (!anyLevel && !offeredTo(item, clientKind, undefined, gender)) {
      throw new BadRequestError(`"${item.getString("name")}" is for ${item.getString("gender") === "male" ? "male" : "female"} clients only.`);
    }
    // An add-on made for some schools only (studio_school_offer.js); `school` undefined skips it.
    if (!anyLevel && school !== undefined
      && !require(__hooks + "/studio_school_offer.js").offered(app, item, clientKind, school, { anyGeneral: true })) {
      throw new BadRequestError(`"${item.getString("name")}" is not offered to this school.`);
    }
    if (used.has(item.id)) throw new BadRequestError("Each add-on can only be selected once.");
    used.add(item.id);
    return snapshotAddOn(item);
  });
}

/**
 * The automatic add-on (the default for clients without makeup or grooming) follows an edited order:
 * it is kept or added when the order no longer brings makeup, and dropped when it does.
 * Works on the order's add-ons as sent (ids) or priced; sets and returns the adjusted list.
 * Both registration update hooks call it, so the result doesn't depend on which hook runs first.
 */
function applyAutoAddOn(app, record, clientKind) {
  const items = savedAddOns(record);
  const [defaultAddOn] = defaultAddOns(app, clientKind, clientLevelKind(app, record), record.getString("gender"));
  const isAuto = (item) => item?.auto_applied || (defaultAddOn && item?.id === defaultAddOn.id);
  const kept = items.filter((item) => !isAuto(item));
  record.set("add_ons", kept);
  const bringsMakeup = require(__hooks + "/studio_workflow.js").purchasedServices(app, record).length > 0;
  if (!bringsMakeup && defaultAddOn) {
    // Already on the order: keep the price it was sold at.
    const sold = items.find((item) => item?.id === defaultAddOn.id && Number.isFinite(item.amount));
    kept.push(sold ? { ...sold, auto_applied: true } : { ...snapshotAddOn(defaultAddOn), auto_applied: true });
  }
  let packageLine = null;
  try { packageLine = JSON.parse(record.getString("package_snapshot") || "null"); } catch (_) { /* none */ }
  const marked = markIncluded(kept, packageLine);
  record.set("add_ons", marked);
  return marked;
}

module.exports = { studioShareCents, addOnCents, includedCents, markIncluded, cleanFreeAddOns, applyAutoAddOn, cents, cleanInclusions, clientLevelKind, defaultAddOns, offeredTo, packageInclusions, packageInclusionTree, readList, priceAddOns, savedAddOns, snapshotAddOn, snapshotPackage };
