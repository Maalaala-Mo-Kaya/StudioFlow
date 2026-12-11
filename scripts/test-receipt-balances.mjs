// Printed balances after a void (src/features/receipts/paymentBalances.ts). Run: npm run test:receipts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runnerImport } from 'vite';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const { module: { withCurrentBalances } } = await runnerImport(join(repo, 'src/features/receipts/paymentBalances.ts'),
  { configFile: false, root: repo, logLevel: 'silent' });

const at = (minute) => `2026-12-09 03:${String(minute).padStart(2, '0')}:00.000Z`;
const pay = (id, minute, amount, before, extra = {}) =>
  ({ id, created: at(minute), amount, balance_before: before, balance_after: before - amount, status: 'completed', ...extra });
const voided = (minute) => ({ status: 'voided', voided_at: at(minute) });
const after = (payments) => withCurrentBalances(payments).map((payment) => payment.balance_after);

test('a void made later is added back to the payments recorded after it', () => {
  const result = withCurrentBalances([pay('a', 1, 500, 3445), pay('b', 2, 2045, 2945, voided(10)), pay('c', 3, 545, 900)]);
  assert.deepEqual(result.map((payment) => payment.balance_after), [2945, 900, 2400], 'The voided receipt keeps what it said.');
  assert.deepEqual([result[2].balance_before, result[2].balance_corrected, result[0].balance_corrected], [2945, true, undefined]);
});

test('a payment recorded after the void is already right', () => {
  assert.deepEqual(after([pay('a', 1, 500, 3445), pay('b', 2, 2045, 2945, voided(3)), pay('c', 4, 545, 2945)]), [2945, 900, 2400]);
});

test('an undone void counts again, also for payments recorded while it was voided', () => {
  const history = [{ voidedAt: at(3), unvoidedAt: at(6) }];
  assert.deepEqual(after([pay('a', 1, 500, 3445), pay('b', 2, 2045, 2945, { void_history: history }), pay('c', 4, 545, 2945)]), [2945, 900, 355]);
  assert.deepEqual(after([pay('a', 1, 500, 3445, { void_history: history }), pay('b', 8, 100, 2945)]), [2945, 2845],
    'Recorded after the unvoid: nothing to correct.');
});

test('a receipt that cleared the order is no longer settled once an earlier payment is voided', () => {
  assert.deepEqual(after([pay('a', 1, 500, 1000, voided(5)), pay('b', 2, 500, 500)]), [500, 500]);
});

// What a payment is called: the first partial payment is the Downpayment, a first payment of the whole
// balance is the Full Payment, and later ones are numbered, counting only payments that were not voided.
const { module: { paymentTypeLabel } } = await runnerImport(join(repo, 'src/features/receipts/receiptData.ts'),
  { configFile: false, root: repo, logLevel: 'silent' });
const typed = (id, minute, type, before, amount, extra = {}) => ({ ...pay(id, minute, amount, before, extra), payment_type: type });

test('payments are called Downpayment, 2nd Payment, 3rd Payment…, and Final when one settles the order', () => {
  const list = [typed('a', 1, 'initial', 3000, 500), typed('b', 2, 'additional', 2500, 500), typed('c', 3, 'additional', 2000, 500), typed('d', 4, 'additional', 1500, 1500)];
  assert.deepEqual(list.map((payment) => paymentTypeLabel(payment, list)), ['Downpayment', '2nd Payment', '3rd Payment', '4th Payment · Final']);
  assert.equal(paymentTypeLabel(typed('f', 1, 'full', 900, 900), [typed('f', 1, 'full', 900, 900)]), 'Full Payment');
  assert.equal(paymentTypeLabel(list[1]), 'Later Payment', 'Without the order\'s payments it cannot be numbered.');
});

test('a voided payment is not counted in the numbering, and the 11th, 12th and 13th are "th"', () => {
  const list = [typed('a', 1, 'initial', 3000, 500), typed('b', 2, 'additional', 2500, 500, voided(9)), typed('c', 3, 'additional', 2500, 500)];
  assert.equal(paymentTypeLabel(list[2], list), '2nd Payment', 'The voided one before it does not count.');
  assert.equal(paymentTypeLabel(list[1], list), '2nd Payment', 'The voided receipt keeps its own number.');
  const many = Array.from({ length: 13 }, (_, index) => typed('p' + index, index + 1, index === 0 ? 'initial' : 'additional', 5000 - index * 100, 100));
  assert.deepEqual([many[10], many[11], many[12]].map((payment) => paymentTypeLabel(payment, many)), ['11th Payment', '12th Payment', '13th Payment']);
});
