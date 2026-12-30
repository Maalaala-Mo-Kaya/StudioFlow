/// <reference path="../pb_data/types.d.ts" />

// Job order price: package + add-ons + other fees, always from the catalog (studio_pricing.js).

onRecordCreateRequest((e) => {
  const pricing = require(__hooks + "/studio_pricing.js");
  if (!e.hasSuperuserAuth() && e.auth?.getString("role") !== "admin") {
    e.record.set("pictorial_date", "");
  }
  // PocketBase exposes JSON fields as JSONRaw. Read the JSON text before using it as an array.
  let selections;
  try { selections = JSON.parse(e.record.getString("add_ons") || "null") ?? []; } catch (_) { throw new BadRequestError("Invalid add-on selection."); }
  // Runs before registration_validation sets the default client type: empty means a school client.
  const clientKind = e.record.getString("client_kind") === "walkin" ? "walkin" : "school";
  const body = e.requestInfo().body || {};
  const quote = body.no_mua_default_quote;
  const app = e.app;
  return app.runInTransaction((tx) => {
    // Use one catalog snapshot for the quote, service requirements and sold prices.
    e.app = tx;
    try {
      if (!e.auth) {
        const requestId = body.registration_request_id;
        if (typeof requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId)) {
          throw new ApiError(409, "Refresh the registration form before submitting.");
        }
        // Acquire the write lock before checking the published configuration or a retried submission.
        tx.db().newQuery("UPDATE studio_settings SET id = id WHERE key = 'main'").execute();
        const [existing] = tx.findRecordsByFilter("registrations", "kiosk_request_id = {:requestId}", "", 1, 0, { requestId });
        // A resubmit after a lost reply: say what was saved, since anything changed since then was not.
        if (existing) {
          const sold = require(__hooks + "/studio_workflow.js").json(existing, "package_snapshot");
          return e.json(200, { id: existing.id, saved: {
            family_name: existing.getString("family_name"), given_name: existing.getString("given_name"),
            middle_name: existing.getString("middle_name"), total_amount: existing.getFloat("total_amount"),
            payment_type: existing.getString("payment_type"), planned_downpayment: existing.getFloat("planned_downpayment"),
            expand: { package: { name: sold?.name || "" } },
          } });
        }
        const version = require(__hooks + "/studio_registration_catalog.js").configuration(tx).version;
        if (body.registration_version !== version) {
          throw new ApiError(409, "The registration form was updated. Load the latest configuration and review your answers.");
        }
        e.record.set("kiosk_request_id", requestId);
      } else {
        e.record.set("kiosk_request_id", "");
      }
      const workflow = require(__hooks + "/studio_workflow.js");
      // Add-ons for some school levels only: the client's level decides which are offered (and the default).
      const levelKind = pricing.clientLevelKind(tx, e.record);
      const gender = e.record.getString("gender");
      const [defaultAddOn] = pricing.defaultAddOns(tx, clientKind, levelKind, gender);
      // The package's free add-ons are on the order whatever was sent (studio_pricing.freeAddOns).
      let pkg = null;
      try { pkg = tx.findRecordById("packages", e.record.getString("package")); } catch (_) { /* validation refuses it */ }
      const generalOnly = !e.auth && !require(__hooks + "/studio_kiosk_schools.js").limit(tx);
      const free = pkg ? pricing.freeAddOns(tx, pricing.readList(pkg.getString("free_add_ons")), clientKind, levelKind, gender, e.record.getString("organization"), generalOnly) : [];
      const freeIds = new Set(free.map((item) => item.id));
      const addOns = pricing.priceAddOns(tx, selections, [], clientKind, levelKind, { school: e.record.getString("organization"), gender })
        .filter((item) => item.id !== defaultAddOn?.id && !freeIds.has(item.id));
      if (!e.auth && addOns.filter((item) => item.revenue_category === "mua" ||
        (item.revenue_category !== "studio" && workflow.serviceRequirement(tx.findRecordById("add_ons", item.id), "add_on"))).length > 1) {
        throw new BadRequestError("Choose only one Makeup Artist Service.");
      }
      const withFree = [...addOns, ...free.map((item) => ({
        ...pricing.snapshotAddOn(item), ...(item.getBool("default_when_no_mua") ? { auto_applied: true } : {}),
      }))];
      e.record.set("add_ons", withFree);
      const auto = e.record.getString("package") && defaultAddOn && !free.length
        && !workflow.purchasedServices(tx, e.record).length ? defaultAddOn : null;
      const expected = auto ? auto.id + ":" + pricing.cents(auto.getFloat("amount")) : "none";
      if (quote !== undefined && quote !== expected) {
        throw new BadRequestError("The automatic add-on changed. Review the updated package total and submit again.");
      }
      if (auto) e.record.set("add_ons", [...withFree, { ...pricing.snapshotAddOn(auto), auto_applied: true }]);
      return e.next();
    } finally { e.app = app; }
  });
}, "registrations");

onRecordCreate((e) => {
  const pricing = require(__hooks + "/studio_pricing.js");
  const packageId = e.record.getString("package");
  const pkg = packageId ? e.app.findRecordById("packages", packageId) : null;
  const base = pkg ? pkg.getFloat("amount") : 0;
  e.record.set("package_snapshot", pkg ? pricing.snapshotPackage(pkg) : null);
  e.record.set("add_ons", pricing.markIncluded(pricing.savedAddOns(e.record), pkg ? pricing.snapshotPackage(pkg) : null));
  const total = pricing.cents(base) + pricing.addOnCents(pricing.savedAddOns(e.record)) + pricing.cents(e.record.getFloat("other_fees"));
  e.record.set("total_amount", total / 100);
  e.record.set("revenue_terms", require(__hooks + "/studio_revenue.js").terms(e.record, total));
  e.record.set("revenue_review", null);
  e.record.set("revenue_discount", null);
  e.record.set("balance", Math.max(0, total - pricing.cents(e.record.getFloat("paid_amount"))) / 100);
  // The downpayment the client said they will pay (whole pesos, less than the total). A hint for the
  // cashier, never a charge: anything else becomes a full payment (whole total) or "not said" (0).
  const planned = Math.floor(Number(e.record.get("planned_downpayment")) || 0);
  if (e.record.getString("payment_type") !== "downpayment" || planned <= 0) {
    e.record.set("planned_downpayment", 0);
  } else if (planned * 100 >= total) {
    e.record.set("payment_type", "full");
    e.record.set("planned_downpayment", 0);
  } else {
    e.record.set("planned_downpayment", planned);
  }
  return e.next();
}, "registrations");

onRecordUpdateRequest((e) => {
  const pricing = require(__hooks + "/studio_pricing.js");
  const { cents } = pricing;
  const original = e.record.original();
  const body = e.requestInfo().body || {};
  const cashierEdits = require(__hooks + "/studio_cashier_edits.js");
  const cashierEdit = Object.hasOwn(body, cashierEdits.versionField);
  if (cashierEdit) cashierEdits.validateRequest(e, body, original);
  // The cashier's Edit has the admin's rights over the job order itself (studio_cashier_edits.js).
  const isAdmin = e.hasSuperuserAuth() || e.auth?.getString("role") === "admin" || cashierEdit;
  if (e.record.getString("pictorial_date") !== original.getString("pictorial_date") && !isAdmin) {
    throw new ForbiddenError("Only administrators can schedule pictorial dates.");
  }

  // Other fees change the price: admin only, never negative.
  const fees = cents(e.record.getFloat("other_fees"));
  const feesChanged = fees !== cents(original.getFloat("other_fees"));
  if (feesChanged && !isAdmin) throw new ForbiddenError("Only administrators can change other fees.");
  if (fees < 0) throw new BadRequestError("Other fees can't be negative.");

  const clientKind = e.record.getString("client_kind") === "walkin" ? "walkin" : "school";
  const packageId = e.record.getString("package");
  const packageChanged = Boolean(packageId) && packageId !== original.getString("package");
  // Add-ons: admin only. Ones already on the order keep their price; new ones come from the catalog.
  const previousAddOns = pricing.savedAddOns(original);
  let addOns = previousAddOns;
  const addOnsSent = "add_ons" in (e.requestInfo().body || {});
  // The admin's MUA billing fix may charge another school level's MUA add-on (checkItems below
  // still refuses any change to a Studio add-on).
  const muaFix = require(__hooks + "/studio_mua_fix.js").requested(e);
  if (addOnsSent) {
    let selections;
    try { selections = JSON.parse(e.record.getString("add_ons") || "null") ?? []; } catch (_) { throw new BadRequestError("Invalid add-on selection."); }
    addOns = pricing.priceAddOns(e.app, selections, previousAddOns, clientKind, pricing.clientLevelKind(e.app, e.record),
      { anyLevel: !!muaFix, school: e.record.getString("organization"), gender: e.record.getString("gender") });
  }
  // The package's free add-ons are locked: put back if left out, swapped with a new package or a
  // corrected client (before the checks below).
  addOns = pricing.followPackage(e.app, e.record, addOns, clientKind);
  // The client's school level changed: an add-on made for another level (its price is for that level)
  // must be swapped first; the automatic add-on follows the new level below.
  const levelChanged = clientKind === "school" && e.record.getString("level") !== original.getString("level");
  const school = e.record.getString("organization");
  const schoolChanged = clientKind === "school" && school !== original.getString("organization");
  const schoolOffer = require(__hooks + "/studio_school_offer.js");
  // A released or cancelled order keeps what it was sold with (nothing on it can be swapped), so
  // correcting its client's gender, level or school is not checked against the items.
  const closed = ["released", "cancelled"].includes(original.getString("status"));
  // The client's gender changed: an MUA add-on made for the other gender must be swapped first.
  const genderChanged = e.record.getString("gender") !== original.getString("gender");
  if (genderChanged && !closed) {
    for (const item of addOns) {
      if (!item?.id || item.auto_applied || item.included) continue;
      let record = null;
      try { record = e.app.findRecordById("add_ons", item.id); } catch (_) { continue; }
      if (!pricing.offeredTo(record, clientKind, undefined, e.record.getString("gender"))) {
        throw new BadRequestError(`"${item.name}" is for ${record.getString("gender")} clients only. Swap it for the add-on of the client's new gender.`);
      }
    }
  }
  if ((levelChanged || schoolChanged) && !closed) {
    const levelKind = pricing.clientLevelKind(e.app, e.record);
    const levels = require(__hooks + "/studio_levels.js");
    for (const item of addOns) {
      if (!item?.id || item.auto_applied || item.included) continue;
      let record = null;
      try { record = e.app.findRecordById("add_ons", item.id); } catch (_) { continue; }
      if (!pricing.offeredTo(record, clientKind, levelKind)) {
        throw new BadRequestError(`"${item.name}" is for ${levels.levelNames(e.app, levels.packageLevels(record))} clients only. Swap it for the add-on of the client's new level.`);
      }
      // The school is checked only when it changes: what was sold stays, even if it was limited since.
      if (schoolChanged && !schoolOffer.offered(e.app, record, clientKind, school, { anyGeneral: true })) {
        throw new BadRequestError(`"${item.name}" is not offered to the client's new school. Remove or swap it first.`);
      }
    }
    // The same for the package kept on the order (a changed package is checked below).
    const keptPackage = !packageChanged && packageId ? e.app.findRecordById("packages", packageId) : null;
    if (keptPackage && !levels.offeredToLevel(e.app, keptPackage, e.record.getString("level"))) {
      throw new BadRequestError(`"${keptPackage.getString("name")}" is for ${levels.levelNames(e.app, levels.packageLevels(keptPackage))} clients only. Choose a package for the client's new level.`);
    }
    if (keptPackage && schoolChanged && !schoolOffer.offered(e.app, keptPackage, clientKind, school)) {
      throw new BadRequestError(`"${keptPackage.getString("name")}" is not offered to the client's new school. Choose another package.`);
    }
  }
  // Changed = a different set of add-ons or prices (resending the same list is not a change).
  const key = (items) => JSON.stringify(items.map((item) => [item.id ?? item.name, pricing.cents(item.amount)]));
  let addOnsChanged = key(addOns) !== key(previousAddOns);
  // The cashier may add add-ons at the counter (at catalog price), but not remove or reprice
  // what is already on the order; package, fees and removals stay with administrators.
  const isCashier = e.auth?.getString("role") === "cashier";
  const itemKey = (item) => item.id ?? item.name;
  if (addOnsChanged && isCashier && !cashierEdit) {
    const kept = new Map(addOns.map((item) => [itemKey(item), item]));
    // The automatic no-makeup add-on is the system's: adding makeup drops it (applyAutoAddOn, which the
    // other update hook may already have run), so its going is not the cashier removing something.
    if (previousAddOns.some((item) => !item.auto_applied
      && (!kept.has(itemKey(item)) || cents(kept.get(itemKey(item)).amount) !== cents(item.amount)))) {
      throw new ForbiddenError("The cashier can only add add-ons. Ask an administrator to remove or change one.");
    }
  } else if (addOnsChanged && !isAdmin && !cashierEdit) throw new ForbiddenError("Only administrators can change add-ons.");

  // A released order is closed, and a cancelled one owes nothing until it is restored. An admin's MUA
  // billing fix (studio_mua_fix.js) may still correct a released order's MUA add-ons.
  const status = original.getString("status");
  if (muaFix) {
    require(__hooks + "/studio_mua_fix.js").checkItems(e.app, { previous: previousAddOns, next: addOns, packageChanged, feesChanged, status });
  } else if ((packageChanged || addOnsChanged || feesChanged) && ["released", "cancelled"].includes(status)) {
    throw new BadRequestError(status === "released"
      ? "This order was already released, so its package, add-ons and fees can't change."
      : "This order is cancelled. Restore it before changing its package, add-ons or fees.");
  }
  // A new package must be on sale and offered to this type of client (the same rule as the kiosk).
  const pkg = packageChanged ? e.app.findRecordById("packages", packageId) : null;
  if (pkg && !pkg.getBool("is_active")) {
    throw new BadRequestError(`"${pkg.getString("name")}" is no longer offered. Choose an active package.`);
  }
  if (pkg && ![clientKind, "both"].includes(pkg.getString("client_kind") || "school")) {
    throw new BadRequestError(`"${pkg.getString("name")}" is not offered to ${clientKind === "walkin" ? "walk-in" : "school"} clients.`);
  }
  // A package for some school levels only (studio_levels.js): the client's level must be one of them.
  if (pkg && clientKind === "school") {
    const levels = require(__hooks + "/studio_levels.js");
    if (!levels.offeredToLevel(e.app, pkg, e.record.getString("level"))) {
      throw new BadRequestError(`"${pkg.getString("name")}" is for ${levels.levelNames(e.app, levels.packageLevels(pkg))} clients only. Choose a package for this client's level.`);
    }
  }

  if (pkg && !schoolOffer.offered(e.app, pkg, clientKind, school)) {
    throw new BadRequestError(`"${pkg.getString("name")}" is not offered to this client's school. Choose another package.`);
  }

  // The automatic add-on follows the edited order (see studio_pricing.applyAutoAddOn), and the level.
  if (packageChanged || addOnsChanged || ((levelChanged || genderChanged) && !["released", "cancelled"].includes(status))) {
    e.record.set("add_ons", addOns);
    addOns = pricing.applyAutoAddOn(e.app, e.record, clientKind);
    addOnsChanged = key(addOns) !== key(previousAddOns);
  }
  // Unchanged: keep exactly what was saved (older records may carry extra fields such as quantity).
  e.record.set("add_ons", addOnsChanged ? addOns : original.get("add_ons"));

  const originalDiscount = require(__hooks + "/studio_workflow.js").json(original, "revenue_discount");
  const subtotal = cents(original.getFloat("total_amount")) + (originalDiscount?.studio || 0) + (originalDiscount?.mua || 0);
  let total = subtotal;
  // Makeup included in the package follows the package (a new one, or the one sold).
  const soldPackage = pkg ? pricing.snapshotPackage(pkg) : require(__hooks + "/studio_workflow.js").json(original, "package_snapshot");
  const withIncluded = pricing.markIncluded(addOns, soldPackage);
  // Only the free mark counts: saved lines have their fields in another order, which is not a change.
  if (withIncluded.some((item, index) => !!item.included !== !!addOns[index].included)) {
    addOns = withIncluded;
    addOnsChanged = JSON.stringify(addOns) !== JSON.stringify(previousAddOns);
    e.record.set("add_ons", addOns);
  }
  if (pkg) {
    const base = pkg.getFloat("amount");
    e.record.set("package_snapshot", pricing.snapshotPackage(pkg));
    total = cents(base) + pricing.addOnCents(addOns) + fees;
  } else {
    e.record.set("package_snapshot", original.get("package_snapshot"));
    // Same package: keep the price it was sold at and swap only what changed.
    if (feesChanged || addOnsChanged) {
      total = subtotal - pricing.addOnCents(previousAddOns) - cents(original.getFloat("other_fees"))
        + pricing.addOnCents(addOns) + fees;
    }
  }
  const itemsChanged = packageChanged || addOnsChanged || feesChanged;
  // Server-written history (below): never taken from the request.
  e.record.set("order_changes", original.get("order_changes"));
  if ("order_discount" in body && !isAdmin) throw new ForbiddenError("Use the cashier discount action.");
  if (itemsChanged || "review_mua_amount" in body || "order_discount" in body) {
    const final = require(__hooks + "/studio_revenue.js").changes(e, original, total, itemsChanged);
    e.record.set("total_amount", final / 100);
    // Balance and payment status from the receipts and refunds (a cancelled order still owes nothing).
    const ledgerRules = require(__hooks + "/studio_ledger.js");
    ledgerRules.applyTotals(e.record, ledgerRules.ledger(e.app, e.record));
    // A discount set or changed on its own (Edit, also after payment): in the order's history.
    if (!itemsChanged && "order_discount" in body) {
      const workflow = require(__hooks + "/studio_workflow.js");
      const creditOf = (discount) => ((discount?.studio || 0) + (discount?.mua || 0)) / 100;
      const from = creditOf(workflow.json(original, "revenue_discount"));
      const after = workflow.json(e.record, "revenue_discount");
      const to = creditOf(after);
      if (from !== to) {
        const history = workflow.json(original, "order_changes");
        e.record.set("order_changes", [...(Array.isArray(history) ? history : []), {
          at: new Date().toISOString(), by: e.auth ? ledgerRules.actorName(e.auth) : "Superuser", kind: "discount",
          reason: after?.reason || "", added: [], removed: [], discount: { from, to },
          total_before: original.getFloat("total_amount"), total_after: e.record.getFloat("total_amount"),
        }]);
      }
    }
  } else {
    e.record.set("total_amount", original.getFloat("total_amount"));
    for (const field of ["revenue_terms", "revenue_review", "revenue_discount"]) e.record.set(field, original.get(field));
  }

  if (itemsChanged) {
    const workflow = require(__hooks + "/studio_workflow.js");
    if (cashierEdit && cashierEdits.unpaid(original)) {
      // An unpaid client stays pending. Derive their MUA services from the priced selections.
      const saved = workflow.makeupServices(original);
      const services = workflow.purchasedServices(e.app, e.record, original);
      if (JSON.stringify(saved) !== JSON.stringify(services)) {
        workflow.saveMakeupServices(e.record, services);
        e.record.set("makeup_version", original.getInt("makeup_version") + 1);
      }
    }
    // What changed, for the order's history and the next payment receipt ("Added · Extra 8R Frame ₱350").
    const priceOf = (item) => cents(item.amount) / 100;
    const line = (item) => ({ name: item.name, amount: priceOf(item) });
    const beforeKeys = new Set(previousAddOns.map(itemKey));
    const afterKeys = new Set(addOns.map(itemKey));
    const added = addOns.filter((item) => !beforeKeys.has(itemKey(item))).map(line);
    const removed = previousAddOns.filter((item) => !afterKeys.has(itemKey(item))).map(line);
    const oldPackage = workflow.json(original, "package_snapshot");
    // The discount followed the new Studio charges (studio_revenue.js refit): pesos before and after.
    const creditOf = (discount) => ((discount?.studio || 0) + (discount?.mua || 0)) / 100;
    const creditBefore = creditOf(workflow.json(original, "revenue_discount"));
    const creditAfter = creditOf(workflow.json(e.record, "revenue_discount"));
    const change = {
      at: new Date().toISOString(),
      by: e.auth ? require(__hooks + "/studio_ledger.js").actorName(e.auth) : "Superuser",
      added, removed,
      ...(pkg ? { package: { from: oldPackage?.name || "", to: pkg.getString("name"), amount: pkg.getFloat("amount") } } : {}),
      ...(feesChanged ? { fees: { from: original.getFloat("other_fees"), to: fees / 100 } } : {}),
      ...(creditBefore !== creditAfter ? { discount: { from: creditBefore, to: creditAfter } } : {}),
      total_before: original.getFloat("total_amount"),
      total_after: e.record.getFloat("total_amount"),
      ...(muaFix ? { kind: "mua_billing_fix", reason: muaFix.reason } : {}),
    };
    const history = workflow.json(original, "order_changes");
    e.record.set("order_changes", [...(Array.isArray(history) ? history : []), change]);

    // Something new to make: an order whose production was marked ready goes back to In production,
    // so it leaves Ready for Pickup (and its pickup notice resets) until an admin marks it ready again.
    const readyStatus = ["completed", "ready_for_pickup"].includes(status);
    const readyFraming = ["framed", "ready_for_pickup"].includes(original.getString("framing_status"));
    // (A MUA billing fix adds nothing to make.)
    if (!muaFix && (pkg || added.length) && (readyStatus || readyFraming)) {
      e.record.set("framing_status", "in_production");
      if (readyStatus) e.record.set("status", "done_shooting");
    }
  }
  return e.next();
}, "registrations");

// Catalog prices can't be negative: a package or add-on below ₱0 would lower every job order that uses it.
// Their client type is "school", "walkin" or "both" (empty: packages mean school, add-ons mean both).
const checkCatalogPrice = (e) => {
  const amount = e.record.getFloat("amount");
  if (!Number.isFinite(amount) || amount < 0) throw new BadRequestError("The price can't be negative.");
  if (!["", "school", "walkin", "both"].includes(e.record.getString("client_kind"))) {
    throw new BadRequestError("Choose who it is offered to: school, walk-in or both.");
  }
  const table = e.record.collection().name;
  // A package's freebies are saved as a clean list of text items.
  if (table === "packages") {
    // The kiosk line under the price ("with 10x12 PREMIUM frame"); empty shows the frame.
    e.record.set("tagline", e.record.getString("tagline").trim().replace(/\s+/g, " "));
    // The builder sends `structure` (the package's poses and single items); a package written
    // as text (Import from File, older screens) is converted to one. Either way the shown
    // inclusions, freebies and options are rendered from it (studio_catalog.js).
    const catalog = require(__hooks + "/studio_catalog.js");
    const body = e.requestInfo().body || {};
    let structure = null;
    if (Object.hasOwn(body, "structure")) {
      const checked = catalog.validate(e.app, e.record.getString("structure"));
      if (checked.problem) throw new BadRequestError(checked.problem);
      structure = checked.structure;
    } else if (["inclusions", "freebies", "option_groups"].some((field) => Object.hasOwn(body, field))) {
      structure = catalog.convertLegacy(e.app, e.record.getString("inclusions"), e.record.getString("freebies"),
        e.record.getString("option_groups"), e.record.getInt("photo_selection_limit"));
    } else if (Object.hasOwn(body, "photo_selection_limit") && e.record.getString("structure")) {
      structure = catalog.readJson(e.record.getString("structure"));
    }
    if (structure) {
      const out = catalog.render(e.app, structure, e.record.getInt("photo_selection_limit"));
      e.record.set("structure", structure);
      e.record.set("inclusions", out.inclusions);
      e.record.set("freebies", out.freebies);
      e.record.set("option_groups", out.option_groups);
    }
    const pricing = require(__hooks + "/studio_pricing.js");
    const freebies = pricing.packageInclusions(e.record, "freebies").map((item) => item.trim()).filter(Boolean);
    if (freebies.some((item) => item.length > 200)) throw new BadRequestError("Keep each freebie under 200 characters.");
    e.record.set("freebies", freebies);
    // Inclusions: plain items and titled sections (two levels), cleaned and saved as a list.
    const inclusions = pricing.cleanInclusions(pricing.readList(e.record.getString("inclusions")));
    if (inclusions.problem) throw new BadRequestError(inclusions.problem);
    e.record.set("inclusions", inclusions.items);
    // Option groups the client chooses from (studio_package_options.js), cleaned and given ids.
    const options = require(__hooks + "/studio_package_options.js").normalizeGroups(e.record.getString("option_groups"));
    if (options.problem) throw new BadRequestError(options.problem);
    e.record.set("option_groups", options.groups);
  }
  // Codes are unique per collection, ignoring case (idx_packages_code / idx_add_ons_code are the
  // backstop when two saves race). Checked here first for a clear message.
  const code = e.record.getString("code").trim();
  e.record.set("code", code);
  if (code) {
    const found = new DynamicModel({ n: 0 });
    e.app.db().newQuery(`SELECT COUNT(*) AS n FROM ${table} WHERE code = {:code} COLLATE NOCASE AND id != {:id}`)
      .bind({ code, id: e.record.id }).one(found);
    if (found.n) {
      throw new BadRequestError(`Code ${code} is already used by another ${table === "packages" ? "package" : "add-on"}.`);
    }
  }
  // Where its money goes. Without it, a sale's cash can't be counted as Studio or MUA revenue
  // (it stays unallocated even when the order is fully paid). Older records saved before the field
  // existed must be given one on their next save.
  // (A single item's linked add-on is always Studio; studio_catalog.pb.js refuses saving it directly with its own message.)
  if (!e.record.getString("catalog_item") && !["studio", "mua"].includes(e.record.getString("revenue_category"))) {
    throw new BadRequestError(`Choose where this ${table === "packages" ? "package" : "add-on"}'s money goes: Studio revenue or Other Payment — MUA.`);
  }
  // An MUA add-on's studio share (pesos of its price kept by the studio). Studio add-ons have none.
  if (table === "add_ons" && e.record.collection().fields.getByName("studio_share")) {
    const share = e.record.getFloat("studio_share");
    if (e.record.getString("revenue_category") !== "mua") e.record.set("studio_share", 0);
    else if (!Number.isFinite(share) || share < 0) throw new BadRequestError("The studio share can't be negative.");
    else if (share > amount) throw new BadRequestError("The studio share can't be more than the add-on's price.");
    else e.record.set("studio_share", Math.round(share * 100) / 100);
  }
  // A package's free add-on is carved out of the package price (studio_pricing.cleanFreeAddOns): raising
  // the add-on's price above such a package would make its new orders' revenue negative (all unallocated).
  if (table === "add_ons" && e.record.id && e.record.getString("revenue_category") === "mua") {
    const pricing = require(__hooks + "/studio_pricing.js");
    for (const pkg of e.app.findRecordsByFilter("packages", "free_add_ons ~ {:id}", "", 0, 0, { id: e.record.id })) {
      const items = pricing.readList(pkg.getString("free_add_ons")).flatMap((id) => {
        if (id === e.record.id) return [e.record];
        try { return [e.app.findRecordById("add_ons", id)]; } catch (_) { return []; }
      });
      const value = pricing.freeValue(pkg, items);
      if (e.record.getBool("is_active") && value > pkg.getFloat("amount")) {
        throw new BadRequestError(`"${pkg.getString("name")}" gives this add-on free and costs less than its free add-ons (${value}). Raise the package price first, or take the add-on off it.`);
      }
    }
  }
  // Which clients an add-on is for: only an MUA add-on, or the automatic no-makeup add-on (a male and a
  // female one), can be limited to one gender.
  if (table === "add_ons" && e.record.collection().fields.getByName("gender")) {
    const gender = e.record.getString("gender") || "both";
    if (!["both", "male", "female"].includes(gender)) throw new BadRequestError("Gender must be Male, Female or Both.");
    e.record.set("gender", e.record.getString("revenue_category") === "mua" || e.record.getBool("default_when_no_mua") ? gender : "both");
  }
  // Priced by the cashier for each client (big frames of different kinds): a Studio add-on with no
  // catalog price, never the automatic no-makeup add-on and never a makeup service.
  if (table === "add_ons" && e.record.getBool("counter_priced")) {
    if (e.record.getString("revenue_category") !== "studio") {
      throw new BadRequestError("An add-on priced by the cashier must be Studio revenue.");
    }
    if (e.record.getBool("default_when_no_mua")) throw new BadRequestError("The automatic add-on can't be priced by the cashier.");
    if (e.record.getString("catalog_item")) throw new BadRequestError("A single item's add-on can't be priced by the cashier.");
    e.record.set("amount", 0);
  }
  return e.next();
};
onRecordCreateRequest((e) => {
  const value = e.requestInfo().body?.amount;
  if ((typeof value !== "number" && (typeof value !== "string" || !value.trim())) || !Number.isFinite(Number(value))) {
    throw new BadRequestError("Enter a price. Use zero for a free item.");
  }
  return e.next();
}, "packages", "add_ons");
onRecordCreateRequest(checkCatalogPrice, "packages", "add_ons");
onRecordUpdateRequest(checkCatalogPrice, "packages", "add_ons");

onRecordValidate((e) => {
  const item = e.record;
  if (item.getBool("default_when_no_mua")) {
    // The automatic add-on may be Studio money (Wardrobe is) or MUA money: the revenue type says which.
    if (!["studio", "mua"].includes(item.getString("revenue_category"))) {
      throw new BadRequestError("Choose the add-on's revenue type (Studio or MUA) before making it the default add-on.");
    }
    // One default per client type and level: one for every level, plus one per level kind (a level's own
    // default wins for its clients, studio_pricing.defaultAddOns). Two for the same clients are refused.
    const pricing = require(__hooks + "/studio_pricing.js");
    const levels = require(__hooks + "/studio_levels.js");
    const mine = levels.packageLevels(item);
    for (const kind of ["school", "walkin"]) {
      if (!item.getBool("is_active") || !pricing.offeredTo(item, kind)) continue;
      // An add-on with levels is never a walk-in client's default.
      if (kind === "walkin" && mine.length) continue;
      const genders = [item.getString("gender") || "both"];
      const clash = pricing.defaultAddOns(e.app, kind).find((other) => {
        if (other.id === item.id) return false;
        // Two defaults for different genders don't meet.
        const theirGender = other.getString("gender") || "both";
        if (genders[0] !== "both" && theirGender !== "both" && genders[0] !== theirGender) return false;
        const theirs = levels.packageLevels(other);
        if (kind === "walkin" && theirs.length) return false;
        return (!mine.length && !theirs.length) || mine.some((key) => theirs.includes(key));
      });
      if (clash) {
        throw new BadRequestError(`"${clash.getString("name")}" is already the default for these ${kind === "school" ? "school" : "walk-in"} clients. Turn it off before setting another.`);
      }
    }
  }
  return e.next();
}, "add_ons");

// A package or add-on that job orders use stays on record: deactivate it to stop selling it.
// (Handlers run in isolated scopes, so the check is written inside each one.)
onRecordDeleteRequest((e) => {
  const used = new DynamicModel({ n: 0 });
  e.app.db().newQuery("SELECT COUNT(*) AS n FROM registrations WHERE package = {:id}").bind({ id: e.record.id }).one(used);
  if (used.n) {
    throw new ApiError(409, `${used.n} job order${used.n === 1 ? " uses" : "s use"} this package. Deactivate it instead of deleting it.`);
  }
  return e.next();
}, "packages");
onRecordDeleteRequest((e) => {
  // A single item's add-on is refused by studio_catalog.pb.js with its own message.
  if (e.record.getString("catalog_item")) return e.next();
  const used = new DynamicModel({ n: 0 });
  e.app.db().newQuery(`SELECT COUNT(*) AS n FROM registrations
    WHERE json_valid(add_ons) AND json_type(add_ons) = 'array'
      AND EXISTS (SELECT 1 FROM json_each(registrations.add_ons) WHERE json_extract(value, '$.id') = {:id})`)
    .bind({ id: e.record.id }).one(used);
  if (used.n) {
    throw new ApiError(409, `${used.n} job order${used.n === 1 ? " uses" : "s use"} this add-on. Deactivate it instead of deleting it.`);
  }
  // A package that gives it free would silently stop doing so.
  const givers = arrayOf(new DynamicModel({ name: "" }));
  e.app.db().newQuery(`SELECT name FROM packages
    WHERE json_valid(free_add_ons) AND json_type(free_add_ons) = 'array'
      AND EXISTS (SELECT 1 FROM json_each(packages.free_add_ons) WHERE value = {:id}) ORDER BY name`)
    .bind({ id: e.record.id }).all(givers);
  if (givers.length) {
    const names = givers.slice(0, 3).map((item) => item.name).join(", ") + (givers.length > 3 ? "…" : "");
    throw new ApiError(409, `"${e.record.getString("name")}" is free with ${names}. Untick it in the package first.`);
  }
  return e.next();
}, "add_ons");

routerAdd("GET", "/api/studioflow/registration-catalog", (e) => {
  let catalog;
  e.app.runInTransaction((tx) => {
    catalog = require(__hooks + "/studio_registration_catalog.js").configuration(tx);
  });
  e.response.header().set("Cache-Control", "no-store");
  return e.json(200, catalog);
});
