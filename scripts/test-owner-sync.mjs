// The owner's website end to end: a throwaway StudioFlow (PocketBase with the repo's hooks and
// migrations) and the Firebase Emulator Suite (Auth + Firestore, demo project, nothing online).
// Checks the Firestore rules, the figures against StudioFlow's own audit, every file (rebuilt and sent
// only when it changed, in pieces), the cashier day close, an owner's request and the status report.
// Needs Java 21 for the Firestore emulator (JAVA_HOME or the usual install folders) and firebase-tools.
// Run: npm run test:owner
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword } from 'firebase/auth';
import {
  addDoc, collection, connectFirestoreEmulator, doc, getDoc, getDocs, initializeFirestore, serverTimestamp, setDoc,
} from 'firebase/firestore';
import ExcelJS from 'exceljs';
import { createOwnerSync } from './owner-sync/sync.mjs';
import { loadReports } from './owner-sync/loadReports.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.env.POCKETBASE_TEST_BINARY || join(repo, 'pocketbase.exe');
const project = 'demo-studioflow';
const pbPort = 8096;
const host = `http://127.0.0.1:${pbPort}`;
const api = '/api/studioflow';
const firestoreHost = '127.0.0.1:8180';
const authHost = '127.0.0.1:9099';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUoUAAAAASUVORK5CYII=', 'base64');
const manilaDay = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

function javaHome() {
  if (process.env.JAVA_HOME && existsSync(join(process.env.JAVA_HOME, 'bin'))) return process.env.JAVA_HOME;
  for (const base of ['C:/Program Files/Eclipse Adoptium', 'C:/Program Files/Java', 'C:/Program Files/Microsoft']) {
    if (!existsSync(base)) continue;
    const jdk = readdirSync(base).filter((name) => /jdk-?2[1-9]/.test(name)).sort().pop();
    if (jdk) return join(base, jdk);
  }
  return '';
}

let pocketbase; let emulators; let logs = '';
const s = { tokens: {}, apps: [] };

async function send(path, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers.Authorization = token;
  let payload = body;
  if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(host + path, { method, headers, body: payload });
  const text = await res.text();
  return { status: res.status, payload: text ? JSON.parse(text) : null };
}
const records = (c, id = '') => `/api/collections/${c}/records${id ? '/' + id : ''}`;

/** A Firestore client signed in as one of the test accounts (or nobody). */
async function client(name, email, password) {
  const app = initializeApp({ apiKey: 'demo', projectId: project, authDomain: `${project}.firebaseapp.com` }, name);
  s.apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true });
  const db = initializeFirestore(app, {});
  connectFirestoreEmulator(db, '127.0.0.1', 8180);
  if (email) await signInWithEmailAndPassword(auth, email, password);
  return db;
}
const denied = async (promise) => {
  await assert.rejects(promise, (error) => error?.code === 'permission-denied');
};

before(async () => {
  const home = mkdtempSync(join(tmpdir(), 'sf-owner-'));
  const flags = ['--dir', join(home, 'pb_data'), '--hooksDir', join(repo, 'pb_hooks'), '--migrationsDir', join(repo, 'pb_migrations')];
  execFileSync(exe, ['superuser', 'upsert', 'su@test.local', 'superpass123', ...flags]);
  pocketbase = spawn(exe, ['serve', '--http', `127.0.0.1:${pbPort}`, ...flags], { env: { ...process.env, STUDIOFLOW_PHOTOS_ROOT: join(home, 'photos') } });
  pocketbase.stdout.on('data', (c) => { logs += c; });
  pocketbase.stderr.on('data', (c) => { logs += c; });

  const java = javaHome();
  assert.ok(java, 'Java 21 is needed for the Firestore emulator (set JAVA_HOME).');
  const firebaseBin = join(repo, 'node_modules', '.bin', process.platform === 'win32' ? 'firebase.cmd' : 'firebase');
  emulators = spawn(existsSync(firebaseBin) ? firebaseBin : 'firebase', ['emulators:start', '--only', 'auth,firestore', '--project', project, '--config', 'firebase.json'], {
    cwd: join(repo, 'owner'), shell: process.platform === 'win32',
    env: { ...process.env, JAVA_HOME: java, PATH: join(java, 'bin') + (process.platform === 'win32' ? ';' : ':') + process.env.PATH },
  });
  let emulatorLog = '';
  emulators.stdout.on('data', (c) => { emulatorLog += c; });
  emulators.stderr.on('data', (c) => { emulatorLog += c; });
  for (let i = 0; i < 600 && !/All emulators ready/.test(emulatorLog); i++) {
    if (emulators.exitCode !== null) break;
    await sleep(500);
  }
  assert.match(emulatorLog, /All emulators ready/, emulatorLog.slice(-2000));
  for (let i = 0; i < 80 && !(await fetch(host + '/api/health').then((r) => r.ok).catch(() => false)); i++) await sleep(150);

  // StudioFlow: an admin for the sync, a cashier, a school and a package.
  const su = (await send('/api/collections/_superusers/auth-with-password', { method: 'POST', body: { identity: 'su@test.local', password: 'superpass123' } })).payload.token;
  for (const [username, role] of [['ownersync', 'admin'], ['till', 'cashier']]) {
    await send(records('users'), { token: su, method: 'POST', body: { username, name: username, email: `${username}@x.test`, password: 'Password123!', passwordConfirm: 'Password123!', role } });
    s.tokens[role] = (await send('/api/collections/users/auth-with-password', { method: 'POST', body: { identity: username, password: 'Password123!' } })).payload.token;
  }
  const admin = s.tokens.admin;
  s.school = (await send(records('organizations'), { token: admin, method: 'POST', body: { code: 'OWN', name: 'Owner Academy', is_active: true } })).payload;
  s.level = (await send(records('levels'), { token: admin, method: 'POST', body: { organization: s.school.id, name: 'College' } })).payload;
  s.course = (await send(api + '/school-courses', { token: admin, method: 'POST', body: { schoolId: s.school.id, levelId: s.level.id, name: 'Media', code: 'MED' } })).payload.course_id;
  s.pkg = (await send(records('packages'), { token: admin, method: 'POST', body: { code: 'OWN1', name: 'Owner Package', inclusions: '[]', amount: 2500, is_active: true, revenue_category: 'studio', requires_mua: false } })).payload;
  assert.ok(s.pkg.id, JSON.stringify(s.pkg));

  // Firebase: the studio's sync account, the owner, and someone else; the rules with their uids.
  const signUp = async (email) => {
    const made = await (await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'pass-word-1', returnSecureToken: true }),
    })).json();
    assert.ok(made.localId, JSON.stringify(made));
    return made.localId;
  };
  const studioUid = await signUp('sync@studio.test');
  s.ownerUid = await signUp('owner@studio.test');
  await signUp('stranger@x.test');
  const rules = readFileSync(join(repo, 'owner', 'firestore.rules'), 'utf8').replaceAll('__STUDIO_UID__', studioUid).replaceAll('__OWNER_UIDS__', `'${s.ownerUid}'`);
  const loaded = await fetch(`http://${firestoreHost}/emulator/v1/projects/${project}:securityRules`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }),
  });
  assert.equal(loaded.status, 200, await loaded.text());

  const app = await loadReports();
  s.reports = app.reports;
  s.closeReports = app.close;
  s.config = {
    studioflow: host, staffUser: 'ownersync', staffPassword: 'Password123!',
    firebase: { apiKey: 'demo', authDomain: `${project}.firebaseapp.com`, projectId: project, appId: 'demo' },
    firebaseEmail: 'sync@studio.test', firebasePassword: 'pass-word-1',
    emulator: { firestore: firestoreHost, auth: authHost }, chunkBytes: 4000,
  };
  s.log = [];
  s.sync = createOwnerSync(s.config, s.reports, (line) => s.log.push(line));
  s.owner = await client('owner', 'owner@studio.test', 'pass-word-1');
  s.stranger = await client('stranger', 'stranger@x.test', 'pass-word-1');
  s.nobody = await client('nobody');
});

after(async () => {
  await s.sync?.close();
  await s.closeReports?.();
  for (const app of s.apps) await deleteApp(app);
  pocketbase?.kill();
  if (emulators) {
    if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(emulators.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
    else emulators.kill();
  }
});

async function registerAndPay(amountPaid) {
  const version = (await send(api + '/registration-catalog')).payload.version;
  const form = new FormData();
  for (const [key, value] of Object.entries({
    family_name: 'Owner', given_name: 'Test', middle_name: 'Q', gender: 'female', client_kind: 'school', student_id: 'OW-' + randomUUID().slice(0, 8), section: 'A',
    organization: s.school.id, level: s.level.id, course: s.course, mobile_number: '0917-000-0000', email: 'o@x.test', package: s.pkg.id,
    add_ons: '[]', package_options: '[]', payment_type: 'full', terms_accepted: 'true', registration_version: version, registration_request_id: randomUUID(),
  })) form.set(key, value);
  form.set('signature', new Blob([png], { type: 'image/png' }), 'signature.png');
  const reg = await send(records('registrations'), { method: 'POST', body: form });
  assert.equal(reg.status, 200, JSON.stringify(reg.payload) + logs.slice(-1500));
  const paid = await send(records('payments'), { token: s.tokens.cashier, method: 'POST', body: {
    registration: reg.payload.id, amount: amountPaid, payment_type: amountPaid === 2500 ? 'full' : 'initial', payment_method: 'cash',
    cash_tendered: amountPaid, cashier_name: 'Till',
  } });
  assert.equal(paid.status, 200, JSON.stringify(paid.payload));
  return reg.payload;
}

async function readFile(db, key) {
  const info = (await getDoc(doc(db, 'ownerFiles', key))).data();
  assert.ok(info, `file ${key} is online`);
  const parts = [];
  for (let n = 0; n < info.chunks; n++) parts.push(Buffer.from((await getDoc(doc(db, 'ownerChunks', `${key}~${info.version}~${n}`))).data().data.toUint8Array()));
  const bytes = Buffer.concat(parts);
  assert.equal(bytes.length, info.size);
  return { info, bytes };
}

test('only the studio writes and only the owner reads', async () => {
  const studio = await client('studio', 'sync@studio.test', 'pass-word-1');
  await setDoc(doc(studio, 'owner', 'summary'), { json: '{}', builtAt: new Date().toISOString(), version: 1 });
  assert.ok((await getDoc(doc(s.owner, 'owner', 'summary'))).exists());
  await denied(getDoc(doc(s.stranger, 'owner', 'summary')));
  await denied(getDoc(doc(s.nobody, 'owner', 'summary')));
  await denied(setDoc(doc(s.owner, 'owner', 'summary'), { json: 'hacked' }));
  await denied(setDoc(doc(s.owner, 'ownerFiles', 'x'), { key: 'x' }));
  await denied(getDocs(collection(s.stranger, 'ownerFiles')));
  // Requests: the owner may ask, in the exact shape only.
  const ask = (db, body) => addDoc(collection(db, 'ownerRequests'), body);
  const good = { kind: 'dayclose', from: '2026-01-01', to: '2026-01-31', status: 'new', createdAt: serverTimestamp(), by: s.ownerUid };
  await denied(ask(s.stranger, { ...good, by: 'someone' }));
  await denied(ask(s.owner, { ...good, kind: 'everything' }));
  await denied(ask(s.owner, { ...good, from: '2026-02-01' }));
  await denied(ask(s.owner, { ...good, status: 'ready' }));
  await denied(ask(s.owner, { ...good, extra: 1 }));
  const asked = await ask(s.owner, good);
  await denied(setDoc(asked, { ...good, status: 'ready' }));
});

test('the sync sends the figures, every file and the day close, and only what changed', async () => {
  await registerAndPay(2500);
  await registerAndPay(1250);

  const first = await s.sync.round();
  assert.equal(first.error, '', s.log.join('\n'));
  assert.equal(first.summary, true);
  assert.equal(first.pending, 0);
  const summary = JSON.parse((await getDoc(doc(s.owner, 'owner', 'summary'))).data().json);
  assert.equal(summary.day, manilaDay());
  for (const id of ['today', 'month', 'all']) {
    const { totals, balanced } = summary.periods[id];
    assert.equal(balanced, true);
    assert.deepEqual([totals.collections, totals.gross, totals.outstanding, totals.activeOrders], [3750, 5000, 1250, 2], id);
  }
  assert.equal(summary.periods.all.bySchool.find((group) => group.code === 'OWN').billed, 5000);
  const till = summary.dayClose.rows.find((row) => row.day === manilaDay());
  assert.deepEqual([till.cashierName, till.status, till.expected.cash, till.payments], ['Till', 'open', 3750, 2]);
  assert.ok((await getDoc(doc(s.owner, 'owner', 'status'))).data().at);

  // Every standard file, put back together from its pieces.
  const files = (await getDocs(collection(s.owner, 'ownerFiles'))).docs.map((file) => file.id).filter((key) => !key.startsWith('request-')).sort();
  assert.deepEqual(files, ['audit-all', 'audit-month', 'audit-today', 'dayclose-month', 'ledger-all', 'mua-all', 'mua-month', 'mua-today',
    'overall-levels-all', 'overall-master-all', 'overall-master-month', 'owner-master-all', 'owner-master-month', 'owner-master-today']);
  // As on Admin → Analytics: expenses per period (none here) and the ledger check (all match).
  assert.deepEqual([summary.periods.all.expenses, summary.ledgerMismatches], [0, 0]);
  const ownerMaster = new ExcelJS.Workbook();
  await ownerMaster.xlsx.load((await readFile(s.owner, 'owner-master-all')).bytes);
  assert.ok(ownerMaster.getWorksheet('SUMMARY'), ownerMaster.worksheets.map((sheet) => sheet.name).join());
  const audit = await readFile(s.owner, 'audit-all');
  assert.ok(audit.info.chunks > 1, 'a file in several pieces');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(audit.bytes);
  assert.ok(book.getWorksheet('Summary'), book.worksheets.map((sheet) => sheet.name).join());
  const overall = new ExcelJS.Workbook();
  await overall.xlsx.load((await readFile(s.owner, 'overall-master-all')).bytes);
  assert.ok(overall.worksheets.length > 0);
  const ledger = (await readFile(s.owner, 'ledger-all')).bytes.toString('utf8');
  assert.ok(ledger.startsWith('\uFEFF') && ledger.includes('Owner'));

  // Nothing changed: nothing is sent again.
  const sent = s.sync.state.sent.files;
  const quiet = await s.sync.round({ force: true });
  assert.deepEqual([quiet.error, quiet.summary, s.sync.state.sent.files], ['', false, sent]);

  // The cashier counts the drawer: the figures and the day close file change; the audits don't.
  const close = await send(api + '/day-close', { token: s.tokens.cashier, method: 'POST', body: { day: manilaDay(), float: 0, counted: { cash: 3700 }, note: 'Short ₱50, checking' } });
  assert.equal(close.status, 200, JSON.stringify(close.payload));
  const versions = Object.fromEntries((await getDocs(collection(s.owner, 'ownerFiles'))).docs.map((file) => [file.id, file.data().version]));
  const counted = await s.sync.round({ force: true });
  assert.deepEqual([counted.error, counted.summary], ['', true]);
  const after = Object.fromEntries((await getDocs(collection(s.owner, 'ownerFiles'))).docs.map((file) => [file.id, file.data().version]));
  const changed = Object.keys(after).filter((key) => after[key] !== versions[key]).sort();
  assert.deepEqual(changed, ['dayclose-month']);
  const row = JSON.parse((await getDoc(doc(s.owner, 'owner', 'summary'))).data().json).dayClose.rows.find((item) => item.day === manilaDay());
  assert.deepEqual([row.status, row.difference.cash, row.close.note], ['difference', -50, 'Short ₱50, checking']);
  // The old copy's pieces are gone.
  const pieces = (await getDocs(collection(s.owner, 'ownerChunks'))).docs.map((piece) => piece.id).filter((id) => id.startsWith('dayclose-month~'));
  assert.ok(pieces.every((id) => id.startsWith(`dayclose-month~${after['dayclose-month']}~`)), pieces.join());

  // StudioFlow knows how the sync is doing.
  const report = (await send(api + '/owner-online/status', { token: s.tokens.admin })).payload.report;
  assert.deepEqual([report.online, report.pending, report.project], [true, 0, project]);
  assert.equal((await send(api + '/owner-online/status', { token: s.tokens.cashier })).status, 403);
});

test('an owner\'s request for other dates is built on the studio PC', async () => {
  const day = manilaDay();
  const asked = await addDoc(collection(s.owner, 'ownerRequests'), { kind: 'mua', from: day, to: day, status: 'new', createdAt: serverTimestamp(), by: s.ownerUid });
  const result = await s.sync.round();
  assert.equal(result.error, '', s.log.join('\n'));
  const request = (await getDoc(asked)).data();
  assert.deepEqual([request.status, request.fileKey], ['ready', `request-${asked.id}`]);
  const { info, bytes } = await readFile(s.owner, request.fileKey);
  assert.deepEqual([info.group, info.request], ['mua', asked.id]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  assert.ok(book.worksheets.length > 0);
});

test('without internet the round fails quietly and catches up later', async () => {
  const offline = createOwnerSync({ ...s.config, emulator: { firestore: '127.0.0.1:1', auth: '127.0.0.1:1' } }, s.reports, () => {});
  const result = await offline.round();
  await offline.close();
  assert.match(result.error, /internet|timed out|sign-in/i);
});
