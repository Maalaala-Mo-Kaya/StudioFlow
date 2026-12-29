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
  const items = [];
  for (const id of [...new Set(readList(record.getString("free_add_ons")).filter((id) => typeof id === "string" && id))].slice(0, 20)) {
    let found = null;
    try { found = app.findRecordById("add_ons", id); } catch (_) { /* gone */ }
    if (!found || found.getString("revenue_category") !== "mua") continue;
    ids.push(id);
    items.push(found);
  }
  const most = freeValue(record, items);
  if (record.getFloat("amount") < most) {
    throw new BadRequestError("The package price is lower than the value of its free add-ons for one client (" + most + "). The value comes out of the package price.");
  }
  record.set("free_add_ons", ids);
}

/**
 * The most, in pesos, one client of this package can get free: every listed add-on that fits their type,
 * level, school and gender together (SHS and College versions never both fit).
 */
function freeValue(pkg, items) {
  const levels = require(__hooks + "/studio_levels.js");
  const schools = require(__hooks + "/studio_school_offer.js");
  const active = items.filter((item) => item.getBool("is_active"));
  const all = (own, of) => (own.length ? own : ["", ...new Set(active.flatMap(of))]);
  const kind = pkg.getString("client_kind") || "school";
  let most = 0;
  for (const clientKind of kind === "both" ? ["school", "walkin"] : [kind]) {
    const school = clientKind === "school";
    for (const level of school ? all(levels.packageLevels(pkg), levels.packageLevels) : [""]) {
      for (const id of school ? all(schools.schoolsOf(pkg), schools.schoolsOf) : [""]) {
        for (const gender of ["male", "female"]) {
          const sum = active.filter((item) => offeredTo(item, clientKind, level, gender)
            && (!schools.schoolsOf(item).length || schools.schoolsOf(item).includes(id)))
            .reduce((total, item) => total + cents(item.getFloat("amount")), 0);
          most = Math.max(most, sum / 100);
        }
      }
    }
  }
  return most;
}

/**
 * The add-ons of a package's free list (`ids`) this client gets: every one that is on sale and offered to them.
 * `generalOnly` (a guest while School mode is off, who is offered no school-only add-on).
 */
function freeAddOns(app, ids, clientKind, levelKind, gender, school, generalOnly) {
  const schools = require(__hooks + "/studio_school_offer.js");
  return ids.flatMap((id) => {
    let item = null;
    try { item = app.findRecordById("add_ons", id); } catch (_) { return []; }
    const fits = item.getBool("is_active") && item.getString("revenue_category") === "mua"
      && offeredTo(item, clientKind, levelKind, gender)
      && schools.offered(app, item, clientKind, school, { anyGeneral: true })
      && !(generalOnly && schools.schoolsOf(item).length);
    return fits ? [item] : [];
  });
}

/**
 * A package's free add-ons are locked on its orders: only the package decides them (the package builder).
 * A line sold free can't be left out. A new package brings its own instead, and a corrected gender, level
 * or school swaps to the one of the sold list that fits. Makeup already started or photographed stays as
 * sold, and no artist service is added after the shoot. Running it twice changes nothing.
 */
function followPackage(app, record, items, clientKind) {
  const original = record.original();
  const status = original.getString("status");
  const packageId = record.getString("package");
  const packageChanged = !!packageId && packageId !== original.getString("package");
  const clientChanged = !["released", "cancelled"].includes(status)
    && ["gender", "level", "organization"].some((field) => record.getString(field) !== original.getString(field));
  const shot = !["pending_payment", "paid", "shooting"].includes(status);
  const started = shot || !!original.getString("makeup_state");
  const sold = savedAddOns(original).filter((item) => item?.included);
  let given = [];
  if (packageChanged) given = readList(app.findRecordById("packages", packageId).getString("free_add_ons"));
  else {
    try { given = JSON.parse(original.getString("package_snapshot") || "null")?.free_add_ons || []; } catch (_) { /* none */ }
  }
  // Once makeup has started, a correction swaps nothing: a second free service would be added.
  const follow = packageChanged || (clientChanged && !started);
  const fitting = follow
    ? freeAddOns(app, given, clientKind, clientLevelKind(app, record), record.getString("gender"), record.getString("organization")) : [];
  // Same package: a sold line stays while it is for this client, even if the add-on is no longer on sale.
  const stillFor = (line) => {
    let item = null;
    try { item = app.findRecordById("add_ons", line.id); } catch (_) { return true; }
    return offeredTo(item, clientKind, clientLevelKind(app, record), record.getString("gender"))
      // Its school limit counts only when the school itself is corrected.
      && (record.getString("organization") === original.getString("organization")
        || require(__hooks + "/studio_school_offer.js").offered(app, item, clientKind, record.getString("organization"), { anyGeneral: true }));
  };
  const locked = started || !follow ? sold
    : sold.filter((line) => (packageChanged ? fitting.some((item) => item.id === line.id) : stillFor(line)));
  const dropped = new Set(sold.filter((line) => !locked.includes(line)).map((line) => line.id));
  const next = items.filter((item) => !dropped.has(item?.id));
  const has = (id) => next.some((line) => line?.id === id);
  for (const line of locked) if (!has(line.id)) next.push(line);
  const workflow = require(__hooks + "/studio_workflow.js");
  for (const item of fitting) {
    if (has(item.id) || (shot && workflow.serviceRequirement(item, "add_on"))) continue;
    next.push({ ...snapshotAddOn(item), ...(item.getBool("default_when_no_mua") ? { auto_applied: true } : {}) });
  }
  return next;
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
  const items = followPackage(app, record, savedAddOns(record), clientKind);
  const levelKind = clientLevelKind(app, record);
  const gender = record.getString("gender");
  const [defaultAddOn] = defaultAddOns(app, clientKind, levelKind, gender);
  const isAuto = (item) => item?.auto_applied || (defaultAddOn && item?.id === defaultAddOn.id);
  // The package's free list as it will be saved: the new package's, else the one sold.
  const packageId = record.getString("package");
  let packageLine = null;
  try { packageLine = JSON.parse(record.original().getString("package_snapshot") || "null"); } catch (_) { /* none */ }
  if (packageId && packageId !== record.original().getString("package")) packageLine = snapshotPackage(app.findRecordById("packages", packageId));
  const listed = (item) => markIncluded([item], packageLine)[0].included === true;
  // A free add-on of the package stays, even the automatic one, while it still fits the client.
  const fits = (item) => {
    try { return offeredTo(app.findRecordById("add_ons", item.id), clientKind, levelKind, gender); } catch (_) { return true; }
  };
  const kept = items.filter((item) => !isAuto(item) || (listed(item) && (item.included || fits(item))));
  record.set("add_ons", kept);
  // The automatic add-on is for orders whose package gives no MUA add-on and that bring no makeup.
  const bringsMakeup = require(__hooks + "/studio_workflow.js").purchasedServices(app, record).length > 0;
  if (!kept.some(listed) && !bringsMakeup && defaultAddOn) {
    // Already on the order: keep the price it was sold at.
    const sold = items.find((item) => item?.id === defaultAddOn.id && Number.isFinite(item.amount));
    kept.push(sold ? { ...sold, auto_applied: true } : { ...snapshotAddOn(defaultAddOn), auto_applied: true });
  }
  const marked = markIncluded(kept, packageLine);
  record.set("add_ons", marked);
  return marked;
}

module.exports = { followPackage, freeAddOns, freeValue, studioShareCents, addOnCents, includedCents, markIncluded, cleanFreeAddOns, applyAutoAddOn, cents, cleanInclusions, clientLevelKind, defaultAddOns, offeredTo, packageInclusions, packageInclusionTree, readList, priceAddOns, savedAddOns, snapshotAddOn, snapshotPackage };
