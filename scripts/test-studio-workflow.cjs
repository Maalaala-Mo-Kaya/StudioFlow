const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, mkdir, writeFile, readdir, readFile, copyFile, link, stat, rm, rename, utimes } = require('node:fs/promises');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { basename, join, resolve } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const repo = resolve(__dirname, '..');
const executable = process.env.POCKETBASE_TEST_BINARY || join(repo, 'pocketbase.exe');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUoUAAAAASUVORK5CYII=', 'base64');
const password = 'Isolated-Test-Password!';
const api = '/api/studioflow';
const { clientFolderName } = require('../pb_hooks/studio_photo_names.cjs');

test('photo repository names retain the official number and normalize client names', () => {
  assert.equal(clientFolderName('0018', 'Dela Cruz', 'Juan', ''), '0018_DELA_CRUZ_JUAN');
  // Upper case however the client typed it; keepCase finds folders made before that rule.
  assert.equal(clientFolderName('0018', 'cando', 'manuel', 'm'), '0018_CANDO_MANUEL_M');
  assert.equal(clientFolderName('0018', 'Dela Cruz', 'Juan', '', undefined, true), '0018_Dela_Cruz_Juan');
  assert.equal(clientFolderName('0018', '  Dela / Cruz ', 'Juan', 'Santos*'), '0018_DELA_CRUZ_JUAN_SANTOS');
  assert.equal(clientFolderName('0018', 'X'.repeat(500), 'Juan', ''), '0018_' + 'X'.repeat(115));
  const unicode = clientFolderName('0018', '😀'.repeat(100), '', '');
  assert.equal(unicode, '0018_' + '😀'.repeat(28));
  assert.ok(Buffer.byteLength(unicode) <= 120);
  assert.throws(() => clientFolderName('', 'Dela Cruz', 'Juan', ''), /official job order/);
});

test('photo shapes for the Chooser: JPEG size and the camera rotation flag, PNG size', () => {
  // A PocketBase hook module (CommonJS in a .js file, which Node reads as an ES module here).
  const shapeModule = { exports: {} };
  new Function('module', require('node:fs').readFileSync(join(__dirname, '../pb_hooks/studio_photo_shape.js'), 'utf8'))(shapeModule);
  const { jpegShape, pngShape } = shapeModule.exports;
  const fileOf = (bytes) => ({ readAt: (into, offset) => { const part = bytes.subarray(offset, offset + into.length); into.set(part); return part.length; } });
  // EXIF APP1 (little endian) with only the orientation tag, then a baseline frame of 600 × 400.
  const exif = (orientation) => {
    const tiff = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00,
      0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const body = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
    return Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
  };
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x90, 0x02, 0x58, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const jpegOf = (orientation) => new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8]), exif(orientation), sof, Buffer.from([0xff, 0xd9])]));
  assert.deepEqual(jpegShape(fileOf(jpegOf(1))), { w: 600, h: 400 }, 'Landscape as saved.');
  assert.deepEqual(jpegShape(fileOf(jpegOf(6))), { w: 400, h: 600 }, 'Turned by the camera: shown as portrait.');
  assert.equal(jpegShape(fileOf(new Uint8Array([1, 2, 3, 4]))), null, 'Not a JPEG.');
  assert.deepEqual(pngShape(fileOf(new Uint8Array(png))), { w: 1, h: 1 });
});

async function port() {
  const socket = createServer();
  await new Promise((done, reject) => socket.once('error', reject).listen(0, '127.0.0.1', done));
  const number = socket.address().port;
  await new Promise((done) => socket.close(done));
  return number;
}

test('StudioFlow staff workflow on PocketBase and real photo folders', { timeout: 300_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'studioflow-workflow-'));
  const data = join(home, 'db');
  const photos = join(home, 'photos');
  // An empty public folder: otherwise PocketBase serves the repo's deployed pb_public, whose
  // index fallback answers unknown routes with 200 and hides missing-route (404) checks.
  const publicDir = join(home, 'public');
  await mkdir(publicDir);
  const host = 'http://127.0.0.1:' + await port();
  const flags = ['--dir', data, '--hooksDir', join(repo, 'pb_hooks'), '--migrationsDir', join(repo, 'pb_migrations')];
  const options = { env: { ...process.env, STUDIOFLOW_PHOTOS_ROOT: photos }, windowsHide: true };
  let server;
  let logs = '';
  const realtime = new AbortController();
  t.after(async () => {
    realtime.abort();
    if (server && server.exitCode === null && server.signalCode === null) {
      server.kill();
      await once(server, 'exit');
    }
    await rm(home, { recursive: true, force: true });
  });
  // Start from the preceding schema so the same run covers an in-place upgrade.
  const legacyMigrations = join(home, 'legacy-migrations');
  await mkdir(legacyMigrations);
  for (const filename of await readdir(join(repo, 'pb_migrations'))) {
    if (filename < '1793801600') await copyFile(join(repo, 'pb_migrations', filename), join(legacyMigrations, filename));
  }
  const legacyFlags = ['--dir', data, '--hooksDir', join(repo, 'pb_hooks'), '--migrationsDir', legacyMigrations];
  const superPassword = randomUUID();
  execFileSync(executable, ['superuser', 'upsert', 'test-admin@example.test', superPassword, ...legacyFlags], options);
  execFileSync(executable, ['migrate', 'up', ...legacyFlags], options);
  const legacyId = 'legacyreg000001';
  const legacyPath = join(photos, 'ORGANIZATION', 'COURSE', '00050_Dela_Cruz_Juan_Carlos');
  await mkdir(legacyPath, { recursive: true });
  await mkdir(join(legacyPath, 'selected'));
  await mkdir(join(legacyPath, 'unselected'));
  await writeFile(join(legacyPath, 'legacy.png'), png);
  const legacyDb = new DatabaseSync(join(data, 'data.db'));
  try {
    const legacyAddon = legacyDb.prepare("SELECT id, name, code, amount FROM add_ons WHERE code = 'ADD-HAIRMAKEUP'").get();
    // Inclusions saved the way the admin screen sends them (a JSON-encoded string).
    legacyDb.prepare(`INSERT INTO packages (id, code, name, amount, inclusions, is_active, created, updated)
      VALUES ('legacypkg00001', 'LEG', 'Legacy Package', 500, ?, 1, '2026-01-01 00:00:00.000Z', '2026-01-01 00:00:00.000Z')`)
      .run(JSON.stringify(JSON.stringify(['8x10 frame', 'Soft copies'])));
    // Duplicate catalog codes from before codes were unique (differing only in case and spaces),
    // plus two add-ons with no code, which stay allowed.
    const legacyItem = legacyDb.prepare(`INSERT INTO packages (id, code, name, amount, is_active, created, updated)
      VALUES (?, ?, ?, 500, 1, ?, ?)`);
    legacyItem.run('legacypkg00002', 'leg', 'Legacy Copy', '2026-01-02 00:00:00.000Z', '2026-01-02 00:00:00.000Z');
    legacyItem.run('legacypkg00003', ' LEG ', 'Legacy Copy 2', '2026-01-03 00:00:00.000Z', '2026-01-03 00:00:00.000Z');
    // Dated after the built-in add-ons (seeded when this test's database was created), so those keep their codes.
    const legacyAddOn = legacyDb.prepare(`INSERT INTO add_ons (id, code, name, amount, is_active, created, updated)
      VALUES (?, ?, ?, 50, 1, strftime('%Y-%m-%d %H:%M:%fZ', 'now', ?), strftime('%Y-%m-%d %H:%M:%fZ', 'now', ?))`);
    legacyAddOn.run('legacyadd00001', 'add-hairmakeup', 'Lowercase Copy', '+1 day', '+1 day');
    legacyAddOn.run('legacyadd00002', '', 'No Code A', '+2 days', '+2 days');
    legacyAddOn.run('legacyadd00003', '', 'No Code B', '+3 days', '+3 days');
    legacyDb.prepare(`INSERT INTO registrations
      (id, job_order_no, family_name, given_name, status, add_ons, paid_amount, total_amount, balance, payment_status,
        package, package_snapshot)
      VALUES (?, '00050', 'Dela Cruz', 'Juan Carlos', 'done_shooting', ?, 1000, 1500, 500, 'downpayment', 'legacypkg00001',
        json_object('id', 'legacypkg00001', 'code', 'LEG', 'name', 'Legacy Package', 'configuredAmount', 500))`)
      .run(legacyId, JSON.stringify([legacyAddon]));
    legacyDb.prepare(`INSERT INTO payments
      (id, registration, amount, payment_type, payment_method, cash_tendered, receipt_no, status, created, updated)
      VALUES ('legacypay00001', ?, 1000, 'additional', 'cash', 1000, 'REC-legacy-receipt', 'completed',
        '2026-01-05 01:00:00.000Z', '2026-01-05 01:00:00.000Z')`).run(legacyId);
  } finally { legacyDb.close(); }

  // Stage records from the old MUA catalog before applying consolidation.
  const oldMuaMigrations = join(home, 'old-mua-migrations');
  await mkdir(oldMuaMigrations);
  for (const filename of await readdir(join(repo, 'pb_migrations'))) {
    if (filename < '1793803400') await copyFile(join(repo, 'pb_migrations', filename), join(oldMuaMigrations, filename));
  }
  execFileSync(executable, ['migrate', 'up', ...flags.slice(0, -1), oldMuaMigrations], options);
  const oldMuaDb = new DatabaseSync(join(data, 'data.db'));
  const bundleId = 'legacybundle001';
  let oldAddOnId;
  try {
    oldAddOnId = oldMuaDb.prepare("SELECT id FROM add_ons WHERE code = 'ADD-HAIRMAKEUP'").get().id;
    const oldMakeupId = oldMuaDb.prepare("SELECT id FROM mua_service_types WHERE name = 'Makeup'").get().id;
    oldMuaDb.prepare(`INSERT INTO packages (id, code, name, amount, is_active, requires_mua, revenue_category)
      VALUES (?, 'LEGACY-BUNDLE', 'Premium Portrait', 1000, 1, 1, 'studio')`).run(bundleId);
    const insertLog = oldMuaDb.prepare(`INSERT INTO mua_completions
      (id, job_id, service_id, service_name, sources, artist_id, artist_name, local_date, completed_at, payout_rate)
      VALUES (?, ?, ?, 'Makeup', ?, 'legacy-artist', 'Historical Artist', '2026-01-06', '2026-01-06 01:00:00.000Z', ?)`);
    const addOnSource = { source: 'add_on', id: oldAddOnId, name: 'Professional Studio Hair & Makeup' };
    insertLog.run('oldmualog000001', 'old-mua-mapped', oldMakeupId, JSON.stringify([addOnSource]), 120);
    insertLog.run('oldmualog000002', 'old-mua-overlap', oldMakeupId, JSON.stringify([
      addOnSource, { source: 'package', id: bundleId, name: 'Premium Portrait' },
    ]), 80);
  } finally { oldMuaDb.close(); }
  async function startServer() {
    server = spawn(executable, ['serve', '--http', host.slice(7), '--publicDir', publicDir, ...flags], options);
    for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => { logs += chunk; });
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await fetch(host + '/api/health').then((res) => res.ok).catch(() => false)) return;
      assert.equal(server.exitCode, null, logs);
      await delay(150);
    }
    assert.fail(logs);
  }
  await startServer();

  async function send(path, { token, method = 'GET', body, status = 200 } = {}) {
    const headers = token ? { Authorization: token } : {};
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const response = await fetch(host + path, { method, headers, body });
    const payload = response.headers.get('content-type')?.includes('/json')
      ? await response.json() : Buffer.from(await response.arrayBuffer());
    if (status) assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(payload)}\n${logs}`);
    return { status: response.status, payload };
  }

  const records = (collection, id = '') => '/api/collections/' + collection + '/records' + (id ? '/' + id : '');
  const login = (identity, secret = password, status = 200) => send('/api/collections/users/auth-with-password', {
    method: 'POST', body: { identity, password: secret }, status,
  }).then(({ payload }) => payload);
  const admin = (await login('admin', 'password123')).token;
  const cashier = (await login('cashier', 'password123')).token;
  const cashierAccountId = (await login('cashier', 'password123')).record.id;
  const photographer = (await login('photographer', 'password123')).token;

  await t.test('managed QR links, access passwords, and encrypted Wi-Fi credentials', async () => {
    const qrApi = api + '/qr-codes';
    const createQr = async (body, status = 201) => (await send(qrApi, { token: admin, method: 'POST', body, status })).payload;
    const editQr = async (qr, body) => (await send(qrApi + '/' + qr.id, {
      token: admin, method: 'PATCH', body,
    })).payload;
    const scan = async (qr, accessPassword, status) => {
      const response = await fetch(host + '/q/' + qr.slug, accessPassword === undefined
        ? { redirect: 'manual' }
        : { method: 'POST', redirect: 'manual', body: new URLSearchParams({ password: accessPassword }) });
      const html = await response.text();
      assert.equal(response.status, status, html + '\n' + logs);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      return { html, headers: response.headers };
    };

    await send(qrApi, { status: 401 });
    await send(qrApi, { token: cashier, status: 403 });
    await send(records('qr_codes'), { token: admin, status: 403 });
    for (const destination of ['javascript:alert(1)', '//example.test', 'https://example.test\\@bad.test', 'https://user:pass@example.test']) {
      await createQr({ kind: 'direct', destination }, 400);
    }

    const direct = await createQr({ kind: 'direct', destination: 'https://example.test/original' });
    assert.equal((await scan(direct, undefined, 302)).headers.get('location'), 'https://example.test/original');
    const changed = await editQr(direct, { destination: 'https://example.test/updated' });
    assert.equal(changed.slug, direct.slug);
    assert.equal((await scan(direct, undefined, 302)).headers.get('location'), 'https://example.test/updated');
    await editQr(direct, { disabled: true });
    await scan(direct, undefined, 404);
    await editQr(direct, { disabled: false });
    await scan(direct, undefined, 302);
    await send(qrApi + '/' + direct.id, { token: admin, method: 'DELETE', status: 204 });
    await scan(direct, undefined, 404);

    const destination = 'https://example.test/protected-private-destination';
    const secret = 'Private P@ss:ñ<&';
    const alternate = 'New Access Password';
    const protectedSettings = { kind: 'protected', destination, password: secret, confirmPassword: secret };
    await createQr({ ...protectedSettings, confirmPassword: 'mismatch' }, 400);
    await createQr({ ...protectedSettings, expiresOn: '2026-02-30' }, 400);
    const protectedQr = await createQr(protectedSettings);
    const twin = await createQr(protectedSettings);
    assert.equal((await scan(twin, secret, 303)).headers.get('location'), destination);
    const challenge = await scan(protectedQr, undefined, 200);
    assert.match(challenge.html, /type="password"/);
    assert.ok(!challenge.html.includes(destination) && !challenge.html.includes(secret));
    assert.equal(challenge.headers.get('location'), null);
    const rejected = await scan(protectedQr, 'wrong', 401);
    assert.ok(!rejected.html.includes(destination));
    assert.equal(rejected.headers.get('location'), null);
    assert.equal((await scan(protectedQr, secret, 303)).headers.get('location'), destination);
    const rotated = await editQr(protectedQr, { destination, password: alternate, confirmPassword: alternate });
    assert.equal(rotated.slug, protectedQr.slug);
    await scan(protectedQr, secret, 401);
    await scan(protectedQr, alternate, 303);
    await scan(protectedQr, 'wrong', 401);
    const limited = await scan(protectedQr, alternate, 429);
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.ok(!limited.html.includes(destination));
    await editQr(protectedQr, { disabled: true });
    await scan(protectedQr, alternate, 404);
    const expired = await createQr({ ...protectedSettings, expiresOn: '2000-01-01' });
    assert.equal(expired.status, 'expired');
    await scan(expired, undefined, 404);

    const wifiSecret = 'Éncrypted ;Wi-Fi\\pass:"';
    await createQr({ kind: 'wifi', ssid: 'Studio', security: 'WPA' }, 400);
    const wifi = await createQr({
      kind: 'wifi', name: 'Guest', ssid: 'Studio ; Wi-Fi', security: 'WPA', hiddenNetwork: true,
      wifiPassword: wifiSecret,
    });
    assert.deepEqual([wifi.slug, wifi.ssid, wifi.security, wifi.hiddenNetwork, wifi.status, wifi.hasWifiPassword],
      ['', 'Studio ; Wi-Fi', 'WPA', true, 'ready', true]);
    const wifiPath = qrApi + '/' + wifi.id + '/wifi-password';
    await send(wifiPath, { method: 'POST', status: 401 });
    await send(wifiPath, { method: 'POST', token: cashier, status: 403 });
    const readWifi = async () => {
      const response = await fetch(host + wifiPath, { method: 'POST', headers: { Authorization: admin } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      return (await response.json()).password;
    };
    assert.equal(await readWifi(), wifiSecret);
    const renamedWifi = await editQr(wifi, { name: 'Visitor Wi-Fi', ssid: wifi.ssid, security: 'WPA', hiddenNetwork: true });
    assert.equal(renamedWifi.hasWifiPassword, true);
    assert.equal(await readWifi(), wifiSecret);
    const { payload } = await send(qrApi, { token: admin });
    assert.ok(!/passwordHash|wifi_ciphertext|wifiPassword|\$2[aby]\$/.test(JSON.stringify(payload)));
    assert.ok(!Object.hasOwn(wifi, 'wifiPassword'));
    assert.ok(!Object.hasOwn(wifi, 'wifi_ciphertext'));
    const db = new DatabaseSync(join(data, 'data.db'));
    const legacyWifiId = 'testoldwifi0001';
    try {
      const readQr = db.prepare('SELECT * FROM qr_codes WHERE id = ?');
      const hash = readQr.get(protectedQr.id).password;
      const identicalInputs = [readQr.get(twin.id).password, readQr.get(expired.id).password];
      assert.match(hash, /^\$2[aby]\$/);
      assert.ok(identicalInputs.every((value) => /^\$2[aby]\$/.test(value)));
      assert.notEqual(...identicalInputs);
      const wifiRow = readQr.get(wifi.id);
      assert.equal(wifiRow.password, '');
      assert.ok(wifiRow.wifi_ciphertext.length > 0 && !wifiRow.wifi_ciphertext.includes(wifiSecret));
      assert.equal(Object.values(wifiRow).includes(wifiSecret), false);
      db.prepare("INSERT INTO qr_codes (id, kind, ssid, security, created) VALUES (?, 'wifi', 'Old Guest', 'WPA', ?)").run(legacyWifiId, wifi.created);
    } finally {
      db.close();
    }
    const priorEntries = (await send(qrApi, { token: admin })).payload;
    const oldWifi = priorEntries.find(({ id }) => id === legacyWifiId);
    assert.equal(oldWifi.status, 'metadata');
    await send(qrApi + '/' + legacyWifiId + '/wifi-password', { token: admin, method: 'POST', status: 404 });
    assert.equal((await editQr(oldWifi, { ssid: oldWifi.ssid, security: 'WPA', wifiPassword: wifiSecret })).status, 'ready');
    const openWifi = await editQr(wifi, { ssid: 'Studio Open', security: 'nopass', wifiPassword: 'Ignored Password' });
    assert.equal(openWifi.security, 'nopass');
    assert.equal(openWifi.hasWifiPassword, false);
    await send(wifiPath, { token: admin, method: 'POST', status: 404 });
  });

  const create = (collection, body, token = admin) => send(records(collection), { method: 'POST', token, body }).then((r) => r.payload);
  const school = await create('organizations', { code: 'WORKFLOW', name: 'Workflow Academy', is_active: true });
  const level = await create('levels', { organization: school.id, name: 'College' });
  const assignment = await send(api + '/school-courses', {
    method: 'POST', token: admin, body: { schoolId: school.id, levelId: level.id, name: 'Media Arts', code: 'MEDIA' }, status: 201,
  });
  const course = { id: assignment.payload.course_id };
  const standard = await create('packages', {
    code: 'STD', name: 'Package E', inclusions: JSON.stringify(['Makeup and grooming']),
    amount: 1000, is_active: true, revenue_category: 'studio', requires_mua: false,
  });
  const prepared = await create('packages', {
    code: 'PKG-D', name: 'Package D', amount: 1000, is_active: true, photo_selection_limit: 2, requires_mua: true, revenue_category: 'mua',
  });
  const makeup = await create('add_ons', { code: 'EXTRA', name: 'Touch up', amount: 100, is_active: true, revenue_category: 'mua', requires_mua: true });
  const patchCatalog = (collection, item, body) => send(records(collection, item.id), { token: admin, method: 'PATCH', body })
    .then(({ payload }) => payload);
  async function createStaff(username, role) {
    const account = await create('users', { username, name: username, email: username + '@example.test', password, passwordConfirm: password, role });
    return { id: account.id, username, token: (await login(username)).token };
  }
  const artists = [];
  for (let n = 0; n < 10; n++) artists.push(await createStaff('artist' + n, 'mua'));
  const chooser = await createStaff('testchooser', 'chooser');
  const otherChooser = await createStaff('otherchooser', 'chooser');
  let sequence = 0;
  const registrationCatalog = async () => (await send(api + '/registration-catalog')).payload;
  async function registrationForm(pkg, addOns, fields) {
    const studentId = 'WF-' + ++sequence;
    const form = new FormData();
    for (const [key, value] of Object.entries({
      family_name: 'Dela Cruz', given_name: 'Juan Carlos', middle_name: 'D', gender: 'male',
      organization: school.id, level: level.id, course: course.id, package: pkg.id, student_id: studentId, section: '4a',
      terms_accepted: 'true', email: 'person@example.test', mobile_number: '0917-000-0000', add_ons: JSON.stringify(addOns),
      status: 'shooting', paid_amount: '1000', makeup_look: 'full',
      registration_version: (await registrationCatalog()).version, registration_request_id: randomUUID(), ...fields,
    })) form.set(key, value);
    form.set('signature', new Blob([png], { type: 'image/png' }), 'signature.png');
    return form;
  }
  async function register(pkg, addOns = [], expected = 200, fields = {}, token) {
    const form = await registrationForm(pkg, addOns, fields);
    const { payload } = await send(records('registrations'), { method: 'POST', body: form, status: expected, token });
    if (expected !== 200) return payload;
    assert.equal(payload.status, 'pending_payment');
    assert.equal(payload.paid_amount, 0);
    return payload;
  }
  const registerAtCounter = (pkg, addOns, fields) => register(pkg, addOns, 200, fields, admin);
  async function pay(student, amount, type = 'full', status = 200, extra = {}) {
    return (await send(records('payments'), { token: cashier, method: 'POST', status, body: {
      registration: student.id, amount, cashier_name: 'Test cashier', payment_type: type,
      payment_method: 'cash', cash_tendered: amount, ...extra,
    } })).payload;
  }
  const contest = (student, actor, action, status = 200, body) => send(`${api}/makeup/${student.id}/${action}`, {
    method: 'POST', token: actor.token || actor, status, body: { version: '0', ...body },
  });
  const { default: PocketBase } = await import('pocketbase');
  const station = new PocketBase(host);
  const olderArtist = artists[0];
  station.authStore.save(olderArtist.token);
  const legacyAction = (student, action) => station.send(`${api}/makeup/${student.id}/${action}`, { method: 'POST' });
  const registrations = (student, token = admin, body, status = 200) => send(records('registrations', student.id), {
    method: body ? 'PATCH' : 'GET', token, body, status,
  });
  const queue = (actor) => send(api + '/makeup', { token: actor.token || actor }).then((r) => r.payload);
  const shoot = (student, status, expected = 200) => registrations(student, photographer, { status }, expected);

  const legacy = (await registrations({ id: legacyId })).payload;
  // Client names are saved in CAPITALS: the names already saved were turned into capitals (migration 1793806900).
  assert.deepEqual([legacy.family_name, legacy.given_name], ['DELA CRUZ', 'JUAN CARLOS']);
  assert.match(legacy.makeup_service, /makeup/i);
  assert.equal(legacy.balance, 500);
  // The receipt upgrade backfills balances on existing payments and keeps their receipt numbers.
  const legacyPayment = (await send(records('payments', 'legacypay00001'), { token: admin })).payload;
  assert.deepEqual([legacyPayment.receipt_no, legacyPayment.balance_before, legacyPayment.balance_after], ['REC-legacy-receipt', 1500, 500]);
  assert.equal(legacy.status, 'done_shooting');
  assert.equal(legacy.job_order_no, '00050');
  // The upgrade adds the package contents to the saved snapshot and keeps the sold-price fields as saved.
  assert.deepEqual(legacy.package_snapshot, {
    id: 'legacypkg00001', code: 'LEG', name: 'Legacy Package', configuredAmount: 500,
    inclusions: ['8x10 frame', 'Soft copies'], photo_selection_limit: 0,
  });
  const builtInAddOn = (await send(records('add_ons'))).payload.items.find((item) => item.code === 'ADD-HAIRMAKEUP');
  assert.equal(builtInAddOn.requires_mua, true);

  // Unique catalog codes: the upgrade keeps the oldest item's code and renames later duplicates
  // (matched ignoring case and spaces); add-ons without a code are left alone.
  const catalogCode = async (collection, id) => (await send(records(collection, id), { token: admin })).payload.code;
  assert.deepEqual(await Promise.all(['legacypkg00001', 'legacypkg00002', 'legacypkg00003'].map((id) => catalogCode('packages', id))),
    ['LEG', 'leg-2', 'LEG-3']);
  assert.equal(await catalogCode('add_ons', builtInAddOn.id), 'ADD-HAIRMAKEUP');
  assert.deepEqual(await Promise.all(['legacyadd00001', 'legacyadd00002', 'legacyadd00003'].map((id) => catalogCode('add_ons', id))),
    ['add-hairmakeup-2', '', '']);
  // The saved job order keeps the code it was sold with.
  assert.equal(legacy.package_snapshot.code, 'LEG');
  // New items: a code in use (any case, with spaces) is refused with a clear message; codes are trimmed.
  const duplicate = await send(records('packages'), { token: admin, method: 'POST', status: 400,
    body: { code: ' leg ', name: 'Another', amount: 100, is_active: true } });
  assert.match(duplicate.payload.message, /Code leg is already used by another package/);
  const renamed = await send(records('packages', 'legacypkg00002'), { token: admin, method: 'PATCH', status: 400, body: { code: 'Leg-3' } });
  assert.match(renamed.payload.message, /already used/);
  const untyped = await send(records('add_ons'), { token: admin, method: 'POST', status: 400, body: { code: 'NO-TYPE', name: 'No type', amount: 10, is_active: true } });
  assert.match(untyped.payload.message, /money goes: Studio revenue or Other Payment — MUA/);
  await send(records('packages'), { token: admin, method: 'POST', status: 400, body: { code: 'NO-TYPE', name: 'No type', amount: 10, is_active: true, revenue_category: 'other' } });
  const trimmed = await create('add_ons', { code: '  UNIQUE-TRIM  ', name: 'Trimmed', amount: 10, is_active: true, revenue_category: 'studio' });
  assert.equal(trimmed.code, 'UNIQUE-TRIM');
  await send(records('add_ons'), { token: admin, method: 'POST', status: 400, body: { code: 'unique-trim', name: 'Dup', amount: 10 } });
  const noCode = await create('add_ons', { code: '', name: 'Another without a code', amount: 10, is_active: true, revenue_category: 'studio' });
  for (const id of ['legacyadd00001', 'legacyadd00002', 'legacyadd00003', trimmed.id, noCode.id]) {
    await send(records('add_ons', id), { token: admin, method: 'DELETE', status: 204 });
  }
  // Two saves racing with one new code: exactly one wins (the unique index backs up the hook).
  const codeRace = await Promise.all([1, 2].map((n) => send(records('packages'), { token: admin, method: 'POST', status: 0,
    body: { code: 'RACE-CODE', name: 'Race ' + n, amount: 100, is_active: true, revenue_category: 'studio' } })));
  assert.deepEqual(codeRace.map((r) => r.status).sort(), [200, 400]);
  for (const id of ['legacypkg00002', 'legacypkg00003']) await send(records('packages', id), { token: admin, method: 'DELETE', status: 204 });
  await send(records('packages', codeRace.find((r) => r.status === 200).payload.id), { token: admin, method: 'DELETE', status: 204 });
  // An admin edit is saved in capitals too.
  assert.equal((await registrations(legacy, admin, { family_name: 'Corrected Name' })).payload.family_name, 'CORRECTED NAME');
  // So is a new registration, letters such as ñ included.
  const capitals = await register(standard, [], 200, { family_name: '  dela  Peña ', given_name: 'Niño josé', middle_name: 'd' });
  assert.deepEqual([capitals.family_name, capitals.given_name, capitals.middle_name], ['DELA  PEÑA', 'NIÑO JOSÉ', 'D']);
  assert.equal((await send(`${api}/photo-folder/${legacyId}`, { method: 'POST', token: photographer })).payload.path, legacyPath);
  await registrations(legacy, cashier, { status: 'released', framing_status: 'released' }, 400);

  function readRealtime(stream) {
    const reader = stream.body.getReader();
    let pendingEvents = '';
    return async function readEvent(name, matches = () => true) {
      while (true) {
        const boundary = pendingEvents.indexOf('\n\n');
        if (boundary < 0) {
          const { value, done } = await reader.read();
          if (done) throw new Error('Realtime stream closed.');
          pendingEvents += Buffer.from(value).toString();
          continue;
        }
        const event = pendingEvents.slice(0, boundary);
        pendingEvents = pendingEvents.slice(boundary + 2);
        if (event.includes('event:' + name) || event.includes('event: ' + name)) {
          const payload = JSON.parse(event.split('\n').find((line) => line.startsWith('data:')).slice(5));
          if (matches(payload)) return payload;
        }
      }
    };
  }
  const readEvent = readRealtime(await fetch(host + '/api/realtime', { signal: realtime.signal }));
  const connect = await readEvent('PB_CONNECT');
  await send('/api/realtime', { method: 'POST', token: photographer, status: 204,
    body: { clientId: connect.clientId, subscriptions: ['studioflow-workflow', 'registrations/*'] } });

  const plain = await register(standard);
  const liveUpdate = await Promise.race([readEvent('studioflow-workflow'), delay(4000, 'timeout', { ref: false })]);
  assert.deepEqual(liveUpdate, {}, 'The server must notify connected realtime clients.');
  const unpaid = await register(prepared);
  // The kiosk needs a mobile number (email is optional but must be valid when given).
  const contactErrors = (fields) => register(standard, [], 400, fields).then((payload) => Object.keys(payload.data || {}));
  assert.deepEqual(await contactErrors({ mobile_number: '' }), ['mobile_number']);
  assert.deepEqual(await contactErrors({ mobile_number: '12345' }), ['mobile_number']);
  assert.deepEqual(await contactErrors({ email: 'not-an-email' }), ['email']);
  // Free text is capped: names (25), email (254), student ID (80), venue (200).
  assert.deepEqual(await contactErrors({ email: 'a'.repeat(250) + '@x.com' }), ['email']);
  assert.deepEqual(await contactErrors({ student_id: '9'.repeat(81) }), ['student_id']);
  assert.deepEqual(await contactErrors({ family_name: 'A'.repeat(26) }), ['family_name']);
  // A name has letters only: no digits (a suffix is written JR., SR., III, IV), but accents, hyphens, apostrophes and periods are fine.
  assert.deepEqual(await contactErrors({ family_name: '2TEST' }), ['family_name']);
  assert.deepEqual(await contactErrors({ given_name: 'Juan 4th' }), ['given_name']);
  assert.equal((await register(standard, [], 200, { given_name: 'Juan Jr. III', family_name: "O'Brien-Peña" })).given_name, 'JUAN JR. III');
  // Each job order keeps the package contents it was sold with.
  assert.deepEqual([plain.package_snapshot.inclusions, plain.package_snapshot.photo_selection_limit, plain.package_snapshot.amount],
    [['Makeup and grooming'], 0, 1000]);
  assert.deepEqual([unpaid.package_snapshot.inclusions, unpaid.package_snapshot.photo_selection_limit], [[], 2]);
  await patchCatalog('packages', prepared, { inclusions: JSON.stringify(['Changed later']), photo_selection_limit: 9 });
  assert.deepEqual((await registrations(unpaid)).payload.package_snapshot, unpaid.package_snapshot,
    'Editing a package does not change orders already placed.');
  await patchCatalog('packages', prepared, { inclusions: JSON.stringify([]), photo_selection_limit: 2 });
  // A package or add-on that orders use can't be deleted (deactivate it instead); unused ones can.
  await send(records('packages', prepared.id), { token: admin, method: 'DELETE', status: 409 });
  const unusedPackage = await create('packages', { code: 'TMP', name: 'Unused', amount: 0, is_active: true, revenue_category: 'studio' });
  await send(records('packages', unusedPackage.id), { token: admin, method: 'DELETE', status: 204 });
  const unusedAddOn = await create('add_ons', { code: 'TMP-ADD', name: 'Unused add-on', amount: 0, is_active: true, revenue_category: 'studio' });
  await send(records('add_ons', unusedAddOn.id), { token: admin, method: 'DELETE', status: 204 });
  // No number yet: the API sends the stored empty values; the app reads them as null (src/db/pocketbase.ts).
  const none = (value) => (value === '' || value === 0 ? null : value);
  assert.deepEqual([plain.job_order_no, plain.queue_number, unpaid.job_order_no, unpaid.queue_number].map(none), [null, null, null, null]);
  assert.deepEqual([(await registrations(plain, cashier)).payload.job_order_no, (await registrations(plain, cashier)).payload.queue_number].map(none), [null, null]);
  await pay(plain, 1, 'full', 400);
  assert.equal(none((await registrations(plain)).payload.job_order_no), null);
  await registrations(plain, admin, { job_order_no: '12345' }, 403);
  await registrations(plain, admin, { queue_number: 123 }, 403);
  // The client folder is made at the first payment, named <job no>_<Last>_<First> (no record ID).
  const clientFolder = (student) => join(photos, 'WORKFLOW', 'MEDIA', `${student.job_order_no}_DELA_CRUZ_JUAN_CARLOS_D`);
  await assert.rejects(stat(join(photos, 'WORKFLOW', 'MEDIA')), { code: 'ENOENT' }, 'An unpaid registration has no folder yet.');
  await pay(plain, 1000);
  const paidPlain = (await registrations(plain)).payload;
  assert.equal(paidPlain.job_order_no, '00051', 'Failed payments consume no number and the legacy sequence carries forward.');
  assert.ok(paidPlain.queue_number > 0, 'No-MUA jobs are ready for photography at payment.');
  assert.ok((await stat(clientFolder(paidPlain))).isDirectory(), 'The first payment creates the client folder.');
  assert.deepEqual((await readdir(clientFolder(paidPlain))).sort(), [basename(clientFolder(paidPlain)), 'Unselected'].sort());
  assert.equal((await queue(artists[0])).length, 0);
  assert.equal((await send(api + '/queue-count', { token: admin })).payload.count, 1);
  assert.equal((await send(records('registrations'))).payload.items.length, 0);
  assert.equal((await send(records('registrations'), { token: chooser.token })).payload.items.length, 0);
  await registrations(plain, chooser.token, { status: 'shooting' }, 404);
  await send(api + '/makeup', { token: chooser.token, status: 403 });
  await send(api + '/chooser', { token: artists[0].token, status: 403 });
  await send(records('users', artists[0].id), { token: artists[0].token, method: 'PATCH', body: { role: 'admin' }, status: 404 });
  await send(records('payments'), { token: artists[0].token, method: 'POST', body: {}, status: 400 });
  await contest(unpaid, artists[0], 'claim', 409);
  const refusedCompletion = await shoot(plain, 'done_shooting', 400);
  assert.match(refusedCompletion.payload.message, /Select the client before marking photography done/);
  await registrations(plain, admin, { status: 'done_shooting' }, 400);
  const stillWaiting = (await registrations(plain)).payload;
  assert.equal(stillWaiting.status, 'paid');
  await shoot(plain, 'shooting');
  await shoot(plain, 'done_shooting');

  let galleryStudent;
  for (const count of [2, 5, 10]) {
    const student = await register(count === 5 ? standard : prepared, count === 5 ? [{ id: makeup.id }] : []);
    await pay(student, count === 5 ? 550 : 500, 'initial');
    const paid = (await registrations(student)).payload;
    assert.match(paid.job_order_no, /^\d{5,}$/);
    assert.equal(none(paid.queue_number), null);
    if (count === 2) {
      const update = await Promise.race([
        readEvent('registrations/*', ({ record }) => record.id === student.id && record.status === 'paid'),
        delay(4000, 'timeout', { ref: false }),
      ]);
      assert.equal(update.action, 'update', 'Confirmed payment notifies connected queue clients.');
    }
    const waiting = await queue(artists[0]);
    assert.deepEqual(waiting.map((row) => row.id), [student.id]);
    assert.equal(waiting[0].state, 'waiting');
    assert.equal(waiting[0].queueNumber, null);
    assert.equal(waiting[0].version, 0);
    assert.equal(waiting[0].services[0].source, count === 5 ? 'add_on' : 'package');
    await shoot(student, 'shooting', 400);
    const clients = artists.slice(0, count);
    const [results, correction] = await Promise.all([
      Promise.all(clients.map((actor) => actor === olderArtist
        ? legacyAction(student, 'claim').then(
          (payload) => ({ status: 200, payload }),
          (error) => ({ status: error.status, payload: error.response }),
        )
        : contest(student, actor, 'claim', null, { version: String(waiting[0].version) }))),
      registrations(student, admin, { department: 'Media' }, null),
    ]);
    assert.ok([200, 409].includes(correction.status));
    if (correction.status === 200) assert.equal((await registrations(student)).payload.department, 'Media');
    assert.equal(results.filter((entry) => entry.status === 200).length, 1, JSON.stringify(results));
    assert.equal(results.filter((entry) => entry.status === 409).length, count - 1);
    assert.ok(results.filter((entry) => entry.status === 409).every((entry) => entry.payload.data.reason?.code === 'already_assigned'), JSON.stringify(results));
    const owner = clients[results.findIndex((entry) => entry.status === 200)];
    const other = clients.find((artist) => artist.id !== owner.id);
    assert.equal((await queue(other)).length, 0);
    const reloaded = { ...owner, token: (await login(owner.username)).token };
    assert.equal((await queue(reloaded))[0].state, 'claimed');
    assert.equal(none((await registrations(student)).payload.queue_number), null);
    await contest(student, owner, 'claim');
    await contest(student, other, 'start', 403);
    await contest(student, owner, 'start');
    assert.equal(none((await registrations(student)).payload.queue_number), null);
    await contest(student, owner, 'start');
    await shoot(student, 'done_shooting', 400);
    await contest(student, owner, 'complete');
    const completed = (await registrations(student)).payload;
    assert.equal(completed.job_order_no, paid.job_order_no);
    assert.ok(completed.queue_number > 0);
    await contest(student, owner, 'complete');
    assert.equal((await registrations(student)).payload.queue_number, completed.queue_number);
    if (count === 2) {
      const update = await Promise.race([
        readEvent('registrations/*', ({ record }) => record.id === student.id && record.makeup_state === 'completed'),
        delay(4000, 'timeout', { ref: false }),
      ]);
      assert.equal(update.action, 'update', 'The photographer receives makeup completion through the existing PocketBase subscription.');
      realtime.abort();
    }
    assert.equal((await queue(owner)).length, 0);
    assert.equal((await send(api + '/queue-count', { token: admin })).payload.count, 1);
    assert.ok((await queue(admin)).some((item) => item.id === student.id && item.artistId === owner.id && item.completedAt));
    await shoot(student, 'shooting');
    await shoot(student, 'done_shooting');
    galleryStudent = completed;
  }
  const paused = await register(prepared);
  await pay(paused, 1000);
  assert.equal((await legacyAction(paused, 'claim')).state, 'claimed');
  assert.equal((await legacyAction(paused, 'start')).state, 'in_progress');
  await send(records('users', artists[0].id), { token: admin, method: 'PATCH', body: { disabled: true } });
  await login(artists[0].username, password, 403);
  await send(api + '/makeup', { token: artists[0].token, status: 403 });

  const cancelledPayment = await register(prepared);
  await pay(cancelledPayment, 1000);
  assert.ok((await queue(artists[2])).some((row) => row.id === cancelledPayment.id));
  const transactions = (await send(records('payments'), { token: admin })).payload.items;
  const receipt = transactions.find((item) => item.registration === cancelledPayment.id);
  // Voids go through the void route (who, when, why); direct edits of a saved payment are refused.
  await send(records('payments', receipt.id), { token: admin, method: 'PATCH', body: { status: 'voided' }, status: 403 });
  await send(`${api}/payments/${receipt.id}/void`, { method: 'POST', token: cashier, body: { reason: 'wrong client' }, status: 403 });
  await send(`${api}/payments/${receipt.id}/void`, { method: 'POST', token: admin, body: { reason: '' }, status: 400 });
  const voided = (await send(`${api}/payments/${receipt.id}/void`, { method: 'POST', token: admin, body: { reason: 'wrong client' } })).payload;
  assert.deepEqual([voided.status, voided.void_reason, Boolean(voided.voided_at && voided.voided_by)], ['voided', 'wrong client', true]);
  await send(`${api}/payments/${receipt.id}/void`, { method: 'POST', token: admin, body: { reason: 'again' }, status: 409 });
  await send(records('payments', receipt.id), { token: admin, method: 'DELETE', status: 403 });
  // Unvoid (admin, with a reason): the same receipt counts again and the void it undid stays on record.
  const unvoid = (token, reason, status = 200) =>
    send(`${api}/payments/${receipt.id}/unvoid`, { method: 'POST', token, body: { reason }, status }).then((r) => r.payload);
  const money = async () => {
    const now = (await registrations(cancelledPayment)).payload;
    return [now.paid_amount, now.balance, now.payment_status];
  };
  await unvoid(cashier, 'voided the wrong one', 403);
  await unvoid(admin, '', 400);
  const unvoided = await unvoid(admin, 'voided the wrong one');
  assert.deepEqual([unvoided.status, unvoided.voided_at, unvoided.void_history.length], ['completed', '', 1]);
  assert.deepEqual([unvoided.void_history[0].voidReason, unvoided.void_history[0].unvoidReason], ['wrong client', 'voided the wrong one']);
  assert.deepEqual(await money(), [1000, 0, 'fully_paid']);
  await unvoid(admin, 'twice', 409);
  // It can be voided again; once the money was recorded anew, the old receipt can't be counted on top.
  await send(`${api}/payments/${receipt.id}/void`, { method: 'POST', token: admin, body: { reason: 'wrong client' } });
  await pay(cancelledPayment, 1000);
  await unvoid(admin, 'would count twice', 409);
  const repaid = (await send(records('payments'), { token: admin })).payload.items
    .find((item) => item.registration === cancelledPayment.id && item.status === 'completed');
  await send(`${api}/payments/${repaid.id}/void`, { method: 'POST', token: admin, body: { reason: 'recorded twice' } });
  assert.deepEqual(await money(), [0, 1000, 'unpaid']);
  {
    // A downpayment recorded again still fits the balance: unvoiding needs the admin to say both were paid.
    const half = await register(prepared);
    await pay(half, 400, 'initial');
    const downpayments = async () => (await send(records('payments') + '?perPage=500', { token: admin })).payload.items
      .filter((item) => item.registration === half.id);
    const [taken] = await downpayments();
    const flipHalf = (action, body, status = 200) =>
      send(`${api}/payments/${taken.id}/${action}`, { method: 'POST', token: admin, body, status }).then((r) => r.payload);
    await flipHalf('void', { reason: 'wrong receipt' });
    await pay(half, 400, 'initial');
    const doubled = await flipHalf('unvoid', { reason: 'it was paid' }, 409);
    const newer = (await downpayments()).find((item) => item.id !== taken.id);
    assert.ok(doubled.message.includes(newer.receipt_no), doubled.message);
    await flipHalf('unvoid', { reason: 'client paid twice', confirm: true });
    assert.equal((await registrations(half)).payload.paid_amount, 800);
    // An order back at Pending Payment (cancelled, voided, restored) is Paid again after the unvoid.
    await send(`${api}/registrations/${half.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'checking unvoid' } });
    await flipHalf('unvoid', { reason: 'not voided' }, 409);
    await flipHalf('void', { reason: 'wrong receipt' });
    await send(`${api}/payments/${newer.id}/void`, { method: 'POST', token: admin, body: { reason: 'wrong receipt' } });
    await flipHalf('unvoid', { reason: 'still cancelled' }, 409);
    const back = (await send(`${api}/registrations/${half.id}/restore`, { method: 'POST', token: admin })).payload;
    assert.equal(back.status, 'pending_payment');
    await flipHalf('unvoid', { reason: 'it was paid' });
    assert.equal((await registrations(half)).payload.status, 'paid');
    await send(`${api}/registrations/${half.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'done with unvoid checks' } });
  }
  {
    // A void frees the reference number; once it is on another payment, the void can't be undone.
    const [mistake, real] = [await register(prepared), await register(prepared)];
    const gcash = { payment_method: 'gcash', remarks: 'GC 555 000 111' };
    const first = await pay(mistake, 400, 'initial', 200, gcash);
    const flip = (action, status = 200) => send(`${api}/payments/${first.id}/${action}`,
      { method: 'POST', token: admin, body: { reason: 'wrong client' }, status }).then((r) => r.payload);
    await flip('void');
    const second = await pay(real, 400, 'initial', 200, { ...gcash, remarks: 'gc555000111' });
    const refused = await flip('unvoid', 400);
    assert.ok(refused.message.includes(second.receipt_no), refused.message);
    assert.equal((await registrations(mistake)).payload.paid_amount, 0);
    await send(`${api}/payments/${second.id}/void`, { method: 'POST', token: admin, body: { reason: 'wrong client' } });
    await flip('unvoid');
    for (const order of [mistake, real]) {
      await send(`${api}/registrations/${order.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'done with reference checks' } });
    }
  }
  await contest(cancelledPayment, artists[2], 'claim', 409);
  assert.ok(!(await queue(artists[2])).some((row) => row.id === cancelledPayment.id));
  await contest(paused, admin, 'release', 200, { artistId: artists[0].id });
  station.authStore.save(artists[1].token);
  await assert.rejects(legacyAction(paused, 'claim'), { status: 409 });
  await contest(paused, artists[1], 'claim', 409);
  await contest(paused, artists[1], 'claim', 200, { version: '1' });
  await contest(paused, admin, 'release', 409, { artistId: artists[0].id, version: '1' });
  await contest(paused, admin, 'release', 200, { artistId: artists[1].id, version: '1' });
  await contest(paused, artists[1], 'claim', 200, { version: '2' });
  await contest(paused, admin, 'release', 409, { artistId: artists[1].id, version: '1' });
  await contest(paused, artists[1], 'start', 409, { version: '1' });
  assert.equal((await queue(artists[1])).find((row) => row.id === paused.id).state, 'claimed');
  await send(records('users', artists[0].id), { token: admin, method: 'PATCH', body: { disabled: false, role: 'chooser' } });
  await send(api + '/chooser', { token: artists[0].token });
  await send(api + '/makeup', { token: artists[0].token, status: 403 });

  const folder = (student) => send(`${api}/photo-folder/${student.id}`, { method: 'POST', token: photographer })
    .then(({ payload }) => payload.path);
  const plainFolder = await folder(plain);
  const path = await folder(galleryStudent);
  assert.notEqual(path, plainFolder);
  assert.equal(path, clientFolder(galleryStudent));
  const chooserPhotoFolder = (student, token, status = 200) =>
    send(`${api}/photo-folder/${student.id}`, { method: 'POST', token, status });
  assert.equal((await chooserPhotoFolder(galleryStudent, chooser.token)).payload.path, path);
  await chooserPhotoFolder(unpaid, chooser.token, 409);
  await chooserPhotoFolder(galleryStudent, cashier, 403);
  assert.equal(plainFolder, clientFolder(paidPlain));
  assert.equal((await send(api + '/chooser?q=' + plain.student_id, { token: chooser.token })).payload.items[0].availability, 'empty');
  await writeFile(join(plainFolder, 'other.png'), png);
  await writeFile(join(path, 'first.png'), png);
  await writeFile(join(path, 'second.png'), png);
  await writeFile(join(path, 'third.png'), png);
  await writeFile(join(path, 'raw.cr3'), png);
  await writeFile(join(path, 'corrupted.png'), 'This is not a valid picture.');
  const list = (q) => send(api + '/chooser?q=' + encodeURIComponent(q), { token: chooser.token }).then((r) => r.payload.items);
  for (const key of ['Juan Carlos Dela Cruz', 'Workflow Academy', 'Media Arts', galleryStudent.student_id, galleryStudent.job_order_no]) {
    assert.ok((await list(key)).some((item) => item.id === galleryStudent.id && item.availability === 'available'));
  }
  // A number on its own is the whole job order (or priority), not every client whose text holds it.
  const plainJob = String(Number(galleryStudent.job_order_no));
  assert.ok((await list(plainJob)).some((item) => item.id === galleryStudent.id), 'The job order without its zeros.');
  assert.ok(!(await list(plainJob + '9')).some((item) => item.id === galleryStudent.id), 'Not a longer number that holds it.');
  // Search lists only photographed clients: a client not photographed yet is not found.
  assert.deepEqual(await list(unpaid.student_id), []);
  const route = `${api}/chooser/${galleryStudent.id}`;
  const open = (actor = chooser) => send(route + '/open', { token: actor.token, method: 'POST' }).then((r) => r.payload);
  const first = await open();
  assert.ok(first.photos.every((photo) => photo.w === 1 && photo.h === 1), 'Each photo comes with its shape.');
  const concurrent = await open(otherChooser);
  assert.equal((await list(galleryStudent.student_id))[0].selectionState, 'in_progress');
  assert.equal(first.photos.length, 3);
  assert.equal(first.version, concurrent.version);
  assert.deepEqual((await readdir(join(path, 'Unselected'))).sort(), ['first.png', 'second.png', 'third.png']);
  assert.deepEqual(await readdir(join(path, basename(path))), []);
  const image = route + '/image/' + first.photos[0].id + '?' + new URLSearchParams(first.photos[0]);
  await send(image, { token: artists[1].token, status: 403 });
  assert.deepEqual((await send(image, { token: chooser.token })).payload, png);
  await send(route + '/image/' + first.photos[0].id + '?name=..%2Fsignature.png', { token: chooser.token, status: 404 });
  const choose = (snapshot, photos, actor = chooser, status = 200, requestId = randomUUID()) => send(route + '/confirm', {
    token: actor.token, method: 'POST', status, body: { version: snapshot.version, requestId, selected: photos.map((photo) => photo.id) },
  }).then((r) => r.payload);
  await choose(first, first.photos, chooser, 400);
  const requestId = randomUUID();
  const confirmed = await choose(first, first.photos.slice(0, 2), chooser, 200, requestId);
  assert.equal(confirmed.photos.filter((photo) => photo.selected).length, 2);
  assert.equal((await choose(first, first.photos.slice(0, 2), chooser, 200, requestId)).version, confirmed.version);
  await choose(concurrent, concurrent.photos.slice(-1), otherChooser, 409);
  assert.equal((await list(galleryStudent.student_id))[0].selectionState, 'completed');
  // Chooser filters: already selected / not yet, school or walk-ins, course, with counts.
  const browse = (params) => send(api + '/chooser?' + new URLSearchParams(params), { token: chooser.token }).then((r) => r.payload);
  const ids = (result) => result.items.map((item) => item.id);
  const chosenView = await browse({ done: 'selected' });
  assert.ok(ids(chosenView).includes(galleryStudent.id), 'Already selected lists the client who confirmed.');
  assert.ok(!ids(chosenView).includes(plain.id));
  const waitingView = await browse({ done: 'not_selected' });
  assert.ok(ids(waitingView).includes(plain.id) && !ids(waitingView).includes(galleryStudent.id), 'Not yet selected leaves them out.');
  assert.ok(!ids(waitingView).includes(unpaid.id), 'Clients not photographed yet are not listed without a search.');
  assert.equal(waitingView.counts.all, waitingView.counts.selected + waitingView.counts.notSelected);
  assert.equal(waitingView.counts.selected, chosenView.counts.selected);
  assert.ok(waitingView.counts.selected >= 1 && waitingView.counts.notSelected >= 1);
  assert.ok(ids(await browse({ done: 'selected', school: school.id, course: course.id })).includes(galleryStudent.id));
  assert.equal((await browse({ school: 'walkin', done: 'selected' })).items.length, 0, 'No walk-in has chosen yet.');
  assert.equal((await browse({ course: 'nosuchcourse' })).counts.all, 0);
  assert.ok(ids(await browse({ q: galleryStudent.job_order_no, done: 'selected' })).includes(galleryStudent.id), 'Search combines with the filter.');
  assert.equal((await browse({ q: galleryStudent.job_order_no, done: 'not_selected' })).items.length, 0);
  const choices = (await send(api + '/chooser-filters', { token: chooser.token })).payload.schools;
  const workflowSchool = choices.find((item) => item.id === school.id);
  assert.equal(workflowSchool.name, 'WORKFLOW');
  assert.ok(workflowSchool.courses.some((item) => item.id === course.id && item.name === 'MEDIA' && item.clients >= 2));
  await send(api + '/chooser-filters', { token: photographer, status: 403 });
  // Every active school is offered, with all its courses, even with no photographed clients yet.
  const emptySchool = await create('organizations', { code: 'EMPTY', name: 'Empty Academy', is_active: true });
  const emptyLevel = await create('levels', { organization: emptySchool.id, name: 'College' });
  const emptyCourse = (await send(api + '/school-courses', {
    method: 'POST', token: admin, status: 201, body: { schoolId: emptySchool.id, levelId: emptyLevel.id, name: 'Empty Course', code: 'EMPTYC' },
  })).payload.course_id;
  const offered = (await send(api + '/chooser-filters', { token: chooser.token })).payload.schools.find((item) => item.id === emptySchool.id);
  assert.deepEqual([offered?.clients, offered?.courses.map((item) => [item.id, item.name, item.clients])], [0, [[emptyCourse, 'EMPTYC', 0]]]);
  // Job orders created today (studio day, Manila) / on another day.
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  assert.ok(ids(await browse({ done: 'selected', day: today })).includes(galleryStudent.id), "Today's job orders");
  assert.equal((await browse({ day: '2020-01-01' })).counts.all, 0);
  await send(api + '/chooser?day=2020-02-31', { token: chooser.token, status: 200 });
  const reopened = await open(otherChooser);
  assert.equal(reopened.photos.filter((photo) => photo.selected).length, 2);
  const revised = await choose(reopened, reopened.photos.filter((photo) => photo.name === 'third.png'), otherChooser);
  assert.deepEqual(await readdir(join(path, basename(path))), ['third.png']);
  assert.deepEqual((await readdir(join(path, 'Unselected'))).sort(), ['first.png', 'second.png']);
  assert.deepEqual(await readFile(join(plainFolder, 'other.png')), png);
  assert.deepEqual(await readFile(join(path, 'raw.cr3')), png);

  // DEV CON chooser override lifts the package limit (2); notes for the editor follow the photo.
  const override = (on, token = admin, status = 200) => send(api + '/devcon/chooser-override', { token, method: 'POST', status, body: { on } });
  await override(true, chooser.token, 403);
  await override(true);
  const unlimited = await open();
  assert.deepEqual([unlimited.limit, unlimited.packageLimit, unlimited.limitOverride], [0, 2, true]);
  const notedPhoto = unlimited.photos.find((photo) => photo.name === 'second.png');
  const withNotes = (snapshot, notes, status = 200) => send(route + '/confirm', {
    token: chooser.token, method: 'POST', status,
    body: { version: snapshot.version, requestId: randomUUID(), selected: snapshot.photos.map((photo) => photo.id), notes },
  }).then((r) => r.payload);
  await withNotes(unlimited, { [notedPhoto.id]: 'x'.repeat(501) }, 400);
  const allChosen = await withNotes(unlimited, { [notedPhoto.id]: '  Remove the blemish\nbrighten  ', nosuchphoto: 'ignored' });
  assert.equal(allChosen.photos.filter((photo) => photo.selected).length, 3);
  assert.deepEqual(allChosen.photos.filter((photo) => photo.note).map((photo) => [photo.name, photo.note]),
    [['second.png', 'Remove the blemish\nbrighten']]);
  const notesText = await readFile(join(path, basename(path), 'EDITOR_NOTES.txt'), 'utf8');
  assert.match(notesText, /second\.png\r\n {4}Remove the blemish\r\n {4}brighten/);
  await override(false);
  const limited = await open();
  assert.deepEqual([limited.limit, limited.limitOverride], [2, false]);
  await withNotes(limited, {}, 400);
  // Back to the earlier selection (third.png only, no notes): the notes file is removed.
  await choose(limited, limited.photos.filter((photo) => photo.name === 'third.png'));
  assert.deepEqual(await readdir(join(path, basename(path))), ['third.png']);

  // Fixture for a process interrupted after the exclusive hard-link but before
  // source removal. Include a second move blocked by an unrelated destination.
  const source = join(path, 'Unselected', 'first.png');
  const firstDestination = join(path, basename(path), 'first.png');
  await link(source, firstDestination);
  const fingerprint = async (filename) => {
    const info = await stat(filename, { bigint: true });
    return [Number(info.size), String(Number(info.mtimeNs))];
  };
  const blocked = join(path, basename(path), 'second.png');
  await writeFile(blocked, Buffer.from('existing file must be preserved'));
  const journal = { request: { id: randomUUID(), actor: chooser.id }, moves: [
    { from: 'Unselected/first.png', to: `${basename(path)}/first.png`, fingerprint: await fingerprint(source) },
    { from: 'Unselected/second.png', to: `${basename(path)}/second.png`, fingerprint: await fingerprint(join(path, 'Unselected', 'second.png')) },
    { from: `${basename(path)}/third.png`, to: 'Unselected/third.png', fingerprint: await fingerprint(join(path, basename(path), 'third.png')) },
  ], selected: [
    [`${basename(path)}/first.png`, await fingerprint(source)],
    [`${basename(path)}/second.png`, await fingerprint(join(path, 'Unselected', 'second.png'))],
  ] };
  const db = new DatabaseSync(join(data, 'data.db'));
  try {
    db.prepare('UPDATE registrations SET photo_pending = ? WHERE id = ?').run(JSON.stringify(journal), galleryStudent.id);
  } finally { db.close(); }
  await send(route, { token: chooser.token, status: 503 });
  assert.equal(await readFile(blocked, 'utf8'), 'existing file must be preserved');
  assert.deepEqual(await readFile(join(path, 'Unselected', 'second.png')), png);
  await rm(blocked);
  const recovered = (await send(route, { token: chooser.token })).payload;
  assert.notEqual(recovered.version, revised.version);
  assert.equal(recovered.photos.filter((photo) => photo.selected).length, 2);
  assert.deepEqual(await readdir(join(path, 'Unselected')), ['third.png']);
  assert.equal(createHash('sha256').update(await readFile(firstDestination)).digest('hex'), createHash('sha256').update(png).digest('hex'));

  const collisionBytes = Buffer.concat([png, Buffer.from('new export')]);
  await writeFile(join(path, 'first.png'), collisionBytes);
  const withDuplicateName = await open();
  const collision = await choose(withDuplicateName, withDuplicateName.photos.filter((photo) => photo.name === 'first.png'));
  assert.deepEqual((await readdir(join(path, basename(path)))).sort(), ['first.png', 'first_2.png']);
  assert.deepEqual(await readFile(join(path, basename(path), 'first.png')), png);
  assert.deepEqual(await readFile(join(path, basename(path), 'first_2.png')), collisionBytes);
  const race = await Promise.all([
    send(route + '/confirm', { method: 'POST', token: chooser.token, status: null,
      body: { version: collision.version, requestId: randomUUID(), selected: [collision.photos[0].id] } }),
    send(route + '/confirm', { method: 'POST', token: otherChooser.token, status: null,
      body: { version: collision.version, requestId: randomUUID(), selected: [collision.photos[1].id] } }),
  ]);
  assert.deepEqual(race.map(({ status }) => status).sort(), [200, 409]);

  // SEND TO EDITS: the chooser (or an admin) CUTS the picks and the notes out of the client's folder
  // into the central FOR EDITS folder for the editor. Nothing moves before that.
  const forEdits = async () => (await send(api + '/for-edits', { token: chooser.token })).payload.items.find((item) => item.id === galleryStudent.id);
  const sendToEdits = (token = chooser.token, status = 200) => send(`${api}/for-edits/${galleryStudent.id}/send`, { token, method: 'POST', status }).then((r) => r.payload);
  assert.ok(!(await readdir(path)).some((name) => name.startsWith('EDITING_')), 'No automatic copy in the client folder any more.');
  // The current pick, with a note for the editor.
  const beforeSend = await open();
  const picked = beforeSend.photos.filter((photo) => photo.selected);
  assert.equal(picked.length, 1);
  await send(route + '/confirm', { token: chooser.token, method: 'POST',
    body: { version: beforeSend.version, requestId: randomUUID(), selected: picked.map((photo) => photo.id), notes: { [picked[0].id]: 'Soften the light' } } });
  const pickedName = picked[0].name;
  const pickedBytes = await readFile(join(path, basename(path), pickedName));
  assert.deepEqual([(await forEdits()).state, (await forEdits()).selectedCount], ['ready', 1]);
  // The Chooser's record for a day: this pick is counted on today (photography.chosen.at), not on another day.
  const recordDay = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const dayRecord = async (day = recordDay) => (await send(`${api}/chooser-summary?day=${day}`, { token: chooser.token })).payload;
  await send(`${api}/chooser-summary`, { token: photographer, status: 403 });
  const pickedToday = await dayRecord();
  assert.ok(pickedToday.picked >= 1, JSON.stringify(pickedToday));
  assert.deepEqual(await dayRecord('2020-01-01'), { day: '2020-01-01', picked: 0, byHand: 0, sent: 0 });
  assert.ok((await dayRecord('')).picked >= pickedToday.picked, 'All days counts every pick.');
  const sentBefore = pickedToday.sent;
  await send(api + '/for-edits', { token: cashier, status: 403 });
  await sendToEdits(cashier, 403);
  // Filed by the Manila day of the send, then school name, level, course code and section (typed "4a": capitals).
  const sendDay = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const editingDir = join(photos, 'FOR EDITS', sendDay, 'WORKFLOW ACADEMY', 'COLLEGE', 'MEDIA', '4A', basename(path).toUpperCase());
  const sentEdits = await sendToEdits();
  assert.deepEqual([sentEdits.moved, sentEdits.kept, sentEdits.count], [1, 0, 1]);
  assert.equal(sentEdits.folder, [sendDay, 'WORKFLOW ACADEMY', 'COLLEGE', 'MEDIA', '4A', basename(path).toUpperCase()].join('/'));
  assert.equal(sentEdits.path, editingDir);
  assert.deepEqual((await readdir(editingDir)).sort(), ['EDITOR_NOTES.txt', pickedName].sort());
  assert.deepEqual(await readFile(join(editingDir, pickedName)), pickedBytes);
  // Cut, not copied: gone from the client's folder, with the notes file.
  const leftInSelected = await readdir(join(path, basename(path)));
  assert.ok(!leftInSelected.includes(pickedName) && !leftInSelected.includes('EDITOR_NOTES.txt'), JSON.stringify(leftInSelected));
  assert.equal((await forEdits()).state, 'sent');
  assert.match((await sendToEdits(chooser.token, 409)).message, /already sent/);
  assert.equal((await dayRecord()).sent, sentBefore + 1, 'The send to edits is counted on its day.');
  assert.equal((await dayRecord('2020-01-01')).sent, 0);
  // Bulk send: the For Edits list carries each job order's day, for "Send all" of a day.
  assert.match((await forEdits()).day, /^\d{4}-\d{2}-\d{2}$/);
  // The client can still choose again: the photo already in FOR EDITS shows as picked (group "sent"),
  // with its note, and its picture comes from FOR EDITS.
  const sentGallery = (await send(route + '/open', { token: chooser.token, method: 'POST' })).payload;
  assert.equal(sentGallery.sentToEdits, true);
  const sentPhoto = sentGallery.photos.find((photo) => photo.group === 'sent');
  assert.deepEqual([sentPhoto.name, sentPhoto.selected, sentPhoto.note], [pickedName, true, 'Soften the light']);
  assert.deepEqual((await send(route + '/image/' + sentPhoto.id + '?' + new URLSearchParams({ group: 'sent', name: pickedName }), { token: chooser.token })).payload, pickedBytes);
  await send(route + '/image/' + sentPhoto.id + '?' + new URLSearchParams({ group: 'sent', name: '../x.png' }), { token: chooser.token, status: 404 });
  // Keeping the same pick changes nothing for the editor.
  await send(route + '/confirm', { token: chooser.token, method: 'POST',
    body: { version: sentGallery.version, requestId: randomUUID(), selected: [sentPhoto.id], notes: { [sentPhoto.id]: 'Soften the light' } } });
  assert.equal((await forEdits()).state, 'sent');
  // View photos reads them from FOR EDITS.
  const inEdits = (await send(`${api}/for-edits/${galleryStudent.id}`, { token: chooser.token })).payload;
  assert.deepEqual(inEdits.photos.map((photo) => [photo.name, photo.note]), [[pickedName, 'Soften the light']]);
  const editsImage = `${api}/for-edits/${galleryStudent.id}/image/${inEdits.photos[0].id}?` + new URLSearchParams({ name: pickedName });
  assert.deepEqual((await send(editsImage, { token: chooser.token })).payload, pickedBytes);
  await send(`${api}/for-edits/${galleryStudent.id}/image/${inEdits.photos[0].id}?name=..%2F..%2Fsecret.png`, { token: chooser.token, status: 404 });
  await send(`${api}/for-edits/${galleryStudent.id}`, { token: photographer, status: 403 });
  // An interrupted send (saved as pending, photos already moved) is finished by sending again.
  const pendingDb = new DatabaseSync(join(data, 'data.db'));
  try {
    pendingDb.prepare("UPDATE registrations SET for_edits = json_set(for_edits, '$.pending', json('true')) WHERE id = ?").run(galleryStudent.id);
  } finally { pendingDb.close(); }
  const finished = await sendToEdits(admin);
  assert.deepEqual([finished.moved, finished.kept, finished.folder], [0, 1, sentEdits.folder]);
  assert.equal((await forEdits()).state, 'sent');

  // Choosing again after a send: a new pick goes into the SAME FOR EDITS folder; the photos sent
  // before stay there, and the notes file holds every note.
  const again = (await send(route + '/open', { token: chooser.token, method: 'POST' })).payload;
  const keptSent = again.photos.find((photo) => photo.group === 'sent');
  const extra = again.photos.find((photo) => photo.group !== 'sent');
  await send(route + '/confirm', { token: chooser.token, method: 'POST', body: {
    version: again.version, requestId: randomUUID(), selected: [keptSent.id, extra.id],
    notes: { [keptSent.id]: 'Soften the light', [extra.id]: 'Brighten' },
  } });
  assert.equal((await forEdits()).state, 'changed');
  const secondSend = await sendToEdits();
  assert.deepEqual([secondSend.moved, secondSend.kept, secondSend.folder], [1, 1, sentEdits.folder]);
  assert.deepEqual((await readdir(editingDir)).sort(), ['EDITOR_NOTES.txt', extra.name, pickedName].sort());
  const allNotes = await readFile(join(editingDir, 'EDITOR_NOTES.txt'), 'utf8');
  assert.ok(allNotes.includes("Soften the light") && allNotes.includes("Brighten"), allNotes);
  assert.equal((await forEdits()).state, 'sent');
  // Un-picking a sent photo gives it back to the client's folder (never deleted); FOR EDITS no longer has it.
  const third = (await send(route + '/open', { token: chooser.token, method: 'POST' })).payload;
  const stillSent = third.photos.filter((photo) => photo.group === 'sent');
  assert.deepEqual(stillSent.map((photo) => photo.name).sort(), [extra.name, pickedName].sort());
  const unpicked = stillSent.find((photo) => photo.name === pickedName);
  await send(route + '/confirm', { token: chooser.token, method: 'POST', body: {
    version: third.version, requestId: randomUUID(), selected: stillSent.filter((photo) => photo !== unpicked).map((photo) => photo.id),
  } });
  assert.ok(!(await readdir(editingDir)).includes(pickedName));
  assert.deepEqual(await readFile(join(path, 'Unselected', pickedName)), pickedBytes);
  const afterDrop = (await send(route, { token: chooser.token })).payload;
  assert.deepEqual(afterDrop.photos.filter((photo) => photo.selected).map((photo) => photo.name), [extra.name]);
  assert.equal((await forEdits()).state, 'sent');

  // A photographer re-shoots after the send: the client can pick a new shot, which joins the same
  // FOR EDITS folder, and the earlier pick stays there.
  const afterSendReshoot = (await send(`${api}/shoot/${galleryStudent.id}/reshoot`, { method: 'POST', token: photographer, body: {} })).payload;
  assert.equal(afterSendReshoot.status, 'shooting');
  await writeFile(join(path, 'after-reshoot.png'), Buffer.concat([png, Buffer.from('after the re-shoot')]));
  await shoot(galleryStudent, 'done_shooting');
  const reshootOpen = (await send(route + '/open', { token: chooser.token, method: 'POST' })).payload;
  const earlierPick = reshootOpen.photos.find((photo) => photo.group === 'sent');
  const laterShot = reshootOpen.photos.find((photo) => photo.name === 'after-reshoot.png');
  assert.deepEqual([earlierPick.name, earlierPick.selected], [extra.name, true]);
  await send(route + '/confirm', { token: chooser.token, method: 'POST',
    body: { version: reshootOpen.version, requestId: randomUUID(), selected: [earlierPick.id, laterShot.id] } });
  assert.equal((await forEdits()).state, 'changed');
  const reshootSend = await sendToEdits();
  assert.deepEqual([reshootSend.moved, reshootSend.kept, reshootSend.folder], [1, 1, sentEdits.folder]);
  assert.deepEqual((await readdir(editingDir)).filter((name) => name !== 'EDITOR_NOTES.txt').sort(), [extra.name, 'after-reshoot.png'].sort());
  // (Un-picked again, so the retake below starts from one photo in FOR EDITS.)
  const unpickLater = (await send(route + '/open', { token: chooser.token, method: 'POST' })).payload;
  await send(route + '/confirm', { token: chooser.token, method: 'POST',
    body: { version: unpickLater.version, requestId: randomUUID(), selected: [unpickLater.photos.find((photo) => photo.name === extra.name).id] } });
  assert.equal((await forEdits()).state, 'sent');

  // RETAKE after a send. The FOR EDITS folder is made a day old first, as if sent another day.
  const oldDay = '2000-01-01';
  const olderDir = join(photos, 'FOR EDITS', oldDay, 'WORKFLOW ACADEMY', 'COLLEGE', 'MEDIA', '4A', basename(path).toUpperCase());
  await mkdir(join(olderDir, '..'), { recursive: true });
  await rename(editingDir, olderDir);
  const olderDb = new DatabaseSync(join(data, 'data.db'));
  try {
    olderDb.prepare("UPDATE registrations SET for_edits = json_set(for_edits, '$.folder', ?) WHERE id = ?")
      .run(sentEdits.folder.replace(sendDay, oldDay), galleryStudent.id);
  } finally { olderDb.close(); }
  const retakeGallery = (body, status = 200) => send(`${api}/shoot/${galleryStudent.id}/retake`, { method: 'POST', token: admin, status, body })
    .then((r) => r.payload);
  const beforeRetake = (await send(records('registrations', galleryStudent.id), { token: admin })).payload;
  // A paid retake needs its fee in whole pesos; it is added to the job order in the same step.
  await retakeGallery({ reason: 'Wants another look', paid: true }, 400);
  assert.ok((await retakeGallery({ reason: 'Wants another look', paid: true, fee: 12.5 }, 400)).message.includes("whole pesos (₱1 to ₱100,000)"));
  await retakeGallery({ reason: 'Wants another look', paid: true, fee: 0 }, 400);
  const charged = await retakeGallery({ reason: 'Wants another look', paid: true, fee: 300 });
  assert.deepEqual([charged.status, charged.paid, charged.fee, charged.total, charged.balance],
    ['shooting', true, 300, beforeRetake.total_amount + 300, beforeRetake.balance + 300]);
  const afterRetake = (await send(records('registrations', galleryStudent.id), { token: admin })).payload;
  assert.ok(!afterRetake.photography?.closed, 'A paid retake also clears the closed mark.');
  assert.equal(afterRetake.other_fees, (beforeRetake.other_fees || 0) + 300);
  assert.notEqual(afterRetake.payment_status, 'fully_paid', 'The retake fee is owed: the cashier sees it as a balance.');
  const feeChange = afterRetake.order_changes.at(-1);
  assert.deepEqual([feeChange.kind, feeChange.reason, feeChange.fees.to - feeChange.fees.from], ['retake_fee', 'Wants another look', 300]);
  assert.deepEqual([afterRetake.photo_reshoots.at(-1).paid, afterRetake.photo_reshoots.at(-1).fee], [true, 300]);
  // The picks stay picked after the retake (the one in FOR EDITS too), and can be changed.
  await shoot(galleryStudent, 'done_shooting');
  const retakeOpen = (await send(route + '/open', { token: chooser.token, method: 'POST' })).payload;
  assert.deepEqual(retakeOpen.photos.filter((photo) => photo.selected).map((photo) => photo.name), [extra.name],
    'The photo sent to edits before the retake is still picked.');
  const keptAfterRetake = retakeOpen.photos.find((photo) => photo.name === extra.name);
  const pickedAgain = retakeOpen.photos.find((photo) => photo.name === pickedName);
  await send(route + '/confirm', { token: chooser.token, method: 'POST', body: {
    version: retakeOpen.version, requestId: randomUUID(), selected: [keptAfterRetake.id, pickedAgain.id],
  } });
  // The next send goes to today's folder and brings the kept pick along from the older one.
  const afterRetakeSend = await sendToEdits();
  assert.deepEqual([afterRetakeSend.moved, afterRetakeSend.folder], [2, sentEdits.folder]);
  assert.deepEqual((await readdir(editingDir)).filter((name) => name !== 'EDITOR_NOTES.txt').sort(), [extra.name, pickedName].sort());
  assert.ok(!(await readdir(join(olderDir, '..')).catch(() => [])).includes(basename(olderDir)), 'The emptied older folder is removed.');
  // A free retake (the studio's fault) charges nothing.
  await shoot(galleryStudent, 'done_shooting');
  const free = await retakeGallery({ reason: 'Out of focus', paid: false });
  assert.deepEqual([free.paid, free.fee, free.total], [false, 0, charged.total]);
  await shoot(galleryStudent, 'done_shooting');

  // Configuration is captured at registration and stays attached to the order.
  await patchCatalog('packages', prepared, { name: 'Renamed portrait' });
  await patchCatalog('add_ons', makeup, { name: 'Renamed studio upgrade' });
  const both = await register(prepared, [{ id: makeup.id, requires_mua: false }]);
  assert.equal(both.total_amount, 1100);
  await pay(both, 550, 'initial');
  await pay(both, 550, 'initial', 400);
  await pay(both, 550, 'additional');

  // Official receipts: numbers, balances and change are assigned by the server and frozen.
  const receipts = (await send(records('payments') + '?perPage=500&sort=created', { token: admin })).payload.items
    .filter((item) => item.registration === both.id);
  assert.deepEqual(receipts.map((item) => [item.balance_before, item.balance_after]), [[1100, 550], [550, 0]]);
  assert.ok(receipts.every((item) => /^OR-\d{6}$/.test(item.receipt_no)), JSON.stringify(receipts.map((item) => item.receipt_no)));
  assert.equal(Number(receipts[1].receipt_no.slice(3)), Number(receipts[0].receipt_no.slice(3)) + 1);
  const withChange = await register(standard);
  await pay(withChange, 1000, 'full', 400, { cash_tendered: 900 });
  const changed = await pay(withChange, 1000, 'full', 200, {
    cash_tendered: 1500, change_amount: 0, receipt_no: 'FAKE-1', balance_before: 9, balance_after: 9,
  });
  assert.deepEqual([changed.cash_tendered, changed.change_amount, changed.balance_before, changed.balance_after], [1500, 500, 1000, 0]);
  assert.equal(Number(changed.receipt_no.slice(3)), Number(receipts[1].receipt_no.slice(3)) + 1);
  // A downpayment is any amount less than the balance (it was exactly 50%); the whole balance is Full.
  const anyDown = await register(prepared, [], 200, { payment_type: 'downpayment', planned_downpayment: '300' });
  assert.deepEqual([anyDown.payment_type, anyDown.planned_downpayment], ['downpayment', 300]);
  await pay(anyDown, anyDown.total_amount, 'initial', 400);
  await pay(anyDown, 1, 'initial');
  await pay(anyDown, anyDown.total_amount - 1, 'full', 400);
  await pay(anyDown, anyDown.total_amount - 1, 'additional');
  // What the kiosk sends is only a hint: the whole total or more is a full payment, a full payment has none.
  const tooMuch = await register(prepared, [], 200, { payment_type: 'downpayment', planned_downpayment: '99999' });
  assert.deepEqual([tooMuch.payment_type, tooMuch.planned_downpayment], ['full', 0]);
  const fullPlan = await register(prepared, [], 200, { payment_type: 'full', planned_downpayment: '200' });
  assert.equal(fullPlan.planned_downpayment, 0);
  // Saved payments can't be edited at all through the API (not even remarks); voids use the void route.
  for (const body of [{ receipt_no: 'OR-999999' }, { amount: 900 }, { change_amount: 0 }, { balance_after: 10 }, { remarks: 'Checked' }]) {
    await send(records('payments', changed.id), { token: admin, method: 'PATCH', body, status: 403 });
  }
  // A payment sent as "voided" is saved as a real, completed payment.
  const sneaky = await register(standard);
  assert.equal((await pay(sneaky, 1000, 'full', 200, { status: 'voided' })).status, 'completed');
  // A retried request with the same client_key is refused; the station then finds the saved payment by that key.
  const retried = await register(standard);
  const key = randomUUID();
  // GCash / Maya / card need the reference number.
  await pay(retried, 500, 'initial', 400, { payment_method: 'gcash', client_key: 'no-ref-' + key });
  await pay(retried, 500, 'initial', 200, { payment_method: 'gcash', cash_tendered: 5000, client_key: key, remarks: ' GC 1234567890 ' });
  // The same reference can't pay twice, however it is spaced or capitalised.
  await pay(retried, 100, 'additional', 400, { payment_method: 'gcash', client_key: 'same-ref-' + key, remarks: 'gc1234567890' });
  await pay(retried, 100, 'additional', 200, { client_key: 'other-' + key });
  await pay(retried, 100, 'additional', 400, { client_key: 'other-' + key });
  const found = (await send(records('payments') + '?filter=' + encodeURIComponent(`client_key = '${key}'`), { token: cashier })).payload.items;
  assert.deepEqual(found.map((item) => [item.amount, item.cash_tendered, item.change_amount]), [[500, 0, 0]]);
  // The name on the receipt is the account's, not what the request typed.
  assert.equal(found[0].cashier_name, (await login('cashier', 'password123')).record.name);
  assert.equal((await registrations(retried)).payload.balance, 400);
  const waitingFor = async (student) => (await queue(artists[2])).filter((row) => row.id === student.id);
  await patchCatalog('packages', prepared, { is_active: false });
  await register(prepared, [], 400);
  assert.equal((await waitingFor(both)).length, 1);
  const beforeCatalogChange = (await waitingFor(both))[0];
  assert.deepEqual(beforeCatalogChange.services.map(({ source, name }) => [source, name]),
    [['package', 'Renamed portrait'], ['add_on', 'Renamed studio upgrade']]);
  await patchCatalog('packages', prepared, { requires_mua: false, is_active: true });
  await patchCatalog('add_ons', makeup, { requires_mua: false, name: 'Hair & Makeup', is_active: false });
  assert.deepEqual((await waitingFor(both))[0].services, beforeCatalogChange.services);
  await pay(unpaid, 1000);
  assert.equal((await waitingFor(unpaid))[0].services[0].name, 'Package D');
  const updated = await register(prepared);
  await register(prepared, [{ id: makeup.id }], 400);
  await patchCatalog('add_ons', makeup, { is_active: true });
  const unflagged = await register(standard, [{ id: makeup.id, requires_mua: true }]);
  await pay(unflagged, 1100);
  assert.equal((await waitingFor(unflagged)).length, 0);
  await pay(updated, 1000);
  assert.equal((await waitingFor(updated)).length, 0);
  const photoCount = () => send(api + '/queue-count', { token: admin }).then(({ payload }) => payload.count);
  const priorCount = await photoCount();
  await registrations(updated, cashier, { mua_correction: 'required' }, 403);
  await registrations(updated, admin, { mua_correction: 'required' });
  assert.equal((await waitingFor(updated))[0].services[0].source, 'admin');
  assert.equal(await photoCount(), priorCount - 1);
  await shoot(updated, 'shooting', 400);
  await registrations(updated, admin, { status: 'shooting' }, 400);
  await contest(updated, artists[2], 'claim', 200, { version: '1' });
  await registrations(updated, admin, { mua_correction: 'waived' }, 409);
  await contest(updated, admin, 'release', 200, { artistId: artists[2].id, version: '1' });
  await registrations(updated, admin, { mua_correction: 'waived' });
  assert.equal((await waitingFor(updated)).length, 0);
  assert.equal(await photoCount(), priorCount);
  await shoot(updated, 'shooting');
  await registrations(updated, admin, { mua_correction: 'required' }, 409);
  assert.equal((await registrations(updated)).payload.paid_amount, 1000);

  await send(api + '/mua-service-types', { token: admin, status: 404 });
  await send(records('mua_service_types'), { token: admin, status: 403 });
  const hair = await create('add_ons', {
    code: 'HAIR', name: 'Hair Styling', amount: 150, is_active: true, revenue_category: 'mua', requires_mua: true,
  });
  const report = (date = '') => send(api + '/mua-performance?date=' + date, { token: admin }).then(({ payload }) => payload);
  await send(api + '/mua-performance', { token: artists[2].token, status: 403 });
  await send(api + '/mua-performance?date=2026-02-30', { token: admin, status: 400 });
  const performer = await createStaff('reportartist', 'mua');
  const originalReport = await report();
  assert.equal(originalReport.rows.find((row) => row.id === performer.id).totalClients, 0);
  assert.ok(originalReport.columns.some((column) => column.id === 'add_on:' + hair.id));
  assert.ok(originalReport.rows.every((row) => !row.details.some((detail) => detail.jobId === legacyId)));
  const migrated = (await report('2026-01-06')).rows[0];
  assert.deepEqual([migrated.totalServices, migrated.totalEarnings], [2, 200]);
  const mapped = migrated.details.find((detail) => detail.jobId === 'old-mua-mapped');
  const unmatched = migrated.details.find((detail) => detail.jobId === 'old-mua-overlap');
  assert.equal(mapped.serviceId, 'add_on:' + oldAddOnId);
  assert.equal(mapped.earned, 12000);
  assert.match(unmatched.reviewReason, /no unambiguous catalog match/);
  assert.equal(unmatched.earned, 8000);

  const multiPackage = (await send(records('packages', bundleId))).payload;
  const makeupPackage = await create('packages', {
    code: 'SECOND', name: 'Makeup package', amount: 1000, is_active: true, revenue_category: 'mua',
  });
  await patchCatalog('packages', makeupPackage, { requires_mua: true });
  const duplicateMakeup = await create('add_ons', {
    code: 'TOUCH', name: 'Touch up', amount: 100, is_active: true, revenue_category: 'mua', requires_mua: true,
  });
  const multi = await registerAtCounter(multiPackage, [{ id: duplicateMakeup.id }, { id: hair.id }]);
  await pay(multi, 1250);
  await contest(multi, performer, 'claim');
  await contest(multi, performer, 'start');
  assert.equal((await report()).rows.find((row) => row.id === performer.id).totalClients, 0);
  const dashboard = new AbortController();
  t.after(() => dashboard.abort());
  const readDashboard = readRealtime(await fetch(host + '/api/realtime', { signal: dashboard.signal }));
  const dashboardClient = await readDashboard('PB_CONNECT');
  await send('/api/realtime', { method: 'POST', token: admin, status: 204,
    body: { clientId: dashboardClient.clientId, subscriptions: ['studioflow-workflow'] } });
  await Promise.all([contest(multi, performer, 'complete'), contest(multi, performer, 'complete')]);
  const reportUpdate = await Promise.race([readDashboard('studioflow-workflow'), delay(4000, 'timeout', { ref: false })]);
  assert.deepEqual(reportUpdate, {}, 'Completion invalidates the report for a separate connected admin.');
  dashboard.abort();
  const second = await register(makeupPackage);
  await pay(second, 1000);
  await contest(second, performer, 'claim');
  const onBehalf = { onBehalf: true, artistId: performer.id };
  await contest(second, admin, 'start', 409, { ...onBehalf, artistId: artists[2].id });
  await contest(second, admin, 'start', 200, onBehalf);
  await contest(second, admin, 'complete', 200, onBehalf);
  await contest(second, admin, 'complete', 200, onBehalf);

  const daily = await report();
  const performance = daily.rows.find((row) => row.id === performer.id);
  assert.equal(performance.totalClients, 2);
  assert.equal(daily.totalClients, originalReport.totalClients + 2);
  const bundleKey = 'package:' + multiPackage.id;
  assert.deepEqual(performance.counts, {
    [bundleKey]: 1, ['package:' + makeupPackage.id]: 1, ['add_on:' + duplicateMakeup.id]: 1, ['add_on:' + hair.id]: 1,
  });
  assert.equal(performance.totalServices, 4);
  assert.equal(performance.totalEarnings, 1250);
  const makeupDetail = performance.details.find((detail) => detail.jobId === multi.id && detail.serviceId === bundleKey);
  assert.equal(makeupDetail.actorId, performer.id);
  assert.deepEqual(makeupDetail.sources.map(({ name }) => name), ['Premium Portrait']);
  assert.equal(makeupDetail.earned, 0, 'A portrait bundle requires a verified allocation.');
  assert.match(makeupDetail.reviewReason, /no separately priced MUA charge/);
  const adminDetail = performance.details.find((detail) => detail.jobId === second.id);
  assert.equal(adminDetail.actorRole, 'admin');
  assert.notEqual(adminDetail.actorId, performer.id);
  assert.equal(adminDetail.artistName, performer.username);

  // Place a real completion produced above on an earlier day in the isolated
  // fixture, using UTC timestamps on either side of Manila midnight.
  const reportingModule = { exports: {} };
  runInNewContext(await readFile(join(repo, 'pb_hooks', 'studio_mua_reporting.js'), 'utf8'),
    { module: reportingModule, require: () => ({}), __hooks: '' });
  const { studioDate } = reportingModule.exports;
  assert.equal(studioDate('2026-10-01T15:59:59.999Z'), '2026-10-01');
  assert.equal(studioDate('2026-10-01T16:00:00.000Z'), '2026-10-02');
  const historyDb = new DatabaseSync(join(data, 'data.db'));
  try {
    historyDb.prepare('UPDATE mua_completions SET local_date = ?, completed_at = ? WHERE job_id = ?')
      .run('2026-10-02', '2026-10-01 16:00:00.000Z', multi.id);
  } finally { historyDb.close(); }
  const booked = await register(makeupPackage);
  await patchCatalog('packages', makeupPackage, { name: 'Premium Makeup', amount: 1200, requires_mua: false });
  await patchCatalog('packages', multiPackage, { name: 'Renamed Portrait', is_active: false });
  await patchCatalog('users', performer, { name: 'Renamed Artist', disabled: true });
  const historical = await report('2026-10-02');
  assert.equal(historical.totalClients, 1);
  assert.equal(historical.rows[0].name, performer.username);
  assert.deepEqual(historical.columns.find((column) => column.id === bundleKey), { id: bundleKey, name: 'Premium Portrait' });
  assert.equal(historical.rows[0].details.find((detail) => detail.serviceId === bundleKey).sources[0].name, 'Premium Portrait');
  const historicQueue = (await send(api + '/makeup-completed?date=2026-10-02', { token: admin })).payload;
  assert.deepEqual(historicQueue.map((row) => [row.id, row.artistName, row.completedAt]),
    [[multi.id, performer.username, '2026-10-01 16:00:00.000Z']]);
  assert.equal((await report()).rows.find((row) => row.id === performer.id).totalClients, 1);
  const afterDeactivation = await register(makeupPackage);
  assert.equal(afterDeactivation.makeup_service, '');
  await pay(booked, 1000);
  await contest(booked, artists[3], 'claim');
  await contest(booked, artists[3], 'start');
  await contest(booked, artists[3], 'complete');
  const bookedDetail = (await report()).rows.find((row) => row.id === artists[3].id).details.find((detail) => detail.jobId === booked.id);
  assert.equal(bookedDetail.serviceId, 'package:' + makeupPackage.id);
  assert.equal(bookedDetail.serviceName, 'Makeup package');
  assert.equal(bookedDetail.earned, 100000, 'Already booked services use the original sold price and name.');

  const pickup = await register(standard);
  const dropped = await register(standard);
  assert.deepEqual([dropped.queue_number, pickup.queue_number, dropped.job_order_no, pickup.job_order_no].map(none), [null, null, null, null]);

  // Release gate: full payment alone is not enough; production must be marked ready.
  const release = { status: 'released', framing_status: 'released', claimed_by: 'Juan', released_at: new Date().toISOString() };
  await pay(pickup, 1000);
  await registrations(pickup, cashier, release, 400);
  // Production status is set in bulk by admins; unpaid and unshot orders are skipped.
  const production = (body, token = admin, status = 200) =>
    send(api + '/production-status', { method: 'POST', token, body, status }).then((r) => r.payload);
  await production({ ids: [pickup.id], status: 'ready_for_pickup' }, cashier, 403);
  await production({ ids: [pickup.id], status: 'released' }, admin, 400);
  assert.deepEqual(await production({ ids: [pickup.id, dropped.id], status: 'ready_for_pickup' }),
    { updated: 0, unchanged: 0, skipped: { cancelled: 0, released: 0, unpaid: 1, notShot: 1, missing: 0 } });
  await shoot(pickup, 'shooting');
  await shoot(pickup, 'done_shooting');
  await registrations(pickup, cashier, release, 400);
  assert.equal((await production({ ids: [pickup.id], status: 'in_production' })).updated, 1);
  assert.equal((await registrations(pickup)).payload.ready_at, '');
  assert.equal((await production({ ids: [pickup.id], status: 'ready_for_pickup' })).updated, 1);
  let ready = (await send(records('registrations', pickup.id), { token: cashier })).payload;
  assert.deepEqual([ready.status, ready.framing_status, Boolean(ready.ready_at), ready.pickup_notify_count], ['ready_for_pickup', 'ready_for_pickup', true, 0]);
  // Moving production back clears readiness (and the main status follows).
  await production({ ids: [pickup.id], status: 'in_production' });
  ready = (await send(records('registrations', pickup.id), { token: cashier })).payload;
  assert.deepEqual([ready.status, ready.ready_at], ['done_shooting', '']);
  await send(api + '/pickup-notified/' + pickup.id, { method: 'POST', token: cashier, status: 409 });
  await production({ ids: [pickup.id], status: 'ready_for_pickup' });
  // The cashier records each pickup notice; the fields cannot be edited directly.
  await send(api + '/pickup-notified/' + pickup.id, { method: 'POST', token: photographer, status: 403 });
  const notice = (await send(api + '/pickup-notified/' + pickup.id, { method: 'POST', token: cashier })).payload;
  assert.equal(notice.pickup_notify_count, 1);
  assert.ok(notice.pickup_notified_at && notice.pickup_notified_by);
  await registrations(pickup, admin, { pickup_notify_count: 5 }, 403);
  // Fully paid and ready, then the client adds something at the counter: the cashier may add (not
  // remove) add-ons; the order owes the difference, goes back to In production (leaving Ready for
  // Pickup) and the change is logged for the next receipt.
  const pickupFrame = await create('add_ons', { code: 'PICK-FRAME', name: 'Pickup frame', amount: 250, is_active: true, revenue_category: 'studio' });
  const counterAdd = (await registrations(pickup, cashier, { add_ons: [{ id: pickupFrame.id }] })).payload;
  assert.deepEqual([counterAdd.balance, counterAdd.payment_status, counterAdd.status, counterAdd.framing_status, counterAdd.ready_at],
    [250, 'downpayment', 'done_shooting', 'in_production', '']);
  const lastChange = counterAdd.order_changes.at(-1);
  assert.deepEqual([lastChange.added, lastChange.removed, lastChange.total_before, lastChange.total_after],
    [[{ name: 'Pickup frame', amount: 250 }], [], 1000, 1250]);
  await registrations(pickup, cashier, { add_ons: [] }, 403);
  await registrations(pickup, cashier, { other_fees: 50 }, 403);
  // The history is server-written: a request can't replace it.
  assert.equal((await registrations(pickup, admin, { order_changes: [] })).payload.order_changes.length, counterAdd.order_changes.length);
  await registrations(pickup, cashier, release, 400);
  await pay(pickup, 250, 'additional');
  await production({ ids: [pickup.id], status: 'ready_for_pickup' });
  ready = (await send(records('registrations', pickup.id), { token: cashier })).payload;
  assert.deepEqual([ready.status, ready.balance, ready.pickup_notify_count], ['ready_for_pickup', 0, 0], 'a new ready period starts a new pickup notice');
  // Only an administrator removes or changes what is on the order.
  await registrations(pickup, admin, { add_ons: [] }, 200);
  const readded = (await registrations(pickup, admin, { add_ons: [{ id: pickupFrame.id }] }, 200)).payload;
  assert.deepEqual([readded.balance, readded.framing_status, readded.order_changes.length], [0, 'in_production', counterAdd.order_changes.length + 2]);
  await production({ ids: [pickup.id], status: 'ready_for_pickup' });
  // Every release goes through the cashier's Release step with a claimant.
  await registrations(pickup, admin, { framing_status: 'released' }, 400);
  await registrations(pickup, cashier, { ...release, claimed_by: ' ' }, 400);
  assert.equal((await registrations(pickup, cashier, release)).payload.status, 'released');
  ready = (await send(records('registrations', pickup.id), { token: cashier })).payload;
  assert.ok(ready.ready_at, 'the ready time is kept after release');
  // The release shows in that day's Activity log (released_at is saved as ISO text with a "T").
  const releaseDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date(release.released_at));
  const releaseLog = (await send(`${api}/activity?from=${releaseDay}&to=${releaseDay}`, { token: admin })).payload.events;
  assert.ok(releaseLog.some((event) => event.registration === pickup.id && event.title === 'Released to client'), 'release is logged');
  assert.deepEqual((await production({ ids: [pickup.id], status: 'in_production' })).skipped.released, 1);
  // A release is undone only through Undo release (admin, reason); the order waits for pickup again.
  await registrations(pickup, admin, { status: 'ready_for_pickup' }, 400);
  await registrations(pickup, admin, { claimed_by: 'Someone else' }, 400);
  const unrelease = (token, status = 200) => send(`${api}/registrations/${pickup.id}/unrelease`,
    { method: 'POST', token, status, body: { reason: 'released the wrong order' } });
  await unrelease(cashier, 403);
  const undone = (await unrelease(admin)).payload;
  assert.deepEqual([undone.status, undone.framing_status, undone.claimed_by, undone.released_at, undone.ready_at],
    ['ready_for_pickup', 'ready_for_pickup', '', '', ready.ready_at]);
  assert.deepEqual([undone.release_history.length, undone.release_history[0].claimedBy], [1, 'Juan']);
  await unrelease(admin, 409);
  const undoneLog = (await send(`${api}/activity?from=${releaseDay}&to=${releaseDay}`, { token: admin })).payload.events
    .filter((event) => event.registration === pickup.id).map((event) => event.title);
  assert.ok(undoneLog.includes('Released to client') && undoneLog.includes('Release undone'), undoneLog.join(', '));
  assert.equal((await registrations(pickup, cashier, release)).payload.status, 'released');

  // Cancelling keeps the job order and its payments; paid orders cannot be deleted.
  await pay(dropped, 500, 'initial');
  const issuedDropped = (await registrations(dropped)).payload;
  await send(records('registrations', dropped.id), { token: admin, method: 'DELETE', status: 409 });
  // Cancel and Restore go through their routes, with a reason; direct status edits are refused.
  await registrations(dropped, admin, { status: 'cancelled' }, 400);
  await send(`${api}/registrations/${dropped.id}/cancel`, { method: 'POST', token: cashier, body: { reason: 'backed out' }, status: 403 });
  const cancelledOrder = (await send(`${api}/registrations/${dropped.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'client backed out' } })).payload;
  assert.deepEqual([cancelledOrder.status, cancelledOrder.status_before_cancel, cancelledOrder.cancel_reason], ['cancelled', 'paid', 'client backed out']);
  await pay(dropped, 500, 'additional', 400);
  await registrations(dropped, cashier, release, 400);
  const ledger = (await send(records('payments') + '?perPage=500', { token: admin })).payload.items;
  assert.ok(ledger.some((item) => item.registration === dropped.id && item.amount === 500));
  // Refunds: money given back is a separate record dated today; the payment stays as it was.
  const refundRoute = (body, token = admin, status = 200) => send(api + '/refunds', { method: 'POST', token, body, status }).then((r) => r.payload);
  // The cashier or the admin gives money back (a cashier's refund comes off their drawer in the day close).
  await refundRoute({ registrationId: dropped.id, amount: 200, method: 'cash', reason: 'goodwill' }, photographer, 403);
  await refundRoute({ registrationId: dropped.id, amount: 600, method: 'cash', reason: 'too much' }, admin, 409);
  const refund = await refundRoute({ registrationId: dropped.id, amount: 200, method: 'gcash', reason: 'goodwill', clientKey: 'refund-test-1' }, cashier);
  assert.equal(refund.refunded_by_id, cashierAccountId, 'Recorded as the cashier refund.');
  assert.match(refund.refund_no, /^RF-\d{6}$/);
  assert.equal((await refundRoute({ registrationId: dropped.id, amount: 200, method: 'gcash', reason: 'goodwill', clientKey: 'refund-test-1' })).id, refund.id);
  let droppedNow = (await registrations(dropped)).payload;
  assert.deepEqual([droppedNow.paid_amount, droppedNow.refunded_amount], [300, 200]);
  assert.ok(ledger.find((item) => item.registration === dropped.id).status === 'completed', 'the refunded payment is not changed');
  // The client signs the refund slip on screen (cashier or admin), saved once, a protected file.
  const signRefund = (token, status, withFile = true) => {
    const form = new FormData();
    if (withFile) form.set('signature', new Blob([png], { type: 'image/png' }), 'refund-signature.png');
    return send(`${api}/refunds/${refund.id}/signature`, { method: 'POST', token, body: form, status }).then((r) => r.payload);
  };
  await signRefund(photographer, 403);
  await signRefund(cashier, 400, false);
  const signedRefund = await signRefund(cashier, 200);
  assert.ok(signedRefund.signature && signedRefund.signed_at && signedRefund.signed_witness, 'the signature, time and witness are saved');
  assert.match((await signRefund(admin, 409)).message, /already signed/);
  const signatureFile = `/api/files/refunds/${refund.id}/${signedRefund.signature}`;
  await send(signatureFile, { status: 404 });
  const fileToken = (await send('/api/files/token', { method: 'POST', token: admin })).payload.token;
  assert.ok((await send(`${signatureFile}?token=${fileToken}`)).payload.length > 0, 'staff can open the signature with a file token');
  // Restore returns to the status before cancelling; the balance counts the refund.
  const restored = (await send(`${api}/registrations/${dropped.id}/restore`, { method: 'POST', token: admin })).payload;
  assert.deepEqual([restored.status, restored.paid_amount, restored.balance], ['paid', 300, 700]);
  await pay(dropped, 700, 'additional');
  droppedNow = (await registrations(dropped)).payload;
  assert.deepEqual([droppedNow.balance, droppedNow.payment_status], [0, 'fully_paid']);
  assert.deepEqual([droppedNow.job_order_no, droppedNow.queue_number], [issuedDropped.job_order_no, issuedDropped.queue_number]);
  await send(`${api}/registrations/${dropped.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'cancel again for later checks' } });
  // Fully refunded before the shoot: Restore puts it back to Pending Payment, not Paid.
  const refundedAll = await register(standard);
  await pay(refundedAll, 500, 'initial');
  await send(`${api}/registrations/${refundedAll.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'client backed out' } });
  await refundRoute({ registrationId: refundedAll.id, amount: 500, method: 'cash', reason: 'full refund' });
  const restoredUnpaid = (await send(`${api}/registrations/${refundedAll.id}/restore`, { method: 'POST', token: admin })).payload;
  assert.deepEqual(
    [restoredUnpaid.status, restoredUnpaid.paid_amount, restoredUnpaid.balance, restoredUnpaid.payment_status],
    ['pending_payment', 0, 1000, 'unpaid']);
  await send(records('registrations', refundedAll.id), { token: admin, method: 'DELETE', status: 409 });
  // Orders restored to "Paid" with nothing held before that fix are repaired by migration 1793802600.
  // Recreate the broken state, mark the repair as not yet applied, and let `migrate up` run it again.
  const brokenDb = new DatabaseSync(join(data, 'data.db'));
  try {
    brokenDb.prepare("UPDATE registrations SET status = 'paid' WHERE id = ?").run(refundedAll.id);
    brokenDb.prepare("DELETE FROM _migrations WHERE file = '1793802600_repair_refunded_restores.js'").run();
  } finally { brokenDb.close(); }
  execFileSync(executable, ['migrate', 'up', ...flags], options);
  assert.equal((await registrations(refundedAll)).payload.status, 'pending_payment', 'the repair sends it back to Pending Payment');
  const mistake = await register(standard);
  await send(records('registrations', mistake.id), { token: admin, method: 'DELETE', status: 409 });
  await send(`${api}/registrations/${mistake.id}/delete`, {
    token: admin, method: 'POST', body: { reason: 'Incorrect Form' }, status: 204,
  });

  // Walk-in clients (family portraits, events outside the studio) next to school registrations.
  assert.equal((await registrations({ id: legacyId })).payload.client_kind, 'school', 'Existing job orders become school clients.');
  assert.equal((await send(records('packages', standard.id))).payload.client_kind || 'school', 'school', 'Packages without a type are school packages.');
  const settings = (await send(records('studio_settings') + "?filter=key='main'")).payload.items[0];
  assert.deepEqual([settings.school_enabled, settings.walkin_enabled], [true, false], 'Walk-ins start switched off.');
  assert.ok(settings.walkin_terms.length > 3);
  const sessionList = (await send(records('session_types') + '?sort=order')).payload.items;
  const family = sessionList.find((type) => type.code === 'FAM');
  const wedding = sessionList.find((type) => type.code === 'WED');
  assert.ok(family && !family.on_location && wedding?.on_location);
  const walkinPackage = await create('packages', { code: 'FAM-1', name: 'Family Session', amount: 2500, is_active: true, revenue_category: 'studio', client_kind: 'walkin' });
  async function walkIn(fields, status = 200) {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      client_kind: 'walkin', family_name: 'Reyes', given_name: 'Family', gender: 'female', email: 'family@example.test', mobile_number: '09170000000',
      terms_accepted: 'true', add_ons: '[]', package: walkinPackage.id, session_type: family.id,
      registration_version: (await registrationCatalog()).version, registration_request_id: randomUUID(), ...fields,
    })) form.set(key, value);
    form.set('signature', new Blob([png], { type: 'image/png' }), 'signature.png');
    return (await send(records('registrations'), { method: 'POST', body: form, status })).payload;
  }
  let refused = await walkIn({}, 400);
  assert.match(refused.message, /Walk-in registrations are closed/);
  await send(records('studio_settings', settings.id), { token: cashier, method: 'PATCH', body: { walkin_enabled: true }, status: 404 });
  await send(records('studio_settings', settings.id), { token: admin, method: 'PATCH', body: { walkin_enabled: true } });
  refused = await walkIn({ package: standard.id }, 400);
  assert.ok(refused.data.package, 'A school package is refused for a walk-in client.');
  refused = await walkIn({ session_type: wedding.id }, 400);
  assert.ok(refused.data.event_date && refused.data.event_venue, 'Events outside the studio need a date and venue.');
  const nextMonth = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) + ' 00:00:00.000Z';
  refused = await walkIn({ session_type: wedding.id, event_date: '2020-01-01 00:00:00.000Z', event_venue: 'Hall' }, 400);
  assert.match(refused.data.event_date.message, /has passed/);
  const event = await walkIn({
    session_type: wedding.id, event_date: nextMonth, event_venue: 'Marco Polo Plaza', client_org: 'Reyes-Cruz Wedding',
    organization: school.id, course: course.id, student_id: 'SHOULD-CLEAR',
  });
  assert.deepEqual([event.client_kind, event.organization, event.course, event.student_id, event.event_venue],
    ['walkin', '', '', '', 'Marco Polo Plaza'], 'Walk-ins carry no school details.');
  assert.equal(event.section, '', 'Walk-ins have no section.');
  const studio = await walkIn({ event_date: nextMonth, event_venue: 'ignored for studio sessions' });
  assert.deepEqual([studio.event_date, studio.event_venue], ['', ''], 'In-studio sessions drop the event date and venue.');
  // The admin's Edit checks the session too.
  await registrations(studio, admin, { session_type: '' }, 400);
  await registrations(studio, admin, { session_type: wedding.id }, 400);
  const moved = (await registrations(studio, admin, { session_type: wedding.id, event_date: nextMonth, event_venue: 'Hall' })).payload;
  assert.equal(moved.event_venue, 'Hall');
  const inStudio = (await registrations(studio, admin, { session_type: family.id })).payload;
  assert.deepEqual([inStudio.event_date, inStudio.event_venue], ['', '']);
  // Add-ons are offered to school clients, walk-ins or both, like packages. Existing ones became "both".
  const legacyAddOn = (await send(records('add_ons') + "?filter=code='ADD-HAIRMAKEUP'", { token: admin })).payload.items[0];
  assert.equal(legacyAddOn.client_kind, 'both', 'add-ons from before the setting are offered to everyone');
  const toga = await create('add_ons', { code: 'TOGA', name: 'Toga rental', amount: 200, is_active: true, revenue_category: 'studio', client_kind: 'school' });
  const familyAlbum = await create('add_ons', { code: 'ALBUM', name: 'Family album', amount: 900, is_active: true, revenue_category: 'studio', client_kind: 'walkin' });
  await send(records('add_ons'), { token: admin, method: 'POST', body: { code: 'BAD', name: 'Bad kind', amount: 1, is_active: true, client_kind: 'everyone' }, status: 400 });
  refused = await walkIn({ add_ons: JSON.stringify([{ id: toga.id }]) }, 400);
  assert.match(refused.message, /not offered to walk-in clients/);
  const albumClient = await walkIn({ add_ons: JSON.stringify([{ id: familyAlbum.id }]) });
  assert.deepEqual([albumClient.add_ons[0].name, albumClient.total_amount], ['Family album', 3400]);
  assert.match((await register(standard, [{ id: familyAlbum.id }], 400)).message, /not offered to school clients/);
  assert.match((await registrations(albumClient, admin, { add_ons: [{ id: familyAlbum.id }, { id: toga.id }] }, 400)).payload.message, /not offered to walk-in clients/);
  await pay(event, 2500);
  assert.equal((await registrations(event)).payload.status, 'paid');
  const walkinFolder = (await send(`${api}/photo-folder/${event.id}`, { method: 'POST', token: photographer })).payload.path;
  assert.match(walkinFolder.replaceAll('\\', '/'), /\/WALK-IN\/\d{4}-\d{2}\/\d{5}_REYES_FAMILY$/, 'Walk-in photos are filed by month, with no record ID in the name.');
  // School clients cannot pick walk-in packages, and each type can be switched off.
  const schoolForm = await register(standard);
  assert.equal(schoolForm.client_kind, 'school');
  await send(records('studio_settings', settings.id), { token: admin, method: 'PATCH', body: { school_enabled: false } });
  await register(standard, [], 400);
  await send(records('studio_settings', settings.id), { token: admin, method: 'PATCH', body: { school_enabled: true, walkin_enabled: false } });
  const bothPackage = await create('packages', { code: 'ANY', name: 'Any client', amount: 900, is_active: true, revenue_category: 'studio', client_kind: 'both' });
  await register(bothPackage);
  // A session type in use can only be switched off; an unused one can be removed.
  await send(records('session_types', wedding.id), { token: admin, method: 'DELETE', status: 409 });
  const unused = await create('session_types', { name: 'Graduation Ball', code: 'BALL', on_location: true, is_active: true });
  await send(records('session_types', unused.id), { token: cashier, method: 'DELETE', status: 404 });
  await send(records('session_types', unused.id), { token: admin, method: 'DELETE', status: 204 });
  // The overall export lists walk-ins on their own sheet with the session code.
  const overall = (await send(api + '/student-excel', { token: admin })).payload;
  const eventNumber = (await registrations(event)).payload.job_order_no;
  const walkinRow = overall.rows.find((row) => row.jobOrder === eventNumber);
  assert.deepEqual([walkinRow.level, walkinRow.course], ['walkin', 'WED']);
  // Cancelled orders carry who, when and why for the CANCELLED sheet; active ones carry nothing.
  const droppedRow = overall.rows.find((row) => row.jobOrder === issuedDropped.job_order_no);
  assert.deepEqual([droppedRow.cancelled, droppedRow.cancellation.reason], [true, 'cancel again for later checks']);
  assert.ok(droppedRow.cancellation.at && droppedRow.cancellation.by && droppedRow.cancellation.statusBefore, 'the export says when, who and the status before');
  assert.equal(walkinRow.cancellation, null);

  // A course can be added under a level the school does not have yet (e.g. Elementary);
  // the level is created once, after the school's existing levels, and reused by name.
  await send(api + '/school-courses', { method: 'POST', token: admin, status: 400, body: { schoolId: school.id, name: 'Grade 6', code: 'G6' } });
  const grade6 = (await send(api + '/school-courses', {
    method: 'POST', token: admin, status: 201, body: { schoolId: school.id, levelName: '  Elementary ', name: 'Grade 6', code: 'G6' },
  })).payload;
  const grade5 = (await send(api + '/school-courses', {
    method: 'POST', token: admin, status: 201, body: { schoolId: school.id, levelName: 'elementary', name: 'Grade 5', code: 'G5' },
  })).payload;
  assert.equal(grade5.level, grade6.level);
  const elementary = (await send(records('levels', grade6.level), { token: admin })).payload;
  assert.deepEqual([elementary.organization, elementary.name, elementary.order > (level.order || 0)], [school.id, 'Elementary', true]);
  // Students at other levels appear in the export under their level's name.
  await register(standard, [], 200, { level: grade6.level, course: grade6.course_id });
  const pupilRow = (await send(api + '/student-excel', { token: admin })).payload.rows.find((row) => row.course === 'G6');
  assert.deepEqual([pupilRow.level, pupilRow.course], ['ELEMENTARY', 'G6']);
  assert.equal(pupilRow.jobOrder, '');

  // Removing a level: refused while a job order uses it and for non-admins; an unused one goes with its course links.
  await send(api + '/levels/' + grade6.level + '/remove', { method: 'POST', token: admin, status: 400 });
  const juniorLink = (await send(api + '/school-courses', {
    method: 'POST', token: admin, status: 201, body: { schoolId: school.id, levelName: 'Junior Test', name: 'Junior Course', code: 'JRC' },
  })).payload;
  await send(api + '/levels/' + juniorLink.level + '/remove', { method: 'POST', token: cashier, status: 403 });
  await send(api + '/levels/' + juniorLink.level + '/remove', { method: 'POST', token: admin, status: 200 });
  await send(records('levels', juniorLink.level), { token: admin, status: 404 });
  await send(records('school_courses', juniorLink.id), { token: admin, status: 404 });

  // Other fees change the price: the public kiosk can't set them; only an admin can, and the total follows.
  const feeClient = await register(standard, [], 200, { other_fees: '-900' });
  assert.deepEqual([feeClient.other_fees, feeClient.total_amount], [0, 1000], 'the kiosk cannot set other fees');
  await pay(feeClient, 500, 'initial');
  await registrations(feeClient, cashier, { other_fees: 150 }, 403);
  await registrations(feeClient, admin, { other_fees: -10 }, 400);
  const withFees = (await registrations(feeClient, admin, { other_fees: 150 })).payload;
  assert.deepEqual([withFees.total_amount, withFees.paid_amount, withFees.balance, withFees.payment_status], [1150, 500, 650, 'downpayment']);
  const feeRow = (await send(api + '/student-excel', { token: admin })).payload.rows.find((row) => row.jobOrder === withFees.job_order_no);
  assert.deepEqual([feeRow.due, feeRow.otherFees, feeRow.packageAmount], [115000, 15000, 100000], 'the export splits the total into package and other fees');

  // Add-ons after registration: catalog-priced, and the total follows. The cashier may add at the
  // counter; removing or changing one stays with an administrator.
  const frame = await create('add_ons', { code: 'FRAME', name: 'Frame upgrade', amount: 400, is_active: true, revenue_category: 'studio' });
  const addOnClient = await register(standard);
  await pay(addOnClient, 500, 'initial');
  const counter = (await registrations(addOnClient, cashier, { add_ons: [{ id: frame.id, amount: 1 }] })).payload;
  assert.deepEqual([counter.add_ons[0].amount, counter.total_amount, counter.balance], [400, 1400, 900], 'the cashier adds at the catalog price');
  await registrations(addOnClient, cashier, { add_ons: [] }, 403);
  await registrations(addOnClient, cashier, { add_ons: [{ id: frame.id }], family_name: 'Changed' }, 403);
  await registrations(addOnClient, admin, { add_ons: [] });
  await registrations(addOnClient, admin, { add_ons: [{ id: 'notarealaddon00', name: 'Free stuff', amount: 9999 }] }, 400);
  await registrations(addOnClient, admin, { add_ons: [{ id: frame.id }, { id: frame.id }] }, 400);
  let priced = (await registrations(addOnClient, admin, { add_ons: [{ id: frame.id, amount: 1 }] })).payload;
  assert.deepEqual([priced.add_ons[0].amount, priced.total_amount, priced.balance], [400, 1400, 900], 'the catalog price is used, not the one sent');
  await patchCatalog('add_ons', frame, { amount: 650 });
  priced = (await registrations(addOnClient, admin, { add_ons: [{ id: frame.id }], family_name: 'Kept Price' })).payload;
  assert.deepEqual([priced.add_ons[0].amount, priced.total_amount], [400, 1400], 'an add-on already on the order keeps the price it was sold at');
  priced = (await registrations(addOnClient, admin, { add_ons: [] })).payload;
  assert.deepEqual([priced.add_ons.length, priced.total_amount, priced.balance], [0, 1000, 500], 'removing an add-on lowers the total');
  // PRICED AT THE COUNTER (big frames): a Studio add-on with no catalog price; the cashier types it.
  await send(records('add_ons'), { token: admin, method: 'POST', status: 400, body: {
    code: 'BIGFRAME-MUA', name: 'Big frame MUA', amount: 0, is_active: true, revenue_category: 'mua', counter_priced: true,
  } });
  const bigFrame = await create('add_ons', { code: 'BIGFRAME', name: 'Big frame', amount: 999, is_active: true, revenue_category: 'studio', counter_priced: true });
  assert.equal(bigFrame.amount, 0, 'A counter-priced add-on has no catalog price.');
  const framed = await register(standard, [{ id: bigFrame.id }]);
  assert.deepEqual([framed.total_amount, framed.add_ons[0].counter_priced, framed.add_ons[0].priced, framed.add_ons[0].amount], [1000, true, false, 0]);
  assert.match((await pay(framed, 1000, 'full', 400)).message, /Set the price of Big frame first/);
  const counterPrice = (body, token = cashier, status = 200) => send(`${api}/registrations/${framed.id}/counter-price`, { method: 'POST', token, status, body })
    .then((r) => r.payload);
  await counterPrice({ addOn: bigFrame.id, amount: 1500 }, photographer, 403);
  assert.ok((await counterPrice({ addOn: bigFrame.id, amount: 12.5 }, cashier, 400)).message.includes("whole pesos (₱0 to ₱1,000,000)"));
  await counterPrice({ addOn: makeup.id, amount: 100 }, cashier, 404);
  assert.deepEqual(await counterPrice({ addOn: bigFrame.id, amount: 1500, detail: '  20x24   gold ' }), { changed: true, total: 2500, balance: 2500 });
  let framedNow = (await registrations(framed)).payload;
  assert.deepEqual([framedNow.add_ons[0].amount, framedNow.add_ons[0].priced, framedNow.add_ons[0].detail], [1500, true, '20x24 gold']);
  assert.deepEqual([framedNow.order_changes.at(-1).kind, framedNow.order_changes.at(-1).added], ['counter_price', [{ name: 'Big frame (20x24 gold)', amount: 1500 }]]);
  await pay(framed, 1000, 'initial');
  // Editable again: the price (the balance follows) and the note.
  assert.deepEqual(await counterPrice({ addOn: bigFrame.id, amount: 1800, detail: '24x36 black' }), { changed: true, total: 2800, balance: 1800 });
  assert.deepEqual(await counterPrice({ addOn: bigFrame.id, amount: 1800, detail: '24x36 black' }), { changed: false });
  framedNow = (await registrations(framed)).payload;
  assert.deepEqual([framedNow.order_changes.at(-1).item, framedNow.payment_status],
    [{ name: 'Big frame', from: 1500, to: 1800, detail: '24x36 black' }, 'downpayment']);
  // An admin's later edit keeps the price the cashier set.
  framedNow = (await registrations(framed, admin, { add_ons: [{ id: bigFrame.id }], family_name: 'Framed' })).payload;
  assert.deepEqual([framedNow.add_ons[0].amount, framedNow.total_amount], [1800, 2800]);
  // Catalog prices can't be negative.
  await send(records('add_ons'), { token: admin, method: 'POST', body: { code: 'NEG', name: 'Negative', amount: -500, is_active: true }, status: 400 });
  await send(records('packages', standard.id), { token: admin, method: 'PATCH', body: { amount: -1 }, status: 400 });

  // Camera hot-folder import: finished photos move from the camera's output
  // folder into the folder of the client linked to the camera.
  const cameraDir = join(home, 'camera');
  await mkdir(join(cameraDir, 'DCIM'), { recursive: true });
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64), Buffer.from([0xff, 0xd9])]);
  // Each camera shot is a different picture (the server keeps a file it already has once).
  let shotSeq = 0;
  const shotBytes = () => Buffer.concat([jpeg.subarray(0, -2), Buffer.from('shot-' + ++shotSeq), Buffer.from([0xff, 0xd9])]);
  const droppedBytes = new Map();
  const settled = new Date(Date.now() - 60_000);
  async function drop(name, body = shotBytes(), fresh = false) {
    const file = join(cameraDir, name);
    droppedBytes.set(name, body);
    await writeFile(file, body);
    if (!fresh) await utimes(file, settled, settled);
  }
  const booth = { name: 'Booth 1', watch_folder: cameraDir, enabled: true, include_subfolders: true, import_raw: true };
  await send(records('camera_stations'), { token: admin, method: 'POST', status: 400, body: { ...booth, watch_folder: photos } });
  await send(records('camera_stations'), { token: admin, method: 'POST', status: 400, body: { ...booth, watch_folder: join(home, 'missing') } });
  await send(records('camera_stations'), { token: cashier, method: 'POST', status: 400, body: booth });
  const camera = await create('camera_stations', { ...booth, active_registration: dropped.id }, photographer);
  assert.equal(camera.active_registration, '', 'Session state cannot be set through the collection API.');
  await send(records('camera_stations'), { token: admin, method: 'POST', status: 400, body: { ...booth, name: 'Booth 2' } });
  const cameraApi = (action, body, { token = photographer, status = 200 } = {}) =>
    send(`${api}/camera/${camera.id}/${action}`, { method: 'POST', token, body, status }).then((r) => r.payload);
  await cameraApi('scan', undefined, { token: cashier, status: 403 });
  await drop('before-session.jpg');
  let camState = await cameraApi('scan');
  assert.equal(camState.client, null);
  assert.equal(camState.waiting, 1);
  const onSet = await register(standard);
  await cameraApi('start', { registration: onSet.id }, { status: 400 });
  await pay(onSet, 1000);
  await shoot(onSet, 'shooting');
  camState = await cameraApi('start', { registration: onSet.id });
  assert.equal(camState.client.id, onSet.id);
  assert.equal(camState.waiting, 1, 'Files from before the session wait for an explicit decision.');
  await drop('IMG_0001.jpg');
  await drop('DCIM/IMG_0002.JPG');
  await drop('IMG_0003.CR3', Buffer.from('raw sensor data'));
  await drop('notes.txt', Buffer.from('not a photo'));
  await drop('fake.jpg', Buffer.from('this is not a jpeg file'));
  await drop('fresh.jpg', shotBytes(), true);
  camState = await cameraApi('scan');
  assert.equal(camState.sessionImported, 3, camState.lastError);
  const clientDir = (await send(`${api}/photo-folder/${onSet.id}`, { method: 'POST', token: photographer })).payload.path;
  assert.deepEqual((await readdir(clientDir)).sort(), ['IMG_0001.jpg', 'IMG_0002.JPG', 'RAW', basename(clientDir), 'Unselected'].sort());
  assert.deepEqual(await readdir(join(clientDir, 'RAW')), ['IMG_0003.CR3']);
  assert.deepEqual((await readdir(cameraDir)).filter((name) => !name.startsWith('.')).sort(),
    ['DCIM', 'before-session.jpg', 'fake.jpg', 'fresh.jpg', 'notes.txt']);
  assert.equal(camState.client.photoCount, 2);
  await drop('IMG_0001.jpg');
  camState = await cameraApi('scan');
  assert.ok((await readdir(clientDir)).includes('IMG_0001_2.jpg'), 'A repeated file name gets a suffix instead of overwriting.');
  camState = await cameraApi('claim-waiting');
  assert.equal(camState.waiting, 0);
  for (const name of ['before-session.jpg', 'fresh.jpg']) assert.ok((await readdir(clientDir)).includes(name), name);
  // The Photo Floor is shared: another photographer (a new shift on the same device) may use the
  // waiting files, take the camera over (the old session ends first) and free it; so may an admin.
  const nextShift = await createStaff('nextshift', 'photographer');
  assert.equal((await cameraApi('claim-waiting', undefined, { token: nextShift.token })).client.id, onSet.id);
  const takenOver = await cameraApi('start', { registration: onSet.id }, { token: nextShift.token });
  assert.deepEqual([takenOver.client.id, takenOver.photographerName], [onSet.id, 'nextshift'], 'Any photographer may take over.');
  assert.equal((await cameraApi('start', { registration: onSet.id }, { token: admin })).client.id, onSet.id, 'An admin may take over.');
  assert.equal((await cameraApi('end', { registration: onSet.id }, { token: nextShift.token })).client, null, 'Anyone may free the camera.');
  assert.equal((await cameraApi('start', { registration: onSet.id })).client.id, onSet.id);

  // One camera per client: a client another camera is on can't be selected; the photographer just
  // selects the next client (no Mark Done) and the client stays on the floor for the next camera.
  // The Chooser closes the photography ("Is the client done?"), refused while a camera is still on them.
  const pairDirs = [join(home, 'camera-pair-1'), join(home, 'camera-pair-2')];
  for (const dir of pairDirs) await mkdir(dir);
  const pairCameras = [
    await create('camera_stations', { ...booth, name: 'Pair 1', watch_folder: pairDirs[0] }, photographer),
    await create('camera_stations', { ...booth, name: 'Pair 2', watch_folder: pairDirs[1] }, photographer),
  ];
  const pairApi = (cam, action, body, token) =>
    send(`${api}/camera/${cam.id}/${action}`, { method: 'POST', token, body }).then((r) => r.payload);
  const pair = await register(standard);
  await pay(pair, 1000);
  await shoot(pair, 'shooting');
  await pairApi(pairCameras[0], 'start', { registration: pair.id }, photographer);
  const busyPair = await send(`${api}/camera/${pairCameras[1].id}/start`, { method: 'POST', token: nextShift.token, body: { registration: pair.id }, status: 409 });
  assert.match(busyPair.payload.message, /being shot by .* on Pair 1/);
  const pairShot = async (dir, name) => {
    await writeFile(join(dir, name), shotBytes());
    await utimes(join(dir, name), settled, settled);
  };
  await pairShot(pairDirs[0], 'SOLO_001.jpg');
  // Camera 1 moves on (selects another client, or frees itself): the client stays on the floor, the visit is recorded.
  await pairApi(pairCameras[0], 'end', { registration: pair.id }, photographer);
  let pairRecord = (await send(records('registrations', pair.id), { token: admin })).payload;
  assert.equal(pairRecord.status, 'shooting');
  assert.deepEqual(pairRecord.floor_visits.map((visit) => [visit.cameraName, visit.shots]), [['Pair 1', 1]]);
  await send(records('registrations', pair.id), { token: photographer, method: 'PATCH', body: { floor_visits: [] }, status: 403 });
  assert.equal(pairRecord.floor_visits[0].kept, 1);
  // Every shot from Pair 1 deleted: Pair 1 no longer counts as having shot them (its Waiting Queue
  // again, kept 0); restored, Shot here again.
  const pairShots = (await send(`${api}/shoot/${pair.id}/photos`, { token: photographer })).payload.photos;
  const solo = pairShots.find((shot) => shot.name === 'SOLO_001.jpg');
  const keptNow = async () => (await send(records('registrations', pair.id), { token: admin })).payload.floor_visits[0].kept;
  await send(`${api}/shoot/${pair.id}/delete`, { method: 'POST', token: photographer, body: { photos: [{ id: solo.id, name: solo.name }] } });
  assert.equal(await keptNow(), 0);
  const deletedSolo = (await send(`${api}/shoot/${pair.id}/photos`, { token: photographer })).payload.deleted.find((shot) => shot.name === 'SOLO_001.jpg');
  await send(`${api}/shoot/${pair.id}/restore`, { method: 'POST', token: photographer, body: { photos: [{ id: deletedSolo.id, name: deletedSolo.name }] } });
  assert.equal(await keptNow(), 1);
  // A shot filed to the wrong client (the next client wasn't selected) is moved to the right one, with
  // its origin; then back again (the tests below use it here).
  const misfiled = await register(standard);
  await pay(misfiled, 1000);
  await shoot(misfiled, 'shooting');
  const moveShots = (from, to, list, token = photographer, status = 200) =>
    send(`${api}/shoot/${from.id}/move`, { method: 'POST', token, status, body: { to: to.id, photos: list } }).then((r) => r.payload);
  const soloNow = (await send(`${api}/shoot/${pair.id}/photos`, { token: photographer })).payload.photos.find((shot) => shot.name === 'SOLO_001.jpg');
  await moveShots(pair, misfiled, [{ id: soloNow.id, name: soloNow.name }], nextShift.token, 403);
  await moveShots(pair, pair, [{ id: soloNow.id, name: soloNow.name }], photographer, 400);
  const movedOut = await moveShots(pair, misfiled, [{ id: soloNow.id, name: soloNow.name }]);
  assert.deepEqual(movedOut.moved, ['SOLO_001.jpg']);
  const misfiledShots = (await send(`${api}/shoot/${misfiled.id}/photos`, { token: photographer })).payload.photos;
  assert.deepEqual(misfiledShots.map((shot) => [shot.name, shot.camera]), [['SOLO_001.jpg', pairCameras[0].id]], 'The origin moves with it.');
  assert.ok(!(await send(`${api}/shoot/${pair.id}/photos`, { token: photographer })).payload.photos.some((shot) => shot.name === 'SOLO_001.jpg'));
  assert.equal(await keptNow(), 0, 'Pair 1 no longer counts as having shot the first client.');
  assert.deepEqual((await send(records('registrations', misfiled.id), { token: admin })).payload.floor_visits.map((visit) => [visit.cameraName, visit.kept]), [['Pair 1', 1]]);
  // The camera's latest shots across clients find it fast (labelled with the client it went to).
  await send(`${api}/camera/${pairCameras[0].id}/recent-shots`, { token: cashier, status: 403 });
  const recentHere = (await send(`${api}/camera/${pairCameras[0].id}/recent-shots`, { token: photographer })).payload.shots;
  assert.deepEqual(recentHere.map((shot) => [shot.name, shot.registration, shot.canMove]), [['SOLO_001.jpg', misfiled.id, true]]);
  assert.equal(recentHere[0].id, misfiledShots[0].id, 'The same id the move takes.');
  const back = await moveShots(misfiled, pair, [{ id: misfiledShots[0].id, name: misfiledShots[0].name }]);
  assert.deepEqual(back.moved, ['SOLO_001.jpg']);
  assert.equal(await keptNow(), 1);
  const pairSecond = await pairApi(pairCameras[1], 'start', { registration: pair.id }, nextShift.token);
  assert.equal(pairSecond.photographerName, 'nextshift', 'The camera shows who linked it.');
  await pairShot(pairDirs[1], 'GROUP_001.jpg');
  // A second photographer may shoot the same client too, once they say so (join).
  await send(`${api}/camera/${pairCameras[0].id}/start`, { method: 'POST', token: photographer, body: { registration: pair.id }, status: 409 });
  assert.equal((await pairApi(pairCameras[0], 'start', { registration: pair.id, join: true }, photographer)).client.id, pair.id);
  await pairApi(pairCameras[0], 'end', { registration: pair.id }, photographer);
  // The admin may take the client over: the other camera files its last shot, then unlinks.
  await send(`${api}/camera/${pairCameras[0].id}/start`, { method: 'POST', token: admin, body: { registration: pair.id }, status: 409 });
  await send(`${api}/camera/${pairCameras[0].id}/start`, { method: 'POST', token: nextShift.token, body: { registration: pair.id, takeover: true }, status: 409 });
  assert.equal((await pairApi(pairCameras[0], 'start', { registration: pair.id, takeover: true }, admin)).client.id, pair.id);
  pairRecord = (await send(records('registrations', pair.id), { token: admin })).payload;
  assert.deepEqual(pairRecord.floor_visits.map((visit) => [visit.cameraName, visit.photographerName, visit.shots]),
    [['Pair 1', pairRecord.floor_visits[0].photographerName, 1], ['Pair 2', 'nextshift', 1]], 'Both cameras shot the client.');
  const pairDir = (await send(`${api}/photo-folder/${pair.id}`, { method: 'POST', token: photographer })).payload.path;
  assert.ok((await readdir(pairDir)).includes('GROUP_001.jpg'), "The other camera's last shot reaches the client.");
  // The Chooser sees the client while they are still on the floor.
  const floorList = (await send(`${api}/chooser?` + new URLSearchParams({ q: pair.student_id }), { token: chooser.token })).payload.items;
  assert.deepEqual(floorList.map((item) => [item.id, item.onFloor, item.availability]), [[pair.id, true, 'available']]);
  // Photography is closed by the Chooser, not while a camera is still on the client; photographers can't.
  const doneRoute = `${api}/photography-done/${pair.id}`;
  assert.match((await send(doneRoute, { method: 'POST', token: chooser.token, body: { done: true }, status: 409 })).payload.message, /Pair 1.* still on this client/);
  // Pair 1's laptop (Auto-send) is sending while its camera has the client, and still holds 2 of their
  // shots (Wi-Fi weak, server busy): the Chooser can't close them, not even on purpose.
  const pairBeat = (body) => send(`${api}/camera-sender/${pairCameras[0].id}/status`, { method: 'POST', token: photographer,
    body: { host: 'Photo Floor page', source: 'EOS', waiting: 0, ...body } });
  assert.equal((await pairBeat({ unsent: { [pair.id]: 2 } })).status, 200);
  await pairApi(pairCameras[0], 'end', { registration: pair.id }, admin);
  // The photographer may mark a client done (Mark done), with the same checks; putting one back is not theirs.
  assert.match((await send(doneRoute, { method: 'POST', token: photographer, body: { done: true }, status: 409 })).payload.message, /still on Pair 1/);
  await send(doneRoute, { method: 'POST', token: photographer, body: { done: false }, status: 403 });
  await send(doneRoute, { method: 'POST', token: chooser.token, body: {}, status: 400 });
  const stillThere = (await send(doneRoute, { method: 'POST', token: chooser.token, body: { done: true }, status: 409 })).payload;
  assert.match(stillThere.message, /2 shots of this client are still on Pair 1.*laptop/);
  assert.equal(stillThere.data?.laptopOffline, undefined, 'An online laptop is dealt with by the photographer, not closed over.');
  await send(doneRoute, { method: 'POST', token: chooser.token, body: { done: true, force: true }, status: 409 });
  // Mark done on Pair 1's own laptop reports for itself, so nothing waits for its next heartbeat: still
  // holding 2 of the client's shots it is refused at once; with none left it closes at once.
  const markDone = (held, status = 200) => send(doneRoute, { method: 'POST', token: photographer, status,
    body: { done: true, laptop: { station: pairCameras[0].id, held } } }).then((r) => r.payload);
  assert.match((await markDone(2, 409)).message, /2 shots of this client are still on Pair 1/);
  assert.deepEqual(await markDone(0), { done: true });
  // (Back on the floor, for the laptop cases below.)
  assert.deepEqual((await send(doneRoute, { method: 'POST', token: chooser.token, body: { done: false } })).payload, { done: false });
  // Return to queue is a logged re-shoot: the client is filed under today's queue, whatever day their number is for.
  const returned = (await send(records('registrations', pair.id), { token: admin })).payload;
  assert.deepEqual([returned.status, returned.photography.closed, returned.photo_reshoots.at(-1).role], ['shooting', undefined, 'chooser']);
  assert.match(returned.photo_reshoots.at(-1).reason, /Returned to the queue/);
  // Then the laptop goes offline (Wi-Fi down) before it says anything more: it may still hold shots of
  // the client, so closing waits, or goes ahead on purpose (late shots are then kept on the server).
  assert.equal((await pairBeat({ unsent: {} })).status, 200);
  const pairSender = join(pairDirs[0], '.studioflow-sender.json');
  const wentQuiet = new Date(Date.now() - 45_000);
  await utimes(pairSender, wentQuiet, wentQuiet);
  const offline = (await send(doneRoute, { method: 'POST', token: chooser.token, body: { done: true }, status: 409 })).payload;
  assert.match(offline.message, /Pair 1.*laptop has not been heard from .* may still hold shots of this client/);
  assert.equal(offline.data?.laptopOffline?.code, 'laptop_offline');
  assert.deepEqual((await send(doneRoute, { method: 'POST', token: chooser.token, body: { done: true, force: true } })).payload, { done: true });
  await rm(pairSender);
  pairRecord = (await send(records('registrations', pair.id), { token: admin })).payload;
  assert.deepEqual([pairRecord.status, pairRecord.photo_status, pairRecord.photography.closed.by], ['done_shooting', 'shot_raw', chooser.id]);
  // Closed: a camera can't add shots any more ...
  await send(`${api}/camera/${pairCameras[1].id}/start`, { method: 'POST', token: nextShift.token, body: { registration: pair.id }, status: 400 });
  // "Done with photos" for a client whose folder holds no photo: they chose by hand (copied from the
  // folder), so they count as already picked. The server looks at the folder; a photographer's Mark
  // done is not that; a re-shoot puts the client back to "not yet".
  const handDay = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const handBefore = (await send(`${api}/chooser-summary?day=${handDay}`, { token: chooser.token })).payload;
  const chooserTabs = async (done, id) => (await send(`${api}/chooser?` + new URLSearchParams({ q: id.student_id, done }), { token: chooser.token }))
    .payload.items.find((item) => item.id === id.id);
  const byHand = await register(standard);
  await pay(byHand, 1000);
  await shoot(byHand, 'shooting');
  assert.ok(await chooserTabs('not_selected', byHand), 'Not picked yet while still being shot.');
  assert.ok(!await chooserTabs('selected', byHand));
  // Recording a client as picked by hand always needs a reason.
  await send(`${api}/photography-done/${byHand.id}`, { method: 'POST', token: chooser.token, body: { done: true }, status: 400 });
  const handClosed = (await send(`${api}/photography-done/${byHand.id}`, { method: 'POST', token: chooser.token, body: { done: true, reason: 'Copied from the camera card' } })).payload;
  assert.deepEqual(handClosed, { done: true, noPhotos: true });
  const handItem = await chooserTabs('selected', byHand);
  assert.equal(handItem.selectionState, 'done_no_photos');
  assert.equal(handItem.handPick.reason, 'Copied from the camera card');
  assert.ok(!await chooserTabs('not_selected', byHand));
  assert.equal((await send(`${api}/chooser-summary?day=${handDay}`, { token: chooser.token })).payload.byHand, handBefore.byHand + 1);
  const handCounts = (await send(`${api}/chooser`, { token: chooser.token })).payload.counts;
  assert.equal(handCounts.all, handCounts.selected + handCounts.notSelected);
  assert.equal((await send(records('registrations', byHand.id), { token: admin })).payload.photography.closed.noPhotos, true);
  // Back on the floor (re-shoot): no longer picked.
  await send(`${api}/shoot/${byHand.id}/reshoot`, { method: 'POST', token: photographer, body: {} });
  assert.ok(await chooserTabs('not_selected', byHand));
  assert.ok(!await chooserTabs('selected', byHand));
  assert.equal((await send(`${api}/chooser-summary?day=${handDay}`, { token: chooser.token })).payload.byHand, handBefore.byHand);
  // The photographer's Mark done on a client with no photos is only a close: nothing is recorded as picked.
  const markedDone = await register(standard);
  await pay(markedDone, 1000);
  await shoot(markedDone, 'shooting');
  assert.deepEqual((await send(`${api}/photography-done/${markedDone.id}`, { method: 'POST', token: photographer, body: { done: true } })).payload, { done: true });
  assert.equal((await chooserTabs('not_selected', markedDone)).selectionState, 'awaiting');
  // Already done, no photos (closed by the photographer): the Chooser records them as picked by hand, with a reason.
  const handRoute = `${api}/chooser/${markedDone.id}/pick-by-hand`;
  await send(handRoute, { method: 'POST', token: photographer, body: { reason: 'x' }, status: 403 });
  await send(handRoute, { method: 'POST', token: chooser.token, body: { reason: '  ' }, status: 400 });
  await send(handRoute, { method: 'POST', token: chooser.token, body: { reason: 'Client took the photos on a flash drive' } });
  const markedItem = await chooserTabs('selected', markedDone);
  assert.deepEqual([markedItem.selectionState, markedItem.handPick.reason], ['done_no_photos', 'Client took the photos on a flash drive']);
  await send(`${api}/chooser/${pair.id}/pick-by-hand`, { method: 'POST', token: chooser.token, body: { reason: 'Has photos' }, status: 409 });
  // Admin → Storage: for the clients the Chooser marked done that day, deleted shots, previews and the
  // photos not chosen are MOVED into <photo root>/_CLEANUP/<day>/<client>/ (admin password; nothing erased).
  const cleanDay = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const storageApi = `${api}/storage-cleanup?day=${cleanDay}`;
  await send(storageApi, { token: photographer, status: 403 });
  let storageRow = (await send(storageApi, { token: admin })).payload.clients.find((client) => client.id === pair.id);
  assert.equal(storageRow.kept.unpicked, 'No photos chosen yet.', 'Nothing chosen yet: every photo stays.');
  await mkdir(join(pairDir, '_DELETED'), { recursive: true });
  await writeFile(join(pairDir, '_DELETED', 'OOPS.jpg'), shotBytes());
  await mkdir(join(pairDir, '.previews'), { recursive: true });
  await writeFile(join(pairDir, '.previews', 'group_001.jpg'), shotBytes());
  const pairGallery = (await send(`${api}/chooser/${pair.id}/open`, { token: chooser.token, method: 'POST' })).payload;
  const groupShot = pairGallery.photos.find((photo) => photo.name.startsWith('GROUP_001'));
  await send(`${api}/chooser/${pair.id}/confirm`, { token: chooser.token, method: 'POST',
    body: { version: pairGallery.version, requestId: randomUUID(), selected: [groupShot.id] } });
  storageRow = (await send(storageApi, { token: admin })).payload.clients.find((client) => client.id === pair.id);
  assert.deepEqual([storageRow.kinds.deleted.files, storageRow.kinds.previews.files, storageRow.kinds.unpicked.files], [1, 1, 1]);
  const cleanBody = { day: cleanDay, kinds: ['deleted', 'previews', 'unpicked'] };
  await send(`${api}/storage-cleanup`, { method: 'POST', token: admin, body: { ...cleanBody, password: 'wrong' }, status: 400 });
  await send(`${api}/storage-cleanup`, { method: 'POST', token: photographer, body: { ...cleanBody, password: 'password123' }, status: 403 });
  const cleaned = (await send(`${api}/storage-cleanup`, { method: 'POST', token: admin, body: { ...cleanBody, password: 'password123' } })).payload;
  assert.ok(cleaned.bytes > 0);
  const archived = join(photos, '_CLEANUP', cleanDay, basename(pairDir));
  assert.deepEqual((await readdir(join(archived, '_DELETED'))).filter((name) => name !== 'RAW'), ['OOPS.jpg']); // (RAW: the delete's own, empty)
  assert.deepEqual(await readdir(join(archived, 'PREVIEWS')), ['group_001.jpg']);
  assert.ok((await readdir(join(archived, 'UNPICKED'))).some((name) => name.startsWith('SOLO_001')), 'The photo not chosen was moved.');
  assert.deepEqual((await send(`${api}/chooser/${pair.id}`, { token: chooser.token })).payload.photos.map((photo) => photo.name), [groupShot.name],
    'The chosen photo stays with the client.');
  assert.ok(!(await readdir(pairDir)).includes('_DELETED') && !(await readdir(pairDir)).includes('.previews'));
  assert.equal((await send(records('registrations', pair.id), { token: admin })).payload.photography.cleanup.length, 1, 'Recorded on the order.');
  // The cleanup folder: listed per day; the admin empties the days at least N days old, for good.
  const archiveApi = `${api}/storage-cleanup/archive`;
  await mkdir(join(photos, '_CLEANUP', '2000-01-01', 'OLD_CLIENT'), { recursive: true });
  await writeFile(join(photos, '_CLEANUP', '2000-01-01', 'OLD_CLIENT', 'old.jpg'), jpeg);
  await mkdir(join(photos, '_CLEANUP', 'KEEP ME'), { recursive: true });
  await send(archiveApi, { token: photographer, status: 403 });
  const listing = (await send(archiveApi, { token: admin })).payload;
  assert.deepEqual(listing.days.map((item) => item.day), ['2000-01-01', cleanDay].sort());
  assert.ok(listing.days.find((item) => item.day === '2000-01-01').age > 9000);
  const emptyArchive = (body, token = admin, status = 200) => send(`${archiveApi}/empty`, { method: 'POST', token, status, body }).then((r) => r.payload);
  await emptyArchive({ olderThan: 30, password: 'wrong' }, admin, 400);
  await emptyArchive({ olderThan: 30, password: 'password123' }, photographer, 403);
  await emptyArchive({ olderThan: -1, password: 'password123' }, admin, 400);
  const emptied = await emptyArchive({ olderThan: 30, password: 'password123' });
  assert.deepEqual([emptied.removed, emptied.failed], [['2000-01-01'], []]);
  assert.deepEqual((await readdir(join(photos, '_CLEANUP'))).sort(), [cleanDay, 'KEEP ME'].sort(),
    'Only day folders that old are deleted; a recent day and anything else stay.');
  // Or the days ticked, today's too.
  await emptyArchive({ days: ['KEEP ME'], password: 'password123' }, admin, 400);
  assert.deepEqual((await emptyArchive({ days: [cleanDay], password: 'password123' })).removed, [cleanDay]);
  assert.deepEqual(await readdir(join(photos, '_CLEANUP')), ['KEEP ME']);
  // ... until the Chooser says the client is not done after all (back on the floor).
  assert.deepEqual((await send(doneRoute, { method: 'POST', token: chooser.token, body: { done: false } })).payload, { done: false });
  pairRecord = (await send(records('registrations', pair.id), { token: admin })).payload;
  assert.deepEqual([pairRecord.status, pairRecord.photo_status], ['shooting', 'client_selected']);
  for (const cam of pairCameras) assert.equal((await pairApi(cam, 'scan', undefined, photographer)).client, null, cam.name);
  for (const cam of pairCameras) await send(records('camera_stations', cam.id), { token: admin, method: 'DELETE', status: 204 });

  // Shot untethered on a memory card: any photographer adds the files straight to the client (no
  // camera linked), until the Chooser starts. A file already there (same name and size) is skipped.
  const cardUpload = (name, body, token = nextShift.token) => fetch(`${host}${api}/shoot-upload/${pair.id}?name=${encodeURIComponent(name)}`, {
    method: 'POST', body, headers: { Authorization: token, 'Content-Type': 'application/octet-stream' },
  }).then(async (response) => ({ status: response.status, payload: await response.json() }));
  assert.equal((await cardUpload('CARD_001.jpg', jpeg, cashier)).status, 403);
  assert.equal((await cardUpload('..\\CARD.jpg', jpeg)).status, 400);
  assert.equal((await cardUpload('CARD_BAD.jpg', Buffer.from('not a picture at all'))).status, 400);
  assert.deepEqual((await cardUpload('CARD_001.jpg', jpeg)).payload, { status: 'saved', name: 'CARD_001.jpg' });
  assert.equal((await cardUpload('CARD_001.jpg', jpeg)).payload.status, 'already', 'A card picked again adds only new shots.');
  assert.equal((await cardUpload('CARD_001.CR3', Buffer.from('raw from the card'))).payload.status, 'saved');
  assert.ok((await readdir(pairDir)).includes('CARD_001.jpg') && !(await readdir(pairDir)).includes('CARD_BAD.jpg'));
  assert.deepEqual(await readdir(join(pairDir, 'RAW')), ['CARD_001.CR3']);
  assert.ok((await readdir(pairDir)).every((name) => !name.startsWith('.sf-card-')));
  await send(`${api}/shoot-upload/${pair.id}/done`, { method: 'POST', token: nextShift.token, body: { count: 1 } });
  pairRecord = (await send(records('registrations', pair.id), { token: admin })).payload;
  assert.deepEqual(pairRecord.floor_visits.at(-1).cameraName, 'Card upload');

  // Shot types: each photo carries its type in its file name ("IMG_1 [SOLO CAP].jpg"), from the
  // camera's current type, the type an auto-sent shot already carries, a card upload's type, or a
  // change on the Photo Floor. The Chooser then picks one photo per type the package includes.
  {
    const typesApi = (token, status = 200) => send(`${api}/shot-types`, { token, status }).then((r) => r.payload);
    assert.ok((await typesApi(photographer)).types.some((type) => type.code === 'TOGA CAP'), 'The studio list comes with the upgrade.');
    await typesApi(chooser.token);
    await typesApi(cashier, 403);
    const typedPkg = await create('packages', {
      code: 'TYPED', name: 'Typed Package', inclusions: JSON.stringify(['Solo cap pose', 'Family pose']),
      amount: 1000, is_active: true, revenue_category: 'studio', requires_mua: false, photo_selection_limit: 2,
    });
    const itemNamed = async (name) => {
      const found = (await send(records('catalog_items') + '?' + new URLSearchParams({ filter: `name = "${name}"` }), { token: admin })).payload.items;
      assert.equal(found.length, 1, name);
      return found[0].id;
    };
    const soloType = await create('shot_types', { name: 'Solo cap', code: ' solo  cap ', items: [await itemNamed('Solo cap pose')], sort: 1, is_active: true });
    assert.equal(soloType.code, 'SOLO CAP', 'The file label is cleaned up.');
    const famType = await create('shot_types', { name: 'Fam', code: 'FAM', items: [await itemNamed('Family pose')], sort: 2, is_active: true });
    await send(records('shot_types'), { token: photographer, method: 'POST', status: 400, body: { name: 'Nope', code: 'NOPE', is_active: true } });
    await send(records('shot_types'), { token: admin, method: 'POST', status: 400, body: { name: 'Bad', code: 'A[B]', is_active: true } });
    await send(records('shot_types', famType.id), { token: admin, method: 'PATCH', status: 400, body: { code: 'FAMILY2' } });
    assert.equal((await send(records('shot_types', famType.id), { token: admin, method: 'PATCH', body: { name: 'Our family' } })).payload.name, 'Our family');
    // A photographer's menu (their designation): unknown ids are dropped.
    const menu = await send(`${api}/shot-menu`, { method: 'POST', token: photographer, body: { types: [soloType.id, 'bogus', famType.id] } });
    assert.deepEqual(menu.payload.menu, [soloType.id, famType.id]);
    assert.deepEqual((await typesApi(photographer)).menu, [soloType.id, famType.id]);
    await send(`${api}/shot-menu`, { method: 'POST', token: cashier, body: { types: [] }, status: 403 });

    const typedDir = join(home, 'camera-typed');
    await mkdir(typedDir);
    const typedCam = await create('camera_stations', { ...booth, name: 'Typed booth', watch_folder: typedDir }, photographer);
    const typedApi = (action, body, token = photographer, status = 200) =>
      send(`${api}/camera/${typedCam.id}/${action}`, { method: 'POST', token, body, status }).then((r) => r.payload);
    const typedDrop = async (name, body = shotBytes()) => {
      await writeFile(join(typedDir, name), body);
      await utimes(join(typedDir, name), settled, settled);
    };
    const typed = await register(typedPkg);
    await pay(typed, 1000);
    await shoot(typed, 'shooting');
    await typedApi('start', { registration: typed.id });
    await typedApi('shot-type', { code: 'NOPE' }, photographer, 400);
    await typedApi('shot-type', { code: 'SOLO CAP' }, cashier, 403);
    assert.equal((await typedApi('shot-type', { code: 'solo cap' })).shotType, 'SOLO CAP');
    await typedDrop('IMG_1.jpg');
    await typedDrop('IMG_1.CR3', Buffer.from('raw twin'));
    // The Photo Floor's auto-send uploads with the photographer's login; its shot keeps the type it was taken with.
    const browserUpload = (name, body, headers = {}) => fetch(`${host}${api}/camera-sender/${typedCam.id}/upload?name=${encodeURIComponent(name)}`, {
      method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Id': 'browser-' + name.replace(/[^a-z0-9]/gi, '') + '-0001', ...headers },
    }).then(async (response) => ({ status: response.status, payload: await response.json() }));
    assert.equal((await browserUpload('IMG_2 [FAM].jpg', jpeg)).status, 401, 'No login and no camera key.');
    assert.equal((await browserUpload('IMG_2 [FAM].jpg', jpeg, { Authorization: cashier })).status, 403);
    assert.equal((await browserUpload('IMG_2 [FAM].jpg', jpeg, { Authorization: photographer, 'X-Shot-Time': String(Date.now()), 'X-Sender-Now': String(Date.now()) })).payload.status, 'saved');
    assert.equal((await browserUpload('IMG_2 [FAM].jpg', jpeg, { Authorization: photographer, 'X-Shot-Time': String(Date.now()), 'X-Sender-Now': String(Date.now()) })).payload.status, 'already');
    // An upload is filed into the client's folder at once (no wait for the next scan).
    assert.ok(!(await readdir(typedDir)).includes('IMG_2 [FAM].jpg'), 'Already moved out of the camera folder.');
    await typedApi('scan');
    await typedApi('shot-type', { code: '' });
    await typedDrop('IMG_3.jpg');
    await typedApi('scan');
    const typedFolder = (await send(`${api}/photo-folder/${typed.id}`, { method: 'POST', token: photographer })).payload.path;
    const topNames = async () => (await readdir(typedFolder, { withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
    assert.deepEqual(await topNames(), ['IMG_1 [SOLO CAP].jpg', 'IMG_2 [FAM].jpg', 'IMG_3.jpg']);
    assert.deepEqual(await readdir(join(typedFolder, 'RAW')), ['IMG_1.CR3'], 'RAW files are never tagged.');

    const typedShoot = `${api}/shoot/${typed.id}`;
    const typedShots = () => send(typedShoot + '/photos', { token: photographer }).then((r) => r.payload);
    let typedGallery = await typedShots();
    assert.deepEqual(typedGallery.packageTypes, ['SOLO CAP', 'FAM'], 'The package includes both types.');
    assert.deepEqual(Object.fromEntries(typedGallery.photos.map((photo) => [photo.name, photo.type])),
      { 'IMG_1 [SOLO CAP].jpg': 'SOLO CAP', 'IMG_2 [FAM].jpg': 'FAM', 'IMG_3.jpg': '' });
    // Each shot knows the camera it came from, so each photographer reviews only their own.
    assert.ok(typedGallery.photos.every((photo) => photo.camera === typedCam.id), JSON.stringify(typedGallery.photos));
    const typedShot = (name) => {
      const found = typedGallery.photos.find((photo) => photo.name === name);
      assert.ok(found, name);
      return { id: found.id, name: found.name };
    };
    const retag = (photo, code, token = photographer, status = 200) =>
      send(typedShoot + '/retag', { method: 'POST', token, status, body: { photo, code } }).then((r) => r.payload);
    await retag(typedShot('IMG_3.jpg'), 'FAM', cashier, 403);
    await retag(typedShot('IMG_3.jpg'), 'NOPE', photographer, 400);
    typedGallery = await retag(typedShot('IMG_3.jpg'), 'fam');
    assert.equal(typedGallery.renamed, 'IMG_3 [FAM].jpg');
    // Deleting a tagged shot takes its untagged RAW twin with it, and restoring brings both back.
    typedGallery = await send(typedShoot + '/delete', { method: 'POST', token: photographer, body: { photos: [typedShot('IMG_1 [SOLO CAP].jpg')] } }).then((r) => r.payload);
    assert.deepEqual(await readdir(join(typedFolder, '_DELETED', 'RAW')), ['IMG_1.CR3']);
    const binnedTyped = typedGallery.deleted.find((photo) => photo.name === 'IMG_1 [SOLO CAP].jpg');
    await send(typedShoot + '/restore', { method: 'POST', token: photographer, body: { photos: [{ id: binnedTyped.id, name: binnedTyped.name }] } });
    assert.deepEqual(await readdir(join(typedFolder, 'RAW')), ['IMG_1.CR3']);
    // A card upload takes the chosen type; the same card picked again (any label) is skipped, and a
    // large file answered "already" is read to the end first (the connection is not cut).
    const typedCard = (name, body, type = '') => fetch(`${host}${api}/shoot-upload/${typed.id}?${new URLSearchParams({ name, type })}`, {
      method: 'POST', body, headers: { Authorization: photographer, 'Content-Type': 'application/octet-stream' },
    }).then(async (response) => ({ status: response.status, payload: await response.json() }));
    const bigCard = Buffer.concat([jpeg.subarray(0, 4), randomBytes(3_000_000), Buffer.from([0xff, 0xd9])]);
    assert.equal((await typedCard('CARD_9.jpg', bigCard, 'NOPE')).status, 400);
    assert.deepEqual((await typedCard('CARD_9.jpg', bigCard, 'SOLO CAP')).payload, { status: 'saved', name: 'CARD_9 [SOLO CAP].jpg' });
    assert.deepEqual((await typedCard('CARD_9.jpg', bigCard)).payload, { status: 'already', name: 'CARD_9 [SOLO CAP].jpg' });
    assert.deepEqual(await topNames(), ['CARD_9 [SOLO CAP].jpg', 'IMG_1 [SOLO CAP].jpg', 'IMG_2 [FAM].jpg', 'IMG_3 [FAM].jpg']);
    typedGallery = await typedShots();
    const origin = (name) => typedGallery.photos.find((photo) => photo.name === name);
    const photographerId = (await send('/api/collections/users/auth-refresh', { method: 'POST', token: photographer })).payload.record.id;
    assert.deepEqual([origin('CARD_9 [SOLO CAP].jpg').camera, origin('CARD_9 [SOLO CAP].jpg').by], ['card', photographerId]);
    assert.equal(origin('IMG_3 [FAM].jpg').camera, typedCam.id, 'A type change keeps the origin.');
    // Only the photographer who took a shot (or an admin) may delete or retype it.
    const otherShooter = await createStaff('othershooter', 'photographer');
    const ownShot = typedShot('IMG_2 [FAM].jpg');
    await retag(ownShot, 'SOLO CAP', otherShooter.token, 403);
    assert.match((await send(typedShoot + '/delete', { method: 'POST', token: otherShooter.token, status: 403, body: { photos: [ownShot] } })).payload.message,
      /Only .* can change IMG_2\.jpg/);
    assert.ok((await topNames()).includes('IMG_2 [FAM].jpg'), 'Untouched.');
    typedGallery = await retag(ownShot, 'SOLO CAP', admin);
    typedGallery = await retag(typedShot('IMG_2 [SOLO CAP].jpg'), 'FAM');

    // The Chooser: one photo of each type (the limit is 2), and every package type needs its pick.
    await typedApi('end', { registration: typed.id });
    await shoot(typed, 'done_shooting');
    const typedOpen = (await send(`${api}/chooser/${typed.id}/open`, { token: chooser.token, method: 'POST' })).payload;
    assert.deepEqual(typedOpen.packageTypes, ['SOLO CAP', 'FAM']);
    const pick = (name) => typedOpen.photos.find((photo) => photo.name === name).id;
    assert.equal(typedOpen.photos.find((photo) => photo.name === 'IMG_2 [FAM].jpg').type, 'FAM');
    const typedConfirm = (selected, status) => send(`${api}/chooser/${typed.id}/confirm`, {
      token: chooser.token, method: 'POST', status, body: { version: typedOpen.version, requestId: randomUUID(), selected },
    }).then((r) => r.payload);
    assert.match((await typedConfirm([pick('IMG_1 [SOLO CAP].jpg'), pick('CARD_9 [SOLO CAP].jpg')], 400)).message, /only one photo of each type: Solo cap/);
    assert.match((await typedConfirm([pick('IMG_1 [SOLO CAP].jpg')], 400)).message, /Still to choose: Our family/);
    const typedSaved = await typedConfirm([pick('IMG_1 [SOLO CAP].jpg'), pick('IMG_3 [FAM].jpg')]);
    assert.deepEqual(typedSaved.photos.filter((photo) => photo.selected).map((photo) => photo.name).sort(),
      ['IMG_1 [SOLO CAP].jpg', 'IMG_3 [FAM].jpg'], 'The picks go to the selected folder with their type.');
    // The Chooser overrides shot types: one photo or several at once; the picks stay picked.
    const chooserRetag = (ids, code, token = chooser.token, status = 200) =>
      send(`${api}/chooser/${typed.id}/retag`, { method: 'POST', token, status, body: { photos: ids, code } }).then((r) => r.payload);
    const idOf = (gallery, name) => gallery.photos.find((photo) => photo.name === name)?.id;
    await chooserRetag([idOf(typedSaved, 'IMG_3 [FAM].jpg')], 'FAM', cashier, 403);
    await chooserRetag([idOf(typedSaved, 'IMG_3 [FAM].jpg')], 'NOPE', chooser.token, 400);
    await chooserRetag([], 'FAM', chooser.token, 400);
    let retyped = await chooserRetag([idOf(typedSaved, 'IMG_1 [SOLO CAP].jpg'), idOf(typedSaved, 'IMG_3 [FAM].jpg')], 'FAM');
    assert.ok(retyped.photos.find((photo) => photo.name === 'IMG_1 [FAM].jpg')?.selected, 'A picked photo keeps its pick.');
    assert.ok(retyped.photos.find((photo) => photo.name === 'IMG_3 [FAM].jpg')?.selected);
    retyped = await chooserRetag([idOf(retyped, 'IMG_1 [FAM].jpg')], 'SOLO CAP');
    assert.deepEqual(retyped.photos.filter((photo) => photo.selected).map((photo) => photo.name).sort(), ['IMG_1 [SOLO CAP].jpg', 'IMG_3 [FAM].jpg']);
    retyped = await chooserRetag([idOf(retyped, 'IMG_3 [FAM].jpg')], '');
    assert.ok(retyped.photos.some((photo) => photo.name === 'IMG_3.jpg' && photo.selected), 'An empty code removes the type.');
    await chooserRetag([idOf(retyped, 'IMG_3.jpg')], 'FAM');
    await send(records('camera_stations', typedCam.id), { token: admin, method: 'DELETE', status: 204 });
  }

  // Shoot gallery: the linked photographer deletes bad shots before the Chooser sees them.
  // Deleting moves the shot (and its RAW twin) into _DELETED; nothing leaves the disk.
  await drop('IMG_0004.jpg');
  await drop('IMG_0004.CR3', Buffer.from('raw twin'));
  await cameraApi('scan');
  const shootApi = `${api}/shoot/${onSet.id}`;
  const shots = (token = photographer, status = 200) => send(shootApi + '/photos', { token, status }).then((r) => r.payload);
  const shootChange = (action, photos, token = photographer, status = 200) =>
    send(`${shootApi}/${action}`, { method: 'POST', token, status, body: { photos } }).then((r) => r.payload);
  let gallery = await shots();
  assert.equal(gallery.canEdit, true, gallery.reason);
  assert.deepEqual(gallery.photos.map((photo) => photo.name).sort(),
    ['IMG_0001.jpg', 'IMG_0001_2.jpg', 'IMG_0002.JPG', 'IMG_0004.jpg', 'before-session.jpg', 'fresh.jpg'].sort());
  assert.deepEqual(gallery.deleted, []);
  const shotNamed = (list, name) => {
    const found = list.find((photo) => photo.name === name);
    assert.ok(found, name);
    return { id: found.id, name: found.name };
  };
  const bad = shotNamed(gallery.photos, 'IMG_0004.jpg');
  const otherPhotographer = await createStaff('shootreviewer', 'photographer');
  await shots(cashier, 403);
  await shots(chooser.token, 403);
  assert.equal((await shots(otherPhotographer.token)).canEdit, true, 'The Photo Floor is shared: any photographer may delete.');
  await shootChange('delete', [bad], cashier, 403);
  await shootChange('delete', [bad], chooser.token, 403);
  // Allowed past the permission check (the bad id is then simply not found).
  await shootChange('delete', [{ id: 'not-a-hash', name: bad.name }], otherPhotographer.token, 404);
  await shootChange('delete', [], photographer, 400);
  await shootChange('delete', [{ id: bad.id, name: '..\\IMG_0004.jpg' }], photographer, 404);
  await shootChange('delete', [{ id: 'not-a-hash', name: bad.name }], photographer, 404);
  const shotImage = (photo, deleted = false, token = photographer, status = 200) => send(`${shootApi}/image/${photo.id}?`
    + new URLSearchParams({ name: photo.name, ...(deleted ? { deleted: '1' } : {}) }), { token, status }).then((r) => r.payload);
  assert.deepEqual(await shotImage(bad), droppedBytes.get('IMG_0004.jpg'));
  await shotImage(bad, false, cashier, 403);
  // Previews: ?preview=1 sends the shot itself until it has a small copy, then the copy. Saved only
  // for a shot of the client, only as a JPEG, by photographers / admins.
  const previewOf = (photo, deleted = false) => fetch(`${host}${shootApi}/image/${photo.id}?` + new URLSearchParams({
    name: photo.name, preview: '1', ...(deleted ? { deleted: '1' } : {}) }), { headers: { Authorization: photographer } });
  let previewReply = await previewOf(bad);
  assert.equal(previewReply.headers.get('x-preview'), 'none');
  assert.deepEqual(Buffer.from(await previewReply.arrayBuffer()), droppedBytes.get('IMG_0004.jpg'));
  const smallCopy = Buffer.concat([jpeg.subarray(0, -2), Buffer.from('preview'), Buffer.from([0xff, 0xd9])]);
  const putPreview = (name, bytes, token = photographer) => fetch(`${host}${api}/shoot-preview/${onSet.id}?` + new URLSearchParams({ name }), {
    method: 'POST', headers: { Authorization: token, 'Content-Type': 'image/jpeg' }, body: bytes });
  assert.equal((await putPreview(bad.name, smallCopy, cashier)).status, 403);
  assert.equal((await putPreview(bad.name, smallCopy, chooser.token)).status, 403);
  assert.equal((await putPreview(bad.name, Buffer.from('not a jpeg at all'))).status, 400);
  assert.equal((await putPreview('NOPE_0001.jpg', smallCopy)).status, 404);
  assert.equal((await putPreview('../IMG_0004.jpg', smallCopy)).status, 404);
  assert.equal((await putPreview(bad.name, smallCopy)).status, 200);
  previewReply = await previewOf(bad);
  assert.equal(previewReply.headers.get('x-preview'), 'yes');
  assert.deepEqual(Buffer.from(await previewReply.arrayBuffer()), smallCopy);
  assert.deepEqual(await shotImage(bad), droppedBytes.get('IMG_0004.jpg'), 'Without ?preview: the shot itself.');
  assert.ok(!(await shots()).photos.some((photo) => photo.name.startsWith('.')), 'The previews folder is not a shot.');
  // A shot change tells only the camera screens ("studioflow-camera"), not every station.
  const shotWatch = new AbortController();
  const readShotEvent = readRealtime(await fetch(host + '/api/realtime', { signal: shotWatch.signal }));
  const shotClient = await readShotEvent('PB_CONNECT');
  await send('/api/realtime', { method: 'POST', token: photographer, status: 204,
    body: { clientId: shotClient.clientId, subscriptions: ['studioflow-camera', 'studioflow-workflow'] } });
  gallery = await shootChange('delete', [bad, bad]);
  assert.deepEqual(await Promise.race([readShotEvent('studioflow-camera'), delay(4000, 'timeout', { ref: false })]), {});
  const workflowEvent = readShotEvent('studioflow-workflow').catch(() => 'closed');
  assert.equal(await Promise.race([workflowEvent, delay(1500, 'none', { ref: false })]), 'none', 'Deleting a shot does not reload every station.');
  shotWatch.abort();
  assert.deepEqual(gallery.moved, ['IMG_0004.jpg']);
  assert.ok(!gallery.photos.some((photo) => photo.name === 'IMG_0004.jpg'));
  assert.ok(!(await readdir(clientDir)).includes('IMG_0004.jpg'));
  assert.ok(!(await readdir(join(clientDir, 'RAW'))).includes('IMG_0004.CR3'), 'The RAW twin leaves with its JPEG.');
  assert.deepEqual(await readdir(join(clientDir, '_DELETED')), ['IMG_0004.jpg', 'RAW']);
  assert.deepEqual(await readdir(join(clientDir, '_DELETED', 'RAW')), ['IMG_0004.CR3']);
  const binned = shotNamed(gallery.deleted, 'IMG_0004.jpg');
  assert.deepEqual(await shotImage(binned, true), droppedBytes.get('IMG_0004.jpg'));
  previewReply = await previewOf(binned, true);
  assert.equal(previewReply.headers.get('x-preview'), 'yes', 'A deleted shot keeps its preview.');
  assert.deepEqual(Buffer.from(await previewReply.arrayBuffer()), smallCopy);
  await shootChange('delete', [bad], photographer, 404);
  // Restoring while a new shot took the name keeps both files.
  await writeFile(join(clientDir, 'IMG_0004.jpg'), jpeg);
  gallery = await shootChange('restore', [binned]);
  assert.deepEqual(gallery.moved, ['IMG_0004_2.jpg']);
  assert.deepEqual(gallery.deleted, []);
  assert.ok((await readdir(clientDir)).includes('IMG_0004.jpg') && (await readdir(clientDir)).includes('IMG_0004_2.jpg'));
  assert.deepEqual((await readdir(join(clientDir, 'RAW'))).filter((name) => name.startsWith('IMG_0004')), ['IMG_0004.CR3']);
  await rm(join(clientDir, 'IMG_0004.jpg'));
  gallery = await shots();
  await shootChange('delete', [shotNamed(gallery.photos, 'IMG_0004_2.jpg'), shotNamed(gallery.photos, 'fresh.jpg')]);
  assert.equal((await shots()).deleted.length, 2);

  // An import interrupted after the file was claimed finishes on the next scan.
  const staged = join(cameraDir, '.studioflow-importing', onSet.id);
  await mkdir(staged, { recursive: true });
  await writeFile(join(staged, 'interrupted.jpg'), shotBytes());
  await cameraApi('scan');
  assert.ok((await readdir(clientDir)).includes('interrupted.jpg'));
  // Ending the session flushes the last shot even before it settles.
  const large = Buffer.concat([jpeg.subarray(0, 4), randomBytes(2_500_000), Buffer.from([0xff, 0xd9])]);
  await drop('last.jpg', large, true);
  camState = await cameraApi('end', { registration: onSet.id });
  assert.equal(camState.client, null);
  assert.ok((await readdir(clientDir)).includes('last.jpg'));
  assert.equal(Buffer.compare(await readFile(join(clientDir, 'last.jpg')), large), 0);
  // Without a camera link photographers can still clean up the shots; once photography is done
  // (closed) the shots are fixed.
  assert.equal((await shots()).canEdit, true);
  await shoot(onSet, 'done_shooting');
  gallery = await shots();
  assert.equal(gallery.canEdit, false);
  assert.match(gallery.reason, /Photography for this client is done/);
  // Re-shoot: back on set before the Chooser starts, by any photographer or the admin; the reason is optional.
  const reshoot = (token, reason, status = 200) =>
    send(`${shootApi}/reshoot`, { method: 'POST', token, status, body: { reason } }).then((r) => r.payload);
  await reshoot(cashier, 'Eyes closed', 403);
  await reshoot(chooser.token, 'Eyes closed', 403);
  assert.equal((await reshoot(photographer, 'Eyes closed in most shots')).status, 'shooting');
  await reshoot(photographer, 'Again', 409);
  let reshot = (await send(records('registrations', onSet.id), { token: admin })).payload;
  assert.deepEqual([reshot.status, reshot.photo_status], ['shooting', 'pending_shoot']);
  assert.ok(!reshot.photography?.closed, 'A re-shot client is no longer closed: Done must not file them under the old day.');
  assert.deepEqual((await send(`${api}/chooser?q=${encodeURIComponent(onSet.student_id)}`, { token: chooser.token })).payload.items.map((item) => item.onFloor), [true],
    'A client back on set stays in the Chooser list, as still being shot.');
  assert.ok((await readdir(clientDir)).includes('IMG_0001.jpg'), 'The shots so far stay in the folder.');
  await send(records('registrations', onSet.id), { token: admin, method: 'PATCH', body: { photo_reshoots: [] }, status: 403 });
  await shoot(onSet, 'done_shooting');
  await reshoot(admin, 'Wrong attire');
  await shoot(onSet, 'done_shooting');
  reshot = (await send(records('registrations', onSet.id), { token: admin })).payload;
  assert.deepEqual(reshot.photo_reshoots.map((entry) => [entry.reason, entry.role]),
    [['Eyes closed in most shots', 'photographer'], ['Wrong attire', 'admin']]);
  const choosing = (await send(`${api}/chooser/${onSet.id}/open`, { token: chooser.token, method: 'POST' })).payload;
  // The Chooser has the client open: the shots are fixed now, for photographers and the admin.
  gallery = await shots();
  assert.equal(gallery.canEdit, false);
  // (Refused before the photo is even looked up.)
  await shootChange('delete', [{ id: 'any', name: 'IMG_0001.jpg' }], photographer, 409);
  await shootChange('restore', [{ id: 'any', name: 'fresh.jpg' }], admin, 409);
  const keptForChooser = choosing.photos.map((photo) => photo.name);
  for (const name of ['IMG_0001.jpg', 'IMG_0004.jpg', 'last.jpg']) assert.equal(keptForChooser.includes(name), name !== 'IMG_0004.jpg', name);
  assert.ok(!keptForChooser.includes('fresh.jpg') && !keptForChooser.includes('IMG_0004_2.jpg'), 'Deleted shots never reach the Chooser.');
  assert.deepEqual((await readdir(join(clientDir, '_DELETED'))).sort(), ['IMG_0004_2.jpg', 'RAW', 'fresh.jpg'].sort(),
    'Deleted shots stay on disk.');
  // A photographer may re-shoot at any time, also while the Chooser has the client open.
  assert.equal((await reshoot(photographer, 'While choosing')).status, 'shooting');
  await shoot(onSet, 'done_shooting');
  // Paid retake (admin only): after the Chooser picked, the client goes back to the photographers,
  // the saved selection is cleared and the files stay where they are.
  const retake = (token, reason, status = 200) =>
    send(`${shootApi}/retake`, { method: 'POST', token, status, body: { reason, paid: false } }).then((r) => r.payload);
  await retake(photographer, 'Paid retake', 403);
  await retake(admin, ' ', 400);
  await send(`${api}/chooser/${onSet.id}/confirm`, {
    token: chooser.token, method: 'POST', body: { version: choosing.version, requestId: randomUUID(), selected: [choosing.photos[0].id] },
  });
  const chooserItem = async () => (await send(`${api}/chooser?q=${encodeURIComponent(onSet.student_id)}`, { token: chooser.token }))
    .payload.items.find((item) => item.id === onSet.id);
  assert.equal((await chooserItem()).selectionState, 'completed');
  // Also after the client chose and production started: the choice stays, a framed order goes back
  // to In production.
  const chosenBefore = (await send(records('registrations', onSet.id), { token: admin })).payload.photo_selection;
  await send(`${api}/production-status`, { method: 'POST', token: admin, body: { ids: [onSet.id], status: 'framed' } });
  assert.equal((await reshoot(photographer, 'After choosing')).status, 'shooting');
  const reopenedOrder = (await send(records('registrations', onSet.id), { token: admin })).payload;
  assert.deepEqual([reopenedOrder.photo_status, reopenedOrder.framing_status], ['client_selected', 'in_production']);
  assert.deepEqual(reopenedOrder.photo_selection, chosenBefore, 'A re-shoot keeps what the client chose.');
  await shoot(onSet, 'done_shooting');
  assert.equal((await chooserItem()).selectionState, 'completed');
  assert.equal((await retake(admin, 'Paid retake: eyes closed')).status, 'shooting');
  assert.equal((await chooserItem()).onFloor, true, 'After a paid retake the client is back on the floor (still in the Chooser, being shot).');
  const retaken = (await send(records('registrations', onSet.id), { token: admin })).payload;
  assert.deepEqual([retaken.status, retaken.photo_status], ['shooting', 'pending_shoot']);
  const lastLog = retaken.photo_reshoots.at(-1);
  assert.deepEqual([lastLog.kind, lastLog.reason, lastLog.had_selection], ['paid_retake', 'Paid retake: eyes closed', true]);
  await retake(admin, 'Again', 409);
  await shoot(onSet, 'done_shooting');
  assert.equal((await chooserItem()).selectionState, 'awaiting', 'The Chooser picks again after the retake.');
  await drop('next-client.jpg');
  camState = await cameraApi('scan');
  assert.equal(camState.waiting, 2, 'Without a linked client nothing is moved.');
  // The laptop's Photo Sender reports through a status file in the watch folder. Its age
  // comes from the file time on the server, and it is never taken as a photo.
  assert.equal(camState.sender, null, 'No sender writes into this folder yet.');
  const senderStatus = join(cameraDir, '.studioflow-sender.json');
  await writeFile(senderStatus, JSON.stringify({ host: 'BOOTH2', source: 'C:\\EOS_Out', waiting: 3, lastSentName: 'IMG_9.JPG', lastSentSecondsAgo: 40, error: '' }));
  camState = await cameraApi('scan');
  assert.equal(camState.waiting, 2, 'The status file is not a waiting photo.');
  assert.deepEqual({ ...camState.sender, seenAgo: camState.sender.seenAgo < 10, lastSentAgo: camState.sender.lastSentAgo >= 40 },
    { host: 'BOOTH2', source: 'C:\\EOS_Out', seenAgo: true, lastSentName: 'IMG_9.JPG', lastSentAgo: true, waiting: 3, error: '', via: 'share', review: {}, unsent: {} });
  const quiet = new Date(Date.now() - 5 * 60_000);
  await utimes(senderStatus, quiet, quiet);
  assert.ok((await cameraApi('scan')).sender.seenAgo >= 290, 'A sender that stopped writing shows as not heard from.');
  await writeFile(senderStatus, '{ broken');
  assert.deepEqual((await cameraApi('scan')).sender.waiting, null, 'A half-written status file is read as unknown.');
  await rm(senderStatus);
  // Uploads (Auto-send on the Photo Floor page) need a photographer's or admin's login and say when the
  // shot was taken; the installed Photo Sender and its camera keys are gone.
  const senderApi = `${api}/camera-sender/${camera.id}`;
  for (const path of ['/key', '/key/reset']) await send(senderApi + path, { token: admin, status: 404 });
  const upload = (name, headers = {}, token = photographer) => fetch(`${host}${senderApi}/upload?name=${encodeURIComponent(name)}`, {
    method: 'POST', body: png, headers: { ...(token ? { Authorization: token } : {}), 'X-Upload-Id': 'upload-' + randomUUID(), 'Content-Type': 'application/octet-stream', ...headers },
  }).then(async (response) => ({ status: response.status, payload: await response.json() }));
  const now = { 'X-Shot-Time': String(Date.now()), 'X-Sender-Now': String(Date.now()) };
  assert.equal((await upload('sent.png', { ...now, 'X-Camera-Key': 'x'.repeat(40) }, '')).status, 401, 'A camera key no longer opens the upload.');
  assert.equal((await upload('sent.png', now, cashier)).status, 403);
  assert.equal((await upload('sent.png')).status, 400, 'An upload without the shot time is refused.');
  assert.equal((await upload('..\\sent.png', now)).status, 400);
  assert.equal((await send(records('camera_stations', camera.id), { token: admin })).payload.sender_key, undefined);
  const beat = await send(senderApi + '/status', { method: 'POST', token: photographer, body: { host: 'LAPTOP1', source: 'C:\\EOS_Out', waiting: 0, via: 'upload' } });
  assert.equal(beat.status, 200);
  camState = await cameraApi('scan');
  assert.deepEqual([camState.sender.host, camState.sender.via], ['LAPTOP1', 'browser'], 'Every sender is the Photo Floor page now.');
  await rm(join(cameraDir, '.studioflow-sender.json'));
  assert.equal((await cameraApi('scan')).waiting, 2);
  assert.deepEqual((await send(api + '/camera/browse?path=' + encodeURIComponent(home), { token: photographer })).payload.folders
    .map((folder) => folder.name).includes('camera'), true);
  await send(records('camera_stations', camera.id), { token: photographer, method: 'DELETE', status: 404 });

  await t.test('multi-photographer orders wait for both cameras in either completion order', async () => {
    const primaryAccount = (await login('photographer', 'password123')).record;
    const familyAccount = await createStaff('familyphotographer', 'photographer');
    const familyDir = join(home, 'family-camera');
    await mkdir(familyDir);
    const familyCamera = await create('camera_stations', { ...booth, name: 'Family Booth', watch_folder: familyDir });
    const family = await create('catalog_items', {
      name: 'Family Picture', category: 'other', amount: 300, is_active: true, required_photographers: [familyAccount.id],
    });
    const familyAddOn = (await send(records('add_ons') + '?filter=' + encodeURIComponent(`catalog_item = "${family.id}"`),
      { token: admin })).payload.items[0];
    const portraitPackage = await create('packages', {
      code: 'FAMILY', name: 'Family Package', amount: 1300, is_active: true, revenue_category: 'studio',
      structure: { inclusions: [{ type: 'item', id: family.id, qty: 1 }], freebies: [family.id] },
    });
    const primary = { id: primaryAccount.id, token: photographer, camera, dir: cameraDir };
    const second = { ...familyAccount, camera: familyCamera, dir: familyDir };
    const read = async (student) => (await registrations(student)).payload;
    const act = (student, actor, action, taskId, status = 200, fields = {}) => send(`${api}/photography/${student.id}/${action}`, {
      method: 'POST', token: actor.token || actor, status, body: { taskId, cameraId: actor.camera?.id, ...fields },
    });
    const scan = (actor, action = 'scan', status = 200) => send(`${api}/camera/${actor.camera.id}/${action}`,
      { method: 'POST', token: actor.token, status }).then((result) => result.payload);
    const shootImage = async (actor, name, bytes = shotBytes(), fresh = false) => {
      const path = join(actor.dir, name);
      await writeFile(path, bytes);
      if (!fresh) await utimes(path, settled, settled);
    };
    const finish = async (student, actor, taskId) => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const state = await scan(actor);
        if (!state.client) return (await read(student)).photography.tasks.find((task) => task.id === taskId);
        await delay(500);
      }
      assert.fail('The linked camera did not finish syncing.');
    };
    const inChooser = async (student) => (await list(student.student_id)).filter((item) => item.id === student.id && !item.onFloor).length; // photographed (clients still on the floor show too, as being shot)

    for (const familyFirst of [false, true]) {
      // The second order references the same item as an inclusion, freebie and add-on.
      const student = await register(familyFirst ? portraitPackage : standard, [{ id: familyAddOn.id }]);
      await pay(student, familyFirst ? 1600 : 1300);
      const { tasks } = (await read(student)).photography;
      assert.deepEqual(tasks.map((task) => task.name), ['Graduation Portrait', 'Family Picture']);
      const familyTask = tasks[1].id;
      await act(student, primary, 'start', familyTask, 403);
      await shoot(student, 'done_shooting', 400);
      await act(student, primary, 'start', 'primary');
      await shoot(student, 'done_shooting', 403);
      await act(student, second, 'start', familyTask);
      await act(student, primary, 'done', familyTask, 403);
      // An assigned session ends only through Mark Done, whoever asks.
      await scan({ ...primary, camera: familyCamera }, 'end', 409);
      const [first, last] = familyFirst ? [second, primary] : [primary, second];
      const [firstTask, lastTask] = familyFirst ? [familyTask, 'primary'] : ['primary', familyTask];
      await shootImage(first, 'SAME_001.jpg', jpeg);
      await scan(first);
      assert.equal((await act(student, first, 'done', firstTask)).payload.syncing, true);
      assert.equal(await inChooser(student), 0);
      const firstCompleted = await finish(student, first, firstTask);
      assert.equal(firstCompleted.status, 'completed');
      assert.equal(firstCompleted.photographerId, first.id);
      assert.ok(firstCompleted.completedAt);
      assert.equal((await scan(last)).client.id, student.id, 'The other camera stays linked.');
      assert.equal((await read(student)).status, 'shooting');
      assert.equal(await inChooser(student), 0);
      const familyBytes = Buffer.concat([jpeg.subarray(0, -2), Buffer.from([1, 2, 3, 0xff, 0xd9])]);
      await act(student, last, 'done', lastTask);
      if (familyFirst) {
        const offline = last.dir + '-offline';
        await rename(last.dir, offline);
        try {
          const unavailable = await scan(last);
          assert.match(unavailable.lastError, /camera folder cannot be read/i);
          assert.equal(unavailable.client.id, student.id);
          assert.equal(await inChooser(student), 0);
        } finally {
          await rename(offline, last.dir);
        }
      }
      await shootImage(last, 'SAME_001.jpg', familyBytes, true);
      assert.equal((await scan(last)).finishing, true);
      assert.equal(await inChooser(student), 0);
      const lastCompleted = await finish(student, last, lastTask);
      assert.equal(lastCompleted.status, 'completed');
      assert.equal((await read(student)).status, 'done_shooting');
      assert.equal(await inChooser(student), 1);
      assert.equal((await act(student, last, 'done', lastTask)).payload.official, true);
      const dir = await folder(student);
      const shots = (await readdir(dir)).filter((name) => name.endsWith('-SAME_001.jpg'));
      assert.equal(shots.length, 2);
      assert.deepEqual(await readFile(join(dir, shots.find((name) => name.startsWith(`sf-${lastTask}-${last.id}-`)))), familyBytes);
      assert.deepEqual(await readFile(join(dir, shots.find((name) => name.startsWith(`sf-${firstTask}-${first.id}-`)))), jpeg);
      const duplicate = shots.find((name) => name.startsWith(`sf-${firstTask}-${first.id}-`));
      const retryDir = join(first.dir, '.studioflow-importing', student.id);
      await mkdir(retryDir, { recursive: true });
      await writeFile(join(retryDir, duplicate), jpeg);
      await scan(first);
      assert.deepEqual((await readdir(dir)).filter((name) => name.endsWith('-SAME_001.jpg')), shots, 'Replaying a staged import preserves its filename.');

      if (!familyFirst) {
        // Re-shoot one session: only that session goes back to its photographer; the order
        // leaves the Chooser list until every session is done again.
        const reshootTask = (actor, taskId, status = 200) => send(`${api}/shoot/${student.id}/reshoot`, {
          method: 'POST', token: actor.token || actor, status, body: { reason: 'Eyes closed', taskId },
        }).then((result) => result.payload);
        await reshootTask(chooser, familyTask, 403);
        assert.equal((await reshootTask(second, familyTask)).status, 'shooting');
        assert.deepEqual((await read(student)).photography.tasks.map((task) => task.status), ['completed', 'pending']);
        assert.equal(await inChooser(student), 0);
        await reshootTask(second, familyTask, 409);
        // The Photo Floor is shared: another photographer may reopen this session too.
        await reshootTask(second, 'primary');
        assert.deepEqual((await read(student)).photography.tasks.map((task) => task.status), ['pending', 'pending']);
        for (const [actor, taskId] of [[second, familyTask], [primary, 'primary']]) {
          await act(student, actor, 'start', taskId);
          await shootImage(actor, 'RESHOOT_001.jpg');
          await scan(actor);
          await act(student, actor, 'done', taskId);
          assert.equal((await finish(student, actor, taskId)).status, 'completed');
        }
        assert.equal((await read(student)).status, 'done_shooting');
        assert.equal(await inChooser(student), 1);
        assert.equal((await readdir(dir)).filter((name) => name.endsWith('-RESHOOT_001.jpg')).length, 2);
        // The Photo Floor's Re-shoot names no session: every finished one reopens.
        assert.equal((await reshootTask(primary, undefined)).status, 'shooting');
        assert.deepEqual((await read(student)).photography.tasks.map((task) => task.status), ['pending', 'pending']);
        await send(`${api}/photography-done/${student.id}`, { method: 'POST', token: admin, body: { done: true, force: true, reason: "No shots taken" } });
        assert.equal((await read(student)).status, 'done_shooting');
        const log = (await send(records('registrations', student.id), { token: admin })).payload.photo_reshoots;
        assert.deepEqual(log.map((entry) => [entry.task_name, entry.role]), [['Family Picture', 'photographer'], ['Graduation Portrait', 'photographer'], [undefined, 'photographer']]);
      }
    }

    const late = await register(standard);
    await pay(late, 1000);
    await shoot(late, 'shooting');
    await shoot(late, 'done_shooting');
    assert.equal(await inChooser(late), 1);
    const lateFolder = await folder(late);
    await writeFile(join(lateFolder, 'original.jpg'), jpeg);
    const lateGallery = `${api}/chooser/${late.id}`;
    const openLate = () => send(lateGallery + '/open', { token: chooser.token, method: 'POST' }).then((result) => result.payload);
    const confirmLate = (gallery) => send(lateGallery + '/confirm', {
      token: chooser.token, method: 'POST',
      body: { version: gallery.version, requestId: randomUUID(), selected: gallery.photos.map((photo) => photo.id) },
    });
    await confirmLate(await openLate());
    await registrations(late, cashier, { add_ons: [{ id: familyAddOn.id }] });
    const latePlan = (await read(late)).photography;
    assert.equal(latePlan.tasks[0].status, 'completed');
    assert.equal(latePlan.tasks[0].photographerId, primary.id);
    assert.equal(await inChooser(late), 0);
    await act(late, second, 'reassign', latePlan.tasks[1].id, 403, { photographerId: primary.id });
    await act(late, admin, 'reassign', latePlan.tasks[1].id, 200, { photographerId: primary.id });
    await registrations(late, admin, { add_ons: [] });
    const removed = (await read(late)).photography.tasks[1];
    assert.ok(removed.removedAt);
    assert.equal(removed.assignments[0].to, primary.id);
    assert.equal(await inChooser(late), 1, 'Removing an outstanding line restores chooser eligibility.');
    await registrations(late, cashier, { add_ons: [{ id: familyAddOn.id }] });
    const reinstated = (await read(late)).photography.tasks.find((task) => task.name === 'Family Picture' && !task.removedAt);
    await act(late, second, 'start', reinstated.id);
    await shootImage(second, 'late-family.jpg');
    await scan(second);
    await act(late, second, 'done', reinstated.id);
    await finish(late, second, reinstated.id);
    const afterLate = await browse({ q: late.student_id, done: 'not_selected' });
    assert.equal(afterLate.items.find((item) => item.id === late.id).selectionState, 'needs_review');
    const updatedGallery = await openLate();
    assert.ok(updatedGallery.photos.find((photo) => photo.name === 'original.jpg').selected);
    await confirmLate(updatedGallery);
    assert.ok(ids(await browse({ q: late.student_id, done: 'selected' })).includes(late.id));

    const midShoot = await register(standard);
    await pay(midShoot, 1000);
    await shoot(midShoot, 'shooting');
    await cameraApi('start', { registration: midShoot.id });
    await shootImage(primary, 'legacy-primary.jpg');
    await scan(primary);
    // An item needing a photographer, added mid-shoot, never takes over the camera on the client.
    await registrations(midShoot, cashier, { add_ons: [{ id: familyAddOn.id }] });
    const midShootTasks = (await read(midShoot)).photography.tasks;
    assert.deepEqual([midShootTasks[0].photographerId, midShootTasks[0].status], ['', 'pending']);
    assert.equal((await scan(primary)).taskId, '');
    const nextClient = await register(standard);
    await pay(nextClient, 1000);
    await cameraApi('start', { registration: nextClient.id });
    await cameraApi('end');
    await send(`${api}/photography-done/${midShoot.id}`, { method: 'POST', token: primary.token, body: { done: true, force: true, reason: "No shots taken" } });
    const midShootDone = await read(midShoot);
    assert.equal(midShootDone.status, 'done_shooting');
    assert.ok(midShootDone.photography.tasks.every((task) => task.status === 'completed'));
    assert.equal(await inChooser(midShoot), 1);

    const together = await register(standard, [{ id: familyAddOn.id }]);
    await pay(together, 1300);
    const togetherTask = (await read(together)).photography.tasks[1].id;
    await act(together, primary, 'start', 'primary');
    await act(together, second, 'start', togetherTask);
    await shootImage(primary, 'concurrent-primary.jpg');
    await shootImage(second, 'concurrent-family.jpg');
    await scan(primary);
    await scan(second);
    await Promise.all([act(together, primary, 'done', 'primary'), act(together, second, 'done', togetherTask)]);
    await Promise.all([finish(together, primary, 'primary'), finish(together, second, togetherTask)]);
    assert.equal(await inChooser(together), 1, 'Concurrent camera finalization releases one order.');

    await patchCatalog('catalog_items', family, { required_photographers: [primary.id, second.id] });
    const both = await register(standard, [{ id: familyAddOn.id }]);
    assert.deepEqual((await read(both)).photography.tasks.map((task) => task.photographerId), ['', primary.id, second.id]);
    assert.equal((await read(midShoot)).photography.tasks.length, 2, 'Catalog edits never add tasks to earlier sales.');
  });

  // MUA note: the preferred-look choices are retired, but the optional note remains.
  const lookPackage = await create('packages', {
    code: 'LOOK', name: 'Look Portrait', amount: 1000, is_active: true, requires_mua: true, revenue_category: 'mua',
  });
  const lookAddOn = await create('add_ons', {
    code: 'LOOK-ADD', name: 'Look grooming', amount: 100, is_active: true, revenue_category: 'mua', requires_mua: true,
  });
  assert.ok((await register(lookPackage, [], 400, { makeup_look_note: 'x'.repeat(201) })).data.makeup_look_note);
  const lookClient = await register(lookPackage, [], 200, { makeup_look: 'grooming', makeup_look_note: '  no lipstick  ' });
  assert.deepEqual([lookClient.makeup_look, lookClient.makeup_look_note], ['', 'no lipstick']);
  // No makeup in the order: the note is not kept.
  const noMakeup = await register(standard, [], 200, { makeup_look: 'full', makeup_look_note: 'ignored' });
  assert.deepEqual([noMakeup.makeup_look, noMakeup.makeup_look_note], ['', '']);
  // An MUA add-on keeps its optional note without a preferred-look choice.
  const addOnNote = await register(standard, [{ id: lookAddOn.id }], 200, { makeup_look: '', makeup_look_note: 'sensitive skin' });
  assert.equal(addOnNote.makeup_look_note, 'sensitive skin');
  // The MUA station shows the note and no preferred look.
  await pay(lookClient, 1000);
  const lookRow = (await queue(artists[1])).find((row) => row.id === lookClient.id);
  assert.deepEqual([lookRow.look, lookRow.lookNote], ['', 'no lipstick']);
  // Historical client-type look settings remain readable, but no longer gate registration.
  await patchCatalog('organizations', school, { makeup_look_off: true });
  const skipped = await register(lookPackage, [], 200, { makeup_look: '' });
  assert.equal((await register(lookPackage, [], 200, { makeup_look: 'full' })).makeup_look, '');
  await patchCatalog('organizations', school, { makeup_look_off: false });
  // Switched off for all school clients.
  const studioSettings = (await send(records('studio_settings'))).payload.items[0];
  assert.deepEqual([studioSettings.makeup_look_school, studioSettings.makeup_look_walkin], [true, true], 'On after the upgrade.');
  await send(records('studio_settings', studioSettings.id), { token: cashier, method: 'PATCH', body: { makeup_look_school: false }, status: 404 });
  await send(records('studio_settings', studioSettings.id), { token: admin, method: 'PATCH', body: { makeup_look_school: false } });
  await register(lookPackage, [], 200, { makeup_look: '' });
  await send(records('studio_settings', studioSettings.id), { token: admin, method: 'PATCH', body: { makeup_look_school: true } });
  // Admin can set or clear it in Edit Client; only known looks; other stations can't change it.
  assert.equal((await registrations(skipped, admin, { makeup_look: 'light', makeup_look_note: ' sensitive skin ' })).payload.makeup_look_note, 'sensitive skin');
  await registrations(skipped, admin, { makeup_look: 'glam' }, 400);
  assert.equal((await registrations(skipped, admin, { makeup_look: '' })).payload.makeup_look, '');
  await registrations(skipped, cashier, { makeup_look: 'full' }, 403);

  // Concurrent registration consumes no numbers. Concurrent first payments allocate both sequences.
  const together = await Promise.all(Array.from({ length: 6 }, () => register(standard)));
  assert.ok(together.every((student) => none(student.job_order_no) === null && none(student.queue_number) === null));
  const concurrentPayments = await Promise.all(together.map((student) => pay(student, 1000)));
  const concurrentPaid = await Promise.all(together.map(async (student) => (await registrations(student)).payload));
  const numbers = concurrentPaid.map((student) => student.job_order_no);
  assert.equal(new Set(numbers).size, numbers.length, numbers.join(', '));
  assert.deepEqual(numbers.map(Number).sort((a, b) => a - b),
    Array.from({ length: 6 }, (_, index) => Math.min(...numbers.map(Number)) + index), 'Numbers are consecutive.');
  const queues = concurrentPaid.map((student) => student.queue_number);
  assert.ok(queues.every((number) => number > 0));
  assert.equal(new Set(concurrentPaid.map((student) => student.queue_issued_at.slice(0, 10) + '/' + student.queue_number)).size, together.length);
  const indexDb = new DatabaseSync(join(data, 'data.db'), { readOnly: true });
  try {
    assert.ok(indexDb.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_registration_job_order_no'").get(), 'Unique job order index');
  } finally { indexDb.close(); }

  // PDF copies of the paperwork go to <client folder>/RECEIPTS, under names taken from the database.
  const docsClient = concurrentPaid[0];
  const docsPayment = concurrentPayments[0];
  const pdf = (text) => new Blob([Buffer.from('%PDF-1.4\n' + text + '\n%%EOF')], { type: 'application/pdf' });
  const documents = (student, files, token = cashier, status = 200) => {
    const form = new FormData();
    for (const [name, blob] of files) form.append('files', blob, name);
    return send(`${api}/registrations/${student.id}/documents`, { method: 'POST', token, body: form, status }).then((r) => r.payload);
  };
  const jobPdf = `JO-${docsClient.job_order_no}.pdf`;
  const receiptPdf = `${docsPayment.receipt_no}.pdf`;
  const saved = await documents(docsClient, [[jobPdf, pdf('job order v1')], [receiptPdf, pdf('receipt')]]);
  assert.deepEqual(saved.saved, [jobPdf, receiptPdf]);
  const receiptsDir = join(clientFolder(docsClient), 'RECEIPTS');
  assert.deepEqual((await readdir(receiptsDir)).sort(), [jobPdf, receiptPdf].sort());
  // A later save replaces the copy (e.g. the job order after a cancel, with its stamp).
  await documents(docsClient, [[jobPdf, pdf('job order v2')]], admin);
  assert.match(await readFile(join(receiptsDir, jobPdf), 'utf8'), /job order v2/);
  assert.deepEqual((await readdir(receiptsDir)).sort(), [jobPdf, receiptPdf].sort(), 'No temporary files are left behind.');
  // Only this job order's own documents, only PDFs, only cashier / admin, and only once there is a folder.
  await documents(docsClient, [['JO-99999.pdf', pdf('other')]], cashier, 400);
  await documents(docsClient, [['../../escape.pdf', pdf('escape')]], cashier, 400);
  await documents(docsClient, [[jobPdf, pdf('fine')], [receiptPdf, new Blob(['not a pdf'])]], cashier, 400);
  assert.match(await readFile(join(receiptsDir, jobPdf), 'utf8'), /job order v2/, 'A rejected request writes nothing.');
  await documents(docsClient, [[jobPdf, pdf('x')]], photographer, 403);
  await documents(await register(standard), [['JO-00000.pdf', pdf('unpaid')]], cashier, 409);

  // Financial tests use the same implementation as Analytics and the workbooks, with real PocketBase records.
  const vite = await (await import('vite')).createServer({
    root: repo, configFile: false, appType: 'custom', cacheDir: join(home, 'vite-test-cache'),
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false },
  });
  t.after(() => vite.close());
  await t.test('items added after a payment show on the next receipt', async () => {
    const { paymentAdditions } = await vite.ssrLoadModule('/src/features/receipts/receiptData.ts');
    const order = (await registrations(pickup)).payload;
    const payments = (await send(records('payments') + '?sort=created&filter=' + encodeURIComponent(`registration="${pickup.id}"`), { token: admin })).payload.items;
    const data = { registration: order, payments, refunds: [], terms: [] };
    assert.deepEqual(payments.map((payment) => paymentAdditions(data, payment)),
      [[], ['Pickup frame ₱250.00']]);
  });
  await t.test('revenue allocation and managed MUA queue', async () => {
    const { buildAudit } = await vite.ssrLoadModule('/src/features/admin/auditData.ts');
    const { buildAuditWorkbook } = await vite.ssrLoadModule('/src/features/admin/auditWorkbook.ts');
    const { buildStudentWorkbook } = await vite.ssrLoadModule('/src/features/admin/studentExcel.ts');
    const { receiptRevenueLine, orderExtras, orderMuaExtras, orderPartsLine, orderDiscountCell, paymentDiscount, jobOrderAdjustments } = await vite.ssrLoadModule('/src/features/receipts/receiptData.ts');
    const { registrationAddOns } = await vite.ssrLoadModule('/src/features/registration/registrationAddOns.ts');
    const { buildRegistrationsCsv } = await vite.ssrLoadModule('/src/utils/csv.ts');
    // The stations' search: a number on its own is that whole number (priority or job order), not any
    // client whose text holds the digits.
    const { matchesClientSearch } = await vite.ssrLoadModule('/src/utils/clientSearch.ts');
    const searchable = (queue_number, job_order_no, section) => ({ queue_number, job_order_no, section, family_name: 'TEST', given_name: 'A', student_id: '2021-55' });
    const searched = [searchable(1, '00001', '4A'), searchable(10, '00010', '4B'), searchable(3, '00003', '41A')]
      .filter((reg) => matchesClientSearch(reg, '1')).map((reg) => reg.queue_number);
    assert.deepEqual(searched, [1], '"1" is priority 1 or job order 00001, not #10, 00010 or section 41A.');
    assert.equal(matchesClientSearch(searchable(10, '00010', '4B'), '00010'), true);
    assert.equal(matchesClientSearch(searchable(3, '00003', '41A'), '41a'), true, 'Letters and numbers together still search the text.');
    assert.equal(matchesClientSearch(searchable(3, '00003', '41A'), '#3'), true);
    assert.equal(matchesClientSearch(searchable(3, '00003', '41A'), '2021'), true, 'A student ID starting with the number.');
    const studio = await create('packages', {
      code: 'STUDIO-1500', name: 'Portrait', amount: 1500, is_active: true, revenue_category: 'studio',
    });
    const pureMua = await create('packages', {
      code: 'MUA-300', name: 'Makeup session', amount: 300, is_active: true, requires_mua: true, revenue_category: 'mua',
    });
    const muaAddOn = await create('add_ons', {
      code: 'MUA-300', name: 'Makeup session', amount: 300, is_active: true, requires_mua: true,
      revenue_category: 'mua',
    });
    const groomingAddOn = await create('add_ons', {
      code: 'MUA-150', name: 'Grooming session', amount: 150, is_active: true, requires_mua: true,
      revenue_category: 'mua',
    });
    const recordsFor = async (collection, job) => (await send(
      records(collection) + '?filter=' + encodeURIComponent(`registration = "${job.id}"`), { token: admin },
    )).payload.items;
    const auditFor = async (job) => {
      const current = (await registrations(job)).payload;
      return buildAudit([current], await recordsFor('payments', job), await recordsFor('refunds', job));
    };

    const wardrobeFields = {
      name: 'Wardrobe', amount: 50, is_active: true, client_kind: 'school',
      revenue_category: 'mua', default_when_no_mua: true,
    };
    const wardrobe = await create('add_ons', { ...wardrobeFields, code: 'WARDROBE' });
    await send(records('add_ons'), {
      method: 'POST', token: admin, status: 400, body: { ...wardrobeFields, code: 'OVERLAP', client_kind: 'both' },
    });
    await send(records('add_ons', groomingAddOn.id), {
      method: 'PATCH', token: admin, status: 400, body: { default_when_no_mua: true },
    });
    // The automatic add-on may be Studio money too (Wardrobe is: it is not MUA); a blank revenue type is refused.
    await create('add_ons', { ...wardrobeFields, code: 'STUDIO-DEFAULT', is_active: false, revenue_category: 'studio' });
    await send(records('add_ons'), { method: 'POST', token: admin, status: 400, body: { ...wardrobeFields, code: 'NO-TYPE', is_active: false, revenue_category: '' } });
    const walkinDefault = await create('add_ons', { ...wardrobeFields, code: 'WALK-WARDROBE', amount: 65, client_kind: 'walkin' });
    await patchCatalog('studio_settings', settings, { walkin_enabled: true });
    const walkinWithDefault = await walkIn({ no_mua_default_quote: walkinDefault.id + ':6500' });
    assert.deepEqual(walkinWithDefault.add_ons.map(({ id, amount }) => [id, amount]), [[walkinDefault.id, 65]]);
    await patchCatalog('studio_settings', settings, { walkin_enabled: false });
    const catalog = (await send(api + '/registration-catalog')).payload;
    const offered = catalog.addOns.filter((item) => item.client_kind !== 'walkin');
    const portrait = catalog.packages.find((item) => item.id === studio.id);
    const muaPortrait = catalog.packages.find((item) => item.id === pureMua.id);
    const preview = (selections, pkg = portrait) => {
      const { defaultAddOn, totalAmount } = registrationAddOns(pkg, offered, selections);
      return [defaultAddOn?.id, totalAmount];
    };
    assert.deepEqual(preview([]), [wardrobe.id, 1550]);
    assert.deepEqual(preview([groomingAddOn.id]), [undefined, 1650]);
    assert.deepEqual(preview([]), [wardrobe.id, 1550]);
    assert.deepEqual(preview([], muaPortrait), [undefined, 300]);
    assert.deepEqual(preview([wardrobe.id, wardrobe.id]), [wardrobe.id, 1550]);

    const included = await register(studio, [{ id: wardrobe.id, amount: 0 }], 200, {
      no_mua_default_quote: wardrobe.id + ':5000',
    });
    // Wardrobe is a shared MUA charge: money for the MUA team, not a service an artist completes.
    assert.deepEqual([included.total_amount, included.balance, included.makeup_service], [1550, 1550, '']);
    assert.deepEqual(included.add_ons, [{
      id: wardrobe.id, code: 'WARDROBE', name: 'Wardrobe', amount: 50, revenue_category: 'mua', studio_share: 0, auto_applied: true,
    }]);
    assert.deepEqual((await register(pureMua, [], 200, { no_mua_default_quote: 'none' })).add_ons, []);
    const withGrooming = await register(studio, [{ id: groomingAddOn.id }, { id: wardrobe.id }], 200, {
      no_mua_default_quote: 'none',
    });
    assert.deepEqual(withGrooming.add_ons.map((item) => item.id), [groomingAddOn.id]);
    await patchCatalog('add_ons', wardrobe, { amount: 75 });
    await register(studio, [], 400, { no_mua_default_quote: wardrobe.id + ':5000' });
    assert.equal((await register(studio)).total_amount, 1575);
    await patchCatalog('add_ons', wardrobe, { is_active: false });
    assert.equal((await register(studio, [], 200, { no_mua_default_quote: 'none' })).total_amount, 1500);
    await patchCatalog('add_ons', walkinDefault, { is_active: false });
    const discount = (job, percentage, status = 200) => send(api + '/registrations/' + job.id + '/discount', {
      method: 'POST', token: cashier, status, body: { percentage, reason: 'Student Council Officer' },
    }).then(({ payload }) => payload);
    const complimentary = await register(studio);
    const complimentarySettled = await discount(complimentary, 100);
    assert.deepEqual([complimentarySettled.paid_amount, complimentarySettled.balance, complimentarySettled.payment_status], [0, 0, 'fully_paid']);
    assert.ok(complimentarySettled.job_order_no && complimentarySettled.queue_number);
    assert.equal((await discount(complimentary, 100)).revenue_discount.at, complimentarySettled.revenue_discount.at);
    assert.equal((await recordsFor('payments', complimentary)).length, 0);
    const complimentaryAudit = await auditFor(complimentary);
    assert.equal(complimentaryAudit.totals.analyticsCollected, 1500);
    // A 100% discount: no Studio revenue (cash), the whole charge is the group's discount.
    assert.deepEqual(['collected', 'discount', 'balance'].map((key) => complimentaryAudit.byPackage.find((group) => group.key === studio.id)[key]), [0, 1500, 0]);
    await send(`${api}/registrations/${complimentary.id}/cancel`, {
      method: 'POST', token: admin, body: { reason: 'Client postponed' },
    });
    assert.equal((await auditFor(complimentary)).totals.analyticsCollected, 0);
    const restoredComplimentary = (await send(`${api}/registrations/${complimentary.id}/restore`, { method: 'POST', token: admin })).payload;
    assert.equal(restoredComplimentary.queue_number, complimentarySettled.queue_number);
    await shoot(complimentary, 'shooting');
    await shoot(complimentary, 'done_shooting');
    const half = await register(studio);
    const partial = await discount(half, 50);
    assert.deepEqual([partial.paid_amount, partial.balance, partial.payment_status], [0, 750, 'downpayment']);
    assert.equal((await auditFor(half)).totals.analyticsCollected, 750);
    await pay(half, 750);
    const halfAudit = (await auditFor(half)).totals;
    assert.deepEqual([halfAudit.analyticsCollected, halfAudit.netCollections, halfAudit.discountCredits], [1500, 750, 750]);
    await discount(half, 100, 409);
    await discount(half, 0, 409);
    assert.equal((await auditFor(half)).totals.discountCredits, 750);
    const defaultArtist = await createStaff('defaultartist', 'mua');
    const wardrobePayment = await pay(included, 1550);
    const includedPaid = (await registrations(included, cashier)).payload;
    assert.equal(includedPaid.total_amount, 1550);
    assert.equal(includedPaid.balance, 0);
    assert.ok(includedPaid.queue_number > 0, 'A shared MUA charge does not hold the client at the MUA station.');
    assert.equal((await queue(defaultArtist)).some((row) => row.id === included.id), false);
    assert.equal((await send(api + '/makeup?completed=0', { token: admin })).payload.some((row) => row.id === included.id), false);
    await send(api + '/makeup-completed?date=2026-02-30', { token: admin, status: 400 });
    // MUA charges print in their own section: the studio collects them and pays the MUA team.
    assert.deepEqual([orderExtras(includedPaid), orderMuaExtras(includedPaid)], [[], [['Wardrobe', 50]]]);
    assert.equal(orderPartsLine(includedPaid), 'Studio ₱1,500.00 · MUA services ₱50.00 (paid to the MUA team)');
    assert.equal(wardrobePayment.balance_before, 1550);
    assert.deepEqual((await auditFor(included)).totals.revenue, { studio: 1500, mua: 50, unallocated: 0 });
    const includedReport = (await send(api + '/student-excel', { token: admin })).payload;
    assert.equal(includedReport.rows.find((row) => row.jobOrder === includedPaid.job_order_no).addOns[wardrobe.id], 5000);
    // The master Excel's MUA pages list it as the team's shared money, never credited to one artist.
    assert.deepEqual(includedReport.mua.shared.filter((line) => line.jobId === included.id).map((line) => [line.item, line.amount, line.paidInFull]),
      [['Wardrobe', 50, true]]);
    assert.equal(includedReport.mua.lines.some((line) => line.jobId === included.id), false);
    const today = studioDate(new Date().toISOString());
    const todayPayouts = (await send(`${api}/mua-payouts?from=${today}&to=${today}`, { token: admin })).payload;
    assert.ok(todayPayouts.shared.some((line) => line.jobId === included.id && line.amount === 50));
    await send(`${api}/mua-payouts?from=${today}&to=2000-01-01`, { token: admin, status: 400 });
    await send(`${api}/mua-payouts?from=${today}&to=${today}`, { token: cashier, status: 403 });

    // Catalog price determines new earnings, including three separately completed purchases.
    const rateArtist = await createStaff('earningsartist', 'mua');
    const rateAddOn = await create('add_ons', {
      code: 'IND-MAKEUP', name: 'Catalog Makeup', amount: 200, revenue_category: 'mua', is_active: true,
    });
    assert.equal((await register(studio, [{ id: rateAddOn.id }])).makeup_service, '',
      'MUA revenue classification alone does not activate the queue.');
    await send(records('add_ons', rateAddOn.id), { token: admin, method: 'PATCH', status: 400,
      body: { requires_mua: true, revenue_category: 'studio' } });
    await patchCatalog('add_ons', rateAddOn, { requires_mua: true });
    const serviceCatalog = (await send(api + '/registration-catalog')).payload;
    assert.equal(serviceCatalog.addOns.find((item) => item.id === rateAddOn.id).requires_mua, true);
    const serviceId = 'add_on:' + rateAddOn.id;
    const artistReport = async () => (await report()).rows.find((row) => row.id === rateArtist.id);
    const jobs = [];
    for (let count = 1; count <= 3; count++) {
      const job = await register(studio, [{ id: rateAddOn.id }]);
      const payment = await pay(job, 1700);
      await contest(job, rateArtist, 'claim');
      await contest(job, rateArtist, 'start');
      assert.equal((await artistReport()).totalEarnings, (count - 1) * 200);
      await contest(job, rateArtist, 'complete');
      await contest(job, rateArtist, 'complete');
      const row = await artistReport();
      assert.equal(row.counts[serviceId], count);
      assert.equal(row.earnings[serviceId], count * 200);
      jobs.push({ job, payment, detail: row.details.find((item) => item.jobId === job.id) });
    }
    await patchCatalog('add_ons', rateAddOn, { amount: 275, is_active: false });
    assert.equal((await artistReport()).earnings[serviceId], 600);
    await register(studio, [{ id: rateAddOn.id }], 400);

    const first = jobs[0];
    await send(`${api}/registrations/${first.job.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'Refund approved after service' } });
    const refund = await refundRoute({ registrationId: first.job.id, amount: 75, method: 'cash', reason: 'Refund part of makeup charge' });
    const secondJob = jobs[1];
    await send(`${api}/payments/${secondJob.payment.id}/void`, { method: 'POST', token: admin, body: { reason: 'Incorrect collection recorded' } });
    assert.equal((await artistReport()).earnings[serviceId], 600, 'Ledger activity awaits an explicit service allocation.');
    const apiAdjust = (completion, body, token = admin, status = 200) =>
      send(`${api}/mua-completions/${completion.id}/adjustments`, { method: 'POST', token, body, status }).then((r) => r.payload);
    const refundAdjustment = { kind: 'refund', reference: refund.refund_no, amount: -7500,
      reason: 'Entire refund attributable to makeup', clientKey: randomUUID() };
    await apiAdjust(first.detail, refundAdjustment, rateArtist.token, 403);
    await apiAdjust(secondJob.detail, refundAdjustment, admin, 400);
    assert.equal((await apiAdjust(first.detail, refundAdjustment)).reference, refund.refund_no);
    await apiAdjust(first.detail, refundAdjustment);
    await apiAdjust(first.detail, { ...refundAdjustment, clientKey: randomUUID() }, admin, 409);
    await apiAdjust(secondJob.detail, { kind: 'void', reference: secondJob.payment.receipt_no, amount: -20000,
      reason: 'Reverse verified makeup share of void', clientKey: randomUUID() });
    await apiAdjust(jobs[2].detail, { kind: 'correction', amount: -2500,
      reason: 'Verified service price correction', clientKey: randomUUID() });
    const reviewedEarnings = await artistReport();
    assert.deepEqual([reviewedEarnings.counts[serviceId], reviewedEarnings.earnings[serviceId]], [3, 300]);
    assert.ok(reviewedEarnings.details.every((item) => item.basis.earned === 20000 && !item.pendingReview.length));

    // Payouts: the studio records paying an artist for a period (optional); those lines are then paid.
    const period = `from=${today}&to=${today}`;
    // Report pickers start at the studio's first day (here: the legacy MUA completion seeded on 2026-01-06) and end today.
    const calendar = (await send(api + '/studio-calendar', { token: cashier })).payload;
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(calendar.start) && calendar.start === '2026-01-06' && calendar.today === today);
    await send(api + '/studio-calendar', { status: 401 });
    const payoutLines = async () => (await send(`${api}/mua-payouts?${period}`, { token: admin })).payload.lines
      .filter((line) => line.artistId === rateArtist.id);
    assert.deepEqual((await payoutLines()).map((line) => [line.earned, line.payoutNo]), [[125, ''], [0, ''], [175, '']]);
    // The MUA part counts as paid once the client's payments cover it (cancelled: no; payment voided: no).
    assert.deepEqual((await payoutLines()).map((line) => line.paidInFull), [false, false, true]);
    const payFor = (token, status = 200, extra = {}) => send(`${api}/mua-payouts`, { method: 'POST', token, status,
      body: { artistId: rateArtist.id, from: today, to: today, ...extra } }).then((r) => r.payload);
    await payFor(rateArtist.token, 403);
    const payout = await payFor(admin, 200, { note: 'Cash after the event' });
    assert.deepEqual([payout.payoutNo, payout.amount, payout.lines.length, payout.note], ['MP-000001', 300, 2, 'Cash after the event']);
    assert.deepEqual((await payoutLines()).map((line) => line.payoutNo), ['MP-000001', '', 'MP-000001']);
    await payFor(admin, 400);
    await send(records('mua_payouts', payout.id), { method: 'DELETE', token: admin, status: 403 });
    await send(`${api}/mua-payouts/${payout.id}/void`, { method: 'POST', token: admin, body: { reason: '' }, status: 400 });
    assert.ok((await send(`${api}/mua-payouts/${payout.id}/void`, { method: 'POST', token: admin,
      body: { reason: 'Recorded for the wrong week' } })).payload.voidedAt);
    assert.deepEqual((await payoutLines()).map((line) => line.payoutNo), ['', '', '']);
    assert.equal((await payFor(admin)).payoutNo, 'MP-000002');
    // MUA pages: the payout export and the master Excel (same sheets, the master follows its own scope).
    const { addMuaPayoutSheets } = await vite.ssrLoadModule('/src/features/admin/muaPayoutSheets.ts');
    const { default: ExcelJS } = await import('exceljs');
    const payoutBook = new ExcelJS.Workbook();
    const periodReport = (await send(`${api}/mua-payouts?${period}`, { token: admin })).payload;
    addMuaPayoutSheets(payoutBook, { ...periodReport, period: 'test period', name: (wanted) => wanted.slice(0, 28) });
    const artistName = periodReport.lines.find((line) => line.artistId === rateArtist.id).artistName;
    const summaryRow = (book, sheet = 'MUA SUMMARY') => {
      let found;
      book.getWorksheet(sheet).eachRow((row) => { if (row.getCell(1).value === artistName) found = row; });
      return [3, 4, 5, 6].map((column) => { const value = found.getCell(column).value; return value && typeof value === 'object' ? value.result : value; });
    };
    assert.deepEqual(summaryRow(payoutBook), [3, 300, 300, 0], 'services, earned, paid out, unpaid');
    assert.ok(payoutBook.getWorksheet('MUA WARDROBE & SHARED') && payoutBook.getWorksheet('MUA PAYOUT LOG'));
    assert.ok(payoutBook.getWorksheet(('MUA - ' + artistName).slice(0, 28)));
    const overallBook = buildStudentWorkbook((await send(api + '/student-excel', { token: admin })).payload, { kind: 'master' });
    assert.deepEqual(summaryRow(overallBook), [3, 300, 300, 0], 'the master Excel has the same MUA pages');
    assert.ok(overallBook.getWorksheet('MUA WARDROBE & SHARED') && !overallBook.getWorksheet('MUA PAYOUT LOG'));
    const combinedPath = `${api}/mua-export?from=${calendar.start}&to=${today}`;
    await send(combinedPath, { token: cashier, status: 403 });
    await send(`${api}/mua-export?from=${today}&to=2000-01-01`, { token: admin, status: 400 });
    const combined = (await send(combinedPath, { token: admin })).payload;
    assert.ok(combined.performance.totalServices > (await report(today)).totalServices);
    assert.deepEqual([combined.payouts.from, combined.payouts.to], [calendar.start, today]);
    const { buildMuaExportWorkbook } = await vite.ssrLoadModule('/src/features/admin/muaPerformanceExport.ts');
    const combinedBook = await buildMuaExportWorkbook(combined);
    const combinedReadback = new ExcelJS.Workbook();
    await combinedReadback.xlsx.load(await combinedBook.xlsx.writeBuffer());
    assert.deepEqual(combinedReadback.worksheets.slice(0, 3).map((sheet) => sheet.name), ['MUA Performance', 'MUA Earnings', 'MUA Payouts']);
    assert.equal(combinedReadback.getWorksheet('MUA Performance').getCell('A2').value, `${calendar.start} to ${today}`);
    assert.deepEqual(summaryRow(combinedReadback, 'MUA Payouts'), [3, 300, 300, 0]);
    assert.ok(combinedReadback.getWorksheet('MUA WARDROBE & SHARED') && combinedReadback.getWorksheet('Earnings Audit'));
    const payoutLog = combinedReadback.getWorksheet('MUA PAYOUT LOG');
    assert.ok(payoutLog.getSheetValues().filter(Boolean).some((row) => row.includes(artistName)));
    const priceReport = await report();
    const { muaReportCsv, buildMuaWorkbook } = await import('../src/features/admin/muaPerformanceExport.ts');
    const { muaEarningsTable } = await import('../src/features/admin/muaPerformance.ts');
    const earningsMatrix = muaEarningsTable(priceReport);
    const earningsBook = await buildMuaWorkbook(priceReport, 'earnings');
    const artistIndex = priceReport.rows.findIndex((row) => row.id === rateArtist.id);
    const columnIndex = priceReport.columns.findIndex((col) => col.id === serviceId);
    assert.equal(earningsBook.getWorksheet('MUA Earnings').getCell(artistIndex + 2, columnIndex + 3).value, 300);
    assert.equal(earningsBook.getWorksheet('Earnings Audit').getSheetValues().filter(Boolean)
      .filter((row) => row.includes(refund.refund_no) && row.includes(-75)).length, 1);
    assert.match(muaReportCsv(priceReport, 'earnings').split('\r\n')[artistIndex + 1], /,300$/);
    assert.equal(earningsMatrix.rows[artistIndex][columnIndex + 2], 300);

    const studioOnly = await register(studio);
    await pay(studioOnly, 1500);
    assert.deepEqual((await auditFor(studioOnly)).totals.revenue, { studio: 1500, mua: 0, unallocated: 0 });
    const muaOnly = await register(pureMua);
    await pay(muaOnly, 300);
    assert.deepEqual((await auditFor(muaOnly)).totals.revenue, { studio: 0, mua: 300, unallocated: 0 });
    const mixed = await registerAtCounter(studio, [{ id: muaAddOn.id, revenue_category: 'studio', amount: 0 }, { id: groomingAddOn.id }],
      { revenue_terms: JSON.stringify({ studio: 0, mua: 1, unallocated: 0 }) });
    assert.deepEqual(mixed.revenue_terms, { studio: 150000, mua: 45000, unallocated: 0 });
    const mixedFirst = await pay(mixed, 975, 'initial');
    // MUA first: the downpayment covers the MUA charges (450) at once; the rest is Studio money.
    assert.deepEqual((await auditFor(mixed)).totals.revenue, { studio: 525, mua: 450, unallocated: 0 });
    const mixedLast = await pay(mixed, 975, 'additional');
    const settled = await auditFor(mixed);
    assert.equal(settled.totals.netCollections, 1950);
    assert.equal(settled.totals.outstanding, 0);
    assert.deepEqual(settled.totals.revenue, { studio: 1500, mua: 450, unallocated: 0 });
    assert.equal(settled.bySchool[0].collected, 1500);
    assert.equal(settled.byPackage[0].collected, 1500);
    const periodAudit = buildAudit([settled.orders[0].registration], [
      { ...mixedFirst, created: '2026-11-20 15:59:00.000Z' },
      { ...mixedLast, created: '2026-11-20 16:00:00.000Z' },
    ], [], '2026-11-20 16:00:00.000Z');
    assert.deepEqual(periodAudit.totals.revenue, { studio: 975, mua: 0, unallocated: 0 });
    assert.equal(periodAudit.totals.netCollections, 975);
    const auditBook = buildAuditWorkbook(settled, { label: 'All time' });
    const excel = await import('exceljs');
    const auditReadback = new excel.default.Workbook();
    await auditReadback.xlsx.load(await auditBook.xlsx.writeBuffer());
    const allocationRows = auditReadback.getWorksheet('Revenue').getRows(5, 2).map((row) => row.values.slice(4, 8));
    assert.deepEqual(allocationRows, [[525, 450, 0, 975], [975, 0, 0, 975]]);
    // MUA is its own part of the studio: its own sheet (billed and collected for the MUA team).
    const muaTotals = auditReadback.getWorksheet('MUA').getRow(7);
    assert.deepEqual([muaTotals.getCell(9).value.result, muaTotals.getCell(10).value.result], [450, 450]);
    const receipt = { registration: settled.orders[0].registration, payments: [mixedFirst, mixedLast], refunds: [], terms: [] };
    assert.equal(receiptRevenueLine(receipt, mixedFirst), 'Studio ₱525.00 · MUA ₱450.00');
    assert.equal(receiptRevenueLine(receipt, mixedLast), 'Studio ₱975.00 · MUA ₱0.00');
    // A discount given with the 2nd payment shows on that receipt only (later payments keep a copy of it),
    // and the job order says what changed between payments so its balance column adds up.
    const snap = { studio: 40000, mua: 0, percentage: 2, fixed: true, reason: 'Returning client' };
    const flow = [
      { id: 'a', amount: 9750, status: 'completed', receipt_no: 'OR-1', created: '2026-11-25 01:00:00.000Z', balance_before: 19500, balance_after: 9750 },
      { id: 'b', amount: 1000, status: 'completed', receipt_no: 'OR-2', created: '2026-11-25 03:00:00.000Z', balance_before: 9450, balance_after: 8450, discount_snapshot: snap },
      { id: 'c', amount: 8450, status: 'completed', receipt_no: 'OR-3', created: '2026-11-26 03:00:00.000Z', balance_before: 8450, balance_after: 0, discount_snapshot: snap },
    ];
    assert.deepEqual(flow.map((payment) => paymentDiscount(payment, flow)?.amount ?? 0), [0, 400, 0]);
    const flowOrder = { status: 'paid', total_amount: 19200, revenue_discount: { ...snap, at: '2026-11-25 03:00:00.000Z' },
      order_changes: [{ at: '2026-11-25 02:00:00.000Z', added: [{ name: 'Hair Only', amount: 100 }] }] };
    assert.deepEqual(jobOrderAdjustments({ registration: flowOrder, payments: flow, refunds: [], terms: [] }),
      ['Before OR-2: + Hair Only ₱100.00 · − Discount ₱400.00 (Returning client)']);
    assert.deepEqual(buildRegistrationsCsv([receipt.registration], receipt.payments).split('\r\n')
      .slice(1).map((line) => line.split(',').slice(-5)), [['1500.00', '450.00', '0.00', '0.00', '1950.00'], ['1500.00', '450.00', '0.00', '0.00', '1950.00']]);

    const discountJob = await registerAtCounter(studio, [{ id: muaAddOn.id }, { id: groomingAddOn.id }]);
    // Sold prices and ownership are independent from later catalog edits.
    await patchCatalog('packages', studio, { amount: 1800, revenue_category: 'mua' });
    await patchCatalog('add_ons', groomingAddOn, { amount: 180, revenue_category: 'studio', requires_mua: false, is_active: false });
    await register(studio, [{ id: groomingAddOn.id }], 400);
    assert.deepEqual((await auditFor(mixed)).totals.revenue, settled.totals.revenue);
    await patchCatalog('packages', studio, { amount: 1500, revenue_category: 'studio' });
    await send(records('add_ons', groomingAddOn.id), { token: admin, method: 'DELETE', status: 409 }); // sold on `mixed`
    assert.deepEqual((await auditFor(mixed)).totals.revenue, settled.totals.revenue);
    await registrations(mixed, cashier, { order_discount: { studio: 0, mua: 50, reason: 'staff discount' } }, 403);
    await registrations(discountJob, admin, { order_discount: { studio: 50, mua: 0, reason: '' } }, 400);
    assert.match((await registrations(discountJob, admin, { order_discount: { studio: 0, mua: 150, reason: 'Complimentary grooming' } }, 400))
      .payload.message, /MUA services can't be discounted/);
    await registrations(discountJob, admin, {
      order_discount: { studio: 150, mua: 0, reason: 'Complimentary grooming' },
    });
    await pay(discountJob, 1800);
    const discounted = (await registrations(discountJob)).payload;
    assert.deepEqual(discounted.revenue_terms, { studio: 135000, mua: 45000, unallocated: 0 });
    assert.deepEqual([discounted.total_amount, discounted.balance], [1800, 0]);
    // The discount prints in its own box beside the package, never as an item the client bought.
    assert.ok(orderExtras(discounted).every(([, amount]) => amount >= 0));
    assert.deepEqual(orderDiscountCell(discounted), { label: 'Discount (fixed amount)', value: '-₱150.00 · Complimentary grooming' });
    assert.equal(discounted.revenue_discount.fixed, true);
    assert.deepEqual((await auditFor(discountJob)).totals.revenue, { studio: 1350, mua: 450, unallocated: 0 });
    // After payment, Edit may still change a discount: the client owes the difference or is due a refund.
    const later = await registerAtCounter(studio);
    await pay(later, later.total_amount);
    let relaxed = (await registrations(later, admin, { order_discount: { studio: 300, mua: 0, reason: 'Late SSC discount' } })).payload;
    assert.deepEqual([relaxed.total_amount, relaxed.balance, relaxed.paid_amount], [later.total_amount - 300, 0, later.total_amount]);
    assert.deepEqual([relaxed.order_changes.at(-1).kind, relaxed.order_changes.at(-1).discount, relaxed.order_changes.at(-1).reason],
      ['discount', { from: 0, to: 300 }, 'Late SSC discount']);
    relaxed = (await registrations(later, admin, { order_discount: { studio: 0, mua: 0, reason: '' } })).payload;
    assert.deepEqual([relaxed.total_amount, relaxed.revenue_discount, relaxed.order_changes.at(-1).discount], [later.total_amount, null, { from: 300, to: 0 }]);
    // Edit may give it as a percentage: it stays a rate (not a fixed amount), worked out on the Studio charges.
    relaxed = (await registrations(later, admin, { order_discount: { percentage: 10, reason: 'SSC officer' } })).payload;
    assert.deepEqual([relaxed.revenue_discount.percentage, !!relaxed.revenue_discount.fixed], [10, false]);
    assert.ok(relaxed.revenue_discount.studio > 0);
    // Admin → Activity log: read from the records kept anyway (payments, order history…), admin only.
    const activityDay = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const activityApi = `${api}/activity?from=${activityDay}&to=${activityDay}`;
    await send(activityApi, { token: cashier, status: 403 });
    await send(`${api}/activity?from=${activityDay}&to=2000-01-01`, { token: admin, status: 400 });
    const activityLog = (await send(activityApi, { token: admin })).payload;
    const forLater = activityLog.events.filter((event) => event.registration === later.id);
    assert.ok(forLater.some((event) => event.title === 'Payment received' && event.amount === later.total_amount), JSON.stringify(forLater));
    assert.deepEqual(forLater.filter((event) => event.title === 'Discount changed').length, 3);
    assert.ok(forLater.every((event, index) => index === 0 || forLater[index - 1].at >= event.at), 'Newest first.');
    const moneyOnly = (await send(activityApi + '&kind=money', { token: admin })).payload;
    assert.ok(moneyOnly.events.length > 0 && moneyOnly.events.every((event) => event.kind === 'money'));
    assert.equal(relaxed.total_amount, later.total_amount - relaxed.revenue_discount.studio / 100);

    const discountReport = (await send(api + '/student-excel', { token: admin })).payload;
    const exportRow = discountReport.rows.find((row) => row.jobOrder === discounted.job_order_no);
    assert.deepEqual([exportRow.packageAmount, exportRow.discount, exportRow.due], [150000, 15000, 180000]);
    const discountBook = buildStudentWorkbook({ ...discountReport, rows: [exportRow] });
    const discountSheet = discountBook.worksheets[0];
    const discountHeaders = discountSheet.getRow(1).values;
    assert.ok(discountHeaders.includes('MUA SERVICES BILLED'));
    for (const [heading, amount] of [['STUDIO REVENUE', 1350], ['MUA COLLECTED', 450], ['DISCOUNT', -150]]) {
      assert.equal(discountSheet.getRow(2).getCell(discountHeaders.indexOf(heading)).value, amount, heading);
    }
    // The discount's reason travels with it: a note on the Overall Excel's DISCOUNT cell, the ledger CSV,
    // and the Audit Export (a Discounts sheet whose total is DISCOUNT CREDITS, checked on the Summary).
    assert.match(exportRow.discountNote, /Complimentary grooming/);
    assert.match(String(discountSheet.getRow(2).getCell(discountHeaders.indexOf('DISCOUNT')).note), /Complimentary grooming/);
    const discountCsv = buildRegistrationsCsv([discounted], []).split('\r\n');
    const csvCells = (line) => line.split(',').map((value) => value.replace(/^"|"$/g, ''));
    assert.equal(csvCells(discountCsv[1])[csvCells(discountCsv[0]).indexOf('Discount reason')], 'Complimentary grooming');
    const discountAudit = await auditFor(discountJob);
    assert.deepEqual(discountAudit.discounts.map((row) => [row.registration.id, row.reason]), [[discountJob.id, 'Complimentary grooming']]);
    assert.equal(discountAudit.discounts.reduce((sum, row) => sum + row.credit, 0), discountAudit.totals.discountCredits);
    const discountAuditBook = new excel.default.Workbook();
    await discountAuditBook.xlsx.load(await buildAuditWorkbook(discountAudit, { label: 'All time' }).xlsx.writeBuffer());
    const discountsSheet = discountAuditBook.getWorksheet('Discounts');
    assert.equal(discountsSheet.getRow(5).getCell(9).value, 'Complimentary grooming');
    const jobOrdersSheet = discountAuditBook.getWorksheet('Job Orders');
    assert.deepEqual([jobOrdersSheet.getRow(4).getCell(15).value, jobOrdersSheet.getRow(5).getCell(15).value], ['Discount', 1.5 * 100]);
    const summaryChecks = [];
    discountAuditBook.getWorksheet('Summary').eachRow((row) => {
      if (String(row.getCell(1).value).startsWith('Operational collected −')) summaryChecks.push(row.getCell(3).value.result);
    });
    assert.deepEqual(summaryChecks, ['OK - balanced']);
    await send(records('payments', mixedLast.id), { token: admin, method: 'PATCH', body: { amount: 825 }, status: 403 });
    await send(`${api}/payments/${mixedLast.id}/void`, { method: 'POST', token: admin, body: { reason: 'Incorrect receipt amount' } });
    assert.equal((await registrations(mixed)).payload.balance, 975);
    await pay(mixed, 975, 'additional');
    assert.deepEqual((await auditFor(mixed)).totals.revenue, { studio: 1500, mua: 450, unallocated: 0 });
    assert.equal((await registrations(mixed)).payload.balance, 0);
    const free = await create('add_ons', { code: 'FREE', name: 'Free MUA service', amount: 0, is_active: true, revenue_category: 'mua' });
    const withFree = await register(studio, [{ id: free.id }]);
    await pay(withFree, 1500);
    assert.deepEqual((await auditFor(withFree)).totals.revenue, { studio: 1500, mua: 0, unallocated: 0 });
    // A cashier percentage is worked out on the Studio charges only; the MUA charge stays whole.
    const muaExtra = await create('add_ons', { code: 'MUAX', name: 'MUA extra', amount: 300, is_active: true, revenue_category: 'mua' });
    const muaCredited = await register(studio, [{ id: muaExtra.id }]);
    const rated = await discount(muaCredited, 10);
    assert.deepEqual([rated.revenue_discount.studio, rated.revenue_discount.mua, rated.revenue_discount.percentage, rated.total_amount],
      [15000, 0, 10, 1650]);
    assert.deepEqual(rated.revenue_terms, { studio: 135000, mua: 30000, unallocated: 0 });

    const legacyJob = { id: legacyId };
    assert.deepEqual((await auditFor(legacyJob)).totals.revenue, { studio: 0, mua: 0, unallocated: 1000 });
    await registrations(legacyJob, admin, { review_mua_amount: 2000, review_revenue_reason: 'Original invoice' }, 400);
    const reviewed = (await registrations(legacyJob, admin, { review_mua_amount: 0, review_revenue_reason: 'Original invoice confirms studio' })).payload;
    assert.deepEqual(reviewed.revenue_terms, { studio: 150000, mua: 0, unallocated: 0 });
    assert.deepEqual((await auditFor(legacyJob)).totals.revenue, { studio: 1000, mua: 0, unallocated: 0 });

    // A paid mixed order joins the Parent's waiting queue; assignment is separate from completion and revenue.
    const parent = artists[2];
    const child = artists[3];
    const replacement = artists[4];
    const disabled = artists[5];
    const setTeam = (actor, parentId, allowSelf, status = 200) => send(api + '/makeup-team', {
      method: 'POST', token: actor.token || actor, body: { parentId, allowSelf }, status,
    });
    const getTeam = (actor, overview = false, date = '') => send(api + '/makeup-team?' + new URLSearchParams({
      overview: overview ? '1' : '0', date,
    }), { token: actor.token || actor }).then((response) => response.payload);
    await send(records('users', disabled.id), { token: admin, method: 'PATCH', body: { disabled: true } });
    await setTeam(child, child.id, true, 403);
    await setTeam(admin, chooser.id, true, 400);
    await setTeam(admin, parent.id, false);
    assert.equal((await getTeam(parent)).manage, true);
    assert.equal((await getTeam(child)).manage, false);
    const childOverview = await getTeam(child, true);
    assert.equal(childOverview.manage, false);
    assert.deepEqual(childOverview.artists, []);
    assert.equal(childOverview.report, undefined);
    assert.equal(childOverview.workload, undefined);
    await send(api + '/makeup-team?overview=1', { token: cashier, status: 403 });
    await send(api + '/makeup-team?overview=1&date=2026-02-30', { token: parent.token, status: 400 });
    await send(api + '/mua-performance', { token: parent.token, status: 403 });
    const beforeAssignment = await getTeam(parent, true);
    assert.ok(beforeAssignment.artists.some((artist) => artist.parent && artist.id === parent.id));
    assert.ok(!beforeAssignment.artists.some((artist) => artist.id === disabled.id));
    assert.equal(beforeAssignment.report.rows.find((row) => row.id === defaultArtist.id)?.earnings['add_on:' + wardrobe.id] ?? 0, 0,
      'Shared MUA charges are not credited to an artist.');
    assert.ok((await queue(parent)).some((row) => row.id === discountJob.id && row.state === 'waiting'));
    assert.ok(!(await queue(child)).some((row) => row.id === discountJob.id));
    const detailPath = `${api}/makeup/${discountJob.id}/details`;
    const waitingDetail = (await send(detailPath, { token: parent.token })).payload;
    assert.deepEqual([waitingDetail.details.school, waitingDetail.details.level, waitingDetail.details.paymentConfirmed], ['Workflow Academy', 'College', true]);
    await send(detailPath, { token: child.token, status: 404 });
    await contest(discountJob, child, 'claim', 403);
    await contest(discountJob, child, 'assign', 403, { artistId: replacement.id });
    await contest(discountJob, parent, 'assign', 403, { artistId: parent.id });
    await contest(discountJob, parent, 'assign', 400, { artistId: disabled.id });
    const winning = await Promise.all([
      contest(discountJob, parent, 'assign', null, { artistId: child.id }),
      contest(discountJob, admin, 'assign', null, { artistId: replacement.id }),
    ]);
    assert.deepEqual(winning.map(({ status }) => status).sort(), [200, 409]);
    const firstArtist = winning[0].status === 200 ? child : replacement;
    const nextArtist = firstArtist === child ? replacement : child;
    const assignedOverview = await getTeam(parent, true);
    assert.equal(assignedOverview.workload.pending, beforeAssignment.workload.pending + 2);
    assert.equal(assignedOverview.report.totalServices, beforeAssignment.report.totalServices);
    await contest(discountJob, parent, 'assign', 200, { artistId: firstArtist.id }); // retry of version zero
    assert.ok((await queue(firstArtist)).some((row) => row.id === discountJob.id && row.state === 'claimed'));
    assert.ok(!(await queue(nextArtist)).some((row) => row.id === discountJob.id));
    assert.ok(!(await report()).rows.flatMap((row) => row.details).some((detail) => detail.jobId === discountJob.id));
    await contest(discountJob, firstArtist, 'start', 200, { version: '1' });
    const startedOverview = await getTeam(parent, true);
    assert.equal(startedOverview.workload.inProgress, beforeAssignment.workload.inProgress + 2);
    await contest(discountJob, parent, 'assign', 200, { artistId: nextArtist.id, version: '1' });
    await contest(discountJob, firstArtist, 'complete', 409, { version: '1' });
    assert.ok((await queue(nextArtist)).some((row) => row.id === discountJob.id && row.state === 'claimed'));
    await contest(discountJob, nextArtist, 'start', 200, { version: '2' });
    await contest(discountJob, nextArtist, 'complete', 200, { version: '2' });
    await contest(discountJob, nextArtist, 'complete', 200, { version: '2' });
    await contest(discountJob, parent, 'assign', 409, { artistId: firstArtist.id, version: '2' });
    const performed = (await report()).rows.find((row) => row.id === nextArtist.id).details.filter((row) => row.jobId === discountJob.id);
    assert.deepEqual(performed.map((row) => row.serviceName).sort(), ['Grooming session', 'Makeup session']);
    // Full sold prices: the order's discount came out of the Studio charges, never the artist pay.
    assert.deepEqual(performed.map((row) => row.earned).sort((a, b) => a - b), [15000, 30000]);
    const completedOverview = await getTeam(parent, true);
    const adminReport = await report(completedOverview.date);
    const teamIds = new Set(completedOverview.artists.map(({ id }) => id));
    const sharedRows = adminReport.rows.filter(({ id }) => teamIds.has(id)).map((row) => ({ ...row, details: [] }));
    assert.deepEqual(completedOverview.report.rows, sharedRows);
    assert.deepEqual(completedOverview.workload, beforeAssignment.workload);
    assert.equal(completedOverview.artists.find(({ id }) => id === nextArtist.id).completed,
      completedOverview.report.rows.find(({ id }) => id === nextArtist.id).totalServices);
    assert.equal(completedOverview.report.totalServices, beforeAssignment.report.totalServices + 2);
    const teamEarnings = (overview) => overview.report.rows.reduce((sum, row) => sum + row.totalEarnings, 0);
    assert.equal(teamEarnings(completedOverview) - teamEarnings(beforeAssignment), 450);
    assert.equal(teamEarnings(await getTeam(admin, true)), teamEarnings(completedOverview));
    for (const actor of [parent, firstArtist]) {
      await send(api + '/mua-completions/' + performed[0].id + '/adjustments', {
        method: 'POST', token: actor.token, status: 403,
        body: { kind: 'correction', clientKey: 'overview-denied', amount: 100, reason: 'Unauthorized correction' },
      });
    }
    assert.ok((await getTeam(parent)).artists.find((artist) => artist.id === nextArtist.id).completed > 0);
    const history = (await send(records('mua_assignment_events') + '?sort=created&filter='
      + encodeURIComponent(`job_id = "${discountJob.id}"`), { token: admin })).payload.items;
    assert.deepEqual(history.map((event) => event.action), ['assign', 'start', 'reassign', 'start', 'complete']);
    assert.equal(history[2].previous_artist_id, firstArtist.id);
    assert.equal(history[2].actor_id, parent.id);
    assert.equal(history[4].artist_id, nextArtist.id);
    const historyDb = new DatabaseSync(join(data, 'data.db'));
    const historicalDate = '2026-10-04';
    const makeupSnapshot = historyDb.prepare('SELECT makeup_services FROM registrations WHERE id = ?').get(discountJob.id).makeup_services;
    try {
      historyDb.prepare('UPDATE mua_assignment_events SET created = ? WHERE id = ?').run('2026-10-04 08:00:00.000Z', history[0].id);
      historyDb.prepare('UPDATE mua_assignment_events SET created = ? WHERE id = ?').run('2026-10-04 09:00:00.000Z', history[1].id);
      historyDb.prepare('UPDATE registrations SET makeup_services = ? WHERE id = ?').run('[]', discountJob.id);
      const historic = await getTeam(parent, true, historicalDate);
      assert.equal(historic.date, historicalDate);
      assert.equal(historic.artists.find(({ id }) => id === firstArtist.id).inProgress, 1);
      assert.equal(historic.workload.inProgress, 2);
      assert.equal(historic.report.totalServices, 0);
      assert.deepEqual(historic.report.rows, []);
      assert.equal(history[1].service_count, 2);
    } finally {
      for (const event of history.slice(0, 2)) {
        historyDb.prepare('UPDATE mua_assignment_events SET created = ? WHERE id = ?').run(event.created, event.id);
      }
      historyDb.prepare('UPDATE registrations SET makeup_services = ? WHERE id = ?').run(makeupSnapshot, discountJob.id);
      historyDb.close();
    }
    const assignedHistory = (await send(detailPath, { token: parent.token })).payload.history;
    assert.deepEqual(assignedHistory.map((event) => event.action), ['complete', 'start', 'reassign', 'start', 'assign']);
    const personalHistory = (await send(detailPath, { token: nextArtist.token })).payload.history;
    assert.deepEqual(personalHistory.map((event) => event.action), ['complete', 'start', 'reassign']);
    await send(detailPath, { token: firstArtist.token, status: 404 });
    const mixedCompletionDate = studioDate((await registrations(discountJob)).payload.makeup_completed_at);
    const mixedCompletions = (await send(api + '/makeup-completed?date=' + mixedCompletionDate, { token: nextArtist.token }))
      .payload.filter((row) => row.id === discountJob.id);
    assert.equal(mixedCompletions.length, 1, 'A completion with multiple service lines occupies one row');
    assert.deepEqual(mixedCompletions[0].services.map((service) => service.name).sort(), ['Grooming session', 'Makeup session']);
    await setTeam(admin, parent.id, true);
    const parentJob = await register(pureMua, [], 200, { no_mua_default_quote: 'none' });
    await pay(parentJob, parentJob.total_amount);
    await contest(parentJob, parent, 'assign', 200, { artistId: parent.id });
    await contest(parentJob, parent, 'start', 200, { version: '1' });
    await contest(parentJob, parent, 'complete', 200, { version: '1' });
    const parentOwn = await getTeam(parent, true);
    assert.ok(parentOwn.report.rows.some((row) => row.id === parent.id && row.earnings['package:' + pureMua.id] > 0));
    await contest(muaOnly, parent, 'assign', 200, { artistId: parent.id });
    await setTeam(admin, parent.id, false);
    await contest(muaOnly, parent, 'start', 200, { version: '1' });
    await setTeam(admin, replacement.id, false);
    await contest(muaOnly, parent, 'complete', 200, { version: '1' });
    assert.equal((await getTeam(parent)).manage, false);
    assert.equal((await getTeam(parent, true)).report, undefined);
    assert.equal((await getTeam(replacement)).manage, true);
    assert.ok((await report()).rows.some((row) => row.id === parent.id && row.details.some((detail) => detail.jobId === muaOnly.id)));
    await shoot(discountJob, 'shooting');
    await send(records('packages', studio.id), { token: admin, method: 'DELETE', status: 409 }); // sold on `discountJob`
    await patchCatalog('packages', studio, { name: 'Renamed later', is_active: false });
    const retained = await auditFor(discountJob);
    assert.equal(retained.orders[0].registration.package_snapshot.name, 'Portrait');
    assert.equal(retained.byPackage[0].key, studio.id);
    assert.deepEqual(retained.totals.revenue, { studio: 1350, mua: 450, unallocated: 0 });
  });

  // Admin edits of a job order's package and add-ons at each stage.
  {
    const plainPkg = await create('packages', { code: 'EDIT', name: 'Edit Portrait', amount: 1000, is_active: true, revenue_category: 'studio' });
    const retiredPkg = await create('packages', { code: 'RETIRED', name: 'Retired Portrait', amount: 500, is_active: false, revenue_category: 'studio' });
    const walkinPkg = await create('packages', { code: 'WALK-ONLY', name: 'Walk-in Portrait', amount: 700, is_active: true, client_kind: 'walkin', revenue_category: 'studio' });
    const lateMakeup = await create('add_ons', { code: 'LATE-MU', name: 'Late makeup', amount: 200, is_active: true, revenue_category: 'mua', requires_mua: true });
    const lateGrooming = await create('add_ons', { code: 'LATE-GR', name: 'Late grooming', amount: 150, is_active: true, revenue_category: 'mua', requires_mua: true });
    const lateFrame = await create('add_ons', { code: 'LATE-FR', name: 'Late frame', amount: 300, is_active: true, revenue_category: 'studio' });
    const editArtist = await createStaff('editartist', 'mua');
    const edit = (job, body, status = 200) => registrations(job, admin, body, status).then((r) => r.payload);
    const ids = (job) => job.add_ons.map((item) => item.id);
    const doMakeup = async (job) => {
      const version = String((await queue(admin)).find((row) => row.id === job.id).version);
      await contest(job, admin, 'assign', 200, { artistId: editArtist.id, version });
      const next = String(Number(version) + 1);
      await contest(job, admin, 'start', 200, { onBehalf: true, artistId: editArtist.id, version: next });
      await contest(job, admin, 'complete', 200, { onBehalf: true, artistId: editArtist.id, version: next });
    };
    // Completion logs are superuser-only through the API: read them from the database.
    const credited = async (job) => {
      const db = new DatabaseSync(join(data, 'data.db'), { readOnly: true });
      try {
        return db.prepare('SELECT service_name FROM mua_completions WHERE job_id = ? ORDER BY completed_at, rowid')
          .all(job.id).map((row) => row.service_name);
      } finally { db.close(); }
    };

    // A changed package must be on sale and offered to the client's type.
    const basic = await register(plainPkg);
    assert.match((await edit(basic, { package: retiredPkg.id }, 400)).message, /no longer offered/);
    assert.match((await edit(basic, { package: walkinPkg.id }, 400)).message, /not offered to school clients/);

    // The automatic add-on follows the order when makeup is added or removed.
    const autoFee = await create('add_ons', {
      code: 'AUTO-FEE', name: 'Styling fee', amount: 40, is_active: true, client_kind: 'school',
      revenue_category: 'mua', default_when_no_mua: true,
    });
    const withFee = await register(plainPkg, [], 200, { no_mua_default_quote: autoFee.id + ':4000' });
    assert.deepEqual([ids(withFee), withFee.total_amount], [[autoFee.id], 1040]);
    await pay(withFee, 1040);
    const addedMakeup = await edit(withFee, { add_ons: [{ id: autoFee.id }, { id: lateMakeup.id }] });
    assert.deepEqual([ids(addedMakeup), addedMakeup.total_amount, addedMakeup.balance, addedMakeup.makeup_service],
      [[lateMakeup.id], 1200, 160, 'Late makeup'], 'Makeup replaces the automatic add-on.');
    const removedMakeup = await edit(withFee, { add_ons: [] });
    assert.deepEqual([ids(removedMakeup), removedMakeup.total_amount, removedMakeup.balance, removedMakeup.makeup_service],
      [[autoFee.id], 1040, 0, ''], 'Without makeup the automatic add-on comes back (a shared MUA charge: no queue step).');
    assert.equal(removedMakeup.add_ons[0].auto_applied, true);
    await patchCatalog('add_ons', autoFee, { is_active: false });

    // Fully paid, mid-shoot, the client asks for makeup: back to the MUA queue, then to the shoot.
    const midShoot = await register(plainPkg);
    await pay(midShoot, 1000);
    await shoot(midShoot, 'shooting');
    const queueNumber = (await registrations(midShoot)).payload.queue_number;
    assert.equal((await cameraApi('start', { registration: midShoot.id })).client.id, midShoot.id);
    await drop('before-makeup.jpg');
    const sentBack = await edit(midShoot, { add_ons: [{ id: lateMakeup.id }] });
    assert.deepEqual(
      [sentBack.status, sentBack.makeup_service, sentBack.makeup_state, sentBack.payment_status, sentBack.balance, sentBack.queue_number],
      ['paid', 'Late makeup', '', 'downpayment', 200, queueNumber]);
    assert.equal((await cameraApi('scan')).client, null, 'The camera is unlinked when the client leaves for makeup.');
    const midFolder = (await send(`${api}/photo-folder/${midShoot.id}`, { method: 'POST', token: photographer })).payload.path;
    assert.ok((await readdir(midFolder)).includes('before-makeup.jpg'), 'Shots taken before the pause stay with the client.');
    await shoot(midShoot, 'shooting', 400);
    assert.ok((await queue(admin)).some((row) => row.id === midShoot.id));
    await doMakeup(midShoot);
    assert.deepEqual(await credited(midShoot), ['Late makeup']);
    await shoot(midShoot, 'shooting');

    // A second round mid-shoot credits only the new service.
    const secondRound = await edit(midShoot, { add_ons: [{ id: lateMakeup.id }, { id: lateGrooming.id }] });
    const priorCompletion = (await send(api + '/makeup-completed?date=' + studioDate(Date.now()), { token: admin })).payload
      .find((row) => row.id === midShoot.id);
    assert.deepEqual(priorCompletion.services.map((service) => service.name), ['Late makeup'],
      'Earlier work stays in completed services when the client returns for another service');
    assert.deepEqual([secondRound.status, secondRound.makeup_state, secondRound.makeup_service],
      ['paid', '', 'Late makeup + Late grooming']);
    await doMakeup(midShoot);
    assert.deepEqual(await credited(midShoot), ['Late makeup', 'Late grooming'], 'Earlier makeup is not credited twice.');
    await shoot(midShoot, 'shooting');
    await shoot(midShoot, 'done_shooting');

    // After the shoot: no new makeup, but other add-ons still bill the client.
    const lateTouch = await create('add_ons', { code: 'LATE-TU', name: 'Late touch up', amount: 100, is_active: true, revenue_category: 'mua', requires_mua: true });
    assert.match((await edit(midShoot, { add_ons: [{ id: lateMakeup.id }, { id: lateGrooming.id }, { id: lateTouch.id }] }, 409)).message,
      /Photos are already done/);
    const framed = await edit(midShoot, { add_ons: [{ id: lateMakeup.id }, { id: lateGrooming.id }, { id: lateFrame.id }] });
    assert.deepEqual([framed.status, framed.balance, framed.payment_status], ['done_shooting', 650, 'downpayment']);
    await pay(midShoot, 650, 'additional');

    // Released and cancelled orders keep their items.
    await send(api + '/production-status', { method: 'POST', token: admin, body: { ids: [midShoot.id], status: 'ready_for_pickup' } });
    await registrations(midShoot, cashier, { status: 'released', claimed_by: 'Client' });
    // Released without a production status (as older releases were): the admin's Edit still saves other details.
    await registrations(midShoot, admin, { framing_status: 'none', notes: 'picked up' });
    assert.match((await edit(midShoot, { add_ons: [] }, 400)).message, /already released/);
    await pay(basic, 1000);
    await send(`${api}/registrations/${basic.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'Client left' } });
    assert.match((await edit(basic, { add_ons: [{ id: lateFrame.id }] }, 400)).message, /Restore it/);
  }

  // Both export formats use the same row matrix as the dashboard.
  const { muaReportTable } = await import('../src/features/admin/muaPerformance.ts');
  const { buildMuaWorkbook, muaReportCsv } = await import('../src/features/admin/muaPerformanceExport.ts');
  const matrix = muaReportTable(historical);
  const expected = [matrix.headers, ...matrix.rows, matrix.total];
  assert.deepEqual(muaReportCsv(historical).split('\r\n').map((line) => line.split(',').map((cell) =>
    cell.startsWith('"') ? JSON.parse(cell) : Number(cell))), expected);
  const workbook = await buildMuaWorkbook(historical);
  const Excel = require('exceljs');
  const readback = new Excel.Workbook();
  await readback.xlsx.load(await workbook.xlsx.writeBuffer());
  assert.deepEqual(readback.worksheets[0].getRows(1, expected.length).map((row) => row.values.slice(1)), expected);

  // A server restart keeps both issued identifiers and the high-water mark.
  const beforeRestart = (await registrations(docsClient)).payload;
  server.kill();
  await once(server, 'exit');
  const oldSelected = join(legacyPath, 'selected');
  await writeFile(join(oldSelected, 'kept.png'), png);
  const kept = await stat(join(oldSelected, 'kept.png'), { bigint: true });
  const migrationDb = join(data, 'data.db');
  const setupMigration = new DatabaseSync(migrationDb);
  try {
    setupMigration.prepare('UPDATE registrations SET photo_selection = ? WHERE id = ?')
      .run(JSON.stringify([['selected/kept.png', [Number(kept.size), String(kept.mtimeNs)]]]), legacyId);
  } finally { setupMigration.close(); }
  const migrateArgs = [join(repo, 'scripts', 'migrate-photo-folders.cjs'), migrationDb, photos];
  assert.match(execFileSync(process.execPath, migrateArgs, { encoding: 'utf8' }), /Preview only/);
  assert.deepEqual(await readFile(join(oldSelected, 'kept.png')), png);
  assert.match(execFileSync(process.execPath, [...migrateArgs, '--apply'], { encoding: 'utf8' }), /Committed 1 repositories/);
  const migratedLeaf = '00050_CORRECTED_NAME_JUAN_CARLOS';
  const migratedPath = join(photos, 'ORGANIZATION', 'COURSE', migratedLeaf);
  assert.deepEqual(await readFile(join(migratedPath, migratedLeaf, 'kept.png')), png);
  assert.deepEqual(await readFile(join(migratedPath, 'legacy.png')), png);
  assert.ok((await readdir(migratedPath)).includes('Unselected'));
  await assert.rejects(stat(legacyPath), { code: 'ENOENT' });
  assert.match(execFileSync(process.execPath, migrateArgs, { encoding: 'utf8' }), /0 repositories ready/);
  const orphanLeaf = '999999_Empty_Client';
  const orphan = join(photos, 'ORGANIZATION', 'COURSE', orphanLeaf);
  await mkdir(join(orphan, orphanLeaf), { recursive: true });
  await mkdir(join(orphan, 'Unselected'));
  const scanner = join(repo, 'scripts', 'clean_orphan_folders.cjs');
  assert.match(execFileSync(process.execPath, [scanner, '--scan', migrationDb, photos], { encoding: 'utf8' }), /1 empty orphan folders found/);
  assert.ok((await stat(orphan)).isDirectory());
  assert.match(execFileSync(process.execPath, [scanner, '--prune', migrationDb, photos], { encoding: 'utf8' }), /1 empty orphan folders removed/);
  await assert.rejects(stat(orphan), { code: 'ENOENT' });
  assert.deepEqual(await readFile(join(migratedPath, migratedLeaf, 'kept.png')), png);
  const verifiedDb = new DatabaseSync(migrationDb, { readOnly: true });
  try {
    const migrated = verifiedDb.prepare('SELECT photo_folder, photo_selection FROM registrations WHERE id = ?').get(legacyId);
    assert.equal(migrated.photo_folder, 'ORGANIZATION/COURSE/' + migratedLeaf);
    assert.equal(JSON.parse(migrated.photo_selection)[0][0], migratedLeaf + '/kept.png');
  } finally { verifiedDb.close(); }
  await startServer();
  assert.equal(await folder({ id: legacyId }), migratedPath);
  const migratedRoute = api + '/chooser/' + legacyId;
  const { photos: migratedPhotos } = (await send(migratedRoute, { token: chooser.token })).payload;
  const keptPhoto = migratedPhotos.find((photo) => photo.name === 'kept.png');
  assert.equal(keptPhoto.selected, true);
  assert.deepEqual((await send(migratedRoute + '/image/' + keptPhoto.id + '?' + new URLSearchParams(keptPhoto),
    { token: chooser.token })).payload, png);
  const afterRestart = (await registrations(docsClient, (await login('cashier', 'password123')).token)).payload;
  assert.deepEqual([afterRestart.job_order_no, afterRestart.queue_number], [beforeRestart.job_order_no, beforeRestart.queue_number]);
  const afterRestartClient = await register(standard, [], 200, { middle_name: '' });
  await pay(afterRestartClient, 1000);
  const { job_order_no: finalJob } = (await registrations(afterRestartClient)).payload;
  assert.ok(Number(finalJob) > Math.max(...numbers.map(Number)));
  const finalLeaf = finalJob + '_DELA_CRUZ_JUAN_CARLOS';
  assert.deepEqual((await readdir(join(photos, 'WORKFLOW', 'MEDIA', finalLeaf))).sort(), [finalLeaf, 'Unselected'].sort());

  await t.test('only eligible unpaid forms can be archived, with an audit trail', async () => {
    const eligible = async () => (await send(api + '/deletable-registrations', { token: cashier })).payload;
    const remove = (job, status, token = cashier, reason = 'Duplicate Registration') =>
      send(`${api}/registrations/${job.id}/delete`, { method: 'POST', token, body: { reason }, status });
    const filters = new URLSearchParams({ filter: "family_name = 'DELETION TEST'" });
    const list = async (token) => (await send(records('registrations') + '?' + filters, { token })).payload;
    const name = { family_name: 'Deletion Test' };
    const wrong = await register(prepared, [], 200, name);
    const correct = await register(standard, [], 200, name);
    const original = (await registrations(correct)).payload;
    assert.deepEqual([wrong.job_order_no, wrong.queue_number].map(none), [null, null]);
    const before = await eligible();
    assert.ok(before.includes(wrong.id) && before.includes(correct.id));
    assert.equal((await list(cashier)).totalItems, 2);
    await remove(wrong, 400, cashier, ' ');
    for (const token of [photographer, artists[0].token, chooser.token]) await remove(wrong, 403, token);
    await remove(wrong, 401, '');
    await registrations(wrong, admin, { deleted_by_id: 'forged' });
    assert.ok((await eligible()).includes(wrong.id), 'Direct PATCH cannot set the hidden archive marker');

    const notifications = new AbortController();
    t.after(() => notifications.abort());
    const readDeletion = readRealtime(await fetch(host + '/api/realtime', {
      signal: AbortSignal.any([notifications.signal, AbortSignal.timeout(8000)]),
    }));
    const connection = await readDeletion('PB_CONNECT');
    const topic = 'studioflow-registration-deleted';
    await send('/api/realtime', { method: 'POST', token: admin, status: 204,
      body: { clientId: connection.clientId, subscriptions: [topic] } });
    const duplicate = await Promise.all([remove(wrong, null), remove(wrong, null, admin)]);
    assert.deepEqual(duplicate.map(({ status }) => status).sort(), [204, 409]);
    assert.deepEqual(await readDeletion(topic), {});
    notifications.abort();
    await remove(wrong, 409);
    await registrations(wrong, admin, undefined, 404);
    await registrations(wrong, admin, { family_name: 'Still deleted' }, 404);
    await send(`${api}/registrations/${wrong.id}/restore`, { token: admin, method: 'POST', status: 409 });
    assert.match((await pay(wrong, 1000, 'full', 409)).message, /deleted/);
    for (const token of [admin, cashier]) {
      const active = await list(token);
      assert.equal(active.totalItems, 1);
      assert.equal(active.items[0].id, correct.id);
    }
    assert.deepEqual((await registrations(correct)).payload, original);
    const historyPath = api + '/registration-deletions';
    await send(historyPath, { token: cashier, status: 403 });
    const { items } = (await send(historyPath, { token: admin })).payload;
    const entry = items.find((item) => item.id === wrong.id);
    assert.equal(items.filter((item) => item.id === wrong.id).length, 1);
    assert.deepEqual([entry.name, entry.reason, entry.previousStatus], [
      'JUAN CARLOS D DELETION TEST', 'Duplicate Registration', 'pending_payment',
    ]);
    const winnerToken = duplicate[0].status === 204 ? cashier : admin;
    const winner = (await send('/api/collections/users/auth-refresh', { token: winnerToken, method: 'POST' })).payload.record;
    assert.deepEqual([entry.deletedById, entry.deletedBy], [winner.id, winner.name || winner.username]);
    assert.ok(Number.isFinite(Date.parse(entry.deletedAt.replace(' ', 'T'))));
    const archiveDb = new DatabaseSync(migrationDb);
    try {
      const archived = archiveDb.prepare('SELECT status, package, signature FROM registrations WHERE id = ?').get(wrong.id);
      assert.deepEqual([archived.status, archived.package], ['cancelled', prepared.id]);
      assert.ok(archived.signature);
    } finally { archiveDb.close(); }
    const { rows } = (await send(api + '/student-excel', { token: admin })).payload;
    assert.deepEqual(rows.filter((row) => row.name.startsWith('DELETION TEST,')).map((row) => row.packageId), [standard.id]);
    assert.ok(!(await eligible()).includes(wrong.id));
    await pay(correct, original.balance);
    const paid = (await registrations(correct)).payload;
    assert.ok(paid.job_order_no);
    assert.ok(paid.queue_number);
    await remove(correct, 409);

    const partial = await register(standard);
    await pay(partial, 500, 'initial');
    await remove(partial, 409);
    const classified = await create('packages', {
      code: 'DELETE-CREDIT', name: 'Deletion Credit Test', amount: 1000, is_active: true, revenue_category: 'studio',
    });
    const complimentary = await register(classified);
    await send(`${api}/registrations/${complimentary.id}/discount`, {
      method: 'POST', token: cashier, body: { percentage: 100, reason: 'Complimentary settlement' },
    });
    await remove(complimentary, 409);
    const discounted = await register(classified);
    for (const percentage of [20, 0]) {
      await send(`${api}/registrations/${discounted.id}/discount`, {
        method: 'POST', token: cashier, body: { percentage, reason: 'Discount correction' },
      });
    }
    assert.equal(none((await registrations(discounted)).payload.job_order_no), null);
    assert.ok(!(await eligible()).includes(discounted.id));
    await remove(discounted, 409);

    // Model inconsistent imports where station or ledger history survived without identifiers.
    const [jobOnly, queueOnly, assigned, photographed, creditOnly, voided] =
      await Promise.all(Array.from({ length: 6 }, () => register(standard)));
    const voidedReceipt = await pay(voided, 1000);
    await send(`${api}/payments/${voidedReceipt.id}/void`, {
      token: admin, method: 'POST', body: { reason: 'Receipt recorded by mistake' },
    });
    const inconsistent = new DatabaseSync(migrationDb);
    try {
      inconsistent.prepare("UPDATE registrations SET job_order_no = '99998' WHERE id = ?").run(jobOnly.id);
      inconsistent.prepare('UPDATE registrations SET queue_number = 777 WHERE id = ?').run(queueOnly.id);
      inconsistent.prepare("UPDATE registrations SET makeup_state = 'claimed', makeup_artist = ? WHERE id = ?").run(artists[0].id, assigned.id);
      inconsistent.prepare("UPDATE registrations SET photo_status = 'shot_raw' WHERE id = ?").run(photographed.id);
      inconsistent.prepare("UPDATE registrations SET revenue_discount = '{\"studio\":100}' WHERE id = ?").run(creditOnly.id);
      inconsistent.prepare(`UPDATE registrations SET job_order_no = '', queue_number = 0, queue_issued_at = '',
        status = 'pending_payment', photo_folder = '', photo_folder_key = '', prepared_by = '' WHERE id = ?`).run(voided.id);
    } finally { inconsistent.close(); }
    const currentlyEligible = await eligible();
    for (const protectedJob of [jobOnly, queueOnly, assigned, photographed, creditOnly, voided]) {
      assert.ok(!currentlyEligible.includes(protectedJob.id));
      await remove(protectedJob, 409);
    }
    assert.equal((await send(records('payments', voidedReceipt.id), { token: admin })).payload.status, 'voided');

    const race = await register(standard);
    assert.ok((await eligible()).includes(race.id));
    const [deletion, payment] = await Promise.all([
      remove(race, null),
      send(records('payments'), { method: 'POST', token: cashier, status: null, body: {
        registration: race.id, amount: race.balance, payment_type: 'full',
        payment_method: 'cash', cash_tendered: race.balance,
      } }),
    ]);
    assert.ok((deletion.status === 204 && payment.status === 409) || (deletion.status === 409 && payment.status === 200));
    const ledgerFilter = new URLSearchParams({ filter: `registration = '${race.id}'` });
    const ledger = (await send(records('payments') + '?' + ledgerFilter, { token: cashier })).payload;
    assert.equal(ledger.totalItems, payment.status === 200 ? 1 : 0);
    await registrations(race, admin, undefined, deletion.status === 204 ? 404 : 200);
  });
  await t.test('Cashier confirms discount and payment atomically and replays only the same attempt', async () => {
    const studio = await create('packages', {
      code: 'POS-STUDIO', name: 'POS Studio Test', amount: 750, is_active: true, revenue_category: 'studio',
    });
    const grooming = await create('add_ons', {
      code: 'POS-GROOM', name: 'POS Grooming Test', amount: 200, is_active: true, revenue_category: 'mua', requires_mua: true,
    });
    const load = async (job) => (await registrations(job, cashier)).payload;
    const entries = (collection, job, token = admin) => send(records(collection) + '?' + new URLSearchParams({
      filter: "registration = '" + job.id + "'",
    }), { token }).then(({ payload }) => payload.items);
    // The cashier types a priority number at the first collection (the stub handed to the client).
    let stub = 100;
    const request = (job, key, due, percentage, amount, reason = 'SSC President') => ({
      clientKey: key, updated: job.updated, balanceDue: due * 100, queueNumber: job.job_order_no ? undefined : ++stub,
      discount: percentage == null ? undefined : { percentage, reason },
      payment: amount == null ? undefined : { amount, type: 'full', method: 'cash', cash: amount, cashierName: 'Test Cashier' },
    });
    // A body without a priority number gets one per confirmation key (the same key replays the same number).
    const stubs = new Map();
    const withStub = (job, body) => 'queueNumber' in body || job.job_order_no ? body
      : { ...body, queueNumber: stubs.get(body.clientKey) ?? stubs.set(body.clientKey, ++stub).get(body.clientKey) };
    const confirm = (job, body, status = 200, token = cashier) => send(api + '/registrations/' + job.id + '/confirm-payment', {
      method: 'POST', token, status, body: withStub(job, body),
    }).then(({ payload }) => payload);

    const mixed = await load(await register(studio, [{ id: grooming.id }]));
    assert.deepEqual([mixed.balance, mixed.revenue_terms], [950, { studio: 75000, mua: 20000, unallocated: 0 }]);
    const draft = request(mixed, 'pos-mixed', 575, 50, 575);
    await confirm(mixed, draft, 403, artists[0].token);
    await confirm(mixed, { ...draft, updated: 'stale' }, 409);
    await confirm(mixed, { ...draft, balanceDue: 57400 }, 409);
    await confirm(mixed, { ...draft, discount: { percentage: 101, reason: 'Out of range' } }, 400);
    await confirm(mixed, { ...draft, discount: { percentage: 50, reason: ' ' } }, 400);
    await confirm(mixed, { ...draft, payment: { ...draft.payment, method: 'invalid' } }, 400);
    // Rejected by the standard payment hook after the proposed discount was saved inside the transaction.
    await confirm(mixed, { ...draft, payment: { ...draft.payment, amount: 574 } }, 400);
    const rolledBack = await load(mixed);
    assert.deepEqual([rolledBack.balance, rolledBack.revenue_discount, none(rolledBack.job_order_no)], [950, null, null]);
    assert.equal((await entries('payments', mixed)).length, 0);
    assert.equal((await entries('cashier_confirmations', mixed)).length, 0);

    // Priority numbers: required at the first collection, a whole number, one client per number per day.
    await confirm(mixed, { ...draft, queueNumber: null }, 400);
    await confirm(mixed, { ...draft, queueNumber: 0 }, 400);
    await confirm(mixed, { ...draft, queueNumber: 1.5 }, 400);
    const [first, retry] = await Promise.all([confirm(mixed, draft), confirm(mixed, draft)]);
    assert.ok(first.paymentId && first.registration.job_order_no);
    // The typed number is theirs at once; they join the Photo Floor queue only after grooming.
    assert.deepEqual([first.registration.queue_number, first.registration.queue_issued_at], [draft.queueNumber, ''],
      'Purchased grooming still precedes photography');
    const sameStub = await load(await register(studio));
    const taken = await send(api + '/registrations/' + sameStub.id + '/confirm-payment', { method: 'POST', token: cashier, status: 409,
      body: { ...request(sameStub, 'pos-same-stub', 750, null, 750), queueNumber: draft.queueNumber } });
    assert.match(taken.payload.message, new RegExp(`Priority number ${draft.queueNumber} is already given to`));
    assert.equal(retry.paymentId, first.paymentId);
    // A paid retake's fee is never discounted: a 10% discount stays 10% of the rest.
    const retaken = await load(await register(studio));
    await confirm(retaken, request(retaken, 'pos-retake', 675, 10, 675));
    await shoot(retaken, 'shooting');
    await shoot(retaken, 'done_shooting');
    const charged = (await send(`${api}/shoot/${retaken.id}/retake`, { method: 'POST', token: admin, body: { reason: 'New look', paid: true, fee: 100 } })).payload;
    assert.deepEqual([charged.total, charged.balance], [775, 100], 'The ₱100 retake fee is charged in full.');
    const afterRetake = await load(retaken);
    assert.equal(afterRetake.revenue_discount.studio, 7500, 'The discount did not grow with the retake fee.');
    // Repricing the order later keeps the fee out of the discount too.
    const repriced = (await registrations(retaken, admin, { other_fees: 150 })).payload;
    assert.deepEqual([repriced.revenue_discount.studio, repriced.total_amount], [8000, 820], '10% of ₱750 + the ₱50 admin fee; the ₱100 retake fee stays full.');
    await confirm(mixed, { ...draft, discount: { percentage: 50, reason: 'Changed request' } }, 409);
    const [payment] = await entries('payments', mixed);
    assert.equal((await entries('payments', mixed)).length, 1);
    assert.match(payment.receipt_no, /^OR-/);
    assert.deepEqual([payment.amount, payment.balance_before, payment.balance_after], [575, 575, 0]);
    assert.deepEqual([payment.discount_snapshot.studio, payment.discount_snapshot.mua,
      payment.discount_snapshot.percentage, payment.discount_snapshot.reason], [37500, 0, 50, 'SSC President']);
    const [audit] = await entries('cashier_confirmations', mixed);
    assert.equal((await entries('cashier_confirmations', mixed)).length, 1);
    assert.deepEqual([audit.discount_before, audit.discount_after.studio, audit.payment_id], [null, 37500, payment.id]);
    const settled = await load(mixed);
    assert.deepEqual([settled.total_amount, settled.paid_amount, settled.balance, settled.payment_status], [575, 575, 0, 'fully_paid']);
    assert.deepEqual(settled.revenue_terms, { studio: 37500, mua: 20000, unallocated: 0 });
    const { buildAudit } = await vite.ssrLoadModule('/src/features/admin/auditData.ts');
    const { analyticsCollected, netCollections, discountCredits, revenue } = buildAudit([settled], [payment], []).totals;
    assert.deepEqual([analyticsCollected, netCollections, discountCredits], [950, 575, 375]);
    assert.deepEqual(revenue, { studio: 375, mua: 200, unallocated: 0 });
    // The school / package breakdowns: cash revenue (equal to Studio revenue) and the discount apart,
    // and billed − discount − revenue − still to settle = 0.
    const [school] = buildAudit([settled], [payment], []).bySchool.filter((group) => group.count);
    assert.deepEqual([school.billed, school.discount, school.collected, school.balance], [750, 375, 375, 0]);
    assert.deepEqual([school.muaBilled, school.muaDiscount, school.muaCollected, school.muaBalance], [200, 0, 200, 0]);
    const reasonEdit = request(settled, 'pos-reason', 0, 50, null);
    reasonEdit.discount = { reason: 'Student council representative' };
    await confirm(settled, reasonEdit, 409);
    assert.deepEqual((await load(mixed)).revenue_discount, settled.revenue_discount);
    assert.equal((await entries('payments', mixed))[0].discount_snapshot.reason, 'SSC President');

    const mixedComplimentaryStudio = await load(await register(studio, [{ id: grooming.id }]));
    const mixedFullyDiscounted = await confirm(mixedComplimentaryStudio, request(mixedComplimentaryStudio, 'pos-mua-due', 200, 100, 200));
    assert.deepEqual([mixedFullyDiscounted.registration.paid_amount, mixedFullyDiscounted.registration.revenue_discount.mua], [200, 0]);

    const standardJob = await load(await register(studio));
    const ordinary = await confirm(standardJob, request(standardJob, 'pos-ordinary', 750, null, 750));
    assert.ok(ordinary.paymentId && ordinary.registration.job_order_no && ordinary.registration.queue_number);
    assert.equal(ordinary.registration.balance, 0);

    const complimentary = await load(await register(studio));
    const compDraft = request(complimentary, 'pos-comp', 0, 100, null);
    const comp = await confirm(complimentary, compDraft);
    assert.equal((await confirm(complimentary, compDraft)).registration.job_order_no, comp.registration.job_order_no);
    assert.ok(comp.registration.job_order_no && comp.registration.queue_number);
    assert.deepEqual([comp.paymentId, comp.registration.paid_amount, comp.registration.balance,
      comp.registration.payment_status, (await entries('payments', complimentary)).length], ['', 0, 0, 'fully_paid', 0]);
    await documents(complimentary, [[`JO-${comp.registration.job_order_no}.pdf`, pdf('complimentary settlement')]], cashier);

    const editable = await load(await register(studio));
    const initial = request(editable, 'pos-initial', 600, 20, 300);
    initial.payment.type = 'initial';
    await confirm(editable, initial);
    const old = await load(editable);
    assert.deepEqual([old.balance, old.revenue_discount.studio], [300, 15000]);
    const replacement = request(old, 'pos-replacement', 75, 50, 75, 'Corrected discount reason');
    replacement.payment.type = 'additional';
    await confirm(editable, replacement, 409);
    await confirm(editable, { ...replacement, discount: { amount: 375, reason: 'Fixed replacement' } }, 409);
    await confirm(editable, { ...replacement, discount: { percentage: 0 } }, 409);

    const additional = request(old, 'pos-additional', 300, null, 300);
    additional.payment.type = 'additional';
    const paid = await confirm(editable, additional);
    assert.deepEqual([paid.registration.balance, paid.registration.paid_amount,
      paid.registration.revenue_discount.studio], [0, 600, 15000]);
    const ledger = await entries('payments', editable);
    assert.equal(ledger.length, 2);
    const followUp = ledger.find((p) => p.id === paid.paymentId);
    assert.deepEqual([followUp.balance_before, followUp.amount, followUp.balance_after, followUp.discount_snapshot], [300, 300, 0, null]);
    assert.equal(ledger.find((p) => p.id !== paid.paymentId).discount_snapshot.studio, 15000);

    // A fixed peso discount: comes off the Studio charges, so it works even while another charge has
    // no revenue type (where a percentage is refused); it can't exceed the Studio charges.
    const unclassifiedAddOn = await create('add_ons', { code: 'POS-UNCL', name: 'POS Unclassified Test', amount: 400, is_active: true, revenue_category: 'studio' });
    const blankDb = new DatabaseSync(join(data, 'data.db'));
    try { blankDb.prepare("UPDATE add_ons SET revenue_category = '' WHERE id = ?").run(unclassifiedAddOn.id); } finally { blankDb.close(); }
    // Saving it again needs a type.
    await send(records('add_ons', unclassifiedAddOn.id), { token: admin, method: 'PATCH', status: 400, body: { amount: 400 } });
    const partly = await load(await register(studio, [{ id: unclassifiedAddOn.id }]));
    assert.deepEqual(partly.revenue_terms, { studio: 75000, mua: 0, unallocated: 40000 });
    await confirm(partly, request(partly, 'pos-uncl-pct', 1035, 10, 1035), 400);
    const fixed = (amount, due, key, pay = due) => ({
      clientKey: key, updated: partly.updated, balanceDue: due * 100, discount: { amount, reason: 'Loyal client' },
      payment: { amount: pay, type: 'full', method: 'cash', cash: pay, cashierName: 'Test Cashier' },
    });
    await confirm(partly, fixed(751, 399, 'pos-fixed-too-much'), 400);
    await confirm(partly, fixed(0, 1150, 'pos-fixed-zero'), 400);
    await confirm(partly, fixed(12.5, 1137.5, 'pos-fixed-decimal'), 400);
    const fixedPaid = await confirm(partly, fixed(200, 950, 'pos-fixed'));
    assert.deepEqual([fixedPaid.registration.total_amount, fixedPaid.registration.balance], [950, 0]);
    assert.deepEqual([fixedPaid.registration.revenue_discount.studio, fixedPaid.registration.revenue_discount.fixed,
      fixedPaid.registration.revenue_discount.reason], [20000, true, 'Loyal client']);
    assert.deepEqual(fixedPaid.registration.revenue_terms, { studio: 55000, mua: 0, unallocated: 40000 });
    const [fixedPayment] = await entries('payments', partly);
    assert.deepEqual([fixedPayment.discount_snapshot.studio, fixedPayment.discount_snapshot.fixed], [20000, true]);
    const { orderDiscountCell: discountCellOf } = await vite.ssrLoadModule('/src/features/receipts/receiptData.ts');
    assert.deepEqual(discountCellOf(fixedPaid.registration, false), { label: 'Discount (fixed amount)', value: '-PHP 200.00 · Loyal client' });

    // A percentage that lands on centavos (50% of ₱3,845 = ₱1,922.50) is rounded to the nearest whole peso,
    // so the balance stays payable: payments are whole pesos.
    const oddPackage = await create('packages', { code: 'ODD-3845', name: 'Odd price', amount: 3845, is_active: true, revenue_category: 'studio' });
    const odd = await load(await register(oddPackage));
    const oddPaid = await confirm(odd, request(odd, 'pos-odd-50', 1922, 50, 1922));
    assert.deepEqual([oddPaid.registration.revenue_discount.studio, oddPaid.registration.total_amount, oddPaid.registration.balance],
      [192300, 1922, 0]);
    // A payment with centavos is refused with a clear reason (the payments table only takes whole pesos).
    const cents = await load(await register(oddPackage));
    const refusedCents = await confirm(cents, { ...request(cents, 'pos-cents', 3845, null, 100), payment: { amount: 100.5, type: 'full', method: 'cash', cash: 101, cashierName: 'Test Cashier' } }, 400);
    assert.doesNotMatch(refusedCents.message, /Something went wrong/);

    // Repricing a paid order with a discount: a rate is worked out again on the new Studio charges
    // (rounded to the peso), so the label stays true; the change is in the order's history.
    const frame = await create('add_ons', { code: 'POS-REFIT', name: 'Refit Frame', amount: 400, is_active: true, revenue_category: 'studio' });
    const oddSaved = await load(odd);
    const studioBefore = oddSaved.revenue_terms.studio + oddSaved.revenue_discount.studio;
    const rateCredit = Math.round((studioBefore + 40000) * 50 / 10000) * 100;
    const regrown = (await registrations(oddSaved, admin, {
      add_ons: [...(oddSaved.add_ons || []).map((item) => ({ id: item.id })), { id: frame.id }],
    })).payload;
    assert.deepEqual([regrown.revenue_discount.studio, regrown.revenue_discount.percentage, !!regrown.revenue_discount.fixed],
      [rateCredit, 50, false]);
    assert.equal(regrown.total_amount, (studioBefore + 40000 + oddSaved.revenue_terms.mua - rateCredit) / 100);
    assert.equal(regrown.balance, regrown.total_amount - oddSaved.paid_amount);
    assert.deepEqual(regrown.revenue_terms.studio, studioBefore + 40000 - rateCredit);
    assert.deepEqual(regrown.order_changes.at(-1).discount, { from: oddSaved.revenue_discount.studio / 100, to: rateCredit / 100 });

    // A fixed discount larger than the new Studio charges (a downgrade) is lowered to them instead of
    // blocking the edit (a discount can't be changed once paid); the client is owed the difference back.
    const cheap = await create('packages', { code: 'POS-CHEAP', name: 'Cheap Studio', amount: 100, is_active: true, revenue_category: 'studio' });
    const partlySaved = await load(partly);
    const downgraded = (await registrations(partlySaved, admin, { package: cheap.id })).payload;
    assert.deepEqual([downgraded.revenue_discount.studio, downgraded.revenue_discount.fixed, downgraded.revenue_discount.refit.capped],
      [10000, true, true]);
    assert.deepEqual(downgraded.revenue_terms, { studio: 0, mua: 0, unallocated: 40000 });
    assert.deepEqual([downgraded.total_amount, downgraded.balance], [400, 0]);
    assert.equal(downgraded.paid_amount - downgraded.total_amount, 550, 'the overpaid amount is a refund due');

    // Priority numbers can be corrected: a number another client holds that day is named at once
    // (live check and the change itself); a swap exchanges two numbers; every change is logged.
    const holder = await load(mixed);
    const other = await load(standardJob);
    const check = (number, id) => send(api + '/priority-number/check?' + new URLSearchParams({ number: String(number), ...(id ? { id } : {}) }),
      { token: cashier }).then(({ payload }) => payload);
    const takenCheck = await check(holder.queue_number, other.id);
    assert.deepEqual([takenCheck.free, takenCheck.holder.id, takenCheck.day], [false, holder.id, other.queue_day]);
    assert.equal((await check(holder.queue_number, holder.id)).free, true, 'a client never blocks their own number');
    assert.equal((await check(9500)).free, true);
    await send(api + '/priority-number/check?number=0', { token: cashier, status: 400 });
    await send(api + '/priority-number/check?number=5', { token: artists[0].token, status: 403 });
    const change = (job, body, status = 200, token = cashier) => send(api + '/registrations/' + job.id + '/priority-number', {
      method: 'POST', token, status, body,
    }).then(({ payload }) => payload);
    const refused = await change(other, { number: holder.queue_number }, 409);
    assert.match(refused.message, new RegExp(`Priority number ${holder.queue_number} is already given to`));
    assert.equal(refused.holder.id, holder.id);
    await change(other, { number: 10000 }, 400);
    await change(other, { number: 9500 }, 403, artists[0].token);
    // The number is server-owned: never through a record update.
    await registrations(other, admin, { queue_number: 9501 }, 403);
    const moved = await change(other, { number: 9500 });
    assert.deepEqual([moved.changed, moved.registration.queue_number, moved.registration.queue_day], [true, 9500, other.queue_day]);
    assert.deepEqual(moved.registration.priority_changes.map(({ from, to }) => [from, to]), [[other.queue_number, 9500]]);
    assert.equal((await change(moved.registration, { number: 9500 })).changed, false);
    const swapped = await change(other, { number: holder.queue_number, swapWith: holder.id });
    assert.deepEqual([swapped.registration.queue_number, swapped.swapped.id], [holder.queue_number, holder.id]);
    const holderAfter = await load(holder);
    assert.equal(holderAfter.queue_number, 9500);
    assert.deepEqual(holderAfter.priority_changes.at(-1).swapped_with.id, other.id);
    // Nobody else's number moved, and the cashier's next typed number is checked against the new ones.
    assert.equal((await check(9500, other.id)).holder.id, holder.id);
  });

  await t.test('cashiers edit unpaid and paid job orders like the admin, and every edit is audited', async () => {
    const eligible = async (id) => (await send(api + '/cashier-editable-registrations' +
      (id ? '?' + new URLSearchParams({ id }) : ''), { token: cashier })).payload;
    const load = async (client) => (await registrations(client, cashier)).payload;
    const edit = async (client, fields, status = 200, token = cashier) => (await registrations(client, token, {
      cashier_edit_version: client.updated, ...fields,
    }, status)).payload;
    const history = async (client) => (await send(records('cashier_registration_edits') +
      '?filter=' + encodeURIComponent(`registration = "${client.id}"`), { token: admin })).payload.items;
    const replacement = await create('packages', {
      code: 'CASHIER-EDIT', name: 'Corrected Package', amount: 4600, is_active: true, revenue_category: 'studio',
      option_groups: [{ id: 'attire', name: 'Attire', pick: 1, choices: [
        { id: 'formal', label: 'Formal' }, { id: 'casual', label: 'Casual' },
      ] }],
    });
    const extra = await create('add_ons', { code: 'CASHIER-EXTRA', name: 'Extra Print', amount: 500, is_active: true, revenue_category: 'studio' });
    const client = await load(await register(standard, [{ id: makeup.id }]));
    assert.ok((await eligible()).includes(client.id));
    assert.deepEqual(await eligible(client.id), [client.id]);
    await edit(client, { notes: 'No access' }, 403, photographer);
    await registrations(client, cashier, { family_name: 'No authorization marker' }, 403);
    await edit(client, { other_fees: 1 }, 403);
    await edit(client, { paid_amount: 1000 }, 403);
    await edit(client, { job_order_no: '90000' }, 403);
    await edit(client, { level: '' }, 400);
    await edit(client, { mobile_number: 'wrong' }, 400);
    await edit(client, { package: replacement.id }, 400);
    assert.deepEqual(await history(client), []);

    const saved = await edit(client, {
      family_name: 'Corrected', section: 'B', package: replacement.id,
      package_options: [{ group: replacement.option_groups[0].id, choices: ['casual'] }],
      add_ons: [{ id: extra.id, amount: 1 }],
    });
    assert.equal(saved.id, client.id);
    assert.deepEqual([saved.status, saved.paid_amount, none(saved.job_order_no), saved.payment_status], ['pending_payment', 0, null, 'unpaid']);
    assert.equal(saved.package_snapshot.amount, 4600);
    assert.equal(saved.add_ons.find(({ id }) => id === extra.id).amount, 500);
    assert.ok(!saved.add_ons.some(({ id }) => id === makeup.id));
    assert.equal(saved.makeup_service, '');
    assert.equal(saved.total_amount, 4600 + saved.add_ons.reduce((sum, item) => sum + item.amount, 0));
    assert.equal(saved.balance, saved.total_amount);
    assert.equal(saved.package_options[0].choices[0].label, 'Casual');
    assert.deepEqual(await load(client), saved);
    const [entry] = await history(client);
    assert.equal(entry.role, 'cashier');
    assert.ok(entry.actor_id && entry.actor_name && entry.created);
    assert.deepEqual(entry.changes.find(({ field }) => field === 'family_name'),
      { field: 'family_name', before: client.family_name, after: 'CORRECTED' });
    assert.deepEqual(entry.changes.find(({ field }) => field === 'total_amount'),
      { field: 'total_amount', before: client.total_amount, after: saved.total_amount });
    assert.equal(entry.changes.find(({ field }) => field === 'add_ons').after.find(({ id }) => id === extra.id).amount, 500);
    await send(records('cashier_registration_edits'), { token: cashier, status: 200 })
      .then(({ payload }) => assert.equal(payload.totalItems, 0));
    await send(records('cashier_registration_edits', entry.id), { token: cashier, status: 404 });
    await edit(client, { notes: 'Stale form' }, 409);
    assert.equal((await history(client)).length, 1);

    // Paid job orders too, with the admin's rights over the job order itself.
    const fullPayment = await pay(saved, saved.balance);
    assert.equal(fullPayment.balance_before, saved.balance);
    const fullyPaid = await load(client);
    assert.deepEqual(await eligible(client.id), [client.id]);
    assert.ok(fullyPaid.job_order_no);
    await edit(saved, { family_name: 'Stale form after payment' }, 409);
    const renamed = await edit(fullyPaid, { given_name: 'Paid fix' });
    assert.deepEqual([renamed.given_name, renamed.status, renamed.job_order_no], ['PAID FIX', fullyPaid.status, fullyPaid.job_order_no]);
    // Removing an add-on from a paid order (admin only before): the total drops and the order is
    // overpaid (the refund is recorded in the ledger); the change is in the order's history.
    const lowered = await edit(renamed, { add_ons: [] });
    assert.equal(lowered.total_amount, renamed.total_amount - 500);
    assert.ok(lowered.paid_amount > lowered.total_amount, 'Overpaid now.');
    assert.equal(lowered.order_changes.at(-1).removed[0].name, 'Extra Print');
    assert.equal((await history(client)).length, 3, 'Every cashier edit is audited.');
    // Still never: workflow statuses, other fees, money and job order fields.
    await edit(lowered, { status: 'released' }, 403);
    await edit(lowered, { other_fees: 1 }, 403);
    await edit(lowered, { paid_amount: 1 }, 403);
    assert.equal((await registrations(lowered, admin, { notes: 'Admin correction' })).payload.notes, 'Admin correction');

    // A released order's gender can be corrected at the counter too; the options sold stay as they were.
    await send(`${api}/photography-done/${lowered.id}`, { method: 'POST', token: admin, body: { done: true, reason: 'Gender correction test' } });
    await send(api + '/production-status', { method: 'POST', token: admin, body: { ids: [lowered.id], status: 'ready_for_pickup' } });
    await registrations(lowered, cashier, { status: 'released', framing_status: 'released', claimed_by: 'Client' });
    const sold = await load(lowered);
    const otherGender = sold.gender === 'male' ? 'female' : 'male';
    const regendered = await edit(sold, { gender: otherGender });
    assert.deepEqual([regendered.gender, regendered.package_options, regendered.total_amount], [otherGender, sold.package_options, sold.total_amount]);
    // The options themselves still can't change after release.
    await edit(regendered, { package_options: [{ group: 'attire', choices: ['formal'] }] }, 400);

    const partial = await load(await register(standard));
    await pay(partial, Math.round(partial.balance / 2), 'initial');
    const partiallyPaid = await load(partial);
    assert.equal(partiallyPaid.payment_status, 'downpayment');
    assert.equal((await edit(partiallyPaid, { notes: 'Downpayment order fixed' })).notes, 'Downpayment order fixed');

    const issued = await load(await register(standard));
    const db = new DatabaseSync(join(data, 'data.db'));
    try {
      db.prepare("UPDATE registrations SET job_order_no = '99999' WHERE id = ?").run(issued.id);
    } finally { db.close(); }
    const issuedOnly = await load(issued);
    assert.deepEqual([issuedOnly.paid_amount, issuedOnly.job_order_no], [0, '99999']);
    assert.equal((await edit(issuedOnly, { notes: 'Numbered order fixed' })).notes, 'Numbered order fixed');
    // A cancelled order is not edited (restore it first).
    await send(`${api}/registrations/${partial.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'Test cancel' } });
    await edit(await load(partial), { notes: 'Cancelled' }, 409);
    assert.ok(!(await eligible()).includes(partial.id));

    const competing = await load(await register(standard));
    const change = { cashier_edit_version: competing.updated, notes: 'Concurrent cashier correction' };
    const confirmation = { clientKey: 'cashier-edit-race', updated: competing.updated, balanceDue: Math.round(competing.balance * 100), queueNumber: 9001,
      payment: { amount: competing.balance, type: 'full', method: 'cash', cash: competing.balance, cashierName: 'Test Cashier' } };
    const competingResults = await Promise.all([
      registrations(competing, cashier, change, 0),
      send(`${api}/registrations/${competing.id}/confirm-payment`, { method: 'POST', token: cashier, body: confirmation, status: 0 }),
    ]);
    assert.deepEqual(competingResults.map(({ status }) => status).sort(), [200, 409]);
  });

  await t.test('the public form rejects stale configuration and retries a submission exactly once', async () => {
    const before = await registrationCatalog();
    assert.match(before.version, /^[a-f0-9]{64}$/);
    assert.equal((await registrationCatalog()).version, before.version);
    assert.ok(before.schoolCourses.some((assignment) => assignment.school_id === school.id
      && assignment.level === level.id && assignment.expand.course_id.id === course.id));
    const kioskAddOn = await create('add_ons', {
      code: 'KIOSK-VERSION', name: 'Kiosk Custom Service', amount: 200, is_active: true,
      revenue_category: 'mua', requires_mua: true,
    });
    const secondService = await create('add_ons', {
      code: 'KIOSK-GROOM', name: 'Kiosk Grooming', amount: 50, is_active: true,
      revenue_category: 'mua', requires_mua: true,
    });
    const kioskPrint = await create('add_ons', {
      code: 'KIOSK-PRINT', name: 'Kiosk Print', amount: 100, is_active: true, revenue_category: 'studio',
    });
    const added = await registrationCatalog();
    assert.notEqual(added.version, before.version);
    assert.equal(added.addOns.find(({ id }) => id === kioskAddOn.id).revenue_category, 'mua');
    assert.equal(added.addOns.find(({ id }) => id === kioskAddOn.id).requires_mua, true);
    const studioSettings = (await send(records('studio_settings') + "?filter=key='main'")).payload.items[0];
    await send(records('studio_settings', studioSettings.id), {
      token: admin, method: 'PATCH', body: { pickup_message: 'Pickup-only edit for the version regression test.' },
    });
    assert.equal((await registrationCatalog()).version, added.version);

    const permittedAddOns = [{ id: kioskAddOn.id }, { id: kioskPrint.id }];
    const form = await registrationForm(standard, [...permittedAddOns, { id: secondService.id }], { registration_version: added.version });
    const submit = (status = 200) => send(records('registrations'), { method: 'POST', body: form, status });
    assert.match((await submit(400)).payload.message, /Choose only one Makeup Artist Service/);
    form.set('add_ons', JSON.stringify(permittedAddOns));
    await patchCatalog('add_ons', kioskAddOn, { amount: 250 });
    const priced = await registrationCatalog();
    assert.notEqual(priced.version, added.version);
    assert.match((await submit(409)).payload.message, /updated/i);
    form.set('registration_version', priced.version);
    const [first, retry] = await Promise.all([submit(), submit()]);
    assert.equal(first.payload.id, retry.payload.id);
    const registration = [first.payload, retry.payload].find((payload) => Array.isArray(payload.add_ons));
    assert.equal(registration.add_ons.find(({ id }) => id === kioskAddOn.id).amount, 250);
    assert.ok(registration.add_ons.some(({ id }) => id === kioskPrint.id));
    assert.equal(registration.makeup_service, kioskAddOn.name);
    assert.equal([first, retry].filter(({ payload }) => Object.hasOwn(payload, 'total_amount')).length, 1);

    await patchCatalog('add_ons', kioskAddOn, { is_active: false });
    const disabled = await registrationCatalog();
    assert.notEqual(disabled.version, priced.version);
    assert.ok(!disabled.addOns.some(({ id }) => id === kioskAddOn.id));
    // A resubmit (the first reply was lost) says what was saved, not what was sent this time.
    form.set('family_name', 'Changed Since');
    const again = (await submit()).payload;
    assert.deepEqual([again.id, again.saved.family_name, again.saved.total_amount, again.saved.expand.package.name],
      [registration.id, registration.family_name, registration.total_amount, standard.name]);
    form.set('registration_request_id', randomUUID());
    await submit(409);
    form.set('registration_version', disabled.version);
    await submit(400);
    form.set('add_ons', '[]');
    form.delete('registration_version');
    await submit(409);
  });

  // DEV CON MUA station switch: while off, clients with makeup skip the MUA queue and go straight to
  // the photographers; the money stays on the order, credited to no artist (shared MUA money).
  await t.test('the MUA station can be turned off: makeup is skipped, the money is kept', async () => {
    const station = (off, token = admin, status = 200) =>
      send(`${api}/devcon/mua-station`, { method: 'POST', token, status, body: { off } }).then((r) => r.payload);
    await station(true, photographer, 403);
    await station('yes', admin, 400);
    const glam = await create('add_ons', { code: 'GLAM-OFF', name: 'Glam makeup', amount: 300, is_active: true, revenue_category: 'mua', requires_mua: true });
    const payFull = async (student) => {
      const total = (await registrations(student)).payload.total_amount;
      await pay(student, total);
    };
    const waitingMua = await register(standard, [{ id: glam.id }]);
    await payFull(waitingMua);
    let record = (await registrations(waitingMua)).payload;
    assert.deepEqual([record.makeup_state, !!record.queue_number], ['', false], 'Station on: waits for an artist.');
    const switched = await station(true);
    assert.ok(switched.muaStationOff && switched.released >= 1, JSON.stringify(switched));
    record = (await registrations(waitingMua)).payload;
    assert.deepEqual([record.makeup_state, record.makeup_skipped, record.queue_number > 0], ['completed', true, true],
      'Turning the station off releases the clients waiting for an artist.');
    assert.equal((await send(api + '/devcon/summary', { token: admin })).payload.muaStationOff, true);
    await send(records('registrations', waitingMua.id), { token: admin, method: 'PATCH', body: { makeup_skipped: false }, status: 403 });

    const direct = await register(standard, [{ id: glam.id }]);
    assert.equal((await registrations(direct)).payload.makeup_skipped, false);
    await payFull(direct);
    record = (await registrations(direct)).payload;
    assert.deepEqual([record.makeup_state, record.makeup_skipped, record.queue_number > 0, record.makeup_service], ['completed', true, true, 'Glam makeup']);
    await shoot(direct, 'shooting');
    assert.equal((await registrations(direct)).payload.total_amount, record.total_amount, 'The MUA charge stays on the order.');
    const payouts = (await send(`${api}/mua-payouts?from=${today}&to=${today}`, { token: admin })).payload;
    assert.ok(payouts.shared.some((line) => line.jobId === direct.id && line.item === 'Glam makeup' && line.amount === 300),
      'The skipped service is the MUA team\'s money, not one artist\'s.');
    assert.ok(!payouts.lines.some((line) => line.jobId === direct.id));

    await station(false);
    const normal = await register(standard, [{ id: glam.id }]);
    await payFull(normal);
    record = (await registrations(normal)).payload;
    assert.deepEqual([record.makeup_state, record.makeup_skipped, !!record.queue_number], ['', false, false], 'Back on: the MUA queue again.');
  });

  await t.test('cashier day close compares the count with the payments and keeps every count', async () => {
    const me = (await login('cashier', 'password123')).record;
    const sum = (values) => ['cash', 'gcash', 'maya', 'card'].reduce((total, method) => total + Math.round(values[method] * 100), 0) / 100;
    const myDay = async () => (await send(api + '/day-close', { token: cashier })).payload;
    const closeDay = (body, status = 200) => send(api + '/day-close', { method: 'POST', token: cashier, body, status }).then((r) => r.payload);
    const report = async (day) => (await send(`${api}/day-close/report?from=${day}&to=${day}`, { token: admin })).payload
      .rows.find((row) => row.cashierId === me.id);
    const pkg = await create('packages', { code: 'DAYCLOSE', name: 'Day close package', amount: 1500, is_active: true, revenue_category: 'studio' });

    const before = await myDay();
    const client = await register(pkg, []);
    // Who took the money is the signed-in account, whatever the request says.
    const paid = await pay(client, client.total_amount, 'full', 200, { cashier_id: 'spoofed12345678' });
    assert.equal(paid.cashier_id, me.id);
    const day = await myDay();
    assert.equal(day.row.expected.cash, (before.row?.expected.cash ?? 0) + client.total_amount);
    const counted = { ...day.row.expected, cash: day.row.expected.cash + 500 };

    await send(`${api}/day-close/report?from=${day.day}&to=${day.day}`, { token: cashier, status: 403 });
    await closeDay({ day: '2999-01-01', counted }, 400);
    // Off, and no note: refused, nothing saved.
    await closeDay({ day: day.day, float: 500, counted: { ...counted, cash: counted.cash - 300 } }, 422);
    assert.equal((await myDay()).row.closes, 0);

    const first = await closeDay({ day: day.day, float: 500, counted });
    assert.match(first.closeNo, /^DC-\d{6}$/);
    assert.deepEqual([first.recount, sum(first.difference), first.expected.cash], [0, 0, counted.cash]);
    let row = await report(day.day);
    assert.equal(row.status, 'matched');

    // A payment after the count: the day no longer matches until the cashier counts again.
    const late = await register(pkg, []);
    await pay(late, late.total_amount);
    row = await report(day.day);
    assert.deepEqual([row.status, row.afterClose.payments, sum(row.difference)], ['changed', 1, -late.total_amount]);

    const recount = await closeDay({ day: day.day, float: 500, counted: { ...counted, cash: counted.cash + late.total_amount - 100 }, note: 'Gave ₱100 too much change' });
    assert.deepEqual([recount.recount, sum(recount.difference)], [1, -100]);
    row = await report(day.day);
    assert.deepEqual([row.status, row.closes, sum(row.difference), row.close.note], ['difference', 2, -100, 'Gave ₱100 too much change']);

    // A payment voided before a count and unvoided after it: the day says why the figures moved.
    const flip = (action, reason) => send(`${api}/payments/${paid.id}/${action}`, { method: 'POST', token: admin, body: { reason } });
    await flip('void', 'Voided by mistake');
    row = await report(day.day);
    assert.deepEqual([row.afterClose.voids, row.afterClose.unvoids, row.afterClose.amount], [1, 0, -client.total_amount]);
    await closeDay({ day: day.day, float: 500, counted: { ...counted, cash: counted.cash + late.total_amount - client.total_amount } });
    await flip('unvoid', 'It was paid after all');
    row = await report(day.day);
    assert.deepEqual([row.status, row.afterClose.voids, row.afterClose.unvoids, row.afterClose.amount], ['changed', 0, 1, client.total_amount]);
    const logged = (await send(`${api}/activity?from=${day.day}&to=${day.day}`, { token: admin })).payload;
    const titles = logged.events.filter((event) => event.detail.includes(paid.receipt_no)).map((event) => event.title);
    assert.ok(titles.includes('Payment voided') && titles.includes('Payment unvoided'), titles.join(', '));

    // The cashier money switch: off by default; on, only ticked cashiers refund or change a paid discount.
    const rights = (token, body, status = 200) => send(api + '/money-rights', body ? { method: 'POST', token, body, status } : { token, status }).then((r) => r.payload);
    assert.deepEqual([(await rights(cashier)).restricted, (await rights(cashier)).allowed], [false, true]);
    await rights(cashier, { restricted: false }, 403);
    await send(records('users', me.id), { method: 'PATCH', token: cashier, body: { money_allowed: true }, status: 404 });
    await rights(admin, { restricted: true });
    assert.equal((await rights(cashier)).allowed, false);
    const giver = await register(pkg, []);
    await pay(giver, giver.total_amount);
    const lower = async (token, status) => registrations(giver, token, {
      cashier_edit_version: (await registrations(giver)).payload.updated, order_discount: { studio: 100, mua: 0, reason: 'goodwill' } }, status);
    await lower(cashier, 403);
    await registrations(giver, admin, { order_discount: { studio: 100, mua: 0, reason: 'goodwill' } });
    const giveBack = (status) => send(api + '/refunds', { method: 'POST', token: cashier, status,
      body: { registrationId: giver.id, amount: 100, method: 'cash', reason: 'goodwill', clientKey: randomUUID() } });
    await giveBack(403);
    await rights(admin, { cashier: me.id, allowed: true });
    assert.equal((await rights(cashier)).allowed, true);
    await giveBack(200);
    await rights(admin, { cashier: me.id, allowed: false });
    // Not allowed, the cashier can still sell and remove items on a paid discounted order: the rate follows.
    const rated = await register(pkg, []);
    await pay(rated, rated.total_amount);
    await registrations(rated, admin, { order_discount: { percentage: 10, reason: 'loyal client' } });
    const keychain = (await send(records('add_ons'), { method: 'POST', token: admin,
      body: { name: 'Rights keychain', code: 'RIGHTSKEY', amount: 200, revenue_category: 'studio', is_active: true } })).payload;
    const ratedCredit = (await registrations(rated)).payload.revenue_discount.studio;
    const bought = (await registrations(rated, cashier, { add_ons: [{ id: keychain.id }] })).payload;
    assert.equal(bought.revenue_discount.studio, ratedCredit + 2000);
    const returned = (await registrations(rated, cashier, { cashier_edit_version: bought.updated, add_ons: [] })).payload;
    assert.equal(returned.revenue_discount.studio, ratedCredit);
    await rights(admin, { restricted: false });
    assert.equal((await rights(cashier)).allowed, true);
    const switched = (await send(`${api}/activity?from=${day.day}&to=${day.day}&kind=system`, { token: admin })).payload.events;
    assert.ok(switched.some((event) => event.title === 'Cashier allowed to refund'), switched.map((event) => event.title).join(', '));

    // A refund recorded by mistake is voided: the money counts again and the number is never reused.
    {
      const held = await register(pkg, []);
      await pay(held, held.total_amount);
      await registrations(held, admin, { order_discount: { studio: 100, mua: 0, reason: 'goodwill' } });
      const key = randomUUID();
      const give = (status = 200, clientKey = key) => send(api + '/refunds', { method: 'POST', token: cashier, status,
        body: { registrationId: held.id, amount: 100, method: 'cash', reason: 'typed on the wrong client', clientKey } });
      const wrong = (await give()).payload;
      const expected = async () => (await send(api + '/day-close', { token: cashier })).payload.row.expectedTotal;
      const drawer = await expected();
      const count = (await send(api + '/day-close', { method: 'POST', token: cashier,
        body: { float: 0, counted: { cash: drawer, gcash: 0, maya: 0, card: 0 }, note: 'counted' } })).payload;
      assert.ok(count);
      const voidIt = (token, status = 200) => send(`${api}/refunds/${wrong.id}/void`, { method: 'POST', token, status, body: { reason: 'wrong client' } });
      await voidIt(cashier, 403);
      const voided = (await voidIt(admin)).payload;
      assert.equal(voided.refund_no, wrong.refund_no);
      await voidIt(admin, 404);
      await give(409);
      const after = (await registrations(held)).payload;
      assert.deepEqual([after.refunded_amount, after.paid_amount], [0, held.total_amount]);
      assert.equal(await expected(), drawer + 100);
      const row = (await send(`${api}/day-close/report?from=${day.day}&to=${day.day}`, { token: admin })).payload.rows
        .find((one) => one.cashierId === me.id);
      assert.equal(row.afterClose.refundVoids, 1);
      assert.equal(row.afterClose.amount, 100);
      const next = (await give(200, randomUUID())).payload;
      assert.notEqual(next.refund_no, wrong.refund_no);
      assert.deepEqual((await send(api + '/ledger-check', { token: admin })).payload.mismatches, []);
      await send(records('voided_refunds', voided.id), { method: 'DELETE', token: admin, status: 403 });
      const events = (await send(`${api}/activity?from=${day.day}&to=${day.day}&kind=money`, { token: admin })).payload.events
        .filter((event) => event.registration === held.id).map((event) => event.title);
      assert.ok(events.includes('Refund voided'), events.join(', '));
    }

    // Counts are only made by the route, and never changed or deleted.
    await send(records('cashier_day_closes'), { method: 'POST', token: admin, status: 403, body: { close_no: 'DC-999999', day: day.day, cashier_id: me.id } });
    await send(records('cashier_day_closes', recount.id), { method: 'DELETE', token: admin, status: 403 });
    const visible = (await send(records('cashier_day_closes') + '?perPage=200', { token: cashier })).payload.items;
    assert.ok(visible.length >= 2 && visible.every((item) => item.cashier_id === me.id));
    assert.deepEqual((await send(records('cashier_day_closes') + '?perPage=200', { token: photographer })).payload.items, []);

    // Blind count: the admin's switch. A cashier who hasn't counted the day sees no amounts.
    await send(api + '/day-close/blind', { method: 'POST', token: cashier, body: { on: true }, status: 403 });
    assert.deepEqual((await send(api + '/day-close/blind', { method: 'POST', token: admin, body: { on: true } })).payload, { blind: true });
    assert.equal((await send(`${api}/day-close/report?from=${day.day}&to=${day.day}`, { token: admin })).payload.blind, true);
    const second = await createStaff('blindcashier', 'cashier');
    const blindClient = await register(pkg, []);
    await send(records('payments'), { token: second.token, method: 'POST', body: {
      registration: blindClient.id, amount: blindClient.total_amount, cashier_name: 'Blind cashier', payment_type: 'full',
      payment_method: 'cash', cash_tendered: blindClient.total_amount,
    } });
    const hidden = (await send(api + '/day-close', { token: second.token })).payload;
    assert.equal(hidden.blind, true);
    assert.deepEqual([hidden.row.payments, hidden.row.expected, hidden.row.expectedTotal, hidden.row.collected], [1, null, null, null]);
    // Off, with no note: saved anyway (the cashier couldn't know), and the note is added after.
    const blindCount = (await send(api + '/day-close', { method: 'POST', token: second.token,
      body: { day: day.day, counted: { cash: blindClient.total_amount - 50 } } })).payload;
    assert.deepEqual([sum(blindCount.difference), blindCount.note], [-50, '']);
    await send(`${api}/day-close/${blindCount.id}/note`, { method: 'POST', token: cashier, body: { note: 'Not mine' }, status: 403 });
    const noted = (await send(`${api}/day-close/${blindCount.id}/note`, { method: 'POST', token: second.token, body: { note: ' Short by 50, change ' } })).payload;
    assert.equal(noted.note, 'Short by 50, change');
    await send(`${api}/day-close/${blindCount.id}/note`, { method: 'POST', token: second.token, body: { note: 'Again' }, status: 409 });
    // Counted: the figures show again.
    const shown = (await send(api + '/day-close', { token: second.token })).payload;
    assert.deepEqual([shown.blind, shown.row.expected.cash], [false, blindClient.total_amount]);
    // The admin is never blind; off again, an off count needs its note at once.
    assert.equal((await send(api + '/day-close', { token: admin })).payload.blind, false);
    await send(api + '/day-close/blind', { method: 'POST', token: admin, body: { on: false } });
    await send(api + '/day-close', { method: 'POST', token: second.token, body: { day: day.day, counted: { cash: 1 } }, status: 422 });
  });

  await t.test('packages for some school levels only: the kiosk catalog says which, the server refuses the wrong level', async () => {
    // A second level at the school: Senior High, with its own strand.
    const shs = await create('levels', { organization: school.id, name: 'Senior High School' });
    const strand = (await send(api + '/school-courses', {
      method: 'POST', token: admin, body: { schoolId: school.id, levelId: shs.id, name: 'Level test strand', code: 'LVSTRAND' }, status: 201,
    })).payload.course_id;
    // Level names are made comparable when saved; walk-in-only packages have none.
    const shsOnly = await create('packages', { code: 'SHS-ONLY', name: 'Senior High package', amount: 900, is_active: true,
      revenue_category: 'studio', levels: ['Senior High', 'SHS', ''] });
    assert.deepEqual(shsOnly.levels, ['shs']);
    const collegeOnly = await create('packages', { code: 'COL-ONLY', name: 'College package', amount: 1100, is_active: true,
      revenue_category: 'studio', levels: ['college'] });
    const walkinOnly = await create('packages', { code: 'WALK-LV', name: 'Walk-in package', amount: 800, is_active: true,
      revenue_category: 'studio', client_kind: 'walkin', levels: ['college'] });
    assert.deepEqual(walkinOnly.levels, []);

    const catalog = await registrationCatalog();
    assert.deepEqual(catalog.levelKinds.filter((kind) => ['college', 'shs'].includes(kind.key)),
      [{ key: 'college', label: 'College' }, { key: 'shs', label: 'Senior High School' }]);
    assert.deepEqual(catalog.packages.find((pkg) => pkg.id === shsOnly.id).levels, ['shs']);

    // A College student can't take the Senior High package, and the other way round.
    const refused = await register(shsOnly, [], 400);
    assert.match(refused.data.package.message, /Senior High School clients only/);
    await register(collegeOnly, [], 400, { level: shs.id, course: strand });
    const senior = await register(shsOnly, [], 200, { level: shs.id, course: strand });
    const college = await register(collegeOnly);
    // A package for every level still goes to both.
    await register(standard, [], 200, { level: shs.id, course: strand });

    // Admin edits: a package not for the client's level is refused too.
    const edit = (student, pkg, status) => send(records('registrations', student.id), { method: 'PATCH', token: admin, status, body: { package: pkg.id } });
    const wrong = (await edit(senior, collegeOnly, 400)).payload;
    assert.match(wrong.message, /College clients only/);
    await edit(college, shsOnly, 400);
    await edit(college, standard, 200);

    // The kiosk takes only the levels switched on: Senior High off.
    const settings = (await send(records('studio_settings') + "?filter=(key='main')", { token: admin })).payload.items[0];
    const levelsOff = (value) => send(records('studio_settings', settings.id), { method: 'PATCH', token: admin, body: { kiosk_levels_off: value } });
    assert.deepEqual((await levelsOff(['Senior High', 'SHS'])).payload.kiosk_levels_off, ['shs']);
    const closed = await registrationCatalog();
    assert.ok(!closed.levelKinds.some((kind) => kind.key === 'shs') && closed.levelKinds.some((kind) => kind.key === 'college'));
    assert.ok(!closed.levels.some((item) => item.id === shs.id) && !closed.schoolCourses.some((item) => item.level === shs.id));
    const refusedLevel = await register(shsOnly, [], 400, { level: shs.id, course: strand });
    assert.match(refusedLevel.data.level.message, /closed at the kiosk/);
    // The admin at the counter may still register it.
    await register(shsOnly, [], 200, { level: shs.id, course: strand }, admin);
    await levelsOff([]);
    assert.ok((await registrationCatalog()).levelKinds.some((kind) => kind.key === 'shs'));

    // Today's school(s): only those at the kiosk; an empty list is every school again.
    const today = (ids) => send(records('studio_settings', settings.id), { method: 'PATCH', token: admin, body: { kiosk_schools: { ids } } });
    const elsewhere = await create('organizations', { name: 'Elsewhere College', code: 'ELSE', is_active: true });
    const stamped = (await today([elsewhere.id, elsewhere.id])).payload.kiosk_schools;
    assert.deepEqual(stamped.ids, [elsewhere.id]);
    assert.ok(stamped.at);
    // A small change sends the saved date back and keeps it; any other date is replaced.
    const sendBack = (at) => send(records('studio_settings', settings.id), { method: 'PATCH', token: admin,
      body: { kiosk_schools: { ids: [elsewhere.id], at, walkin: true } } }).then((r) => r.payload.kiosk_schools.at);
    assert.equal(await sendBack(stamped.at), stamped.at);
    assert.notEqual(await sendBack('2020-01-01T00:00:00.000Z'), '2020-01-01T00:00:00.000Z');
    // A school with nothing to pick: no school at all, not every school.
    let limited = await registrationCatalog();
    assert.deepEqual([limited.kioskSchools, limited.organizations.length, limited.schoolEnabled], [true, 0, false]);
    await today([school.id]);
    limited = await registrationCatalog();
    assert.deepEqual(limited.organizations.map((item) => item.id), [school.id]);
    await register(standard);
    await today([elsewhere.id]);
    await register(standard, [], 400);
    await register(standard, [], 200, {}, admin);
    // Archiving the only school set keeps the kiosk limited.
    await send(records('organizations', elsewhere.id), { method: 'PATCH', token: admin, body: { is_active: false } });
    limited = await registrationCatalog();
    assert.deepEqual([limited.kioskSchools, limited.organizations.length], [true, 0]);
    assert.equal((await today([])).payload.kiosk_schools.at, '');
    assert.equal((await registrationCatalog()).kioskSchools, false);
    await register(standard);

    // Server-owned fields a hand-made guest request sends are dropped.
    const forged = await register(standard, [], 200, {
      for_edits: JSON.stringify({ folder: '../../elsewhere' }), floor_visits: JSON.stringify([{ camera: 'x', shots: 9 }]),
      ready_at: '2026-01-01 00:00:00.000Z', pickup_notified_at: '2026-01-01 00:00:00.000Z', pickup_notified_by: 'x', pickup_notify_count: '7',
    });
    const kept = (await registrations(forged)).payload;
    assert.deepEqual([kept.for_edits, kept.floor_visits, kept.ready_at, kept.pickup_notified_at, kept.pickup_notified_by, kept.pickup_notify_count],
      [null, null, '', '', '', 0]);

    // School mode: levels per school and the Walk-in choice (an old { ids } record keeps every level).
    const mode = (body) => send(records('studio_settings', settings.id), { method: 'PATCH', token: admin, body: { kiosk_schools: body } });
    const keysOf = async () => (await registrationCatalog()).levelKinds.map((kind) => kind.key);
    const walkinBefore = (await registrationCatalog()).walkinEnabled;
    await mode({ ids: [school.id] });
    assert.ok((await keysOf()).includes('college') && (await keysOf()).includes('shs'));
    const only = (await mode({ ids: [school.id], levels: { [school.id]: ['Senior High', 'SHS'], nobody: ['college'] } })).payload.kiosk_schools;
    assert.deepEqual([only.levels, only.walkin], [{ [school.id]: ['shs'] }, false]);
    let kinds = await keysOf();
    assert.ok(kinds.includes('shs') && !kinds.includes('college'));
    assert.equal((await registrationCatalog()).walkinEnabled, false);
    // The school's own level list wins over the global switches; a closed level is refused for guests only.
    await levelsOff(['shs']);
    assert.ok((await keysOf()).includes('shs'));
    await levelsOff([]);
    await register(shsOnly, [], 200, { level: shs.id, course: strand });
    assert.match((await register(standard, [], 400)).data.level.message, /closed at the kiosk/);
    await register(standard, [], 200, {}, admin);
    assert.equal((await mode({ ids: [school.id], walkin: true })).payload.kiosk_schools.walkin, true);
    assert.equal((await registrationCatalog()).walkinEnabled, walkinBefore);
    // School switched off: School mode does nothing, so Walk-in is not closed with it; the schools are kept.
    await mode({ ids: [school.id] });
    const switches = (body) => send(records('studio_settings', settings.id), { method: 'PATCH', token: admin, body });
    await switches({ school_enabled: false, walkin_enabled: true });
    const closedSchool = await registrationCatalog();
    assert.deepEqual([closedSchool.schoolEnabled, closedSchool.walkinEnabled, closedSchool.kioskSchools], [false, true, false]);
    assert.deepEqual((await switches({ school_enabled: true })).payload.kiosk_schools.ids, [school.id]);
    assert.equal((await registrationCatalog()).walkinEnabled, false);
    await switches({ walkin_enabled: walkinBefore });
    assert.deepEqual((await mode({ ids: [] })).payload.kiosk_schools, { ids: [], at: '' });
    kinds = await keysOf();
    assert.ok(kinds.includes('college') && kinds.includes('shs'));

    // A course may be offered under the same level named differently at another school, not at another level.
    const renamed = await create('organizations', { name: 'Other Names School', code: 'NAMES', is_active: true });
    const offer = (levelName, code, status, courseId = '', name = code + ' strand') => send(api + '/school-courses', {
      method: 'POST', token: admin, status, body: { schoolId: renamed.id, levelName, name, code, courseId },
    }).then((r) => r.payload);
    const collegeCourse = (await send(records('courses', course.id), { token: admin })).payload;
    await offer('Tertiary', collegeCourse.code, 201, course.id, collegeCourse.name);
    const strandCourse = (await send(records('courses', strand), { token: admin })).payload;
    await offer('SHS', strandCourse.code, 201, strand, strandCourse.name);
    const second = await create('organizations', { name: 'Third Names School', code: 'NAM3', is_active: true });
    const otherKind = await send(api + '/school-courses', { method: 'POST', token: admin, status: 400,
      body: { schoolId: second.id, levelName: 'SHS', name: collegeCourse.name, code: collegeCourse.code, courseId: course.id } });
    assert.match(otherKind.payload.message, /not available for the selected academic level/);

    // A level can be renamed (also one with job orders, which can't be removed). School mode follows a new kind.
    const rename = (id, name, status = 200) => send(`${api}/levels/${id}/settings`, { method: 'POST', token: admin, status, body: { name } })
      .then((r) => r.payload);
    const upper = await create('levels', { organization: renamed.id, name: 'Masteral' });
    const tertiary = (await send(records('levels') + '?' + new URLSearchParams({ filter: `organization="${renamed.id}" && name="Tertiary"` }), { token: admin })).payload.items[0];
    assert.match((await rename(upper.id, 'College', 400)).message, /already has that level: Tertiary/);
    await rename(upper.id, '  ', 400);
    await mode({ ids: [renamed.id], levels: { [renamed.id]: ['college'] } });
    assert.equal((await rename(tertiary.id, '  Degree   Programs ')).name, 'Degree Programs');
    const followed = (await send(records('studio_settings', settings.id), { token: admin })).payload.kiosk_schools;
    assert.deepEqual(followed.levels[renamed.id], ['degree programs']);
    assert.ok((await registrationCatalog()).levels.some((item) => item.id === tertiary.id));
    // One level under two names is refused (Tertiary is College); Grade 11 and Grade 12 are two levels.
    const addLevel = (name, status) => send(api + '/levels', { method: 'POST', token: admin, status, body: { schoolId: second.id, name } });
    await addLevel('College', 201);
    assert.match((await addLevel('Tertiary', 400)).payload.message, /already has that level: College/);
    const twinCourse = await send(api + '/school-courses', { method: 'POST', token: admin, status: 400,
      body: { schoolId: second.id, levelName: 'Tertiary', name: 'Twin course', code: 'TWIN' } });
    assert.match(twinCourse.payload.message, /already has that level: College/);
    await addLevel('Grade 11', 201);
    await addLevel('Grade 12', 201);
    await addLevel('Senior High School', 400);
    // A pair made before this rule can still have its capitals fixed.
    const old = await create('levels', { organization: second.id, name: 'tertiary' });
    assert.equal((await rename(old.id, 'Tertiary')).name, 'Tertiary');
    await rename(old.id, 'College', 400);

    // Renaming one of two levels of a kind keeps the other one in School mode.
    const grade11 = await create('levels', { organization: renamed.id, name: 'Grade 11' });
    await create('levels', { organization: renamed.id, name: 'Grade 12' });
    await mode({ ids: [renamed.id], levels: { [renamed.id]: ['shs'] } });
    await rename(grade11.id, 'Junior High School');
    const both = (await send(records('studio_settings', settings.id), { token: admin })).payload.kiosk_schools;
    assert.deepEqual(both.levels[renamed.id], ['shs', 'junior high school']);
    await mode({ ids: [] });
    await rename(level.id, 'College Level');
    await rename(level.id, 'College');

    // A school with job orders or roster entries can't be deleted (their school would be blanked).
    const removeSchool = (id, status) => send(records('organizations', id), { method: 'DELETE', token: admin, status });
    assert.match((await removeSchool(school.id, 409)).payload.message, /job order.*Archive it instead/);
    const listed = await create('organizations', { name: 'Roster Only School', code: 'ROST', is_active: true });
    const entry = await create('master_lists', { organization: listed.id, full_name: 'DELA CRUZ, ROSTER' });
    assert.match((await removeSchool(listed.id, 409)).payload.message, /1 master roster entry/);
    await send(records('master_lists', entry.id), { method: 'DELETE', token: admin, status: 204 });
    await removeSchool(listed.id, 204);

    // Packages and add-ons made for some schools only.
    const other = await create('organizations', { name: 'Other School', code: 'OTHR', is_active: true });
    const mine = await create('packages', { code: 'MINE-ONLY', name: 'Own school package', amount: 1000, is_active: true,
      revenue_category: 'studio', schools: [school.id, school.id] });
    const theirs = await create('packages', { code: 'THEIR-ONLY', name: 'Other school package', amount: 1000, is_active: true,
      revenue_category: 'studio', schools: [other.id] });
    const theirAddOn = await create('add_ons', { code: 'THEIR-ADD', name: 'Other school extra', amount: 20, is_active: true,
      revenue_category: 'studio', schools: [other.id] });
    assert.deepEqual(mine.schools, [school.id]);
    await send(records('add_ons'), { method: 'POST', token: admin, status: 400, body: { code: 'DEF-SCH', name: 'Default for one school',
      amount: 1, is_active: true, revenue_category: 'studio', default_when_no_mua: true, schools: [school.id] } });
    const offeredIds = async () => (await registrationCatalog()).packages.map((item) => item.id);
    // All schools: none of them at the kiosk; staff may still sell a school its own.
    let ids = await offeredIds();
    assert.ok(ids.includes(standard.id) && !ids.includes(mine.id) && !ids.includes(theirs.id));
    await register(mine, [], 400);
    await register(mine, [], 200, {}, admin);
    await register(theirs, [], 400, {}, admin);
    await today([school.id]);
    ids = await offeredIds();
    assert.ok(ids.includes(mine.id) && ids.includes(standard.id) && !ids.includes(theirs.id));
    const own = await register(mine);
    await register(theirs, [], 400);
    await register(standard, [{ id: theirAddOn.id }], 400);
    await send(records('registrations', own.id), { method: 'PATCH', token: admin, status: 400, body: { package: theirs.id } });
    // A school with only its own packages takes no general one.
    await send(records('organizations', school.id), { method: 'PATCH', token: admin, body: { own_packages_only: true } });
    await register(standard, [], 400);
    await register(mine);
    await send(records('organizations', school.id), { method: 'PATCH', token: admin, body: { own_packages_only: false } });

    // Correcting only the level doesn't re-check the school: what was sold stays, even if limited since.
    const keptMua = await create('add_ons', { code: 'KEPT-MUA', name: 'Kept makeup', amount: 50, is_active: true, revenue_category: 'mua', requires_mua: true });
    const keptExtra = await create('add_ons', { code: 'KEPT-ADD', name: 'Kept extra', amount: 20, is_active: true, revenue_category: 'studio' });
    const keptPackage = await create('packages', { code: 'KEPT-PKG', name: 'Kept package', amount: 1000, is_active: true,
      revenue_category: 'studio', free_add_ons: [keptMua.id] });
    const before = await register(keptPackage, [{ id: keptExtra.id }]);
    for (const [collection, item] of [['add_ons', keptMua], ['add_ons', keptExtra], ['packages', keptPackage]]) {
      await send(records(collection, item.id), { method: 'PATCH', token: admin, body: { schools: [other.id] } });
    }
    await send(records('organizations', school.id), { method: 'PATCH', token: admin, body: { own_packages_only: true } });
    const relevelled = (await registrations(before, admin, { level: shs.id, course: strand })).payload;
    assert.equal(relevelled.level, shs.id);
    assert.deepEqual(relevelled.add_ons.map((item) => item.id).sort(), [keptMua.id, keptExtra.id].sort());
    assert.equal(relevelled.total_amount, before.total_amount);
    await send(records('organizations', school.id), { method: 'PATCH', token: admin, body: { own_packages_only: false } });
    await send(records('packages', keptPackage.id), { method: 'PATCH', token: admin, body: { is_active: false } });
    await today([]);

    // Every level again: the restriction is cleared.
    assert.deepEqual((await send(records('packages', shsOnly.id), { method: 'PATCH', token: admin, body: { levels: [] } })).payload.levels, []);
    await register(shsOnly);

    // Add-ons for some school levels only: the same service at a different price per level.
    const makeupShs = await create('add_ons', { code: 'HMU-SHS', name: 'Hair and make up (SHS)', amount: 150, is_active: true,
      revenue_category: 'mua', requires_mua: true, levels: ['Senior High'] });
    assert.deepEqual(makeupShs.levels, ['shs']);
    const makeupCollege = await create('add_ons', { code: 'HMU-COL', name: 'Hair and make up (College)', amount: 250, is_active: true,
      revenue_category: 'mua', requires_mua: true, levels: ['college'] });
    const walkinAddOn = await create('add_ons', { code: 'WALK-ADD', name: 'Walk-in extra', amount: 10, is_active: true,
      revenue_category: 'studio', client_kind: 'walkin', levels: ['college'] });
    assert.deepEqual(walkinAddOn.levels, [], 'A walk-in-only add-on has no school levels.');
    // A no-makeup default for Senior High only, on top of the one for every level.
    const listAddOns = async (filter) => (await send(records('add_ons') + '?' + new URLSearchParams({ filter, perPage: '200' }), { token: admin })).payload.items;
    const generalDefault = (await listAddOns('default_when_no_mua = true && is_active = true'))
      .find((item) => !(item.levels ?? []).length && (item.client_kind || 'both') !== 'walkin');
    const wardrobeShs = await create('add_ons', { code: 'WARD-SHS', name: 'No make up (for wardrobe) SHS', amount: 50, is_active: true,
      revenue_category: 'mua', default_when_no_mua: true, levels: ['shs'] });
    await send(records('add_ons'), { method: 'POST', token: admin, status: 400, body: { code: 'WARD-SHS2', name: 'Second SHS default',
      amount: 60, is_active: true, revenue_category: 'mua', default_when_no_mua: true, levels: ['shs'] } });
    assert.deepEqual((await registrationCatalog()).addOns.find((item) => item.id === makeupShs.id).levels, ['shs']);

    // The server refuses an add-on for another level, at the kiosk.
    const shsStudent = { level: shs.id, course: strand };
    const wrongAddOn = await register(standard, [{ id: makeupCollege.id }], 400, shsStudent);
    assert.match(wrongAddOn.message + JSON.stringify(wrongAddOn.data), /College clients only/);
    await register(standard, [{ id: makeupShs.id }], 400);
    const shsMakeup = await register(standard, [{ id: makeupShs.id }], 200, shsStudent);
    assert.ok(shsMakeup.add_ons.some((item) => item.id === makeupShs.id && item.amount === 150));
    const collegeMakeup = await register(standard, [{ id: makeupCollege.id }]);
    assert.ok(collegeMakeup.add_ons.some((item) => item.id === makeupCollege.id && item.amount === 250));
    // No makeup: a Senior High client gets the Senior High default, a College client the one for every level.
    const shsPlain = await register(standard, [], 200, shsStudent);
    assert.deepEqual(shsPlain.add_ons.filter((item) => item.auto_applied).map((item) => item.id), [wardrobeShs.id]);
    const collegePlain = await register(standard);
    assert.deepEqual(collegePlain.add_ons.filter((item) => item.auto_applied).map((item) => item.id), generalDefault ? [generalDefault.id] : []);

    // The cashier at the counter, and the admin, may add only the client's level's add-ons.
    await pay(shsPlain, shsPlain.total_amount);
    await registrations(shsPlain, cashier, { add_ons: [...shsPlain.add_ons.map(({ id }) => ({ id })), { id: makeupCollege.id }] }, 400);
    const counter = (await registrations(shsPlain, cashier, { add_ons: [...shsPlain.add_ons.map(({ id }) => ({ id })), { id: makeupShs.id }] })).payload;
    assert.ok(counter.add_ons.some((item) => item.id === makeupShs.id));
    await registrations(collegePlain, admin, { add_ons: [{ id: makeupShs.id }] }, 400);

    // A client moved to another level: an add-on made for the old level must be swapped first; the
    // automatic add-on follows the new level.
    const moved = await registrations(shsMakeup, admin, { level: level.id, course: course.id }, 400);
    assert.match(moved.payload.message, /Senior High School clients only. Swap it/);
    const movedPlain = (await registrations(await register(standard, [], 200, shsStudent), admin, { level: level.id, course: course.id })).payload;
    assert.deepEqual(movedPlain.add_ons.filter((item) => item.auto_applied).map((item) => item.id), generalDefault ? [generalDefault.id] : []);
    // The admin changes the level and swaps the add-on in one save (Students → Edit).
    const swapped = (await registrations(shsMakeup, admin, { level: level.id, course: course.id, add_ons: [{ id: makeupCollege.id }] })).payload;
    assert.equal(swapped.level, level.id);
    assert.deepEqual(swapped.add_ons.filter((item) => !item.auto_applied).map((item) => [item.id, item.amount]), [[makeupCollege.id, 250]]);
    // The course must be offered by the school at the new level.
    const badCourse = await registrations(collegePlain, admin, { level: shs.id, course: course.id }, 400);
    assert.match(badCourse.payload.message, /course offered by the selected school and academic level/);

    // A released or cancelled order keeps what was sold: its level can still be corrected.
    const frameShs = await create('add_ons', { code: 'FRM-SHS', name: 'SHS frame', amount: 80, is_active: true,
      revenue_category: 'studio', levels: ['Senior High'] });
    const given = await register(standard, [{ id: frameShs.id }], 200, shsStudent);
    await pay(given, given.total_amount);
    await send(`${api}/photography-done/${given.id}`, { method: 'POST', token: admin, body: { done: true, reason: 'Level correction test' } });
    await send(api + '/production-status', { method: 'POST', token: admin, body: { ids: [given.id], status: 'ready_for_pickup' } });
    const sold = (await registrations(given, cashier, { status: 'released', framing_status: 'released', claimed_by: 'Client' })).payload;
    const corrected = (await registrations(given, admin, { level: level.id, course: course.id })).payload;
    assert.equal(corrected.level, level.id);
    assert.deepEqual([corrected.add_ons, corrected.total_amount, corrected.balance], [sold.add_ons, sold.total_amount, sold.balance]);
    const dropped = await register(standard, [{ id: frameShs.id }], 200, shsStudent);
    await registrations(dropped, admin, { level: level.id, course: course.id }, 400);
    await send(`${api}/registrations/${dropped.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'level correction test' } });
    assert.equal((await registrations(dropped, admin, { level: level.id, course: course.id })).payload.level, level.id);
    await send(records('add_ons', frameShs.id), { method: 'PATCH', token: admin, body: { is_active: false } });

    // The same with a free add-on limited to one level and gender, and with the school or gender corrected.
    const freeShs = await create('add_ons', { code: 'FREE-SHS-F', name: 'Free SHS female touch-up', amount: 60, is_active: true,
      revenue_category: 'mua', requires_mua: false, gender: 'female', levels: ['Senior High'] });
    const freePkg = await create('packages', { code: 'FREE-SHS', name: 'SHS with a free touch-up', amount: 900, is_active: true,
      revenue_category: 'studio', levels: ['Senior High', 'College'], free_add_ons: [freeShs.id] });
    const ownFrame = await create('add_ons', { code: 'FRM-OWN', name: 'Own school frame', amount: 70, is_active: true,
      revenue_category: 'studio' });
    const corrSchool = await create('organizations', { name: 'Correction School', code: 'CORR', is_active: true });
    const corrCourse = (await send(api + '/school-courses', { method: 'POST', token: admin, status: 201,
      body: { schoolId: corrSchool.id, levelName: 'College', name: 'Correction course', code: 'CORRC' } })).payload;
    for (const end of ['released', 'cancelled']) {
      const order = await register(freePkg, [{ id: ownFrame.id }], 200, { ...shsStudent, gender: 'female' });
      assert.ok(order.add_ons.some((item) => item.id === freeShs.id && item.included));
      // Limited to this school after the sale, so the school correction has something to get past.
      await send(records('add_ons', ownFrame.id), { method: 'PATCH', token: admin, body: { schools: [school.id] } });
      await pay(order, order.total_amount);
      if (end === 'released') {
        await send(`${api}/photography-done/${order.id}`, { method: 'POST', token: admin, body: { done: true, reason: 'Correction test' } });
        await send(api + '/production-status', { method: 'POST', token: admin, body: { ids: [order.id], status: 'ready_for_pickup' } });
        await registrations(order, cashier, { status: 'released', framing_status: 'released', claimed_by: 'Client' });
      } else {
        await send(`${api}/registrations/${order.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'correction test' } });
      }
      const before = (await registrations(order)).payload;
      // Releasing (or cancelling) changes no items: nothing goes into the order's history.
      assert.ok(!before.order_changes?.length, end + ' history');
      const money = (item) => [item.add_ons, item.total_amount, item.balance];
      assert.deepEqual(money((await registrations(order, admin, { gender: 'male' })).payload), money(before), end + ' gender');
      const moved = (await registrations(order, admin, { organization: corrSchool.id, level: corrCourse.level, course: corrCourse.course_id })).payload;
      assert.equal(moved.organization, corrSchool.id);
      assert.deepEqual(money(moved), money(before), end + ' school');
      assert.ok(!moved.order_changes?.length, end + ' corrections are not item changes');
      await send(records('add_ons', ownFrame.id), { method: 'PATCH', token: admin, body: { schools: [] } });
    }
    for (const item of [freePkg, ownFrame, freeShs]) {
      await send(records(item === freePkg ? 'packages' : 'add_ons', item.id), { method: 'PATCH', token: admin, body: { is_active: false } });
    }

    // The MUA billing fix may charge another level's MUA add-on (correcting what was charged);
    // a normal admin edit may not (above).
    const fixed = (await registrations(counter, admin, {
      add_ons: counter.add_ons.filter((item) => !item.auto_applied && item.id !== makeupShs.id).map(({ id }) => ({ id })).concat({ id: makeupCollege.id }),
      mua_billing_fix: true, mua_billing_reason: 'Charged the SHS price; the client is College',
    })).payload;
    assert.ok(fixed.add_ons.some((item) => item.id === makeupCollege.id && item.amount === 250));
    assert.ok(!fixed.add_ons.some((item) => item.id === makeupShs.id));
    assert.equal(fixed.level, shs.id, 'A MUA billing fix never moves the client.');

    // Left as they were for the other tests.
    for (const item of [makeupShs, makeupCollege, walkinAddOn, wardrobeShs]) {
      await send(records('add_ons', item.id), { method: 'PATCH', token: admin, body: { is_active: false, default_when_no_mua: false } });
    }
  });

  await t.test('add-ons for one gender: MUA add-ons only, refused for the other gender, kept on both for Studio', async () => {
    const forMen = await create('add_ons', { code: 'GRM-M', name: 'Grooming (men)', amount: 100, is_active: true,
      revenue_category: 'mua', requires_mua: true, gender: 'male' });
    const forWomen = await create('add_ons', { code: 'MU-F', name: 'Makeup (women)', amount: 200, is_active: true,
      revenue_category: 'mua', requires_mua: true, gender: 'female' });
    assert.equal(forMen.gender, 'male');
    // A Studio add-on can't be limited: it is saved for both.
    const studioExtra = await create('add_ons', { code: 'STU-G', name: 'Studio extra', amount: 10, is_active: true,
      revenue_category: 'studio', gender: 'male' });
    assert.equal(studioExtra.gender, 'both');
    await send(records('add_ons'), { method: 'POST', token: admin, status: 400, body: { code: 'BAD-G', name: 'Bad gender',
      amount: 1, is_active: true, revenue_category: 'mua', gender: 'other' } });
    assert.equal((await registrationCatalog()).addOns.find((item) => item.id === forMen.id).gender, 'male');
    // The server refuses the other gender's add-on (the register helper's client is male).
    const wrong = await register(standard, [{ id: forWomen.id }], 400);
    assert.match(wrong.message + JSON.stringify(wrong.data), /female clients only/);
    const grooming = await register(standard, [{ id: forMen.id }], 200);
    assert.ok(grooming.add_ons.some((item) => item.id === forMen.id));
    // The counter and the admin may not add it either; changing the client's gender must swap it first.
    await pay(grooming, grooming.total_amount);
    await registrations(grooming, cashier, { add_ons: [...grooming.add_ons.map(({ id }) => ({ id })), { id: forWomen.id }] }, 400);
    const changed = await registrations(grooming, admin, { gender: 'female' }, 400);
    assert.match(changed.payload.message, /male clients only/);
    const swapped = (await registrations(grooming, admin, { gender: 'female', add_ons: [{ id: forWomen.id }] })).payload;
    assert.deepEqual(swapped.add_ons.filter((item) => !item.auto_applied).map((item) => item.id), [forWomen.id]);
    // The MUA billing fix may charge the other gender's add-on to correct what was charged.
    const fixed = (await registrations(swapped, admin, { add_ons: [{ id: forMen.id }], mua_billing_fix: true, mua_billing_reason: 'Wrong service charged' })).payload;
    assert.ok(fixed.add_ons.some((item) => item.id === forMen.id));
    // Left as they were for the other tests.
    for (const item of [forMen, forWomen, studioExtra]) {
      await send(records('add_ons', item.id), { method: 'PATCH', token: admin, body: { is_active: false } });
    }
  });

  await t.test('automatic add-ons per gender: a male and a female one can both be on, a "both" one cannot join them', async () => {
    const auto = (code, gender) => ({ code, name: 'Auto ' + code, amount: 50, is_active: true, revenue_category: 'studio', default_when_no_mua: true, gender });
    const men = await create('add_ons', auto('AUTO-M', 'male'));
    const women = await create('add_ons', auto('AUTO-F', 'female'));
    assert.deepEqual([men.gender, women.gender], ['male', 'female']);
    await send(records('add_ons'), { method: 'POST', token: admin, status: 400, body: auto('AUTO-B', 'both') });
    for (const item of [men, women]) await send(records('add_ons', item.id), { method: 'PATCH', token: admin, body: { is_active: false, default_when_no_mua: false } });
  });

  await t.test('free add-ons with School mode: free for the chosen school, an add-on of another school stays out', async () => {
    const mode = (body) => send(records('studio_settings', settings.id), { method: 'PATCH', token: admin, body: { kiosk_schools: body } });
    const otherSchool = await create('organizations', { name: 'Elsewhere Academy', code: 'ELSW', is_active: true });
    const mine = await create('add_ons', { code: 'SM-F', name: 'School makeup', amount: 50, studio_share: 20, is_active: true, revenue_category: 'mua', requires_mua: true });
    const theirs = await create('add_ons', { code: 'SM-X', name: 'Elsewhere makeup', amount: 60, studio_share: 20, is_active: true, revenue_category: 'mua', requires_mua: true, schools: [otherSchool.id] });
    const pkg = await create('packages', { code: 'SM-PKG', name: 'School mode free makeup', amount: 2000, is_active: true, revenue_category: 'studio', free_add_ons: [mine.id, theirs.id] });
    await mode({ ids: [school.id] });
    try {
      const catalog = await registrationCatalog();
      assert.ok(catalog.addOns.some((item) => item.id === mine.id));
      assert.ok(!catalog.addOns.some((item) => item.id === theirs.id), 'The other school\'s add-on is not offered.');
      assert.ok(catalog.packages.find((item) => item.id === pkg.id).free_add_ons.includes(mine.id), 'The kiosk sees which add-ons are free.');
      const order = await register(pkg, [{ id: mine.id }]);
      assert.equal(order.total_amount, 2000);
      assert.deepEqual([order.revenue_terms.studio, order.revenue_terms.mua], [195000, 5000]);
      await register(pkg, [{ id: theirs.id }], 400);
    } finally {
      await mode({ ids: [] });
      for (const item of [mine, theirs]) await send(records('add_ons', item.id), { method: 'PATCH', token: admin, body: { is_active: false } });
      await send(records('packages', pkg.id), { method: 'PATCH', token: admin, body: { is_active: false } });
    }
  });

  await t.test('makeup included in a package: free for the client, its value carved out of the package price', async () => {
    const groom = await create('add_ons', { code: 'INC-G', name: 'Included grooming', amount: 50, studio_share: 20, is_active: true,
      revenue_category: 'mua', requires_mua: true, gender: 'male' });
    const glam = await create('add_ons', { code: 'INC-F', name: 'Included makeup', amount: 150, studio_share: 30, is_active: true,
      revenue_category: 'mua', requires_mua: true, gender: 'female' });
    const free = await create('packages', { code: 'INC-PKG', name: 'Package with free makeup', amount: 3000, is_active: true,
      revenue_category: 'studio', requires_mua: false, free_add_ons: [groom.id, glam.id] });
    // An add-on a package gives free can't be deleted (the package would silently stop giving it).
    const inUse = await send(records('add_ons', glam.id), { method: 'DELETE', token: admin, status: 409 });
    assert.match(inUse.payload.message, /free with Package with free makeup/);
    const unused = await create('add_ons', { code: 'INC-U', name: 'Unused free', amount: 10, is_active: true, revenue_category: 'mua' });
    await send(records('add_ons', unused.id), { method: 'DELETE', token: admin, status: 204 });
    // Male takes it: the client pays the package price only; 50 of it is MUA money (20 studio share).
    const taken = await register(free, [{ id: groom.id }]);
    assert.equal(taken.total_amount, 3000);
    const line = taken.add_ons.find((item) => item.id === groom.id);
    assert.equal(line.included, true);
    assert.equal(line.amount, 50);
    assert.deepEqual([taken.revenue_terms.studio, taken.revenue_terms.mua], [295000, 5000]);
    // Female takes it: 150 of the same price is MUA money, whatever the add-on's value.
    const female = await register(free, [{ id: glam.id }], 200, { gender: 'female' });
    assert.equal(female.total_amount, 3000);
    assert.deepEqual([female.revenue_terms.studio, female.revenue_terms.mua], [285000, 15000]);
    // Only existing MUA add-ons stay on the list (a stale id is dropped), and the price must cover the value.
    const dropped = await create('packages', { code: 'INC-DROP', name: 'Stale free list', amount: 500, is_active: false, revenue_category: 'studio', free_add_ons: ['nope', groom.id] });
    assert.deepEqual(dropped.free_add_ons, [groom.id]);
    await send(records('packages'), { method: 'POST', token: admin, status: 400, body: { code: 'INC-LOW', name: 'Too cheap', amount: 100, is_active: false, revenue_category: 'studio', free_add_ons: [glam.id] } });
    // Raising a free add-on's price above a package that gives it free is refused (its value comes out of the package price).
    await send(records('add_ons', glam.id), { method: 'PATCH', token: admin, status: 400, body: { amount: 3500 } });
    await send(records('add_ons', glam.id), { method: 'PATCH', token: admin, body: { amount: 160 } });
    // The package is followed: the free one for this client is put on the order even when nothing was sent.
    const later = await register(free, []);
    assert.equal(later.total_amount, 3000);
    assert.deepEqual(later.add_ons.map((item) => [item.id, item.included]), [[groom.id, true]]);
    // A package that doesn't list the add-on charges it as before.
    assert.equal((await register(standard, [{ id: groom.id }])).total_amount, 1050);
    // Every free add-on of a package goes on the order, and none of them is charged.
    const extra = (code, amount) => create('add_ons', { code, name: 'Free ' + code, amount, studio_share: 0, is_active: true, revenue_category: 'mua', requires_mua: true });
    const hair = await extra('INC-H', 60);
    const face = await extra('INC-M', 70);
    const both = await create('packages', { code: 'INC-TWO', name: 'Two free services', amount: 2500, is_active: true, revenue_category: 'studio', free_add_ons: [hair.id, face.id] });
    const two = await register(both, [{ id: hair.id }, { id: face.id }]);
    assert.equal(two.total_amount, 2500);
    assert.deepEqual(two.add_ons.map((item) => item.included), [true, true]);
    assert.deepEqual([two.revenue_terms.studio, two.revenue_terms.mua], [237000, 13000]);
    // The price must cover everything one client gets together, not only the dearest one.
    await send(records('packages'), { method: 'POST', token: admin, status: 400, body: { code: 'INC-SUM', name: 'Under the sum', amount: 100, is_active: false, revenue_category: 'studio', free_add_ons: [hair.id, face.id] } });
    await send(records('add_ons', hair.id), { method: 'PATCH', token: admin, status: 400, body: { amount: 2450 } });
    // Locked: leaving one out keeps it (admin edit), and the MUA billing fix can't take it off either.
    const kept = (await registrations(two, admin, { add_ons: [{ id: face.id }] })).payload;
    assert.deepEqual(kept.add_ons.map((item) => [item.id, item.included]).sort(), [[hair.id, true], [face.id, true]].sort());
    await registrations(two, admin, { add_ons: [], mua_billing_fix: true, mua_billing_reason: 'Remove the free one' }, 400);
    // Gender corrected: the free add-on swaps to the package's one for that gender, without being asked.
    const corrected = (await registrations(taken, admin, { gender: 'female' })).payload;
    assert.deepEqual(corrected.add_ons.map((item) => [item.id, item.included]), [[glam.id, true]]);
    assert.equal(corrected.total_amount, 3000);
    // Once an artist has the client, a gender correction swaps nothing (no second free service).
    const made = await register(free, [{ id: groom.id }]);
    await pay(made, made.total_amount);
    await contest(made, admin, 'assign', 200, { artistId: artists[9].id });
    const fixed = (await registrations(made, admin, { gender: 'female' })).payload;
    assert.deepEqual(fixed.add_ons.map((item) => [item.id, item.included]), [[groom.id, true]]);
    assert.deepEqual([fixed.total_amount, fixed.makeup_state], [3000, 'claimed']);
    await contest(made, admin, 'release', 200, { artistId: artists[9].id, version: '1' });
    // Changing package: the old one's free add-ons go, the new one's come in.
    const plain = (await registrations(two, admin, { package: standard.id })).payload;
    assert.ok(!plain.add_ons.some((item) => [hair.id, face.id].includes(item.id)), 'The old package\'s free add-ons are gone.');
    assert.equal(plain.total_amount, standard.amount + plain.add_ons.reduce((sum, item) => sum + item.amount, 0));
    const back = (await registrations(plain, admin, { package: both.id })).payload;
    assert.equal(back.total_amount, 2500);
    assert.deepEqual(back.add_ons.map((item) => [item.id, item.included]), [[hair.id, true], [face.id, true]]);
    assert.deepEqual([back.revenue_terms.studio, back.revenue_terms.mua], [237000, 13000]);
    // After the shoot no artist service is added, so the upgrade is still allowed.
    const shot = await register(standard, []);
    await pay(shot, shot.total_amount);
    await send(api + '/photography-done/' + shot.id, { token: admin, method: 'POST', body: { done: true, reason: 'Photographed without the system' } });
    const upgraded = (await registrations(shot, admin, { package: both.id })).payload;
    assert.ok(!upgraded.add_ons.some((item) => [hair.id, face.id].includes(item.id)));
    for (const item of [groom, glam, hair, face]) await send(records('add_ons', item.id), { method: 'PATCH', token: admin, body: { is_active: false } });
    await send(records('packages', both.id), { method: 'PATCH', token: admin, body: { is_active: false } });
    await send(records('packages', free.id), { method: 'PATCH', token: admin, body: { is_active: false } });
  });

  await t.test('sections: a course\'s sections are set by the admin, required at registration, kept in capitals', async () => {
    const added = await send(api + '/school-courses', {
      method: 'POST', token: admin, body: { schoolId: school.id, levelId: level.id, name: 'Sections Test Course', code: 'SECTEST' }, status: 201,
    });
    const it = added.payload;
    const student = { course: it.course_id };
    // Only the admin sets them; cleaned to capitals without repeats; a folder-unsafe name is refused.
    const setSections = (sections, token = admin, status = 200) =>
      send(`${api}/school-courses/${it.id}/sections`, { method: 'POST', token, body: { sections }, status }).then((r) => r.payload);
    await setSections(['4A'], cashier, 403);
    await setSections(['4/A'], admin, 400);
    assert.deepEqual((await setSections([' 4a ', '4B', '4A', ''])).sections, ['4A', '4B']);
    const listed = (await registrationCatalog()).schoolCourses.find((item) => item.id === it.id);
    assert.deepEqual(listed.sections, ['4A', '4B']);

    // Required, and one of the list (any case).
    const missing = await register(standard, [], 400, { ...student, section: '' });
    assert.ok(JSON.stringify(missing.data).includes('section'));
    const notListed = await register(standard, [], 400, { ...student, section: '4C' });
    assert.match(JSON.stringify(notListed.data), /from the list/);
    const picked = await register(standard, [], 200, { ...student, section: '4b' });
    assert.equal(picked.section, '4B');
    // A course with no sections set: typed, saved in capitals.
    assert.equal((await register(standard, [], 200, { section: ' 3-c ' })).section, '3-C');
    // Edits follow the same rule (admin and cashier alike).
    await registrations(picked, admin, { section: '4C' }, 400);
    assert.equal((await registrations(picked, admin, { section: '4a' })).payload.section, '4A');
    await registrations(picked, admin, { section: '' }, 400);
    // Moving the client to a course with no sections: any typed section.
    assert.equal((await registrations(picked, admin, { course: course.id, section: 'x-1' })).payload.section, 'X-1');
  });

  await t.test('levels with no course: no course asked, only a section; filed by level and section', async () => {
    const addLevel = (name, token = admin, status = 201) =>
      send(api + '/levels', { method: 'POST', token, status, body: { schoolId: school.id, name } }).then((r) => r.payload);
    const setLevel = (id, body, status = 200, token = admin) =>
      send(`${api}/levels/${id}/settings`, { method: 'POST', token, body, status }).then((r) => r.payload);
    await addLevel('Junior High School', cashier, 403);
    const junior = await addLevel(' Junior High  School ');
    assert.deepEqual([junior.name, junior.no_course], ['Junior High School', true]);
    await addLevel('junior high school', admin, 400);
    await send(api + '/school-courses', { method: 'POST', token: admin, status: 400,
      body: { schoolId: school.id, levelName: 'Junior High School', name: 'Never', code: 'NEVER' } });
    // A level that has courses keeps asking for one.
    await setLevel(level.id, { noCourse: true }, 400);
    await setLevel(junior.id, { sections: ['X'] }, 403, cashier);
    await setLevel(junior.id, { sections: ['Ro/sal'] }, 400);
    assert.deepEqual((await setLevel(junior.id, { sections: ['Rosal', ' sampaguita '] })).sections, ['ROSAL', 'SAMPAGUITA']);
    const listed = (await registrationCatalog()).levels.find((item) => item.id === junior.id);
    assert.deepEqual([listed.no_course, listed.sections], [true, ['ROSAL', 'SAMPAGUITA']]);

    // No course asked (one sent anyway is dropped); the section is from the level's list.
    const fields = { level: junior.id, course: '' };
    await register(standard, [], 400, { ...fields, section: '' });
    await register(standard, [], 400, { ...fields, section: 'ILANG' });
    await register(standard, [], 400, { course: '' });
    assert.equal((await register(standard, [], 200, { level: junior.id, section: 'Rosal' })).course, '');
    const pupil = await register(standard, [], 200, { ...fields, section: 'rosal', family_name: 'Pupil', given_name: 'Ana' });
    assert.deepEqual([pupil.course, pupil.section], ['', 'ROSAL']);
    assert.equal((await registrations(pupil, admin, { section: 'Sampaguita' })).payload.section, 'SAMPAGUITA');
    await registrations(pupil, admin, { section: 'ILANG' }, 400);
    const counterEdit = await registrations(pupil, cashier, {
      cashier_edit_version: (await registrations(pupil)).payload.updated, section: 'rosal',
    });
    assert.deepEqual([counterEdit.payload.section, counterEdit.payload.course], ['ROSAL', '']);
    await registrations(pupil, admin, { section: 'Sampaguita' });
    // A College client moved to a level with no course loses the course and needs one of its sections.
    const mover = await register(standard);
    await registrations(mover, admin, { level: junior.id }, 400);
    const moved = (await registrations(mover, admin, { level: junior.id, section: 'Rosal' })).payload;
    assert.deepEqual([moved.course, moved.section], ['', 'ROSAL']);
    // A school whose only level has no course is still offered at the kiosk.
    const kinder = await create('organizations', { code: 'KIDS', name: 'Kids Only', is_active: true });
    await send(api + '/levels', { method: 'POST', token: admin, status: 201, body: { schoolId: kinder.id, name: 'Kindergarten' } });
    assert.ok((await registrationCatalog()).organizations.some((item) => item.id === kinder.id));

    await pay(pupil, pupil.balance, 'full');
    const folderPath = (await send(`${api}/photo-folder/${pupil.id}`, { method: 'POST', token: photographer })).payload.path;
    assert.ok(folderPath.includes('Junior High School'), folderPath);
    await writeFile(join(folderPath, 'only.png'), png);
    await send(`${api}/photography-done/${pupil.id}`, { method: 'POST', token: chooser.token, body: { done: true } });
    const opened = (await send(`${api}/chooser/${pupil.id}/open`, { method: 'POST', token: chooser.token })).payload;
    await send(`${api}/chooser/${pupil.id}/confirm`, { method: 'POST', token: chooser.token,
      body: { version: opened.version, requestId: randomUUID(), selected: [opened.photos[0].id] } });
    const sent = (await send(`${api}/for-edits/${pupil.id}/send`, { method: 'POST', token: chooser.token })).payload;
    assert.deepEqual(sent.folder.split('/').slice(1, -1), ['WORKFLOW ACADEMY', 'JUNIOR HIGH SCHOOL', 'SAMPAGUITA']);
  });

  await t.test('expenses: cashier drawer cash comes off the day close, admin records any, never deleted', async () => {
    const me = (await login('cashier', 'password123')).record;
    const myDay = async () => (await send(api + '/day-close', { token: cashier })).payload;
    const spend = (token, body, status = 200) => send(api + '/expenses', { method: 'POST', token, body, status }).then((r) => r.payload);
    const categories = (await send(records('expense_categories') + '?perPage=100&sort=sort', { token: cashier })).payload.items;
    assert.deepEqual(categories.slice(0, 2).map((item) => item.name), ['Food & Meals', 'Necessities & Supplies']);
    const food = categories[0];
    // The expense book's columns (migration 1793808300): each category says where its expenses go.
    const columnOf = Object.fromEntries(categories.map((item) => [item.name, item.sheet_column]));
    assert.deepEqual([columnOf['Food & Meals'], columnOf['Salaries & Wages'], columnOf.Other, columnOf.Allowance, columnOf['Commission / Shares']],
      ['operating', 'wages', 'misc', 'wages', 'com']);
    await send(records('expense_categories'), { method: 'POST', token: cashier, status: 400, body: { name: 'Cashier made' } });
    assert.ok(!(await send(records('expense_categories') + '?perPage=100', { token: admin })).payload.items.some((item) => item.name === 'Cashier made'));
    await send(api + '/expenses', { token: photographer, status: 403 });

    const before = await myDay();
    const cashBefore = before.row?.expected.cash ?? 0;
    // Bad input is refused, nothing saved.
    await spend(cashier, { category: food.id, description: 'Lunch', amount: 0 }, 400);
    await spend(cashier, { category: food.id, description: 'Lunch', amount: 10.555 }, 400);
    await spend(cashier, { category: '', description: 'Lunch', amount: 100 }, 400);
    await spend(cashier, { category: food.id, description: '', amount: 100 }, 400);

    // A cashier's expense: today, from their drawer, whatever the request says.
    const key = 'expense-key-0001';
    const lunch = await spend(cashier, { category: food.id, description: 'Staff lunch', amount: 350.5, payee: 'Carinderia',
      spent_on: '2020-01-01', paid_from: 'outside', client_key: key });
    assert.match(lunch.no, /^EX-\d{6}$/);
    assert.deepEqual([lunch.paidFrom, lunch.day, lunch.byId, lunch.category], ['drawer', before.day, me.id, 'Food & Meals']);
    // A retry returns the same expense.
    assert.equal((await spend(cashier, { category: food.id, description: 'Staff lunch', amount: 350.5, client_key: key })).id, lunch.id);
    let day = await myDay();
    assert.equal(day.row.expected.cash, Math.round((cashBefore - 350.5) * 100) / 100);
    assert.deepEqual([day.row.spent, day.row.expenses, day.row.expenseNos], [350.5, 1, [lunch.no]]);

    // The admin: any day, from outside the drawers (no day close changes).
    const water = await spend(admin, { category: categories[1].id, description: 'Drinking water', amount: 120, spent_on: '2026-01-15', paid_from: 'outside' });
    assert.deepEqual([water.day, water.paidFrom], ['2026-01-15', 'outside']);
    // The studio's first day (report date pickers) reaches back to the earliest expense.
    assert.ok((await send(api + '/studio-calendar', { token: admin })).payload.start <= '2026-01-15');
    await spend(admin, { category: food.id, description: 'Snacks', amount: 50, spent_on: '2999-01-01' }, 400);

    // Suggestions: what was spent before, so the next one is a tap.
    const suggestions = (await send(api + '/expenses/suggestions', { token: cashier })).payload.items;
    assert.ok(suggestions.some((item) => item.description === 'Staff lunch' && item.amount === 350.5 && item.categoryId === food.id && item.payee === 'Carinderia'));

    // A cashier sees their own; the admin sees all.
    const mine = (await send(api + '/expenses', { token: cashier })).payload.rows;
    assert.ok(mine.every((row) => row.byId === me.id) && mine.some((row) => row.id === lunch.id));
    assert.ok((await send(api + '/expenses?from=2026-01-15&to=2026-01-15', { token: admin })).payload.rows.some((row) => row.id === water.id));
    assert.ok((await send(records('expenses') + '?perPage=200', { token: cashier })).payload.items.every((item) => item.recorded_by_id === me.id));

    // Never created, changed or deleted through the API; a used category can't be deleted.
    await send(records('expenses'), { method: 'POST', token: admin, status: 403, body: { expense_no: 'EX-999999', spent_on: '2026-01-01' } });
    await send(records('expenses', lunch.id), { method: 'PATCH', token: admin, status: 403, body: { amount: 1 } });
    await send(records('expenses', lunch.id), { method: 'DELETE', token: admin, status: 403 });
    await send(records('expense_categories', food.id), { method: 'DELETE', token: admin, status: 400 });

    // The receipt photo: the cashier adds one to their own expense, once; the admin may replace it. A protected file.
    const photo = () => { const form = new FormData(); form.set('receipt', new Blob([png], { type: 'image/png' }), 'receipt.png'); return form; };
    await send(`${api}/expenses/${lunch.id}/receipt`, { method: 'POST', token: cashier, status: 400, body: new FormData() });
    const withPhoto = (await send(`${api}/expenses/${lunch.id}/receipt`, { method: 'POST', token: cashier, body: photo() })).payload;
    assert.match(withPhoto.receipt, /\.png$/);
    await send(`${api}/expenses/${lunch.id}/receipt`, { method: 'POST', token: cashier, status: 409, body: photo() });
    await send(`${api}/expenses/${water.id}/receipt`, { method: 'POST', token: cashier, status: 403, body: photo() });
    const replaced = (await send(`${api}/expenses/${lunch.id}/receipt`, { method: 'POST', token: admin, body: photo() })).payload;
    assert.ok(replaced.receipt && replaced.receipt !== withPhoto.receipt);
    const fileUrl = `/api/files/expenses/${lunch.id}/${replaced.receipt}`;
    assert.notEqual((await send(fileUrl, { status: 0 })).status, 200);
    const fileToken = (await send('/api/files/token', { method: 'POST', token: admin })).payload.token;
    await send(`${fileUrl}?token=${fileToken}`);

    // Void: the cashier can't void the admin's; voiding their own puts the cash back in the drawer's expected amount.
    await send(`${api}/expenses/${water.id}/void`, { method: 'POST', token: cashier, status: 403, body: { reason: 'Not mine' } });
    await send(`${api}/expenses/${lunch.id}/void`, { method: 'POST', token: cashier, status: 400, body: { reason: '' } });
    const voided = (await send(`${api}/expenses/${lunch.id}/void`, { method: 'POST', token: cashier, body: { reason: 'Recorded twice' } })).payload;
    assert.deepEqual([voided.voided, voided.voidReason], [true, 'Recorded twice']);
    await send(`${api}/expenses/${lunch.id}/void`, { method: 'POST', token: admin, status: 409, body: { reason: 'Again' } });
    day = await myDay();
    assert.deepEqual([day.row.expected.cash, day.row.spent], [cashBefore, 0]);

    // The master Excel data carries them (voided too, marked).
    const excel = (await send(api + '/student-excel', { token: admin })).payload;
    const listed = Object.fromEntries(excel.expenses.map((row) => [row.id, row]));
    assert.deepEqual([listed[lunch.id].voided, listed[water.id].amount, listed[water.id].day], [true, 12000, '2026-01-15']);
    assert.deepEqual([listed[lunch.id].receipt, listed[water.id].receipt], [true, false]);
  });

  await t.test('cash taken from the cashier: comes off the drawer, is not an expense, never deleted', async () => {
    const me = (await login('cashier', 'password123')).record;
    const myDay = async () => (await send(api + '/day-close', { token: cashier })).payload;
    const take = (token, body, status = 200) => send(api + '/cash-takes', { method: 'POST', token, body, status }).then((r) => r.payload);
    await send(api + '/cash-takes', { token: photographer, status: 403 });
    const before = await myDay();
    const cashBefore = before.row?.expected.cash ?? 0;
    const expensesBefore = (await send(api + '/expenses', { token: admin })).payload.rows.length;
    await take(cashier, { taken_by: '', reason: 'Personal', amount: 100 }, 400);
    await take(cashier, { taken_by: 'Angelo', reason: '', amount: 100 }, 400);
    await take(cashier, { taken_by: 'Angelo', reason: 'Personal', amount: 0 }, 400);

    // A cashier's: today, from their drawer, whatever the request says. A retry saves nothing more.
    const body = { taken_by: 'Angelo', reason: 'Personal', amount: 700, taken_on: '2020-01-01', paid_from: 'outside', client_key: 'take-key-0001' };
    const first = await take(cashier, body);
    assert.match(first.no, /^CT-\d{6}$/);
    assert.deepEqual([first.day, first.paidFrom, first.byId, first.takenBy], [before.day, 'drawer', me.id, 'Angelo']);
    assert.equal((await take(cashier, body)).id, first.id);
    let day = await myDay();
    assert.equal(day.row.expected.cash, Math.round((cashBefore - 700) * 100) / 100);
    assert.deepEqual([day.row.taken, day.row.takes, day.row.takeNos], [700, 1, [first.no]]);
    // Not an expense: neither the expense list nor the master Excel carries it.
    assert.equal((await send(api + '/expenses', { token: admin })).payload.rows.length, expensesBefore);

    // Taken after a count: the day shows as changed; voiding it afterwards is a change too.
    await send(api + '/day-close', { method: 'POST', token: cashier, body: { counted: { cash: day.row.expected.cash }, float: 0, note: 'Counted for the test' } });
    const later = await take(cashier, { taken_by: 'William', reason: 'Fare', amount: 50 });
    day = await myDay();
    assert.deepEqual([day.row.afterClose.takes, day.row.afterClose.amount], [1, -50]);
    await send(`${api}/cash-takes/${first.id}/void`, { method: 'POST', token: cashier, status: 400, body: { reason: '' } });
    await send(`${api}/cash-takes/${first.id}/void`, { method: 'POST', token: cashier, body: { reason: 'Recorded twice' } });
    await send(`${api}/cash-takes/${first.id}/void`, { method: 'POST', token: admin, status: 409, body: { reason: 'Again' } });
    day = await myDay();
    assert.deepEqual([day.row.afterClose.takes, day.row.afterClose.amount], [2, 650]);
    assert.equal(day.row.expected.cash, Math.round((cashBefore - 50) * 100) / 100);

    // The admin: any day, may be money that didn't come from a drawer. The cashier can't see or void it.
    const old = await take(admin, { taken_by: 'Owner', reason: 'Bank', amount: 1000, taken_on: '2026-01-10', paid_from: 'outside' });
    assert.deepEqual([old.day, old.paidFrom], ['2026-01-10', 'outside']);
    await take(admin, { taken_by: 'Owner', reason: 'Bank', amount: 1, taken_on: '2999-01-01' }, 400);
    const mine = (await send(api + '/cash-takes', { token: cashier })).payload;
    assert.ok(mine.rows.every((row) => row.byId === me.id) && mine.rows.some((row) => row.id === later.id));
    assert.ok(mine.names.includes('William'));
    await send(`${api}/cash-takes/${old.id}/void`, { method: 'POST', token: cashier, status: 403, body: { reason: 'Not mine' } });
    await send(records('cash_takes'), { method: 'POST', token: admin, status: 403, body: { take_no: 'CT-999999' } });
    await send(records('cash_takes', later.id), { method: 'PATCH', token: admin, status: 403, body: { amount: 1 } });
    await send(records('cash_takes', later.id), { method: 'DELETE', token: admin, status: 403 });

    // The activity log shows them as money.
    const log = (await send(`${api}/activity?from=${before.day}&to=${before.day}&kind=money`, { token: admin })).payload.events;
    assert.ok(log.some((event) => event.title === 'Cash taken from the cashier' && event.amount === -700));
    assert.ok(log.some((event) => event.title === 'Cash taken: voided' && event.amount === 700));
  });

  await t.test('wages: days × rate from the staff list, saved as an expense under Wages', async () => {
    const me = (await login('cashier', 'password123')).record;
    const myDay = async () => (await send(api + '/day-close', { token: cashier })).payload;
    const payWage = (token, body, status = 200) => send(api + '/wages/pay', { method: 'POST', token, body, status }).then((r) => r.payload);
    const list = async (token) => (await send(api + '/wages', { token })).payload.workers;
    await send(api + '/wages', { token: photographer, status: 403 });
    await send(records('wage_workers'), { method: 'POST', token: cashier, status: 400, body: { name: 'Cashier made', daily_rate: 1, is_active: true } });
    const eric = await create('wage_workers', { name: '  Eric   Test ', daily_rate: 650, is_active: true });
    assert.equal(eric.name, 'Eric Test');
    await send(records('wage_workers'), { method: 'POST', token: admin, status: 400, body: { name: 'eric test', daily_rate: 1, is_active: true } });
    const off = await create('wage_workers', { name: 'Left Already', daily_rate: 300, is_active: false });

    const cashBefore = (await myDay()).row?.expected.cash ?? 0;
    await payWage(cashier, { worker: off.id, days: 1 }, 400);
    await payWage(cashier, { worker: eric.id, days: 0 }, 400);
    await payWage(cashier, { worker: eric.id, days: 1, deduction: 700 }, 400);
    // The cashier pays at the listed rate, today, from their drawer, whatever the request says.
    const body = { worker: eric.id, days: 4.5, rate: 9999, deduction: 163, spent_on: '2020-01-01', paid_from: 'outside', client_key: 'wage-key-0001' };
    const paid = await payWage(cashier, body);
    assert.deepEqual([paid.amount, paid.category, paid.description, paid.paidFrom, paid.byId, paid.worker],
      [2762, 'Salaries & Wages', 'Eric Test: 4.5 days × 650 − 163 deduction', 'drawer', me.id, eric.id]);
    assert.deepEqual(paid.wage, { days: 4.5, rate: 650, allowance: 0, deduction: 163 });
    assert.equal((await payWage(cashier, body)).id, paid.id);
    assert.equal((await myDay()).row.expected.cash, Math.round((cashBefore - 2762) * 100) / 100);
    let row = (await list(cashier)).find((item) => item.id === eric.id);
    assert.deepEqual([row.last.no, row.last.days, row.last.amount], [paid.no, 4.5, 2762]);
    // Not offered as a one-tap expense.
    assert.ok(!(await send(api + '/expenses/suggestions', { token: cashier })).payload.items.some((item) => item.description === paid.description));

    // The admin may use another rate for one payment, date it back and add an allowance.
    const old = await payWage(admin, { worker: eric.id, days: 0, allowance: 750, rate: 100, spent_on: '2026-01-05', paid_from: 'outside' });
    assert.deepEqual([old.amount, old.day, old.description], [750, '2026-01-05', 'Eric Test: + 750 allowance']);
    // A rate change doesn't touch what was already paid.
    await send(records('wage_workers', eric.id), { method: 'PATCH', token: admin, body: { daily_rate: 700 } });
    const mine = (await send(api + '/expenses', { token: admin })).payload.rows.find((item) => item.id === paid.id);
    assert.deepEqual([mine.amount, mine.wage.rate], [2762, 650]);

    // Voided like any expense: the cash comes back and the last payment is the one before.
    await send(`${api}/expenses/${paid.id}/void`, { method: 'POST', token: cashier, body: { reason: 'Wrong person' } });
    assert.equal((await myDay()).row.expected.cash, cashBefore);
    row = (await list(admin)).find((item) => item.id === eric.id);
    assert.equal(row.last.no, old.no);
    await send(records('wage_workers', eric.id), { method: 'DELETE', token: admin, status: 400 });
    await send(records('wage_workers', off.id), { method: 'DELETE', token: admin, status: 204 });
    const log = (await send(`${api}/activity?from=${paid.day}&to=${paid.day}&kind=expense`, { token: admin })).payload.events;
    assert.ok(log.some((event) => event.title === 'Wage paid' && event.amount === -2762));
  });

  await t.test('school share: students of a pictorial day × the school rate, never the same students twice', async () => {
    const share = async (token, day) => (await send(api + '/school-share' + (day ? '?day=' + day : ''), { token })).payload;
    const payShare = (token, body, status = 200) => send(api + '/school-share/pay', { method: 'POST', token, body, status }).then((r) => r.payload);
    const rateOf = (token, body, status = 200) => send(api + '/school-share/rate', { method: 'POST', token, body, status });
    const mine = (data) => data.schools.find((item) => item.id === school.id);
    await send(api + '/school-share', { token: photographer, status: 403 });
    const first = await register(standard);
    await pay(first, 1000);
    let data = await share(cashier);
    const today = data.day;
    const students = mine(data).students;
    assert.ok(students >= 1);
    await payShare(cashier, { organization: school.id, day: today, count: students }, 400);
    await rateOf(cashier, { organization: school.id, rate: 200 }, 403);
    await rateOf(admin, { organization: school.id, rate: -1 }, 400);
    await rateOf(admin, { organization: school.id, rate: 200 });
    // Hidden from the public school list and the kiosk catalog.
    assert.equal((await send(records('organizations', school.id))).payload.share_per_student, undefined);
    const catalog = (await send(api + '/registration-catalog')).payload;
    assert.ok(catalog.organizations.length && !JSON.stringify(catalog).includes('share_per_student'));

    await payShare(cashier, { organization: school.id, day: today, count: 0 }, 400);
    await payShare(cashier, { organization: school.id, day: '2999-01-01', count: 1 }, 400);
    // The cashier pays at the school's rate, from their drawer, today.
    const body = { organization: school.id, day: today, count: students, rate: 1, paid_from: 'outside', client_key: 'share-key-0001' };
    const paid = await payShare(cashier, body);
    assert.deepEqual([paid.amount, paid.category, paid.paidFrom, paid.share.count, paid.share.rate], [students * 200, 'Commission / Shares', 'drawer', students, 200]);
    assert.equal(paid.description, `SHARE ${students} × 200 · WORKFLOW · ${today}`);
    assert.equal((await payShare(cashier, body)).id, paid.id);
    await payShare(cashier, { organization: school.id, day: today, count: 1 }, 409);
    // A student who came later can still be covered, and only them.
    const late = await register(standard);
    await pay(late, 1000);
    await payShare(cashier, { organization: school.id, day: today, count: 2 }, 409);
    const more = await payShare(admin, { organization: school.id, day: today, count: 1, rate: 150 });
    assert.equal(more.amount, 150);
    data = await share(admin);
    assert.deepEqual([mine(data).students, mine(data).paid.count, mine(data).paid.amount], [students + 1, students + 1, students * 200 + 150]);
    // Voiding frees those students again.
    await send(`${api}/expenses/${paid.id}/void`, { method: 'POST', token: admin, body: { reason: 'Wrong count' } });
    assert.equal(mine(await share(admin)).paid.count, 1);
    assert.ok(!(await send(api + '/expenses/suggestions', { token: admin })).payload.items.some((item) => item.description.startsWith('SHARE ')));
  });

  await t.test('makeup staff share: the day\'s studio shares split among staff, off the drawer, not an expense', async () => {
    const pool = async (token) => (await send(api + '/makeup-share', { token })).payload;
    const give = (token, body, status = 200) => send(api + '/makeup-share', { method: 'POST', token, body, status }).then((r) => r.payload);
    const myDay = async () => (await send(api + '/day-close', { token: cashier })).payload;
    await send(api + '/makeup-share', { token: photographer, status: 403 });
    const before = await pool(cashier);
    const glam = await create('add_ons', { code: 'GLAM', name: 'Glam makeup', amount: 150, studio_share: 30, is_active: true, revenue_category: 'mua', requires_mua: true });
    const groom = await create('add_ons', { code: 'GROOM', name: 'Groom up', amount: 50, studio_share: 20, is_active: true, revenue_category: 'mua', requires_mua: true });
    const first = await register(standard, [{ id: glam.id }]);
    await pay(first, 1150);
    const second = await register(standard, [{ id: groom.id }]);
    await pay(second, 1050);
    await register(standard, [{ id: glam.id }]); // never paid: not counted
    let data = await pool(cashier);
    const day = data.day;
    assert.equal(data.total, before.total + 50);
    assert.deepEqual(data.items.filter((item) => ['Glam makeup', 'Groom up'].includes(item.name)).map((item) => [item.name, item.count, item.amount]).sort(),
      [['Glam makeup', 1, 30], ['Groom up', 1, 20]]);
    assert.ok(data.staff.some((item) => item.role === 'photographer'));

    const expensesBefore = (await send(api + '/expenses', { token: admin })).payload.rows.length;
    const cashBefore = (await myDay()).row.expected.cash;
    const key = 'pool-key-0001';
    await give(cashier, { day, people: [], client_key: key }, 400);
    await give(cashier, { day, people: ['Ana'], amount: data.left + 1, client_key: key }, 409);
    const body = { day, people: ['Ana', 'Ben', 'Cy', 'ana'], client_key: key };
    const rows = (await give(cashier, body)).rows;
    assert.equal(rows.length, 3);
    assert.equal(Math.round(rows.reduce((sum, row) => sum + row.amount * 100, 0)), Math.round(data.left * 100));
    assert.ok(rows.every((row) => row.poolDay === day && row.paidFrom === 'drawer'));
    assert.deepEqual((await give(cashier, body)).rows.map((row) => row.id), rows.map((row) => row.id));
    assert.equal(Math.round((await myDay()).row.expected.cash * 100), Math.round((cashBefore - data.left) * 100));
    assert.equal((await send(api + '/expenses', { token: admin })).payload.rows.length, expensesBefore);

    data = await pool(admin);
    assert.deepEqual([data.left, data.given.length, data.last], [0, 3, ['Ana', 'Ben', 'Cy']]);
    await give(admin, { day, people: ['Dee'], client_key: 'pool-key-0002' }, 409);
    // Voiding one part leaves exactly that part to give again.
    await send(`${api}/cash-takes/${rows[0].id}/void`, { method: 'POST', token: admin, body: { reason: 'Absent that day' } });
    assert.equal((await pool(admin)).left, rows[0].amount);
    const again = (await give(admin, { day, people: ['Dee'], client_key: 'pool-key-0003', paid_from: 'outside' })).rows;
    assert.deepEqual([again[0].amount, again[0].paidFrom], [rows[0].amount, 'outside']);
  });

  await t.test('photo floor: each shot keeps its own name and owner, goes to the client it was taken of, and is kept once', async () => {
    const photographer2 = await createStaff('floorsecond', 'photographer');
    const floorClient = async () => {
      const student = await register(standard);
      await pay(student, 1000);
      await shoot(student, 'shooting');
      return student;
    };
    const floorCamera = async (name) => {
      const dir = join(home, 'floor-' + name);
      await mkdir(dir);
      const cam = await create('camera_stations', { name, watch_folder: dir, enabled: true, include_subfolders: false, import_raw: true });
      const act = (action, body, token = photographer, status = 200) =>
        send(`${api}/camera/${cam.id}/${action}`, { method: 'POST', token, body, status }).then((r) => r.payload);
      const put = async (file, body) => {
        await writeFile(join(dir, file), body);
        await utimes(join(dir, file), settled, settled);
      };
      const upload = (file, body, headers = {}, token = photographer) => fetch(`${host}${api}/camera-sender/${cam.id}/upload?name=${encodeURIComponent(file)}`, {
        method: 'POST', body, headers: { Authorization: token, 'Content-Type': 'application/octet-stream', 'X-Upload-Id': 'floor-' + randomUUID(), ...headers },
      }).then(async (response) => ({ status: response.status, payload: await response.json() }));
      return { ...cam, dir, act, put, upload };
    };
    const takenAt = (time) => ({ 'X-Shot-Time': String(time), 'X-Sender-Now': String(Date.now()) });
    const photoFolder = async (student) => (await send(`${api}/photo-folder/${student.id}`, { method: 'POST', token: admin })).payload.path;
    const files = async (dir) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
    const camA = await floorCamera('Floor A');
    const camB = await floorCamera('Floor B');

    // Two cameras shoot one client (one after the other: one camera per client at a time) and both
    // number a shot IMG_0001, with different shot types.
    const both = await floorClient();
    await camA.act('start', { registration: both.id });
    await camA.act('shot-type', { code: 'SOLO CAP' });
    await camA.put('IMG_0001.JPG', shotBytes());
    await camA.put('IMG_0001.CR3', Buffer.from('raw of camera A'));
    await camA.act('scan');
    await camB.act('start', { registration: both.id }, photographer2.token, 409);
    await camA.act('end', { registration: both.id });
    await camB.act('start', { registration: both.id }, photographer2.token);
    await camB.act('shot-type', { code: 'FAM' }, photographer2.token);
    await camB.put('IMG_0001.JPG', shotBytes());
    await camB.put('IMG_0001.CR3', Buffer.from('raw of camera B'));
    await camB.act('scan', undefined, photographer2.token);
    const bothDir = await photoFolder(both);
    assert.deepEqual(await files(bothDir), ['IMG_0001 [SOLO CAP].JPG', 'IMG_0001_2 [FAM].JPG'], 'The second shot gets a name of its own.');
    assert.deepEqual(await files(join(bothDir, 'RAW')), ['IMG_0001.CR3', 'IMG_0001_2.CR3'], 'Each RAW has the name of its own photo.');
    const bothShots = () => send(`${api}/shoot/${both.id}/photos`, { token: photographer2.token }).then((r) => r.payload);
    let gallery = await bothShots();
    const famShot = gallery.photos.find((photo) => photo.name === 'IMG_0001_2 [FAM].JPG');
    assert.equal(famShot.camera, camB.id, 'Recorded as camera B\'s shot.');
    await send(`${api}/shoot/${both.id}/delete`, { method: 'POST', token: photographer2.token, body: { photos: [{ id: famShot.id, name: famShot.name }] } });
    assert.equal(String(await readFile(join(bothDir, '_DELETED', 'RAW', 'IMG_0001_2.CR3'))), 'raw of camera B', 'Its own RAW leaves with it.');
    assert.deepEqual(await files(join(bothDir, 'RAW')), ['IMG_0001.CR3']);
    // A later shot with a deleted shot's number never takes over the deleted one's name or owner.
    await camB.put('IMG_0001.JPG', shotBytes());
    await camB.act('scan', undefined, photographer2.token);
    gallery = await bothShots();
    assert.deepEqual(gallery.photos.map((photo) => [photo.name, photo.camera]).sort(),
      [['IMG_0001 [SOLO CAP].JPG', camA.id], ['IMG_0001_3 [FAM].JPG', camB.id]]);

    await camB.act('end', { registration: both.id }, photographer2.token);
    await camA.act('start', { registration: both.id });

    // The same file sent twice (two senders on one laptop, a card picked again) is kept once.
    const twice = shotBytes();
    assert.equal((await camA.upload('TWICE.JPG', twice, takenAt(Date.now()))).payload.status, 'saved');
    assert.equal((await camA.upload('TWICE.JPG', twice, takenAt(Date.now()))).payload.status, 'already');
    const card = (file, body) => fetch(`${host}${api}/shoot-upload/${both.id}?name=${encodeURIComponent(file)}`, {
      method: 'POST', body, headers: { Authorization: photographer, 'Content-Type': 'application/octet-stream' },
    }).then((response) => response.json());
    assert.equal((await card('COPY_OF_TWICE.JPG', twice)).status, 'already', 'The same picture from the card is not added again.');
    assert.equal((await files(bothDir)).filter((name) => name.startsWith('TWICE')).length, 1);
    await camA.act('end', { registration: both.id });

    // A shot taken of one client reaches them, even when the camera was switched (from another
    // device) to the next client before the shot was sent. Its type is the one on when it was taken.
    const first = await floorClient();
    const next = await floorClient();
    await camA.act('start', { registration: first.id });
    await camA.act('shot-type', { code: 'SOLO CAP' });
    await delay(20);
    const shotOfFirst = Date.now();
    await delay(20);
    await camA.act('shot-type', { code: 'FAM' });
    await camA.act('start', { registration: next.id }, photographer2.token);
    const late = await camA.upload('LATE.JPG', shotBytes(), takenAt(shotOfFirst));
    assert.equal(late.payload.name, 'LATE [SOLO CAP].JPG', JSON.stringify(late.payload));
    assert.deepEqual(await files(await photoFolder(first)), ['LATE [SOLO CAP].JPG']);
    assert.deepEqual(await files(await photoFolder(next)), []);
    const fresh = await camA.upload('NOW.JPG', shotBytes(), takenAt(Date.now()));
    assert.equal(fresh.payload.name, 'NOW [FAM].JPG');
    assert.deepEqual(await files(await photoFolder(next)), ['NOW [FAM].JPG']);

    // Taken while no client was linked: it stays on the laptop; sent on purpose it goes to the client
    // linked now, and only to them.
    await camA.act('end', { registration: next.id }, photographer2.token);
    const unlinked = Date.now();
    const kept = await camA.upload('NOBODY.JPG', shotBytes(), takenAt(unlinked));
    assert.deepEqual([kept.status, kept.payload.status], [409, 'unassigned']);
    const third = await floorClient();
    await camA.act('start', { registration: third.id });
    assert.equal((await camA.act('scan')).waiting, 0, 'Nothing was left on the camera for the new client.');
    assert.deepEqual(await files(await photoFolder(third)), []);
    const chosen = await camA.upload('NOBODY.JPG', shotBytes(), { ...takenAt(unlinked), 'X-Shot-For': third.id });
    assert.equal(chosen.payload.status, 'saved');
    assert.deepEqual(await files(await photoFolder(third)), ['NOBODY [FAM].JPG']);
    assert.equal((await camA.upload('X.JPG', shotBytes(), { ...takenAt(unlinked), 'X-Shot-For': first.id })).status, 409,
      'Sending on purpose goes only to the camera\'s client now.');

    // A late shot of a client who has left the floor is kept apart, never filed into anyone else.
    await delay(20);
    const shotOfThird = Date.now();
    await delay(20);
    await camA.act('end', { registration: third.id });
    await send(`${api}/registrations/${third.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'Test' } });
    const parked = await camA.upload('GONE.JPG', shotBytes(), takenAt(shotOfThird));
    assert.equal(parked.payload.parked, true);
    assert.equal((await camA.act('scan')).parked, 1);
    assert.deepEqual(await files(await photoFolder(third)), ['NOBODY [FAM].JPG']);

    // The admin deals with kept shots: adds one to its client after all, or sets it aside (never deleted).
    const keptApi = `${api}/camera-parked`;
    await send(keptApi, { token: photographer, status: 403 });
    let keptShots = (await send(keptApi, { token: admin })).payload;
    assert.deepEqual(keptShots.map((shot) => [shot.name, shot.registration, shot.stationName]), [['GONE [FAM].JPG', third.id, 'Floor A']]);
    assert.match(keptShots[0].block, /closed/);
    const resolve = (shot, action, status = 200) => send(keptApi, {
      method: 'POST', token: admin, status, body: { station: shot.station, registration: shot.registration, name: shot.name, action },
    }).then((r) => r.payload);
    await resolve(keptShots[0], 'add', 409);
    await resolve({ ...keptShots[0], name: '..\\GONE.JPG' }, 'add', 400);
    await send(keptApi, { method: 'POST', token: photographer, status: 403, body: { station: keptShots[0].station, registration: third.id, name: keptShots[0].name, action: 'add' } });
    await send(`${api}/registrations/${third.id}/restore`, { method: 'POST', token: admin, body: {} });
    const added = await resolve(keptShots[0], 'add');
    assert.deepEqual([added.status, added.shots], ['added', []]);
    assert.deepEqual(await files(await photoFolder(third)), ['GONE [FAM].JPG', 'NOBODY [FAM].JPG']);
    assert.equal((await camA.act('scan')).parked, 0);
    await resolve(keptShots[0], 'add', 404);
    // Another one, set aside: it leaves the list and stays on the server PC.
    await camA.act('start', { registration: third.id });
    await delay(20);
    const shotOfThirdAgain = Date.now();
    await delay(20);
    await camA.act('end', { registration: third.id });
    await send(`${api}/registrations/${third.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'Test again' } });
    await camA.upload('ASIDE.JPG', shotBytes(), takenAt(shotOfThirdAgain));
    keptShots = (await send(keptApi, { token: admin })).payload;
    assert.equal(keptShots.length, 1);
    const aside = await resolve(keptShots[0], 'set-aside');
    assert.deepEqual([aside.status, aside.shots], ['set-aside', []]);
    assert.deepEqual(await readdir(join(camA.dir, '.studioflow-set-aside', third.id)), [keptShots[0].name]);

    // "Also import RAW files" off: the senders hear it with each heartbeat and keep RAW files on the
    // laptop; a RAW sent anyway (the setting changed meanwhile) is refused, and nothing is stored.
    await send(records('camera_stations', camA.id), { token: admin, method: 'PATCH', body: { import_raw: false } });
    const beat = await send(`${api}/camera-sender/${camA.id}/status`, { method: 'POST', token: photographer, body: { via: 'browser' } });
    assert.equal(beat.payload.importRaw, false);
    const rawClient = await floorClient();
    await camA.act('start', { registration: rawClient.id });
    const rawOff = await camA.upload('IMG_0900.CR3', Buffer.from('raw while off'), takenAt(Date.now()));
    assert.deepEqual([rawOff.status, rawOff.payload.status], [409, 'raw-off']);
    assert.ok(!(await readdir(camA.dir)).some((name) => name.startsWith('IMG_0900')), 'Not left in the camera folder.');
    assert.deepEqual(await files(join(await photoFolder(rawClient), 'RAW')), []);
    // The photo of the same shot still goes.
    assert.equal((await camA.upload('IMG_0900.JPG', shotBytes(), takenAt(Date.now()))).payload.status, 'saved');
    await send(records('camera_stations', camA.id), { token: admin, method: 'PATCH', body: { import_raw: true } });
    assert.equal((await camA.upload('IMG_0900.CR3', Buffer.from('raw while off'), takenAt(Date.now()))).payload.status, 'saved', 'Sent again once it is on.');
    assert.deepEqual(await files(join(await photoFolder(rawClient), 'RAW')), ['IMG_0900.CR3']);
    await camA.act('end', { registration: rawClient.id });
  });

  await t.test('photo floor: a ready client with no shots can be closed, selecting waits for a busy camera, a resumed shot keeps its photographer', async () => {
    const shooter1 = await createStaff('floorone', 'photographer');
    const shooter2 = await createStaff('floortwo', 'photographer');
    const dir = join(home, 'floor-late');
    await mkdir(dir);
    const cam = await create('camera_stations', { name: 'Floor Late', watch_folder: dir, enabled: true, include_subfolders: false, import_raw: true });
    const act = (action, body, token = shooter1.token, status = 200) =>
      send(`${api}/camera/${cam.id}/${action}`, { method: 'POST', token, body, status }).then((r) => r.payload);
    const folderOf = async (student) => (await send(`${api}/photo-folder/${student.id}`, { method: 'POST', token: admin })).payload.path;
    const names = async (path) => (await readdir(path, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
    const readyClient = async () => {
      const student = await register(standard);
      await pay(student, 1000);
      return student;
    };
    const statusOf = async (student) => (await send(records('registrations', student.id), { token: admin })).payload.status;

    // The Chooser lists a client who is ready for photos before any shot, and the Chooser or the admin
    // can close them, once no camera is on them.
    const idle = await readyClient();
    const listed = (await send(`${api}/chooser?q=${encodeURIComponent(idle.student_id)}`, { token: chooser.token })).payload.items;
    assert.equal(listed.length, 1, 'A paid client with no shot is on the Chooser list.');
    assert.equal(listed[0].onFloor, true);
    assert.ok(['empty', 'missing'].includes(listed[0].availability), 'It has no photos yet.');
    await act('start', { registration: idle.id });
    const refused = await send(`${api}/photography-done/${idle.id}`, { method: 'POST', token: chooser.token, status: 409, body: { done: true } });
    assert.match(refused.payload.message, /still on this client/, 'A camera on the client says why it can\'t close.');
    await act('end', { registration: idle.id });
    await send(`${api}/photography-done/${idle.id}`, { method: 'POST', token: chooser.token, body: { done: true, reason: "No shots taken" } });
    assert.equal(await statusOf(idle), 'done_shooting');
    const closedAt = async (reg) => (await send(records('registrations', reg.id), { token: admin })).payload.photography?.closed?.at;
    assert.ok(await closedAt(idle), 'Closing records when photography was closed.');
    const idleAdmin = await readyClient();
    await send(`${api}/photography-done/${idleAdmin.id}`, { method: 'POST', token: admin, body: { done: true, reason: "No shots taken" } });
    assert.equal(await statusOf(idleAdmin), 'done_shooting', 'The admin can close a client with no shots too.');
    await send(`${api}/shoot/${idle.id}/reshoot`, { method: 'POST', token: shooter1.token, body: { reason: 'Re-shoot' } });
    assert.equal(await statusOf(idle), 'shooting', 'A photographer re-shoots a client closed with no shots.');
    assert.ok(!await closedAt(idle), 'A re-shot client is no longer closed: Done must not file them under the old day.');

    // Selecting a client waits for a scan that holds the camera instead of failing with "busy".
    const db = new DatabaseSync(join(data, 'data.db'));
    db.exec('PRAGMA busy_timeout = 5000');
    const setLock = (value) => db.prepare('UPDATE camera_stations SET scan_lock = ? WHERE id = ?').run(value, cam.id);
    try {
      const first = await readyClient();
      const second = await readyClient();
      setLock(Date.now());
      const starting = act('start', { registration: first.id });
      await delay(400);
      setLock(0);
      assert.equal((await starting).client.id, first.id, 'Linked once the scan let go.');
      // The last shots are filed before the camera leaves a client, even when a scan holds the lock.
      await writeFile(join(dir, 'IMG_5000.JPG'), shotBytes());
      await utimes(join(dir, 'IMG_5000.JPG'), settled, settled);
      setLock(Date.now());
      const switching = act('start', { registration: second.id });
      await delay(400);
      setLock(0);
      assert.equal((await switching).client.id, second.id);
      assert.deepEqual((await names(await folderOf(first))).filter((name) => name.startsWith('IMG_5000')).length, 1,
        'The last shot reached the client the camera was leaving.');
      assert.ok(!(await readdir(dir)).includes('IMG_5000.JPG'), 'Not left in the camera folder.');
      // A lock left behind by a scan that died long ago does not block the camera.
      setLock(Date.now() - 5 * 60 * 1000);
      assert.equal((await act('end', { registration: second.id })).client, null);
      // An owner's name left on a camera with nobody linked (a session that ended without clearing it)
      // does not lock another photographer out; with a client linked, the camera is still the owner's.
      db.prepare('UPDATE camera_stations SET session_photographer = ? WHERE id = ?').run(shooter2.id, cam.id);
      assert.equal((await act('start', { registration: second.id })).client.id, second.id, 'A stale owner does not block selecting.');
      assert.equal((await act('scan')).photographerId, shooter1.id, 'The camera is now the new photographer\'s.');
    } finally {
      setLock(0);
      db.close();
    }

    // A shot claimed for one client but not filed (filing failed) is resumed by a later scan under the
    // photographer who took it, not whoever is linked then.
    const owner = await readyClient();
    const other = await readyClient();
    await shoot(owner, 'shooting');
    const staged = join(dir, '.studioflow-importing', owner.id);
    await mkdir(staged, { recursive: true });
    await writeFile(join(staged, 'STAGED.JPG'), shotBytes());
    await writeFile(join(staged, 'STAGED.JPG.sfowner'), JSON.stringify({ station: cam.id, photographer: shooter2.id }));
    await act('start', { registration: other.id });
    await act('scan');
    const ownerShots = (await send(`${api}/shoot/${owner.id}/photos`, { token: shooter2.token })).payload.photos;
    const resumed = ownerShots.find((shot) => shot.name.startsWith('STAGED'));
    assert.ok(resumed, 'The staged shot was filed to its own client.');
    assert.equal(resumed.by, shooter2.id, 'Credited to the photographer who took it.');
    assert.ok(!(await readdir(join(dir, '.studioflow-importing')).catch(() => [])).includes(owner.id), 'The staging folder and its note are gone.');
    await send(`${api}/shoot/${owner.id}/delete`, { method: 'POST', token: shooter1.token, status: 403, body: { photos: [{ id: resumed.id, name: resumed.name }] } });
    await send(`${api}/shoot/${owner.id}/delete`, { method: 'POST', token: shooter2.token, body: { photos: [{ id: resumed.id, name: resumed.name }] } });

    // Card upload finds a shot already there by its name and size (without listing the folders per file),
    // and the "N in client folder" count follows the folders by file extension.
    const card = (file, body) => fetch(`${host}${api}/shoot-upload/${other.id}?name=${encodeURIComponent(file)}`, {
      method: 'POST', body, headers: { Authorization: shooter1.token, 'Content-Type': 'application/octet-stream' },
    }).then((response) => response.json());
    const cardBytes = shotBytes();
    assert.equal((await card('CARD_1.JPG', cardBytes)).status, 'saved');
    assert.equal((await card('CARD_2.JPG', shotBytes())).status, 'saved');
    const sameNameAndSize = Buffer.from(cardBytes);
    sameNameAndSize[sameNameAndSize.length >> 1] ^= 1;
    assert.equal((await card('CARD_1.JPG', sameNameAndSize)).status, 'already', 'The same name and size is a shot already there.');
    assert.equal((await card('card_1.jpg', cardBytes)).status, 'already', 'Whatever the case of the name.');
    assert.equal((await names(await folderOf(other))).filter((name) => name.startsWith('CARD_')).length, 2);
    assert.equal((await act('scan')).client.photoCount, 2, 'Counted from the folders.');
    await act('end', { registration: other.id });
  });

  await t.test('chooser while the client is still being shot: a new shot does not fail the confirm, unpicked shots stay at the top, a deleted pick is refused', async () => {
    const client = await register(standard);
    await pay(client, 1000);
    const dir = (await send(`${api}/photo-folder/${client.id}`, { method: 'POST', token: admin })).payload.path;
    const topPhotos = async () => (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith('.jpg')).map((entry) => entry.name).sort();
    for (const name of ['FLOOR_A.jpg', 'FLOOR_B.jpg', 'FLOOR_C.jpg']) await writeFile(join(dir, name), shotBytes());
    const open = (await send(`${api}/chooser/${client.id}/open`, { token: chooser.token, method: 'POST' })).payload;
    assert.equal(open.onFloor, true, 'The client is still on the floor.');
    const idOf = (gallery, name) => gallery.photos.find((photo) => photo.name === name).id;
    const confirm = (body, status = 200) => send(`${api}/chooser/${client.id}/confirm`, {
      method: 'POST', token: chooser.token, status, body: { requestId: randomUUID(), ...body } }).then((r) => r.payload);
    // A shot arrives while the Chooser is choosing: the gallery's version changed.
    await writeFile(join(dir, 'FLOOR_D.jpg'), shotBytes());
    await confirm({ version: open.version, selected: [idOf(open, 'FLOOR_A.jpg')] }, 409);
    // The page sends the photos it showed (seen): the new shot doesn't make the confirm fail, and the
    // shots not picked (and the new one) stay at the top for the photographer's gallery.
    await confirm({ version: open.version, selected: [idOf(open, 'FLOOR_A.jpg')], seen: open.photos.map((photo) => photo.id) });
    assert.deepEqual(await topPhotos(), ['FLOOR_B.jpg', 'FLOOR_C.jpg', 'FLOOR_D.jpg'], 'Only the pick moved while the client is on the floor.');
    const sorted = (await readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory());
    let pickedIn = '';
    for (const entry of sorted) if ((await readdir(join(dir, entry.name))).includes('FLOOR_A.jpg')) pickedIn = entry.name;
    assert.ok(pickedIn, 'The pick is in the client\'s selected folder.');
    // A pick the photographer deleted meanwhile is refused (nothing is moved), not saved.
    const second = (await send(`${api}/chooser/${client.id}/open`, { token: chooser.token, method: 'POST' })).payload;
    const shotB = second.photos.find((photo) => photo.name === 'FLOOR_B.jpg');
    await send(`${api}/shoot/${client.id}/delete`, { method: 'POST', token: photographer, body: { photos: [{ id: shotB.id, name: shotB.name }] } });
    const refused = await confirm({ version: second.version, selected: [shotB.id], seen: second.photos.map((photo) => photo.id) }, 400);
    assert.match(refused.message, /Select one or more photographs/);
    assert.deepEqual(await topPhotos(), ['FLOOR_C.jpg', 'FLOOR_D.jpg'], 'Nothing moved by the refused confirm.');
    // Once photography is closed, a confirm sorts every shot as before: nothing is left at the top.
    await send(`${api}/photography-done/${client.id}`, { method: 'POST', token: admin, body: { done: true, reason: "No shots taken" } });
    const closed = (await send(`${api}/chooser/${client.id}/open`, { token: chooser.token, method: 'POST' })).payload;
    assert.equal(closed.onFloor, false);
    await confirm({ version: closed.version, selected: [idOf(closed, 'FLOOR_A.jpg')], seen: closed.photos.map((photo) => photo.id) });
    assert.deepEqual(await topPhotos(), [], 'After the client is done every unpicked shot is sorted away.');
  });

  await t.test('shoot gallery listing: known photos are not opened again, but a file that changed is checked again', async () => {
    const client = await register(standard);
    await pay(client, 1000);
    const dir = (await send(`${api}/photo-folder/${client.id}`, { method: 'POST', token: admin })).payload.path;
    const listed = async () => (await send(`${api}/shoot/${client.id}/photos`, { token: photographer })).payload;
    const names = async () => (await listed()).photos.map((photo) => photo.name).sort();
    await writeFile(join(dir, 'LIST_A.jpg'), shotBytes());
    await writeFile(join(dir, 'LIST_B.jpg'), shotBytes());
    const first = await listed();
    assert.deepEqual(first.photos.map((photo) => photo.name).sort(), ['LIST_A.jpg', 'LIST_B.jpg']);
    // The Chooser lists the same folder through its own routes (also by known photos).
    const chooserNames = async () => (await send(`${api}/chooser/${client.id}/open`, { token: chooser.token, method: 'POST' })).payload.photos.map((photo) => photo.name).sort();
    assert.deepEqual(await chooserNames(), ['LIST_A.jpg', 'LIST_B.jpg']);
    assert.deepEqual(await chooserNames(), ['LIST_A.jpg', 'LIST_B.jpg'], 'The same answer the second time.');
    assert.equal((await send(`${api}/chooser?q=${encodeURIComponent(client.student_id)}`, { token: chooser.token })).payload.items[0].availability, 'available');
    const sizes = Object.fromEntries(first.photos.map((photo) => [photo.name, photo.size]));
    assert.deepEqual((await listed()).photos.map((photo) => [photo.name, photo.size, photo.modified]).sort(),
      first.photos.map((photo) => [photo.name, photo.size, photo.modified]).sort(), 'The same answer the second time.');
    assert.equal(sizes['LIST_A.jpg'], (await stat(join(dir, 'LIST_A.jpg'))).size, 'Sizes are the files\' own.');
    // A listed file replaced by something that is not a photo (a different size and time) is left out.
    await writeFile(join(dir, 'LIST_B.jpg'), Buffer.from('not a photo at all, just text'));
    assert.deepEqual(await names(), ['LIST_A.jpg']);
    assert.deepEqual(await chooserNames(), ['LIST_A.jpg'], 'The Chooser checks a changed file again too.');
    // A deleted shot is listed from _DELETED, and again after it is known.
    const a = (await listed()).photos[0];
    await send(`${api}/shoot/${client.id}/delete`, { method: 'POST', token: photographer, body: { photos: [{ id: a.id, name: a.name }] } });
    assert.deepEqual([(await listed()).photos.length, (await listed()).deleted.map((photo) => photo.name)], [0, ['LIST_A.jpg']]);
    assert.deepEqual((await listed()).deleted.map((photo) => photo.name), ['LIST_A.jpg']);
  });

  await t.test('admin MUA billing fix: correct the MUA add-ons of a paid order without moving the client', async () => {
    const fullGlam = await create('add_ons', { code: 'FIX-GLAM', name: 'Fix Full Glam', amount: 800, is_active: true, revenue_category: 'mua', requires_mua: true });
    const light = await create('add_ons', { code: 'FIX-LIGHT', name: 'Fix Light Makeup', amount: 500, is_active: true, revenue_category: 'mua', requires_mua: true });
    const frameAddOn = await create('add_ons', { code: 'FIX-FRAME', name: 'Fix Frame', amount: 200, is_active: true, revenue_category: 'studio' });
    const fix = (student, addOns, reason = 'Cashier charged the wrong makeup service', token = admin, status = 200, extra = {}) =>
      registrations(student, token, { add_ons: addOns.map((id) => ({ id })), mua_billing_fix: true, mua_billing_reason: reason, ...extra }, status)
        .then((r) => r.payload);
    const ids = (student) => (student.add_ons || []).map((item) => item.id).filter(Boolean).sort();

    // Charged Full Glam (₱800) but the client had Light Makeup (₱500): paid in full, made up and photographed.
    const wrong = await register(standard, [{ id: fullGlam.id }, { id: frameAddOn.id }]);
    // (Makeup is passed here with the MUA station switched off, since the queue is assigned by the team now.)
    const muaStation = (off) => send(api + '/devcon/mua-station', { method: 'POST', token: admin, body: { off } });
    await muaStation(true);
    try { await pay(wrong, 2000); } finally { await muaStation(false); }
    await shoot(wrong, 'shooting');
    await shoot(wrong, 'done_shooting');
    let order = (await registrations(wrong)).payload;
    assert.deepEqual([order.total_amount, order.paid_amount, order.makeup_state, order.status], [2000, 2000, 'completed', 'done_shooting']);
    // A normal edit can't add makeup after the photos; the override is admin only, with a reason, MUA only.
    await registrations(wrong, admin, { add_ons: [{ id: light.id }, { id: frameAddOn.id }] }, 409);
    await fix(wrong, [light.id, frameAddOn.id], 'Wrong service', cashier, 403);
    await fix(wrong, [light.id, frameAddOn.id], '', admin, 400);
    await fix(wrong, [light.id], 'Remove the frame too', admin, 400);
    await fix(wrong, [fullGlam.id, frameAddOn.id], 'Nothing changed', admin, 400);
    await fix(wrong, [light.id, frameAddOn.id], 'Wrong service', admin, 400, { other_fees: 100 });
    order = await fix(wrong, [light.id, frameAddOn.id]);
    assert.deepEqual(ids(order), [frameAddOn.id, light.id].sort());
    assert.deepEqual([order.total_amount, order.paid_amount, order.balance], [1700, 2000, 0]);
    assert.deepEqual([order.status, order.makeup_state, order.framing_status || ''], ['done_shooting', 'completed', order.framing_status || ''],
      'The client stays where they are.');
    assert.match(order.makeup_service, /Light Makeup/);
    const change = order.order_changes.at(-1);
    assert.deepEqual([change.kind, change.reason, change.removed.map((item) => item.name), change.added.map((item) => item.name)],
      ['mua_billing_fix', 'Cashier charged the wrong makeup service', ['Fix Full Glam'], ['Fix Light Makeup']]);
    // The ₱300 overpaid is given back with a refund; the artist's completion is kept as it was.
    const refunded = await send(api + '/refunds', { method: 'POST', token: admin, body: {
      registrationId: wrong.id, amount: 300, method: 'cash', reason: 'MUA billing fix', clientKey: 'mua-fix-refund-1',
    } }).then((r) => r.payload);
    assert.match(refunded.refund_no, /^RF-/);
    order = (await registrations(wrong)).payload;
    assert.deepEqual([order.paid_amount, order.balance, order.payment_status], [1700, 0, 'fully_paid']);
    // Swapped back up (the client did have Full Glam after all): the balance goes to the cashier.
    order = await fix(wrong, [fullGlam.id, frameAddOn.id], 'Client did have Full Glam');
    assert.deepEqual([order.total_amount, order.balance], [2000, 300]);
    await pay(wrong, 300, 'additional');
    order = (await registrations(wrong)).payload;
    assert.deepEqual([order.balance, order.status], [0, 'done_shooting']);

    // A released order can still have its MUA services fixed (nothing else of it).
    await send(api + '/production-status', { method: 'POST', token: admin, body: { ids: [wrong.id], status: 'ready_for_pickup' } });
    await registrations(wrong, cashier, { status: 'released', claimed_by: 'Client' });
    assert.equal((await registrations(wrong)).payload.status, 'released');
    // (Refused by the makeup check or the released check, whichever hook runs first.)
    assert.ok([400, 409].includes((await registrations(wrong, admin, { add_ons: [{ id: light.id }, { id: frameAddOn.id }] }, 0)).status));
    order = await fix(wrong, [light.id, frameAddOn.id], 'Found after pickup: Light Makeup was done');
    assert.deepEqual([order.status, order.total_amount, order.paid_amount], ['released', 1700, 2000]);

    // A client who had no makeup on the order: a MUA add-on charged by a fix doesn't pull them into the
    // MUA queue; they stay in the photo queue and the photographer can still call them.
    const plain = await register(standard);
    await pay(plain, 1000);
    const before = (await registrations(plain)).payload;
    assert.ok(before.queue_number > 0);
    order = await fix(plain, [light.id], 'Grooming was done but not charged');
    assert.deepEqual([order.status, order.makeup_state, order.makeup_skipped, order.queue_number, order.balance],
      ['paid', 'completed', true, before.queue_number, 500]);
    assert.ok(!(await queue(admin)).some((row) => row.id === plain.id && row.state === 'waiting'), 'Not waiting for an artist.');
    await shoot(plain, 'shooting');

    // A client still waiting in the MUA queue: the queue shows the corrected service; removing all
    // makeup sends them on to the photographers.
    const waiting = await register(standard, [{ id: fullGlam.id }]);
    await pay(waiting, 1800);
    order = await fix(waiting, [light.id], 'Changed to light makeup');
    assert.equal(order.makeup_state, '');
    assert.match((await queue(admin)).find((row) => row.id === waiting.id).services.map((s) => s.name).join(' '), /Light Makeup/);
    order = await fix(waiting, [], 'No makeup after all');
    assert.ok(!(await queue(admin)).some((row) => row.id === waiting.id && row.state === 'waiting'));
    assert.ok(order.queue_number > 0, 'Moved on to the photo queue.');
    assert.equal(order.balance, 0);
    // A cancelled order: restore first.
    await send(`${api}/registrations/${waiting.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'Test' } });
    await fix(waiting, [light.id], 'After cancel', admin, 400);
  });

  await t.test('ledger check: saved paid / refunded / balance against the receipts, and recalculate', async () => {
    const check = api + '/ledger-check';
    await send(check, { token: cashier, status: 403 });
    await send(check + '/recalculate', { token: cashier, method: 'POST', status: 403 });
    // Every money route keeps the saved figures in step: after this whole run, nothing differs.
    const clean = (await send(check, { token: admin })).payload;
    assert.ok(clean.checked > 0);
    assert.deepEqual(clean.mismatches, [], JSON.stringify(clean.mismatches));
    // A change made outside the app (the dashboard) makes one differ.
    const paid = (await send(records('registrations') + '?filter=' + encodeURIComponent("paid_amount > 0 && status != 'cancelled'") + '&perPage=1', { token: admin })).payload.items[0];
    const db = new DatabaseSync(join(data, 'data.db'));
    try {
      db.prepare('UPDATE registrations SET paid_amount = 0, balance = total_amount WHERE id = ?').run(paid.id);
    } finally { db.close(); }
    const drift = (await send(check, { token: admin })).payload;
    assert.deepEqual(drift.mismatches.map((one) => one.id), [paid.id]);
    assert.deepEqual(drift.mismatches[0].differs.map((one) => one.field).sort(), paid.balance === paid.total_amount ? ['paid'] : ['balance', 'paid']);
    const fixed = (await send(check + '/recalculate', { token: admin, method: 'POST' })).payload;
    assert.deepEqual(fixed.fixed.map((one) => one.id), [paid.id]);
    const after = (await send(records('registrations', paid.id), { token: admin })).payload;
    assert.deepEqual([after.paid_amount, after.balance, after.payment_status], [paid.paid_amount, paid.balance, paid.payment_status]);
    assert.deepEqual((await send(check, { token: admin })).payload.mismatches, []);
  });

  // Last: it wipes every client record.
  await t.test('backups: the admin makes one at once, nobody else can', async () => {
    await send(api + '/backups', { method: 'POST', token: cashier, status: 403 });
    const made = (await send(api + '/backups', { method: 'POST', token: admin })).payload;
    const manual = made.backups.find((file) => file.name.startsWith('studioflow_manual_'));
    assert.ok(manual && manual.size > 1000 && !Number.isNaN(Date.parse(manual.at)), JSON.stringify(made));
    assert.ok((await stat(join(made.folder, manual.name))).size === manual.size, made.folder);
    // The scheduled check (run here by hand) makes today's backup once.
    const superuser = (await send('/api/collections/_superusers/auth-with-password',
      { method: 'POST', body: { identity: 'test-admin@example.test', password: superPassword } })).payload.token;
    const daily = async () => (await send(api + '/backups', { token: admin })).payload.backups.filter((file) => file.name.startsWith('studioflow_daily_'));
    await send('/api/crons/studioflow_backup', { method: 'POST', token: superuser, status: 204 });
    for (let tries = 0; tries < 50 && !(await daily()).length; tries++) await new Promise((done) => setTimeout(done, 200));
    assert.equal((await daily()).length, 1);
  });

  await t.test('DEV CON deletes only client records, after a backup and the admin password', async () => {
    const devcon = api + '/devcon';
    const phrase = 'DELETE ALL CLIENTS';
    await send(devcon + '/summary', { token: cashier, status: 403 });
    // Delete ONE client: admin only, password and phrase, backup first, only that client's rows go.
    const oneDb = new DatabaseSync(join(data, 'data.db'), { readOnly: true });
    let victim;
    try {
      victim = oneDb.prepare('SELECT r.id, r.job_order_no AS jo, (SELECT COUNT(*) FROM payments p WHERE p.registration = r.id) AS pays FROM registrations r WHERE r.job_order_no != \'\' ORDER BY pays DESC LIMIT 1').get();
    } finally { oneDb.close(); }
    assert.ok(victim && victim.pays > 0);
    const found = (await send(devcon + '/clients?q=' + victim.jo, { token: admin })).payload.items;
    assert.ok(found.some((item) => item.id === victim.id));
    await send(devcon + '/clients', { token: cashier, status: 403 });
    const onePhrase = 'DELETE THIS CLIENT';
    const wholeBefore = (await send(devcon + '/summary', { token: admin })).payload;
    await send(devcon + '/delete-client', { token: cashier, method: 'POST', status: 403, body: { id: victim.id, password: 'password123', confirm: onePhrase } });
    await send(devcon + '/delete-client', { token: admin, method: 'POST', status: 400, body: { id: victim.id, password: 'wrong', confirm: onePhrase } });
    await send(devcon + '/delete-client', { token: admin, method: 'POST', status: 400, body: { id: victim.id, password: 'password123', confirm: 'delete' } });
    assert.equal((await send(devcon + '/summary', { token: admin })).payload.clients.registrations, wholeBefore.clients.registrations);
    const one = (await send(devcon + '/delete-client', { token: admin, method: 'POST', body: { id: victim.id, password: 'password123', confirm: onePhrase, photos: true } })).payload;
    assert.equal(one.deleted.payments, victim.pays);
    assert.ok((await readdir(join(data, 'backups'))).includes(one.backup));
    const wholeAfter = (await send(devcon + '/summary', { token: admin })).payload;
    assert.equal(wholeAfter.clients.registrations, wholeBefore.clients.registrations - 1);
    assert.equal(wholeAfter.clients.payments, wholeBefore.clients.payments - victim.pays);
    await send(records('registrations', victim.id), { token: admin, status: 404 });
    await send(devcon + '/delete-client', { token: admin, method: 'POST', status: 404, body: { id: victim.id, password: 'password123', confirm: onePhrase } });

    // The deleted job order number can be handed out again: listed for the admin only, taken by the next
    // new job order, and once used it is a client's again (it leaves the list).
    await send(devcon + '/job-numbers', { token: cashier, status: 403 });
    await send(devcon + '/job-numbers', { token: cashier, method: 'POST', status: 403, body: { number: victim.jo, reuse: true } });
    const listedNumbers = async () => (await send(devcon + '/job-numbers', { token: admin })).payload.items;
    assert.deepEqual((await listedNumbers()).filter((item) => item.number === victim.jo).map((item) => item.reuse), [false]);
    await send(devcon + '/job-numbers', { token: admin, method: 'POST', status: 400, body: { number: '99999', reuse: true } });
    await send(devcon + '/job-numbers', { token: admin, method: 'POST', status: 400, body: { number: victim.jo } });
    const setReuse = (reuse) => send(devcon + '/job-numbers', { token: admin, method: 'POST', body: { number: victim.jo, reuse } });
    await setReuse(true);
    await setReuse(false);
    const skipped = await register(prepared);
    await pay(skipped, 1000);
    assert.notEqual((await registrations(skipped)).payload.job_order_no, victim.jo, 'Not marked: the counter keeps going.');
    await setReuse(true);
    assert.deepEqual((await listedNumbers()).filter((item) => item.number === victim.jo).map((item) => item.reuse), [true]);
    const taker = await register(prepared);
    await pay(taker, 1000);
    assert.equal((await registrations(taker)).payload.job_order_no, victim.jo);
    assert.deepEqual((await listedNumbers()).filter((item) => item.number === victim.jo), []);
    const following = await register(prepared);
    await pay(following, 1000);
    assert.notEqual((await registrations(following)).payload.job_order_no, victim.jo, 'Used once, then numbering goes on.');

    // Receipt (OR-) and refund (RF-) numbers only move forward: deleting the client who holds the newest
    // ones does not give them to the next client.
    const newest = await register(prepared);
    const newestReceipt = (await pay(newest, 1000)).receipt_no;
    await send(`${api}/registrations/${newest.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'receipt number check' } });
    const giveBackNewest = (client, clientKey) => send(api + '/refunds', { method: 'POST', token: admin, body: {
      registrationId: client.id, amount: 1000, method: 'cash', reason: 'receipt number check', clientKey,
    } }).then((r) => r.payload.refund_no);
    const newestRefund = await giveBackNewest(newest, 'devcon-numbers-1');
    await send(devcon + '/delete-client', { token: admin, method: 'POST', body: { id: newest.id, password: 'password123', confirm: onePhrase, photos: true } });
    const afterNewest = await register(prepared);
    const nextReceipt = (await pay(afterNewest, 1000)).receipt_no;
    assert.ok(Number(nextReceipt.slice(3)) > Number(newestReceipt.slice(3)), `${nextReceipt} reuses ${newestReceipt}`);
    await send(`${api}/registrations/${afterNewest.id}/cancel`, { method: 'POST', token: admin, body: { reason: 'receipt number check' } });
    const nextRefund = await giveBackNewest(afterNewest, 'devcon-numbers-2');
    assert.ok(Number(nextRefund.slice(3)) > Number(newestRefund.slice(3)), `${nextRefund} reuses ${newestRefund}`);

    const before =(await send(devcon + '/summary', { token: admin })).payload;
    assert.ok(before.clients.registrations > 0 && before.clients.payments > 0);
    await send(devcon + '/wipe-clients', { token: cashier, method: 'POST', status: 403, body: { password: 'password123', confirm: phrase } });
    await send(devcon + '/wipe-clients', { token: admin, method: 'POST', status: 400, body: { password: 'wrong', confirm: phrase } });
    await send(devcon + '/wipe-clients', { token: admin, method: 'POST', status: 400, body: { password: 'password123', confirm: 'delete' } });
    assert.deepEqual((await send(devcon + '/summary', { token: admin })).payload.clients, before.clients);

    // Delete one client can leave a folder of the same second behind: take every name the wipe could pick.
    for (let second = -1; second < 30; second++) {
      const stamp = new Date(Date.now() + (8 * 3600 + second) * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_');
      await mkdir(join(`${photos}_DEVCON_${stamp}`, 'WORKFLOW', 'earlier'), { recursive: true });
    }
    const done = (await send(devcon + '/wipe-clients', { token: admin, method: 'POST', body: { password: 'password123', confirm: phrase, photos: true } })).payload;
    assert.deepEqual(done.deleted, before.clients);
    assert.ok(Object.values(done.after.clients).every((n) => n === 0), JSON.stringify(done.after.clients));
    assert.deepEqual(done.after.kept, before.kept);
    assert.equal(done.after.clients.expenses, 0);
    assert.equal(done.after.clients.cash_takes, 0);
    assert.ok((await readdir(join(data, 'backups'))).includes(done.backup));
    assert.equal(done.photos.failed.length, 0, JSON.stringify(done.photos.failed));
    assert.deepEqual(await readdir(photos), []);
    assert.ok((await readdir(done.photos.movedTo)).length > 0);
    const db = new DatabaseSync(join(data, 'data.db'), { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM studio_number_sequences').get().n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM camera_stations WHERE active_registration != ''").get().n, 0);
    } finally { db.close(); }
    // On record for good: the wipe and the two refused attempts, in Admin → Activity log (System), which the
    // wipe itself leaves alone; no API can list, change or delete them directly.
    const wipeDay = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const systemLog = (await send(`${api}/activity?from=${wipeDay}&to=${wipeDay}&kind=system`, { token: admin })).payload.events;
    const wiped = systemLog.find((event) => event.title === 'All client records deleted (DEV CON)');
    assert.ok(wiped && wiped.detail.includes(done.backup) && wiped.detail.includes(before.clients.registrations + ' registrations'), JSON.stringify(systemLog));
    assert.equal(systemLog.filter((event) => event.title === 'Delete all client records refused').length, 2);
    assert.ok(systemLog.every((event) => event.kind === 'system' && event.by));
    await send(records('admin_events'), { token: admin, status: 403 });
    const eventDb = new DatabaseSync(join(data, 'data.db'), { readOnly: true });
    let eventId;
    try { eventId = eventDb.prepare('SELECT id FROM admin_events LIMIT 1').get().id; } finally { eventDb.close(); }
    await send(records('admin_events', eventId), { token: admin, method: 'DELETE', status: 403 });
    await send(records('admin_events', eventId), { token: admin, method: 'PATCH', body: { title: 'x' }, status: 403 });
    await rm(done.photos.movedTo, { recursive: true, force: true });
  });

});
