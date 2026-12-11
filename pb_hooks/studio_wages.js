// Wages: pay a person on the admin's staff list. The payment is saved as an expense under Wages
// (studio_expenses.js), dated the day it was paid, so it counts everywhere an expense does and is
// voided the same way. Amount = days × daily rate + allowance − deduction, worked out here.
//
// - A cashier pays from their own drawer today, at the rate on the staff list. The admin may change
//   the rate for one payment, date it back and pay from outside the drawers.
// - Days may be 0 when only an allowance (or a cash advance) is given.
const cents = (value) => Math.round(Number(value || 0) * 100);

/** An optional amount in pesos (0 when blank), up to 2 decimals. */
function optional(value, label, max) {
  if (value === undefined || value === null || value === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > max || Math.abs(number * 100 - Math.round(number * 100)) > 1e-6) {
    throw new BadRequestError("Enter " + label + " (0 or more, up to 2 decimals).");
  }
  return Math.round(number * 100) / 100;
}

/** The expense category wages go under: "Salaries & Wages", else any active one in the Wages column. */
function wageCategory(app) {
  const found = app.findRecordsByFilter("expense_categories", "is_active = true && sheet_column = 'wages'", "sort", 0, 0);
  const category = found.find((item) => item.getString("name") === "Salaries & Wages") || found[0];
  if (!category) throw new BadRequestError("Turn on an expense category in the Total wages column first (Expenses → Categories).");
  return category;
}

const number = (value) => String(Math.round(value * 100) / 100);

function pay(app, account, body) {
  const expenses = require(__hooks + "/studio_expenses.js");
  let worker;
  try { worker = app.findRecordById("wage_workers", String(body?.worker || "")); } catch (_) {
    throw new BadRequestError("Choose who is being paid.");
  }
  if (!worker.getBool("is_active")) throw new BadRequestError(worker.getString("name") + " is turned off on the staff list.");
  const admin = account.getString("role") === "admin";
  const rate = admin && body?.rate !== undefined && body.rate !== "" ? optional(body.rate, "the daily rate", 100000) : worker.getFloat("daily_rate");
  const days = optional(body?.days, "the days worked", 366);
  const allowance = optional(body?.allowance, "the allowance", 10000000);
  const deduction = optional(body?.deduction, "the deduction", 10000000);
  const total = Math.round(days * cents(rate)) + cents(allowance) - cents(deduction);
  if (total <= 0) throw new BadRequestError("The pay comes to ₱0 or less. Enter the days (or an allowance), and check the deduction.");
  const parts = [days ? number(days) + (days === 1 ? " day × " : " days × ") + number(rate) : "",
    allowance ? "+ " + number(allowance) + " allowance" : "", deduction ? "− " + number(deduction) + " deduction" : ""].filter(Boolean);
  return expenses.create(app, account, {
    category: wageCategory(app).id,
    description: worker.getString("name") + ": " + parts.join(" "),
    amount: total / 100,
    spent_on: body?.spent_on,
    paid_from: body?.paid_from,
    payee: worker.getString("name"),
    note: body?.note,
    client_key: body?.client_key,
  }, { worker: worker.id, wage: { days, rate, allowance, deduction } });
}

/** The staff list with each person's latest payment, so nobody is paid twice. */
function overview(app) {
  const last = new Map();
  for (const record of app.findRecordsByFilter("expenses", "worker != '' && voided = false", "-spent_on,-created", 0, 0)) {
    const id = record.getString("worker");
    if (last.has(id)) continue;
    const paid = require(__hooks + "/studio_expenses.js").summary(record);
    last.set(id, { no: paid.no, day: paid.day, amount: paid.amount, days: paid.wage?.days || 0 });
  }
  return app.findRecordsByFilter("wage_workers", "id != ''", "name", 0, 0).map((record) => ({
    id: record.id, name: record.getString("name"), dailyRate: record.getFloat("daily_rate"),
    active: record.getBool("is_active"), last: last.get(record.id) || null,
  }));
}

module.exports = { overview, pay };
