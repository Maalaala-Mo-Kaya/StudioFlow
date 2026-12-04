/// <reference path="../pb_data/types.d.ts" />

// Downpayment of any amount (it was exactly 50% of the total).
// - payments: the insert trigger no longer asks a downpayment ("initial") to be half the total; it must
//   be less than the remaining balance (the whole balance is a Full payment).
// - registrations.planned_downpayment: what the client said at the kiosk they will pay now (whole
//   pesos; 0 = full payment or not said). The cashier's payment popup starts from it; the cashier
//   records what is really handed over.
function installPaymentValidation(app, halfOnly) {
  const paid = `(SELECT COALESCE(SUM(ROUND(amount * 100)), 0)
    FROM payments WHERE registration = NEW.registration AND COALESCE(status, '') IN ('', 'completed'))`;
  const refunded = `(SELECT COALESCE(SUM(ROUND(amount * 100)), 0) FROM refunds WHERE registration = NEW.registration)`;
  const remaining = `(SELECT MAX(0, ROUND(total_amount * 100) - (${paid} - ${refunded}))
    FROM registrations WHERE id = NEW.registration)`;
  const downpayment = halfOnly
    ? `SELECT CASE WHEN NEW.payment_type = 'initial' AND ROUND(NEW.amount * 100) != (
        SELECT MIN(ROUND(total_amount * 100), ROUND(total_amount / 2.0) * 100)
        FROM registrations WHERE id = NEW.registration
      ) THEN RAISE(ABORT, 'Downpayment must equal 50 percent of total') END;`
    : `SELECT CASE WHEN NEW.payment_type = 'initial' AND ROUND(NEW.amount * 100) >= ${remaining}
        THEN RAISE(ABORT, 'A downpayment must be less than the balance (the whole balance is a full payment)') END;`;
  app.db().newQuery("DROP TRIGGER IF EXISTS payments_validate_insert").execute();
  app.db().newQuery(`
    CREATE TRIGGER payments_validate_insert
    BEFORE INSERT ON payments
    BEGIN
      SELECT CASE WHEN ROUND(NEW.amount * 100) < 1
        THEN RAISE(ABORT, 'Payment must be at least 0.01') END;
      SELECT CASE WHEN NEW.payment_type NOT IN ('full', 'initial', 'additional')
        THEN RAISE(ABORT, 'Invalid collection mode') END;
      SELECT CASE WHEN COALESCE(NEW.status, '') NOT IN ('', 'completed')
        THEN RAISE(ABORT, 'A new payment must be completed') END;
      SELECT CASE WHEN NEW.payment_type IN ('full', 'initial') AND ${paid} > 0
        THEN RAISE(ABORT, 'Collection mode is only available for the initial payment') END;
      SELECT CASE WHEN ROUND(NEW.amount * 100) > ${remaining}
        THEN RAISE(ABORT, 'Payment exceeds remaining balance') END;
      SELECT CASE WHEN NEW.payment_type = 'full' AND ROUND(NEW.amount * 100) != ${remaining}
        THEN RAISE(ABORT, 'Full settlement must equal remaining balance') END;
      ${downpayment}
      SELECT CASE WHEN NEW.payment_method = 'cash' AND ROUND(NEW.cash_tendered * 100) < ROUND(NEW.amount * 100)
        THEN RAISE(ABORT, 'Cash tendered is insufficient') END;
    END
  `).execute();
}

migrate((app) => {
  installPaymentValidation(app, false);
  const registrations = app.findCollectionByNameOrId("registrations");
  if (!registrations.fields.getByName("planned_downpayment")) {
    registrations.fields.add(new NumberField({ name: "planned_downpayment", min: 0, onlyInt: true }));
  }
  app.save(registrations);
}, (app) => {
  installPaymentValidation(app, true);
  const registrations = app.findCollectionByNameOrId("registrations");
  registrations.fields.removeByName("planned_downpayment");
  app.save(registrations);
});
