// The per-student school share: for each school and pictorial day, students × the school's rate, saved
// as an expense under Commission / Shares (the Studio book's COM column).
//
// - Students counted = the school's job orders (paid at least once, not cancelled) whose pictorial date
//   is that day, or that registered that day when none is set: the rows of the Studio book's date sheet.
// - The first payment for a school and day may use any count (the admin or cashier corrects it).
//   A later one covers only students not covered yet; to change an earlier count, void it first.
// - A cashier pays from their own drawer today at the school's rate; the admin may use another rate,
//   date it back and pay from outside the drawers.

/** The pictorial day of a job order, else the Manila day it was registered. */
const DAY_SQL = "CASE WHEN COALESCE(r.pictorial_date, '') != '' THEN date(r.pictorial_date, '+8 hours') ELSE date(r.created, '+8 hours') END";

const keyOf = (school, day) => school + "|" + day;

/** Students of each school on `day` (id → count). */
function studentsOn(app, day) {
  const rows = arrayOf(new DynamicModel({ organization: "", n: 0 }));
  app.db().newQuery(`SELECT r.organization AS organization, COUNT(*) AS n FROM registrations r
    WHERE COALESCE(r.client_kind, '') != 'walkin' AND COALESCE(r.job_order_no, '') != '' AND r.status != 'cancelled'
      AND r.organization != '' AND ${DAY_SQL} = {:day} GROUP BY r.organization`).bind({ day }).all(rows);
  return new Map(rows.map((row) => [row.organization, row.n]));
}

/** What was already paid for a school and day. */
function paidFor(app, school, day) {
  const records = app.findRecordsByFilter("expenses", "share_key = {:key} && voided = false", "created", 0, 0, { key: keyOf(school, day) });
  let count = 0;
  let amount = 0;
  for (const record of records) {
    count += JSON.parse(record.getString("share") || "null")?.count || 0;
    amount += Math.round(record.getFloat("amount") * 100);
  }
  return { count, amount: amount / 100, nos: records.map((record) => record.getString("expense_no")) };
}

/** Every school that has a rate or students on `day`. */
function overview(app, day) {
  const students = studentsOn(app, day);
  return app.findRecordsByFilter("organizations", "id != ''", "name", 0, 0).map((school) => ({
    id: school.id,
    name: school.getString("name"),
    code: school.getString("code"),
    rate: school.getFloat("share_per_student"),
    students: students.get(school.id) || 0,
    paid: paidFor(app, school.id, day),
  }));
}

function findSchool(app, id) {
  try { return app.findRecordById("organizations", String(id || "")); } catch (_) {
    throw new BadRequestError("Choose the school.");
  }
}

function readRate(value) {
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100000 || Math.abs(rate * 100 - Math.round(rate * 100)) > 1e-6) {
    throw new BadRequestError("Enter the share per student in pesos (0 or more).");
  }
  return Math.round(rate * 100) / 100;
}

function setRate(app, body) {
  const school = findSchool(app, body?.organization);
  school.set("share_per_student", readRate(body?.rate));
  app.save(school);
  return { id: school.id, rate: school.getFloat("share_per_student") };
}

function shareCategory(app) {
  const found = app.findRecordsByFilter("expense_categories", "is_active = true && sheet_column = 'com'", "sort", 0, 0);
  const category = found.find((item) => item.getString("name") === "Commission / Shares") || found[0];
  if (!category) throw new BadRequestError("Turn on an expense category in the Commission / shares column first (Expenses → Categories).");
  return category;
}

function pay(app, account, body) {
  const expenses = require(__hooks + "/studio_expenses.js");
  const school = findSchool(app, body?.organization);
  const day = String(body?.day || "");
  if (!expenses.validDay(day) || day > expenses.today()) throw new BadRequestError("Choose the pictorial day (today or earlier).");
  const admin = account.getString("role") === "admin";
  const rate = admin && body?.rate !== undefined && body.rate !== "" ? readRate(body.rate) : school.getFloat("share_per_student");
  if (!(rate > 0)) throw new BadRequestError("No share per student is set for " + school.getString("name") + ".");
  const count = Number(body?.count);
  if (!Number.isInteger(count) || count < 1 || count > 5000) throw new BadRequestError("Enter the number of students.");
  const label = school.getString("code") || school.getString("name");
  return expenses.create(app, account, {
    category: shareCategory(app).id,
    description: ("SHARE " + count + " × " + rate + " · " + label + " · " + day).slice(0, 200),
    amount: Math.round(count * rate * 100) / 100,
    spent_on: body?.spent_on,
    paid_from: body?.paid_from,
    payee: body?.payee,
    note: body?.note,
    client_key: body?.client_key,
  }, {
    share_key: keyOf(school.id, day),
    share: { organization: school.id, day, count, rate },
    // Checked inside the saving transaction, so two stations can't pay the same students.
    guard: (tx) => {
      const paid = paidFor(tx, school.id, day);
      if (!paid.count) return;
      const left = Math.max(0, (studentsOn(tx, day).get(school.id) || 0) - paid.count);
      if (count > left) {
        throw new ApiError(409, "Already paid for " + paid.count + " students (" + paid.nos.join(", ") + "). "
          + (left ? "Only " + left + " are not covered yet." : "Void it first to change the number."));
      }
    },
  });
}

module.exports = { DAY_SQL, overview, pay, setRate };
