// Filing speed: shots filed into one client must not get slower as the client's folder grows
// (pb_hooks/studio_shot_files.js looks names up, it never lists the whole folder per shot).
// Starts a throwaway PocketBase, uploads COUNT small shots (default 800, small so the upload itself
// doesn't hide the filing time) the way Auto-send does, and compares the first 50 with the last 50.
// Run: npm run check:filing [-- <count>]
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, mkdir, rm } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const repo = resolve(__dirname, '..');
const executable = process.env.POCKETBASE_TEST_BINARY || join(repo, 'pocketbase.exe');
const count = Number(process.argv[2] || 800);
const api = '/api/studioflow';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUoUAAAAASUVORK5CYII=', 'base64');
const shot = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('shot-' + n), Buffer.alloc(2000, n % 251), Buffer.from([0xff, 0xd9])]);

(async () => {
  const home = await mkdtemp(join(tmpdir(), 'studioflow-filing-'));
  const socket = createServer();
  await new Promise((done) => socket.listen(0, '127.0.0.1', done));
  const host = 'http://127.0.0.1:' + socket.address().port;
  await new Promise((done) => socket.close(done));
  const flags = ['--dir', join(home, 'db'), '--hooksDir', join(repo, 'pb_hooks'), '--migrationsDir', join(repo, 'pb_migrations')];
  const options = { env: { ...process.env, STUDIOFLOW_PHOTOS_ROOT: join(home, 'photos') }, windowsHide: true };
  await mkdir(join(home, 'public'));
  execFileSync(executable, ['migrate', 'up', ...flags], options);
  const server = spawn(executable, ['serve', '--http', host.slice(7), '--publicDir', join(home, 'public'), ...flags], options);
  try {
    for (let i = 0; i < 80 && !(await fetch(host + '/api/health').then((r) => r.ok).catch(() => false)); i++) await delay(150);
    const send = async (path, { token, method = 'GET', body } = {}) => {
      const headers = token ? { Authorization: token } : {};
      if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
      const response = await fetch(host + path, { method, headers, body });
      const payload = await response.json();
      if (!response.ok) throw new Error(path + ' ' + response.status + ' ' + JSON.stringify(payload));
      return payload;
    };
    const records = (collection, id = '') => `/api/collections/${collection}/records${id ? '/' + id : ''}`;
    const login = async (identity) => (await send('/api/collections/users/auth-with-password', { method: 'POST', body: { identity, password: 'password123' } })).token;
    const admin = await login('admin');
    const cashier = await login('cashier');
    const photographer = await login('photographer');
    const create = (collection, body) => send(records(collection), { method: 'POST', token: admin, body });
    const school = await create('organizations', { code: 'FILING', name: 'Filing Academy', is_active: true });
    const level = await create('levels', { organization: school.id, name: 'College' });
    const course = (await send(api + '/school-courses', { method: 'POST', token: admin, body: { schoolId: school.id, levelId: level.id, name: 'Arts', code: 'ART' } })).course_id;
    const pkg = await create('packages', { code: 'FILING', name: 'Filing', amount: 1000, is_active: true, revenue_category: 'studio', requires_mua: false });
    const form = new FormData();
    for (const [key, value] of Object.entries({
      family_name: 'Big', given_name: 'Group', gender: 'male', mobile_number: '09170000000', organization: school.id, level: level.id,
      course, package: pkg.id, student_id: 'FILING-1', section: 'A', terms_accepted: 'true', email: 'filing@example.test', add_ons: '[]',
      registration_version: (await send(api + '/registration-catalog')).version, registration_request_id: randomUUID(),
    })) form.set(key, value);
    form.set('signature', new Blob([png], { type: 'image/png' }), 'signature.png');
    const client = await send(records('registrations'), { method: 'POST', body: form });
    await send(records('payments'), { token: cashier, method: 'POST', body: {
      registration: client.id, amount: 1000, cashier_name: 'Cashier', payment_type: 'full', payment_method: 'cash', cash_tendered: 1000,
    } });
    await send(records('registrations', client.id), { token: photographer, method: 'PATCH', body: { status: 'shooting' } });
    const watch = join(home, 'camera');
    await mkdir(watch);
    const camera = await create('camera_stations', { name: 'Filing camera', watch_folder: watch, enabled: true, include_subfolders: false, import_raw: true });
    await send(`${api}/camera/${camera.id}/start`, { method: 'POST', token: photographer, body: { registration: client.id } });
    const times = [];
    for (let n = 1; n <= count; n++) {
      const started = performance.now();
      const response = await fetch(`${host}${api}/camera-sender/${camera.id}/upload?name=IMG_${String(n).padStart(4, '0')}.JPG`, {
        method: 'POST', body: shot(n), headers: {
          Authorization: photographer, 'Content-Type': 'application/octet-stream', 'X-Upload-Id': 'filing-' + n + '-0000',
          'X-Shot-Time': String(Date.now()), 'X-Sender-Now': String(Date.now()),
        },
      });
      const reply = await response.json();
      if (reply.status !== 'saved') throw new Error('Shot ' + n + ': ' + JSON.stringify(reply));
      times.push(performance.now() - started);
    }
    const average = (list) => Math.round(list.reduce((sum, ms) => sum + ms, 0) / list.length);
    const first = average(times.slice(0, 50));
    const last = average(times.slice(-50));
    console.log(`Filing ${count} shots into one client: first 50 took ${first} ms each, last 50 took ${last} ms each.`);
    // Generous, so a busy PC doesn't fail it: a folder listing per shot made it about 3x at 1,500 shots.
    if (last > first * 1.5 + 25) {
      console.error('FAIL: filing gets slower as the client folder grows.');
      process.exitCode = 1;
    }
  } finally {
    server.kill();
    await once(server, 'exit').catch(() => {});
    await rm(home, { recursive: true, force: true }).catch(() => {});
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
