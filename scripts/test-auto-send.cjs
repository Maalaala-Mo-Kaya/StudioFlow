// Auto-send rules (src/features/camera/autoSend/engine.ts) against an in-memory folder and a fake
// server: half-written shots, files another program holds open, outages, refusals, retries and
// shots taken before the client was linked. Run: npm run test:autosend
const assert = require('node:assert/strict');
const { join, resolve } = require('node:path');
const { test } = require('node:test');

const repo = resolve(__dirname, '..');

async function loadEngine() {
  const { runnerImport } = await import('vite');
  const config = { configFile: false, root: repo, logLevel: 'silent' };
  return (await runnerImport(join(repo, 'src/features/camera/autoSend/engine.ts'), config)).module;
}

/** A laptop folder: files with a size and time; `writing` / `locked` stand for EOS holding them. */
function fakeFolder(clock) {
  const files = new Map();
  return {
    files,
    /** `incomplete`: a JPEG still being copied (its end marker not written yet). */
    put(path, size, { age = 10_000, writing = false, locked = false, incomplete = false } = {}) {
      files.set(path, { size, lastModified: clock.now - age, writing, locked, incomplete });
    },
    async list() {
      return [...files].map(([path, file]) => ({ path, name: path.split('/').pop(), size: file.size, lastModified: file.lastModified }));
    },
    async read(path) {
      const file = files.get(path);
      if (!file) throw new Error('gone');
      if (file.writing) throw new Error('The file is being used by another process.');
      const bytes = new Uint8Array(file.size);
      // A finished JPEG ends with its end marker (FF D9).
      if (/\.jpe?g$/i.test(path) && !file.incomplete && file.size >= 2) bytes.set([0xff, 0xd9], file.size - 2);
      return new Blob([bytes]);
    },
    async remove(path) {
      const file = files.get(path);
      if (file?.locked) throw new Error('The file is being used by another process.');
      files.delete(path);
    },
    /** Shots moved to _DELETED on the laptop (never erased), with the file as it was (to move it back). */
    discarded: [],
    trash: new Map(),
    async discard(path) {
      const file = files.get(path);
      if (file?.locked || file?.writing) throw new Error('The file is being used by another process.');
      files.delete(path);
      this.trash.set(path, file);
      this.discarded.push(path);
    },
    /** The photographer moves a deleted shot back from _DELETED into the folder (same file). */
    restore(path) {
      files.set(path, this.trash.get(path));
      this.trash.delete(path);
    },
  };
}

/**
 * The server: remembers upload ids like studio_camera_sender.js does, and files each shot to the
 * client the camera had when it was taken (`links`: [{ at, client }], client '' = none), refusing
 * one taken with no client ("unassigned") unless it is sent on purpose to the client linked now.
 */
function fakeServer(UploadError) {
  const received = new Map();
  const server = {
    calls: [],
    fail: null,
    links: [{ at: 0, client: 'CLIENT-1' }],
    /** The camera's "Also import RAW files". */
    importRaw: true,
    clientAt(time) {
      let client = '';
      for (const link of server.links) if (link.at <= time) client = link.client;
      return client;
    },
    async upload(name, body, id, shot) {
      const call = { name, id, size: body.size, shot, client: '' };
      server.calls.push(call);
      const failure = server.fail?.(name);
      if (failure) throw failure;
      if (/\.(cr3|cr2|nef|arw|dng)$/i.test(name) && !server.importRaw) {
        throw new UploadError('RAW import is off for this camera.', 409, 'raw-off');
      }
      const now = server.links.at(-1).client;
      if (shot?.forClient && shot.forClient !== now) throw new UploadError("This camera's client changed.", 409, 'client-changed');
      call.client = shot?.forClient || server.clientAt(shot?.takenAt ?? 0);
      if (!call.client) throw new UploadError('No client was linked when this shot was taken.', 409, 'unassigned');
      if (received.has(id)) return { status: 'already', name: received.get(id) };
      received.set(id, name);
      return { status: 'saved', name };
    },
    received,
  };
  return server;
}

async function setup(overrides = {}) {
  const { createEngine, UploadError, REJECT_RETRY_MS, FILE_TIME_TRUST_MS, twinKey, TWIN_WITHIN_MS, INCOMPLETE_WAIT_MS } = await loadEngine();
  const clock = { now: 1_000_000 };
  const folder = fakeFolder(clock);
  const server = fakeServer(UploadError);
  let linked = clock.now - 60_000;
  let client = 'CLIENT-1';
  let type = 'TOGA CAP';
  const engine = createEngine({
    folder, upload: (...args) => server.upload(...args), deviceId: 'laptop-1',
    typeAt: overrides.typeAt ?? (() => type), linkedSince: () => linked, currentClient: () => client,
    now: () => clock.now, settleMs: 2_000,
    ...(overrides.review ? {
      review: {
        on: () => overrides.review.on,
        decision: (id) => overrides.review.byId.get(id),
        discarded: (id) => overrides.review.byId.delete(id),
        twinDecision: (key, rawTime) => {
          const twin = overrides.review.byKey.get(key);
          return twin && Math.abs(twin.at - rawTime) <= TWIN_WITHIN_MS ? twin.decision : undefined;
        },
      },
    } : {}),
    ...overrides.engine,
  });
  return {
    engine, folder, server, clock, UploadError, REJECT_RETRY_MS, FILE_TIME_TRUST_MS, INCOMPLETE_WAIT_MS,
    /** The camera's client changes now (on the server and as the page sees it). */
    link: (id) => {
      client = id || '';
      linked = id ? clock.now : null;
      server.links.push({ at: clock.now, client });
    },
    setType: (code) => { type = code; },
    /** The photographer chose what a shot waiting for review is (as the page does). */
    choose: (shot, decision) => {
      overrides.review.byId.set(shot.id, decision);
      overrides.review.byKey.set(twinKey(shot.path), { at: shot.lastModified, decision });
    },
    tick: (ms = 1_500) => { clock.now += ms; },
  };
}

test('a finished shot is sent once, with its type, and the laptop copy deleted', async () => {
  const { engine, folder, server, tick } = await setup();
  folder.put('IMG_0001.JPG', 5000);
  folder.put('IMG_0001.CR3', 9000);
  let state = await engine.round();
  assert.equal(server.calls.length, 0, 'Seen once: not sent yet.');
  assert.equal(state.waiting, 2);
  tick();
  state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name).sort(), ['IMG_0001 [TOGA CAP].JPG', 'IMG_0001.CR3'], 'RAW files are never tagged.');
  assert.equal(folder.files.size, 0);
  assert.deepEqual([state.phase, state.sent, state.waiting], ['idle', 2, 0]);
});

test('a shot still being written waits until it stops changing', async () => {
  const { engine, folder, server, tick } = await setup();
  folder.put('A.JPG', 1000, { age: 0 });
  await engine.round();
  tick();
  folder.put('A.JPG', 3000, { age: 0 });
  await engine.round();
  assert.equal(server.calls.length, 0, 'The size changed.');
  tick(1000);
  await engine.round();
  assert.equal(server.calls.length, 0, 'Unchanged but newer than the settle time.');
  tick(1500);
  await engine.round();
  assert.equal(server.calls.length, 1);
  // A file the camera software still holds for writing can't be read: it just waits.
  folder.put('B.JPG', 2000, { writing: true });
  await engine.round();
  tick();
  await engine.round();
  assert.equal(server.calls.length, 1);
  folder.files.get('B.JPG').writing = false;
  tick();
  await engine.round();
  assert.equal(server.calls.length, 2);
});

test('a shot whose laptop copy is still open is never sent again and does not block the rest', async () => {
  // The bug of the first Photo Sender: the first shot was sent, its delete failed, and then it was
  // sent again forever while every later shot waited behind it.
  const { engine, folder, server, tick } = await setup();
  folder.put('IMG_0001.JPG', 5000, { locked: true, age: 20_000 });
  folder.put('IMG_0002.JPG', 5000, { age: 15_000 });
  folder.put('IMG_0003.JPG', 5000);
  await engine.round();
  tick();
  let state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0001 [TOGA CAP].JPG', 'IMG_0002 [TOGA CAP].JPG', 'IMG_0003 [TOGA CAP].JPG']);
  assert.deepEqual([state.stuck, state.waiting, state.phase], [1, 0, 'idle']);
  for (let n = 0; n < 5; n++) { tick(); state = await engine.round(); }
  assert.equal(server.calls.length, 3, 'Not uploaded again.');
  assert.ok(folder.files.has('IMG_0001.JPG'));
  folder.files.get('IMG_0001.JPG').locked = false;
  tick();
  state = await engine.round();
  assert.equal(folder.files.size, 0, 'Deleted once released.');
  assert.equal(state.stuck, 0);
  assert.equal(server.calls.length, 3);
});

test('a new shot under the name of one that was sent is sent too', async () => {
  const { engine, folder, server, clock, tick } = await setup();
  folder.put('IMG_0001.JPG', 5000, { locked: true });
  await engine.round();
  tick();
  await engine.round();
  assert.equal(server.calls.length, 1);
  // The card's counter started over: same name, a different shot.
  folder.files.set('IMG_0001.JPG', { size: 7000, lastModified: clock.now - 5000, locked: false, writing: false });
  tick();
  await engine.round();
  tick();
  await engine.round();
  assert.equal(server.calls.length, 2);
  assert.notEqual(server.calls[0].id, server.calls[1].id);
  assert.equal(folder.files.size, 0);
});

test('no answer stops the round, the shots wait, and they go when the server is back', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  for (const name of ['A.JPG', 'B.JPG', 'C.JPG']) folder.put(name, 1000);
  await engine.round();
  tick();
  server.fail = () => new UploadError('Failed to fetch', 0);
  let state = await engine.round();
  assert.equal(server.calls.length, 1, 'One try, not one per shot.');
  assert.deepEqual([state.phase, state.waiting], ['offline', 3]);
  assert.match(state.error, /can't be reached/);
  server.fail = null;
  tick();
  state = await engine.round();
  assert.deepEqual([state.phase, state.waiting, state.sent], ['idle', 0, 3]);
  assert.equal(folder.files.size, 0);
});

test('an upload that arrived but whose answer was lost is not saved twice', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  folder.put('A.JPG', 1000);
  await engine.round();
  tick();
  // Saved on the server, but the answer never reaches the laptop.
  server.fail = null;
  const original = server.upload;
  server.upload = async (...args) => { await original(...args); throw new UploadError('Failed to fetch', 0); };
  await engine.round();
  assert.equal(server.received.size, 1);
  assert.ok(folder.files.has('A.JPG'), 'Kept until the server confirms.');
  server.upload = original;
  tick();
  await engine.round();
  assert.equal(server.received.size, 1, 'The retry is answered "already".');
  assert.equal(folder.files.size, 0);
});

test('a refused login or a camera turned off pauses; a refused file is set aside', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  folder.put('A.JPG', 1000, { age: 30_000 });
  folder.put('B.JPG', 1000);
  await engine.round();
  tick();
  server.fail = () => new UploadError('This camera is turned off in Camera Import.', 409);
  let state = await engine.round();
  assert.deepEqual([state.phase, state.error], ['paused', 'This camera is turned off in Camera Import.']);
  server.fail = () => new UploadError('Your staff account does not have access to this station.', 403);
  tick();
  state = await engine.round();
  assert.equal(state.phase, 'refused');
  server.fail = (name) => name.startsWith('A') ? new UploadError('Only photo and RAW files can be sent.', 400) : null;
  tick();
  state = await engine.round();
  assert.deepEqual(state.rejected, [{ name: 'A.JPG', reason: 'Only photo and RAW files can be sent.' }]);
  assert.equal(state.sent, 1, 'B goes even though A was refused.');
  const tries = server.calls.length;
  tick();
  await engine.round();
  assert.equal(server.calls.length, tries, 'A refused file is not tried again.');
  assert.ok(folder.files.has('A.JPG'), 'and stays on the laptop.');
});

test('a shot taken with no client linked stays on the laptop, and is held until sent on purpose', async () => {
  const { engine, folder, server, tick, link } = await setup();
  link(null);
  tick(10_000);
  folder.put('A.JPG', 1000, { age: 3000 });
  await engine.round();
  tick();
  let state = await engine.round();
  assert.deepEqual([state.phase, state.waiting, server.calls.length], ['no-client', 1, 1], 'The server said no client was linked then.');
  for (let n = 0; n < 3; n++) { tick(); state = await engine.round(); }
  assert.equal(server.calls.length, 1, 'Not sent again and again.');
  assert.ok(folder.files.has('A.JPG'), 'Kept on the laptop.');
  assert.deepEqual(state.floating.map((shot) => shot.name), ['A.JPG'], 'Shown on the Photo Floor as waiting for a client.');
  link('CLIENT-2');
  folder.put('B.JPG', 1000, { age: 0 });
  for (let n = 0; n < 3; n++) { tick(); state = await engine.round(); }
  assert.deepEqual(server.calls.filter((call) => call.client).map((call) => [call.name, call.client]), [['B [TOGA CAP].JPG', 'CLIENT-2']]);
  assert.equal(state.held, 1, 'A waits for a decision: it was not taken of this client.');
  assert.deepEqual(state.floating.map((shot) => shot.name), ['A.JPG']);
  engine.sendHeld();
  tick();
  state = await engine.round();
  assert.equal(state.held, 0);
  assert.deepEqual(state.floating, []);
  assert.deepEqual(server.calls.at(-1).shot.forClient, 'CLIENT-2');
  assert.equal(server.calls.at(-1).client, 'CLIENT-2');
  assert.equal(folder.files.size, 0);
  // The next client: a new shot taken with no client is held again (sending on purpose was for CLIENT-2).
  link(null);
  tick(5000);
  folder.put('C.JPG', 1000, { age: 1000 });
  await engine.round();
  tick();
  await engine.round();
  link('CLIENT-3');
  tick();
  state = await engine.round();
  assert.equal(state.held, 1);
});

test('a shot goes to the client the camera had when it was taken, however late it is sent', async () => {
  const { engine, folder, server, clock, tick, link, UploadError } = await setup();
  // Taken of CLIENT-1, but the server can't be reached until the camera was switched to CLIENT-2.
  folder.put('LAST.JPG', 1000, { age: 2000 });
  server.fail = () => new UploadError('Failed to fetch', 0);
  await engine.round();
  tick();
  await engine.round();
  link('CLIENT-2');
  server.fail = null;
  folder.put('FIRST.JPG', 1000, { age: 0 });
  for (let n = 0; n < 3; n++) { tick(); await engine.round(); }
  assert.deepEqual(server.calls.filter((call) => call.client).map((call) => [call.name, call.client]),
    [['LAST [TOGA CAP].JPG', 'CLIENT-1'], ['FIRST [TOGA CAP].JPG', 'CLIENT-2']]);
  assert.ok(server.calls.every((call) => call.shot.takenAt <= clock.now));
});

test('Wi-Fi down: the shots still here are reported with when they were taken (the Chooser waits for them), then sent', async () => {
  const { engine, folder, server, clock, tick, link, UploadError } = await setup();
  server.fail = () => new UploadError('Failed to fetch', 0);
  folder.put('A.JPG', 1000, { age: 3000 });
  folder.put('B.JPG', 1000, { age: 2500 });
  await engine.round();
  tick();
  let state = await engine.round();
  assert.equal(state.phase, 'offline');
  const before = clock.now;
  // The camera is moved to the next client from another device while this laptop is offline.
  link('CLIENT-2');
  tick();
  folder.put('C.JPG', 1000, { age: 0 });
  tick();
  await engine.round();
  tick();
  state = await engine.round();
  assert.equal(state.waiting, 3);
  assert.equal(state.unsent.length, 3, 'Every shot still here is reported.');
  assert.equal(state.unsent.filter((time) => time < before).length, 2, 'Two were taken of CLIENT-1, before the switch.');
  // Back online: each goes to the client it was taken of, and nothing is left to report.
  server.fail = null;
  for (let n = 0; n < 3; n++) { tick(); state = await engine.round(); }
  assert.deepEqual(state.unsent, []);
  assert.deepEqual(server.calls.filter((call) => call.client).map((call) => [call.name, call.client]),
    [['A [TOGA CAP].JPG', 'CLIENT-1'], ['B [TOGA CAP].JPG', 'CLIENT-1'], ['C [TOGA CAP].JPG', 'CLIENT-2']]);
});

test('check before sending, Wi-Fi down: shots already checked but not sent yet are still reported', async () => {
  const review = { on: true, byId: new Map(), byKey: new Map() };
  const { engine, folder, server, tick, choose, UploadError } = await setup({ review });
  folder.put('A.JPG', 1000, { age: 5000 });
  await engine.round();
  tick();
  let state = await engine.round();
  assert.equal(state.review.length, 1);
  assert.deepEqual(state.unsent, [], 'A shot waiting to be checked is counted as "to check", not twice.');
  server.fail = () => new UploadError('Failed to fetch', 0);
  choose(state.review[0], { action: 'keep' });
  tick();
  state = await engine.round();
  assert.deepEqual([state.phase, state.review.length, state.unsent.length], ['offline', 0, 1]);
});

test('a file time that is not this laptop\'s save time is replaced by when the file appeared', async () => {
  const { engine, folder, server, clock, tick, FILE_TIME_TRUST_MS } = await setup();
  folder.put('OLD.JPG', 1000, { age: 60 * 60_000 });
  const oldTime = folder.files.get('OLD.JPG').lastModified;
  await engine.round();
  // A shot that appears now but carries a time from 10 minutes ago (EOS using the camera's clock).
  folder.put('CAMERA_CLOCK.JPG', 1000, { age: 10 * 60_000 });
  tick();
  const appeared = clock.now;
  await engine.round();
  tick();
  let state = await engine.round();
  const taken = Object.fromEntries(server.calls.map((call) => [call.name.split(' ')[0], call.shot.takenAt]));
  assert.equal(taken.OLD, oldTime, 'Files already there at the start keep their own time.');
  assert.equal(taken.CAMERA_CLOCK, appeared);
  assert.ok(FILE_TIME_TRUST_MS.before >= 60_000);
  // The Photo Floor says so: the camera's clock is about 10 minutes behind.
  assert.deepEqual(state.clockOff, { name: 'CAMERA_CLOCK.JPG', offsetMs: -10 * 60_000 - 1500 });
  // A new shot with a right time clears it (the clock was set).
  folder.put('RIGHT.JPG', 1000, { age: 0 });
  tick();
  await engine.round();
  tick();
  state = await engine.round();
  assert.equal(state.clockOff, null);
});

test('with RAW import off, RAW files stay on the laptop without holding anything up, and go once it is on', async () => {
  let setting = null;
  const { engine, folder, server, clock, tick } = await setup({ engine: { importRaw: () => setting } });
  folder.put('IMG_0001.JPG', 5000);
  folder.put('IMG_0001.CR3', 30000);
  await engine.round();
  tick();
  let state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0001 [TOGA CAP].JPG'], 'Not known yet: the RAW waits, the photo goes.');
  assert.deepEqual([state.rawKept, state.waiting], [1, 0]);
  // Off: kept, never uploaded, never deleted, and a flush (Mark Done) does not wait for it.
  setting = { value: false, at: clock.now };
  folder.put('IMG_0002.CR3', 30000);
  for (let n = 0; n < 3; n++) { tick(); state = await engine.round(); }
  assert.equal(server.calls.length, 1);
  assert.deepEqual([state.rawKept, state.waiting, state.phase], [2, 0, 'idle']);
  await engine.flush(1000);
  assert.ok(folder.files.has('IMG_0001.CR3') && folder.files.has('IMG_0002.CR3'));
  // Turned off on the server after the laptop last heard "on": the first RAW is refused, the rest
  // are not even tried, until the setting is heard again.
  setting = { value: true, at: clock.now };
  server.importRaw = false;
  // (A file that was kept is looked at twice, like any shot, before it is sent.)
  for (let n = 0; n < 3; n++) { tick(); state = await engine.round(); }
  assert.equal(server.calls.filter((call) => call.name.endsWith('.CR3')).length, 1, 'One refusal, not one upload per RAW file.');
  assert.deepEqual([state.rawKept, state.waiting, state.phase], [2, 0, 'idle']);
  assert.equal(folder.files.size, 2, 'Refused RAW files stay on the laptop.');
  // Turned on (heard after the refusal): they go.
  server.importRaw = true;
  tick();
  setting = { value: true, at: clock.now };
  for (let n = 0; n < 2; n++) { tick(); state = await engine.round(); }
  assert.deepEqual(server.calls.slice(2).map((call) => call.name).sort(), ['IMG_0001.CR3', 'IMG_0002.CR3']);
  assert.deepEqual([state.rawKept, folder.files.size], [0, 0]);
});

test('each photo gets the type that was on when it was taken', async () => {
  const changes = [{ at: 0, code: 'TOGA CAP' }];
  const typeAt = (time) => changes.filter((change) => change.at <= time).at(-1).code;
  const { engine, folder, server, clock, tick } = await setup({ typeAt });
  folder.put('A.JPG', 1000, { age: 8000 });
  changes.push({ at: clock.now - 5000, code: 'FAMILY' });
  folder.put('B.JPG', 1000, { age: 3000 });
  folder.put('C [GROUP].JPG', 1000, { age: 3000 });
  await engine.round();
  tick();
  await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['A [TOGA CAP].JPG', 'B [FAMILY].JPG', 'C [GROUP].JPG']);
});

test('flush sends the last shots right away and refuses to finish while they cannot go', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  folder.put('LAST.JPG', 1000, { age: 0 });
  const state = await engine.flush(5_000);
  assert.equal(state.waiting, 0);
  assert.equal(server.calls.length, 1, 'Sent without waiting for the settle time.');
  folder.put('NEXT.JPG', 1000, { age: 0 });
  server.fail = () => new UploadError('Failed to fetch', 0);
  await assert.rejects(engine.flush(5_000), /1 shot is still on this laptop/);
  server.fail = null;
  tick();
  await engine.flush(5_000);
  assert.equal(folder.files.size, 0);
});

test('rounds never overlap', async () => {
  const { engine, folder, server, tick } = await setup();
  folder.put('A.JPG', 1000);
  await engine.round();
  tick();
  await Promise.all([engine.round(), engine.round(), engine.round()]);
  assert.equal(server.calls.length, 1);
});

test('the folder going away pauses without losing anything', async () => {
  const { engine, folder, server, tick } = await setup();
  folder.put('A.JPG', 1000);
  const list = folder.list;
  folder.list = async () => { throw new Error('The folder was removed.'); };
  const state = await engine.round();
  assert.equal(state.phase, 'paused');
  assert.match(state.error, /can't be read/);
  folder.list = list;
  await engine.round();
  tick();
  await engine.round();
  assert.equal(server.calls.length, 1);
});

test('the server camera folder is refused with its own message', async () => {
  const { engine, folder, server } = await setup();
  folder.put('A.JPG', 1000);
  folder.list = async () => { throw new Error('This is a StudioFlow camera folder on the server, not the folder EOS Utility saves into on this laptop. Choose the EOS folder.'); };
  const state = await engine.round();
  assert.equal(state.phase, 'paused');
  assert.match(state.error, /^This is a StudioFlow camera folder/);
  assert.equal(server.calls.length, 0, 'Nothing is sent from it.');
});

// --- Sending never stops for good on an error ------------------------------------------------

test('one shot that keeps failing does not hold up the shots behind it, and is tried again later', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  folder.put('BAD.JPG', 1000, { age: 30_000 });
  for (const name of ['B.JPG', 'C.JPG']) folder.put(name, 1000);
  await engine.round();
  tick();
  server.fail = (name) => name.startsWith('BAD') ? new UploadError('Server error on this file.', 500) : null;
  let state = await engine.round();
  assert.equal(state.sent, 2, 'B and C go although the older BAD failed.');
  assert.deepEqual(state.retrying, [{ name: 'BAD.JPG', reason: 'Server error on this file.', tries: 1 }]);
  assert.equal(state.phase, 'sending');
  const tries = server.calls.length;
  tick(1_000);
  await engine.round();
  assert.equal(server.calls.length, tries, 'It waits a little before the next try.');
  server.fail = null;
  tick(5_000);
  state = await engine.round();
  assert.deepEqual([state.sent, state.retrying.length, folder.files.size], [3, 0, 0]);
});

test('two shots failing in one round is the server: the round stops, they go again next round without waiting', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  for (const name of ['A.JPG', 'B.JPG', 'C.JPG']) folder.put(name, 1000);
  await engine.round();
  tick();
  server.fail = () => new UploadError('The server is busy.', 503);
  let state = await engine.round();
  assert.equal(server.calls.length, 2, 'Stopped after the second failure, C not tried.');
  assert.deepEqual([state.phase, state.error, state.waiting], ['paused', 'The server is busy.', 3]);
  server.fail = null;
  tick(1_000);
  state = await engine.round();
  assert.deepEqual([state.sent, folder.files.size], [3, 0], 'Tried again at once, not after a delay.');
});

test('the only shot left failing shows as not sending, with the reason', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  folder.put('A.JPG', 1000);
  await engine.round();
  tick();
  server.fail = () => new UploadError('This camera is turned off in Camera Import.', 409);
  const state = await engine.round();
  assert.deepEqual([state.phase, state.error], ['paused', 'This camera is turned off in Camera Import.']);
});

test('a refused shot is tried again after a few minutes (the refusal may have been a passing problem)', async () => {
  const { engine, folder, server, tick, UploadError, REJECT_RETRY_MS } = await setup();
  folder.put('A.JPG', 1000);
  await engine.round();
  tick();
  server.fail = () => new UploadError('Only photo and RAW files can be sent.', 400);
  let state = await engine.round();
  assert.equal(state.rejected.length, 1);
  server.fail = null;
  tick(REJECT_RETRY_MS + 1);
  state = await engine.round();
  assert.deepEqual([state.sent, state.rejected.length, folder.files.size], [1, 0, 0]);
});

test('a folder call that never answers does not stop sending', async () => {
  const { engine, folder, server, tick } = await setup({ engine: { limits: { list: 50, read: 50, remove: 50 } } });
  folder.put('A.JPG', 1000);
  folder.put('B.JPG', 1000);
  await engine.round();
  tick();
  const read = folder.read;
  folder.read = async (path) => path === 'A.JPG' ? new Promise(() => {}) : read(path);
  let state = await engine.round();
  assert.deepEqual([state.sent, state.waiting], [1, 1], 'B went; A waits.');
  folder.read = read;
  const list = folder.list;
  folder.list = () => new Promise(() => {});
  state = await engine.round();
  assert.equal(state.phase, 'paused');
  assert.match(state.error, /did not answer/);
  folder.list = list;
  tick();
  state = await engine.round();
  assert.deepEqual([state.sent, folder.files.size], [2, 0]);
  const remove = folder.remove;
  folder.put('C.JPG', 1000);
  folder.remove = () => new Promise(() => {});
  await engine.round();
  tick();
  state = await engine.round();
  assert.deepEqual([state.sent, state.stuck], [3, 1], 'Sent; the copy that would not delete is remembered.');
  folder.remove = remove;
  tick();
  state = await engine.round();
  assert.equal(server.calls.length, 3, 'never sent twice');
  assert.equal(folder.files.size, 0);
});

test('a big backlog goes over several short rounds, with progress shown while a round runs', async () => {
  const { engine, folder, server, clock } = await setup({ engine: { budgetMs: 10_000 } });
  for (let n = 0; n < 40; n++) folder.put(`IMG_${String(n).padStart(4, '0')}.JPG`, 1000, { age: 60_000 });
  await engine.round();
  const original = server.upload;
  const seenMidRound = [];
  server.upload = async (...args) => {
    clock.now += 1_000; // each upload takes a second
    seenMidRound.push(engine.state().sent);
    return original(...args);
  };
  let state = await engine.round();
  assert.equal(state.sent, 10, 'The round stopped starting uploads after its 10 s.');
  assert.equal(state.waiting, 30);
  assert.deepEqual(seenMidRound.slice(0, 3), [0, 1, 2], 'The count goes up during the round.');
  for (let round = 0; round < 3; round++) state = await engine.round();
  assert.deepEqual([state.sent, state.waiting, folder.files.size], [40, 0, 0]);
  assert.equal(server.received.size, 40);
});

// --- Check before sending: shots wait on the laptop until the photographer chose what each is ---------

const reviewing = () => ({ on: true, byId: new Map(), byKey: new Map() });

test('check before sending: a photo waits for the choice, then Keep sends it with the type it was taken with', async () => {
  const { engine, folder, server, tick, choose, setType } = await setup({ review: reviewing() });
  folder.put('IMG_0001.JPG', 5000);
  await engine.round();
  tick();
  let state = await engine.round();
  assert.equal(server.calls.length, 0, 'Nothing goes before the photographer chose.');
  assert.deepEqual(state.review.map((shot) => shot.name), ['IMG_0001.JPG']);
  assert.equal(state.waiting, 0, 'Waiting for review is not waiting to send: a flush does not wait on it.');
  setType('FAMILY');
  choose(state.review[0], { action: 'keep' });
  tick();
  state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0001 [FAMILY].JPG'], 'Keep: the type that was on when it was taken (the fake has one type).');
  assert.deepEqual([state.review.length, state.sent, folder.files.size], [0, 1, 0]);
});

test('check before sending: a chosen type wins, "no type" sends it untagged', async () => {
  const { engine, folder, server, tick, choose } = await setup({ review: reviewing() });
  folder.put('A.JPG', 1000);
  folder.put('B.JPG', 1000);
  await engine.round();
  tick();
  const state = await engine.round();
  choose(state.review.find((shot) => shot.name === 'A.JPG'), { action: 'type', code: 'SOLO' });
  choose(state.review.find((shot) => shot.name === 'B.JPG'), { action: 'type', code: '' });
  tick();
  await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name).sort(), ['A [SOLO].JPG', 'B.JPG']);
});

test('check before sending: Delete never sends the shot, moves it aside on the laptop, and its RAW with it', async () => {
  const { engine, folder, server, tick, choose } = await setup({ review: reviewing() });
  folder.put('IMG_0002.JPG', 5000);
  folder.put('IMG_0002.CR3', 9000);
  await engine.round();
  tick();
  let state = await engine.round();
  assert.equal(server.calls.length, 0, 'The RAW waits for its photo.');
  choose(state.review[0], { action: 'delete' });
  tick();
  state = await engine.round();
  assert.equal(server.calls.length, 0);
  assert.deepEqual(folder.discarded.sort(), ['IMG_0002.CR3', 'IMG_0002.JPG']);
  assert.deepEqual([state.discarded, state.review.length, state.waiting], [2, 0, 0]);
});

test('check before sending: a RAW follows its kept photo, even after the photo was sent and is gone', async () => {
  const { engine, folder, server, tick, choose } = await setup({ review: reviewing() });
  folder.put('IMG_0003.JPG', 5000);
  await engine.round();
  tick();
  let state = await engine.round();
  choose(state.review[0], { action: 'type', code: 'SOLO' });
  tick();
  await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0003 [SOLO].JPG']);
  // The RAW arrives after its photo was sent (EOS saved it later): it follows the choice.
  folder.put('IMG_0003.CR3', 9000);
  await engine.round();
  tick();
  state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0003 [SOLO].JPG', 'IMG_0003.CR3']);
  assert.equal(folder.files.size, 0);
});

test('check before sending: a RAW with no photo beside it (RAW only) goes as it is after a while', async () => {
  const { engine, folder, server, tick } = await setup({ review: reviewing(), engine: { rawAloneMs: 10_000 } });
  folder.put('IMG_0004.CR3', 9000);
  await engine.round();
  tick();
  let state = await engine.round();
  assert.deepEqual([server.calls.length, state.waiting], [0, 1], 'Its photo may still be on its way.');
  tick(10_000);
  state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0004.CR3']);
});

test('check before sending: a shot EOS still holds is moved aside on a later look', async () => {
  const { engine, folder, tick, choose } = await setup({ review: reviewing() });
  folder.put('IMG_0005.JPG', 5000);
  await engine.round();
  tick();
  let state = await engine.round();
  choose(state.review[0], { action: 'delete' });
  folder.files.get('IMG_0005.JPG').locked = true;
  tick();
  state = await engine.round();
  assert.deepEqual([folder.discarded.length, state.waiting], [0, 1]);
  folder.files.get('IMG_0005.JPG').locked = false;
  tick();
  state = await engine.round();
  assert.deepEqual([folder.discarded, state.waiting], [['IMG_0005.JPG'], 0]);
});

test('check before sending off: shots go as before', async () => {
  const review = reviewing();
  review.on = false;
  const { engine, folder, server, tick } = await setup({ review });
  folder.put('IMG_0006.JPG', 5000);
  await engine.round();
  tick();
  const state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0006 [TOGA CAP].JPG']);
  assert.equal(state.review.length, 0);
});

// --- Copies, same names, undo ---------------------------------------------------------------------

test('a deleted shot moved back from _DELETED shows for review again, and its RAW waits for it', async () => {
  const { engine, folder, server, tick, choose } = await setup({ review: reviewing() });
  folder.put('IMG_0010.JPG', 5000);
  folder.put('IMG_0010.CR3', 9000);
  await engine.round();
  tick();
  let state = await engine.round();
  choose(state.review[0], { action: 'delete' });
  tick();
  await engine.round();
  assert.deepEqual(folder.discarded.sort(), ['IMG_0010.CR3', 'IMG_0010.JPG']);
  // The photographer changed their mind: both files go back into the EOS folder, unchanged.
  folder.restore('IMG_0010.JPG');
  folder.restore('IMG_0010.CR3');
  for (let n = 0; n < 3; n++) { tick(); state = await engine.round(); }
  assert.deepEqual(state.review.map((shot) => shot.name), ['IMG_0010.JPG'], 'Asked again, not deleted again.');
  assert.ok(folder.files.has('IMG_0010.CR3'), 'Its RAW waits for the new choice.');
  choose(state.review[0], { action: 'keep' });
  tick();
  await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name).sort(), ['IMG_0010 [TOGA CAP].JPG', 'IMG_0010.CR3']);
});

test('a JPEG still being copied in (its end not written yet) is not sent half done', async () => {
  const { engine, folder, server, tick } = await setup();
  // A copied file keeps its old time and full size while it is still being written.
  folder.put('COPY.JPG', 8000, { age: 3_600_000, incomplete: true });
  for (let n = 0; n < 3; n++) { tick(); await engine.round(); }
  assert.equal(server.calls.length, 0);
  folder.files.get('COPY.JPG').incomplete = false;
  tick();
  await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['COPY [TOGA CAP].JPG']);
});

test('a JPEG without its end marker that stops changing is still sent (some cameras add data after it)', async () => {
  const { engine, folder, server, tick, INCOMPLETE_WAIT_MS } = await setup();
  folder.put('ODD.JPG', 8000, { incomplete: true });
  await engine.round();
  tick();
  await engine.round();
  assert.equal(server.calls.length, 0);
  tick(INCOMPLETE_WAIT_MS);
  await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['ODD [TOGA CAP].JPG']);
});

test('files StudioFlow cannot use (HEIF, video) are reported, not silently left behind', async () => {
  const { engine, folder, server, tick } = await setup();
  folder.put('IMG_0020.HIF', 5000);
  folder.put('MVI_0021.MP4', 5000);
  folder.put('IMG_0022.JPG', 5000);
  await engine.round();
  tick();
  const state = await engine.round();
  assert.deepEqual(server.calls.map((call) => call.name), ['IMG_0022 [TOGA CAP].JPG']);
  assert.deepEqual(state.unsupported, ['IMG_0020.HIF', 'MVI_0021.MP4']);
});

test('Move aside: the files that cannot be sent and the refused ones go to _NOT SENT, and the warnings with them', async () => {
  const { engine, folder, server, tick, UploadError } = await setup();
  folder.aside = [];
  folder.setAside = async (path) => { folder.files.delete(path); folder.aside.push(path); };
  folder.put('IMG_0030.HIF', 5000);
  folder.put('BAD.JPG', 5000);
  folder.put('IMG_0031.JPG', 5000);
  server.fail = (name) => name.startsWith('BAD') ? new UploadError('Only photo and RAW files can be sent.', 400) : null;
  await engine.round();
  tick();
  let state = await engine.round();
  assert.deepEqual([state.unsupported, state.rejected.map((item) => item.name)], [['IMG_0030.HIF'], ['BAD.JPG']]);
  engine.setAside();
  tick();
  state = await engine.round();
  assert.deepEqual(folder.aside.sort(), ['BAD.JPG', 'IMG_0030.HIF']);
  assert.deepEqual([state.unsupported, state.rejected, state.sent], [[], [], 1]);
  assert.ok(!folder.files.has('IMG_0031.JPG'), 'the good shot was sent and removed as usual');
});

test('a checked shot taken of another client (or with none linked) can be sent to the client linked now', async () => {
  const { engine, folder, server, tick, link, choose } = await setup({ review: reviewing() });
  folder.put('OLD.JPG', 5000, { age: 3000 });
  await engine.round();
  link('CLIENT-2');
  tick();
  const state = await engine.round();
  choose(state.review[0], { action: 'keep', forClient: 'CLIENT-2' });
  tick();
  await engine.round();
  assert.deepEqual(server.calls.map((call) => [call.name, call.client]), [['OLD [TOGA CAP].JPG', 'CLIENT-2']]);
});

test('the same picture copied in again under the same name, after it was sent, is not sent twice', async () => {
  const { engine, folder, server, tick } = await setup();
  folder.put('IMG_0030.JPG', 5000, { age: 60_000 });
  await engine.round();
  tick();
  await engine.round();
  assert.equal(folder.files.size, 0);
  // Copied in again from the card: the same file (name, size and time).
  folder.put('IMG_0030.JPG', 5000, { age: 60_000 + 3000 });
  folder.files.get('IMG_0030.JPG').lastModified = server.calls[0].shot.takenAt;
  for (let n = 0; n < 3; n++) { tick(); await engine.round(); }
  assert.equal(server.received.size, 1, 'Kept once on the server.');
  assert.equal(folder.files.size, 0, 'And gone from the laptop.');
});

test('a shot sent on purpose to a client the camera has left goes by the time it was taken instead (no endless retry)', async () => {
  const { engine, folder, server, tick, link, choose } = await setup({ review: reviewing() });
  folder.put('MINE.JPG', 5000, { age: 3000 });
  await engine.round();
  link('CLIENT-2');
  tick();
  const state = await engine.round();
  choose(state.review[0], { action: 'keep', forClient: 'CLIENT-2' });
  link('CLIENT-3');
  for (let n = 0; n < 3; n++) { tick(); await engine.round(); }
  const filed = server.calls.filter((call) => call.client);
  assert.deepEqual(filed.map((call) => [call.name, call.client]), [['MINE [TOGA CAP].JPG', 'CLIENT-1']], 'Filed by when it was taken.');
  assert.equal(folder.files.size, 0);
});
