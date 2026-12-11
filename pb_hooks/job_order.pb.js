/// <reference path="../pb_data/types.d.ts" />

/**
 * PocketBase hooks for confirmed payments and deliverable release.
 * Compatible with PocketBase v0.23+ / 0.41.x hook middleware pattern (e.next()).
 */

// (Job orders without a number used to be sent with null numbers by an onRecordEnrich hook on every
// listed record. That hook made a list of 2,000 job orders about four times slower, so the app does
// it now: absentNumbersAsNull in src/db/pocketbase.ts.)

onRecordCreateRequest((e) => {
  // The settlement route attaches its own immutable receipt snapshot.
  e.record.set("discount_snapshot", null);
  // Who took the money is the signed-in account, never what the request says: the cashier day close
  // (studio_day_close.js) counts each payment in that account's drawer.
  if (e.auth && e.auth.collection().name === "users") {
    e.record.set("cashier_id", e.auth.id);
    e.record.set("cashier_name", require(__hooks + "/studio_ledger.js").actorName(e.auth));
  }
  return e.next();
}, "payments");

onRecordCreate((e) => {
  const app = e.app;
  let reg;
  // Validate and update the job order in the same transaction as the receipt.
  app.runInTransaction((tx) => {
    e.app = tx;
    try {
      const ledgerRules = require(__hooks + "/studio_ledger.js");
      const regId = e.record.getString("registration");
      const amount = e.record.getFloat("amount");
      const paymentType = e.record.getString("payment_type");
      const paymentMethod = e.record.getString("payment_method");
      // A new payment is always a real, completed payment. Voids happen later, through the void route.
      e.record.set("status", "completed");
      e.record.set("voided_at", "");
      e.record.set("voided_by", "");
      e.record.set("void_reason", "");
      e.record.set("void_history", []);
      const status = "completed";

      if (!regId) throw new BadRequestError("A job order is required.");
      tx.db().newQuery("UPDATE registrations SET id = id WHERE id = {:id}").bind({ id: regId }).execute();
      reg = tx.findRecordById("registrations", regId);
      if (reg.getString("deleted_by_id")) throw new ApiError(409, "This registration was deleted and cannot accept payment.");
      if (reg.getString("status") === "cancelled") {
        throw new BadRequestError("This job order is cancelled. Restore it before collecting payment.");
      }
      // An add-on the cashier prices (a big frame) must have its price before any money is taken.
      const unpriced = require(__hooks + "/studio_counter_price.js").unpriced(reg);
      if (unpriced.length) {
        throw new BadRequestError(`Set the price of ${unpriced.map((item) => item.name).join(", ")} first (Price at the counter).`);
      }
      // Remaining balance counts refunds; the collection-mode rule looks at payments received.
      const current = ledgerRules.ledger(tx, reg);
      const paidCentavos = current.paid;
      const remainingCentavos = current.balance;
      const amountCentavos = Math.round(amount * 100);

      const discountSettlement = paymentType !== "initial" && amountCentavos === remainingCentavos && remainingCentavos % 100 !== 0
        && !!require(__hooks + "/studio_workflow.js").json(reg, "revenue_discount");
      if (!Number.isFinite(amount) || (discountSettlement
        ? amountCentavos <= 0 || Math.abs(amount * 100 - amountCentavos) > 1e-6
        : !Number.isInteger(amount) || amountCentavos < 100)) {
        throw new BadRequestError("Payment must be a positive whole-peso amount of at least ₱1.");
      }
      if (!["full", "initial", "additional"].includes(paymentType)) throw new BadRequestError("Invalid collection mode.");
      if (paidCentavos > 0 && paymentType !== "additional") {
        throw new BadRequestError("After a first payment, only a later payment (2nd payment onward) can be recorded.");
      }
      if (amountCentavos > remainingCentavos) throw new BadRequestError("Payment exceeds the current remaining balance.");
      if (paymentType === "full" && amountCentavos !== remainingCentavos) {
        throw new BadRequestError("Full settlement must equal the current remaining balance.");
      }
      // A downpayment is any amount the client pays first, short of the whole balance (that is a Full payment).
      if (paymentType === "initial" && amountCentavos >= remainingCentavos) {
        throw new BadRequestError("A downpayment must be less than the balance. For the whole balance, choose Full payment.");
      }
      if (paymentMethod === "cash") {
        const tenderedCentavos = Math.round(e.record.getFloat("cash_tendered") * 100);
        if (!Number.isFinite(tenderedCentavos) || tenderedCentavos < amountCentavos) {
          throw new BadRequestError("Cash received must cover the payment amount.");
        }
        if (tenderedCentavos > amountCentavos + 10000000) throw new BadRequestError("Cash received looks wrong. Check the amount.");
        e.record.set("cash_tendered", tenderedCentavos / 100);
        e.record.set("change_amount", (tenderedCentavos - amountCentavos) / 100);
      } else {
        // GCash / Maya / card: the reference number is required, so the day close and the e-wallet
        // statement can be matched receipt by receipt.
        const reference = e.record.getString("remarks").trim();
        if (reference.length < 4) throw new BadRequestError("Enter the " + paymentMethod.toUpperCase() + " reference number.");
        e.record.set("remarks", reference);
        // A reference already on a counted payment is refused.
        const used = ledgerRules.referenceReceipt(tx, paymentMethod, reference, e.record.id);
        if (used) {
          throw new BadRequestError("This " + paymentMethod.toUpperCase() + " reference number is already on receipt " + used + ". Check the number.");
        }
        e.record.set("cash_tendered", 0);
        e.record.set("change_amount", 0);
      }

      // Printed on the receipts. The server owns these; client values are ignored.
      e.record.set("balance_before", remainingCentavos / 100);
      e.record.set("balance_after", (remainingCentavos - (status === "completed" ? amountCentavos : 0)) / 100);
      e.record.set("client_key", e.record.getString("client_key").trim());
      const last = new DynamicModel({ n: 0 });
      tx.db().newQuery(
        "SELECT COALESCE(MAX(CAST(SUBSTR(receipt_no, 4) AS INTEGER)), 0) AS n FROM payments WHERE receipt_no GLOB 'OR-[0-9]*'"
      ).one(last);
      e.record.set("receipt_no", "OR-" + String(last.n + 1).padStart(6, "0"));

      e.next();
      const totals = ledgerRules.ledger(tx, reg);
      ledgerRules.applyTotals(reg, totals);
      if (totals.net > 0 && reg.getString("status") === "pending_payment") reg.set("status", "paid");
      const numbering = require(__hooks + "/studio_numbering.js");
      const newlyNumbered = numbering.issueJobOrder(tx, reg);
      numbering.handoffToPhotography(tx, reg);
      const cashier = e.record.getString("cashier_name");
      if (status === "completed" && cashier && !reg.getString("prepared_by")) reg.set("prepared_by", cashier);
      // First payment: the client's photo folder is named now (<job no>_<Last>_<First>).
      require(__hooks + "/studio_photo_storage.js").assignFolder(tx, reg, newlyNumbered);
      tx.save(reg);
    } finally {
      e.app = app;
    }
  });

  // Create the folder on disk (also retried on later payments if the photo drive was offline).
  if (app.isTransactional()) return;
  try {
    const storage = require(__hooks + "/studio_photo_storage.js");
    const path = reg.getString("photo_folder");
    if (path) storage.provision(path);
  } catch (dirErr) {
    console.log("Pictorial directory creation notice:", dirErr);
  }
}, "payments");

// A saved payment never changes, except that it can be voided (with who, when and why) through
// POST /api/studioflow/payments/:id/void, and a void made by mistake undone through .../unvoid, which
// moves that void into void_history. The row stays for the audit trail.
onRecordUpdate((e) => {
  const before = e.record.original();
  const beforeStatus = before.getString("status") || "completed";
  const status = e.record.getString("status") || "completed";
  // Printed receipt facts and the cashier's remarks never change after the payment is saved.
  for (const field of ["registration", "amount", "payment_type", "payment_method", "cash_tendered", "change_amount",
    "receipt_no", "client_key", "balance_before", "balance_after", "remarks", "cashier_name", "cashier_id", "discount_snapshot"]) {
    if (String(e.record.get(field)) !== String(before.get(field))) {
      throw new BadRequestError("A saved payment can't be changed. Void it and record a new payment instead.");
    }
  }
  const history = (record) => JSON.parse(record.getString("void_history") || "null") || [];
  const earlier = history(before);
  const saved = history(e.record);
  const unvoiding = beforeStatus === "voided" && status === "completed";
  // The history only grows, by one entry, and only when a void is undone.
  if (JSON.stringify(saved.slice(0, earlier.length)) !== JSON.stringify(earlier)
    || saved.length !== earlier.length + (unvoiding ? 1 : 0)) {
    throw new BadRequestError("The void history of a payment can't be changed.");
  }
  if (unvoiding) {
    const entry = saved[saved.length - 1];
    if (!String(entry.unvoidReason || "").trim() || !String(entry.unvoidedBy || "").trim()
      || e.record.getString("voided_at") || e.record.getString("voided_by") || e.record.getString("void_reason")) {
      throw new BadRequestError("An unvoid needs a reason and the name of the person undoing the void.");
    }
    // The void freed the reference number: another payment may be using it now.
    const method = e.record.getString("payment_method");
    const used = method === "cash" || !e.record.getString("remarks").trim() ? ""
      : require(__hooks + "/studio_ledger.js").referenceReceipt(e.app, method, e.record.getString("remarks"), e.record.id);
    if (used) {
      throw new BadRequestError("This payment's " + method.toUpperCase() + " reference number is now on receipt " + used + ". Void that one first if this is the real payment.");
    }
  } else if (status !== beforeStatus) {
    if (beforeStatus !== "completed" || status !== "voided") {
      throw new BadRequestError("This payment's status can't be changed that way.");
    }
    if (!e.record.getString("void_reason").trim() || !e.record.getString("voided_by").trim()) {
      throw new BadRequestError("A void needs a reason and the name of the person voiding.");
    }
  } else {
    for (const field of ["voided_at", "voided_by", "void_reason"]) {
      if (String(e.record.get(field)) !== String(before.get(field))) {
        throw new BadRequestError("The void details of a payment can't be changed.");
      }
    }
  }

  const app = e.app;
  app.runInTransaction((tx) => {
    e.app = tx;
    try {
      e.next();
      const regId = e.record.getString("registration");
      if (!regId) return;
      const ledgerRules = require(__hooks + "/studio_ledger.js");
      const reg = tx.findRecordById("registrations", regId);
      ledgerRules.applyTotals(reg, ledgerRules.ledger(tx, reg));
      tx.save(reg);
    } finally {
      e.app = app;
    }
  });
}, "payments");

// Payments and refunds are permanent records (a void keeps the payment, marked voided).
onRecordDelete(() => {
  throw new BadRequestError("Payments can't be deleted. Void the payment instead, so the receipt number stays on record.");
}, "payments");
onRecordDelete(() => {
  throw new BadRequestError("Refunds can't be deleted.");
}, "refunds");

/**
 * T048 & AC022: Enforce Full-Settlement Deliverable Release Rule
 * Any remaining balance blocks deliverable release, including through direct API requests.
 */
onRecordUpdate((e) => {
  const status = e.record.getString("status");
  const framingStatus = e.record.getString("framing_status");
  const balance = e.record.getFloat("balance");

  if ((status === "released" || framingStatus === "released") && balance > 0) {
    throw new BadRequestError(
      `Deliverable cannot be released with an outstanding balance of ₱${balance.toFixed(2)}. Full settlement is required before release (AC022/T048).`
    );
  }

  // Production gate: an order can only be handed over once it was photographed and
  // marked ready (main status Completed / Ready for Pickup, or framing Framed / Ready).
  // Checked against the saved state, so readiness must be recorded before release.
  const before = e.record.original();
  const releasing = (status === "released" && before.getString("status") !== "released")
    || (framingStatus === "released" && before.getString("framing_status") !== "released");
  if (releasing) {
    // Every release goes through the cashier's Release step: the whole order is
    // released at once and the person who claimed it is recorded.
    if (status !== "released" || !e.record.getString("claimed_by").trim()) {
      throw new BadRequestError("Release the order from the cashier's Release button so the person claiming it is recorded.");
    }
    const ready = before.getString("status") !== "cancelled" && before.getBool("shoot_completed")
      && (["completed", "ready_for_pickup"].includes(before.getString("status"))
        || ["framed", "ready_for_pickup"].includes(before.getString("framing_status")));
    if (!ready) {
      throw new BadRequestError("This order is not ready for release yet. An admin must mark its production Ready for Pickup first (Admin → Production & Pickup).");
    }
  }

  return e.next();
}, "registrations");
