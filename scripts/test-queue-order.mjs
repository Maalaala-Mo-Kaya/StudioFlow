// Photo Floor Waiting Queue order (src/features/photographer/queueFilters.ts): priority-number order by
// day, but a client brought back by a re-shoot on a later day goes behind everyone else of that day.
// Run: npm run test:queue
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { runnerImport } from 'vite';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const { module: filters } = await runnerImport(join(repo, 'src/features/photographer/queueFilters.ts'), { configFile: false, root: repo, logLevel: 'silent' });

// Manila noon of a day, as PocketBase writes it (UTC).
const noon = (day) => `${day} 04:00:00.000Z`;
const reg = (id, number, day, extra = {}) => ({ id, queue_number: number, queue_day: day, created: noon(day), ...extra });
const ids = (list) => list.map((item) => item.id);

test('the queue keeps priority order: an earlier day first, then the lower number', () => {
  const list = filters.queueOrder([reg('a', 1, '2026-12-10'), reg('b', 1, '2026-12-11'), reg('c', 2, '2026-12-11')]);
  assert.deepEqual(ids(list), ['a', 'b', 'c']);
});

test('a client re-shot on a later day goes behind everyone else of that day', () => {
  // Yesterday's #5, re-shot today, with today's #1 and #2 waiting (the server lists them by queue_day first).
  const reshot = reg('old5', 5, '2026-12-10', { photo_reshoots: [{ at: noon('2026-12-11') }] });
  const list = filters.queueOrder([reshot, reg('t1', 1, '2026-12-11'), reg('t2', 2, '2026-12-11')]);
  assert.deepEqual(ids(list), ['t1', 't2', 'old5']);
  assert.equal(filters.queueDayOf(reshot, 'queue'), '2026-12-11', 'Listed under the day of the re-shoot.');
});

test('a re-shoot on the same day as the number keeps its place', () => {
  const same = reg('s1', 1, '2026-12-11', { photo_reshoots: [{ at: noon('2026-12-11') }] });
  const list = filters.queueOrder([same, reg('t2', 2, '2026-12-11')]);
  assert.deepEqual(ids(list), ['s1', 't2']);
});

test('a leftover of an earlier day still comes before today, and two re-shot clients keep their own order', () => {
  const leftover = reg('left', 9, '2026-12-10');
  const first = reg('r3', 3, '2026-12-09', { photo_reshoots: [{ at: noon('2026-12-11') }] });
  const second = reg('r4', 4, '2026-12-09', { photo_reshoots: [{ at: noon('2026-12-11') }] });
  const list = filters.queueOrder([first, second, leftover, reg('t1', 1, '2026-12-11')]);
  assert.deepEqual(ids(list), ['left', 't1', 'r3', 'r4']);
});

test('Done is filed under the day photography was closed, not the last edit', () => {
  const closed = { id: 'd', queue_number: 1, queue_day: '2026-12-08', created: noon('2026-12-08'), updated: noon('2026-12-11'),
    photography: { tasks: [], closed: { at: noon('2026-12-09') } } };
  assert.equal(filters.queueDayOf(closed, 'history'), '2026-12-09');
  assert.equal(filters.queueDayOf({ ...closed, photography: null }, 'history'), '2026-12-11', 'Older orders: the last update.');
});

test('only the latest re-shoot decides the day', () => {
  const twice = reg('x', 7, '2026-12-08', { photo_reshoots: [{ at: noon('2026-12-09') }, { at: noon('2026-12-11') }] });
  assert.equal(filters.queueDayOf(twice, 'queue'), '2026-12-11');
});
