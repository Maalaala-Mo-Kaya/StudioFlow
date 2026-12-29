// Browser checks of the kiosk (package card, School mode reaching an idle kiosk, Start Over with a newer
// form, a resubmit after a lost reply). The card: a package whose free makeup is made for one school level
// must show "Free hair & makeup" before the client's level is known. Throwaway PocketBase (temp dir,
// port 8097) + the kiosk dev server (port 5184) + headless Chromium (Playwright). Run: npm run check:kiosk
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const home = await mkdtemp(join(tmpdir(), 'studioflow-kiosk-'));
const pbPort = 8097, webPort = 5184, host = `http://127.0.0.1:${pbPort}`;
const flags = ['--dir', join(home, 'db'), '--hooksDir', join(repo, 'pb_hooks'), '--migrationsDir', join(repo, 'pb_migrations')];
const env = { ...process.env, STUDIOFLOW_PHOTOS_ROOT: join(home, 'photos') };
const children = [];
let failed = false;
async function up(url) { for (let i = 0; i < 100; i++) { if (await fetch(url).then((r) => r.ok).catch(() => false)) return; await delay(300); } throw new Error('not up: ' + url); }
try {
  await mkdir(join(home, 'public'));
  execFileSync(join(repo, 'pocketbase.exe'), ['superuser', 'upsert', 'kiosk@example.test', 'kiosk-check-pass', ...flags], { env });
  children.push(spawn(join(repo, 'pocketbase.exe'), ['serve', '--http', `127.0.0.1:${pbPort}`, '--publicDir', join(home, 'public'), ...flags], { env, windowsHide: true }));
  await up(host + '/api/health');
  const token = (await (await fetch(host + '/api/collections/_superusers/auth-with-password', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'kiosk@example.test', password: 'kiosk-check-pass' }),
  })).json()).token;
  // The seeded admin account signs in to use the admin-only course route.
  const adminToken = (await (await fetch(host + '/api/collections/users/auth-with-password', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'admin', password: 'password123' }),
  })).json()).token;
  const create = async (collection, body) => {
    const res = await fetch(`${host}/api/collections/${collection}/records`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify(body) });
    const json = await res.json();
    if (!res.ok) throw new Error(`${collection}: ${JSON.stringify(json)}`);
    return json;
  };
  const school = await create('organizations', { code: 'KIOSK', name: 'Kiosk Academy', is_active: true });
  for (const [name, code] of [['College', 'KCHK'], ['Senior High School', 'KSHS']]) {
    const level = await create('levels', { organization: school.id, name });
    const res = await fetch(host + '/api/studioflow/school-courses', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: adminToken },
      body: JSON.stringify({ schoolId: school.id, levelId: level.id, name: 'Kiosk Course ' + code, code }),
    });
    if (res.status !== 201) throw new Error('school-courses: ' + await res.text());
  }
  const makeup = await create('add_ons', { code: 'COL-MU', name: 'College makeup', amount: 150, is_active: true, revenue_category: 'mua', requires_mua: true, levels: ['college'] });
  const pkg = await create('packages', { code: 'FREE-PKG', name: 'Free Makeup Package', amount: 2000, is_active: true, revenue_category: 'studio', client_kind: 'school', free_add_ons: [makeup.id] });
  await create('packages', { code: 'PLAIN-PKG', name: 'Plain Package', amount: 1500, is_active: true, revenue_category: 'studio', client_kind: 'school' });

  children.push(spawn('npx', ['vite', '--mode', 'kiosk', '--port', String(webPort), '--strictPort', '--host', '127.0.0.1'], {
    cwd: repo, shell: true, windowsHide: true, env: { ...process.env, VITE_CLIENT_PORT: String(pbPort) },
  }));
  await up(`http://127.0.0.1:${webPort}/`);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  await page.goto(`http://127.0.0.1:${webPort}/`);
  // Step 1 may need a tap on the School card; with one card the step is skipped.
  const card = page.getByText('Free Makeup Package').first();
  if (!(await card.isVisible().catch(() => false))) await page.getByText(/school|graduation/i).first().click().catch(() => {});
  await card.waitFor({ timeout: 15000 });
  const free = page.getByText('Free hair & makeup');
  const plain = page.getByText('Plain Package').first();
  await plain.waitFor({ timeout: 5000 });
  const count = await free.count();
  await page.screenshot({ path: join(home, 'kiosk-card.png') });
  console.log(count === 1 ? 'PASS: exactly one card (Free Makeup Package) shows "Free hair & makeup" before the level is known.' : `FAIL: ${count} cards show "Free hair & makeup" (expected 1).`);
  console.log('Screenshot kept at ' + join(home, 'kiosk-card.png'));
  failed = count !== 1;

  // An untouched kiosk: the only card is chosen for the client (not "progress"), and a School mode
  // change shows by itself, with no "Form Updated" banner.
  const patch = async (collection, id, body) => {
    const res = await fetch(`${host}/api/collections/${collection}/records/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${collection}: ${await res.text()}`);
  };
  const list = async (collection) => (await (await fetch(`${host}/api/collections/${collection}/records`, { headers: { Authorization: token } })).json()).items;
  for (const item of await list('packages')) await patch('packages', item.id, { levels: ['college'], revenue_category: 'studio' });
  const idle = await (await browser.newContext()).newPage();
  await idle.goto(`http://127.0.0.1:${webPort}/`);
  await idle.getByText('Plain Package').first().waitFor({ timeout: 15000 });
  const untouched = await idle.getByRole('button', { name: 'Start Over' }).count() === 0;
  console.log(untouched ? 'PASS: an untouched kiosk with one card shows no Start Over.' : 'FAIL: an untouched kiosk counts as in progress.');
  const second = await create('organizations', { code: 'SEC', name: 'Second School', is_active: true });
  const secondLevel = await create('levels', { organization: second.id, name: 'College' });
  const added = await fetch(host + '/api/studioflow/school-courses', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: adminToken },
    body: JSON.stringify({ schoolId: second.id, levelId: secondLevel.id, name: 'Second Course', code: 'SECC' }),
  });
  if (added.status !== 201) throw new Error('school-courses: ' + await added.text());
  await patch('studio_settings', (await list('studio_settings'))[0].id, { kiosk_schools: { ids: [school.id, second.id] } });
  const updated = await idle.getByText('Which school?').waitFor({ timeout: 30000 }).then(() => true, () => false);
  console.log(updated ? 'PASS: School mode reached the idle kiosk by itself.' : 'FAIL: the idle kiosk kept the old catalog.');
  failed ||= !untouched || !updated;

  // Start Over while a newer form is waiting must reload the page, not keep the old code running.
  await idle.getByRole('radio', { name: /Kiosk Academy/ }).click();
  await idle.getByRole('button', { name: 'Start Over' }).waitFor({ timeout: 10000 });
  await idle.evaluate(() => { window.__oldPage = true; });
  await patch('packages', pkg.id, { amount: 2100, revenue_category: 'studio' });
  await idle.getByText('Registration Form Updated').waitFor({ timeout: 30000 });
  await idle.getByRole('button', { name: 'Start Over' }).click();
  await idle.getByRole('dialog').getByRole('button', { name: 'Start Over' }).click();
  const reloaded = await idle.waitForFunction(() => !window.__oldPage, null, { timeout: 15000 }).then(() => true, () => false);
  console.log(reloaded ? 'PASS: Start Over reloaded the page for the newer form.' : 'FAIL: Start Over kept the old page.');

  // The first reply is lost: Submit again must say what was saved.
  await patch('studio_settings', (await list('studio_settings'))[0].id, { kiosk_schools: { ids: [] } });
  const shop = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
  await shop.goto(`http://127.0.0.1:${webPort}/`);
  // Both packages are College only by now, so the one card is chosen for the client.
  await shop.getByText('Plain Package').first().click();
  const nextStep = () => shop.getByRole('button', { name: /^Next:/ }).click();
  const choose = shop.getByRole('button', { name: /^(Select|Choose)/ }).first();
  if (await choose.isVisible().catch(() => false)) await choose.click();
  await nextStep();
  await shop.locator('#registration-family_name').fill('LOST');
  await shop.locator('#registration-given_name').fill('REPLY');
  await shop.locator('#registration-gender').selectOption('female');
  await shop.locator('#registration-mobile_number').fill('09170000000');
  await nextStep();
  const pick = async (id, text) => { await shop.locator('#registration-' + id).click(); await shop.getByRole('option', { name: text }).click(); };
  await pick('organization', /Kiosk Academy/);
  await pick('course', /KCHK/);
  await shop.locator('#registration-section').fill('4A');
  await nextStep();
  await nextStep();
  await shop.getByRole('checkbox').check();
  const pad = await shop.locator('canvas').boundingBox();
  await shop.mouse.move(pad.x + 20, pad.y + 20);
  await shop.mouse.down();
  await shop.mouse.move(pad.x + 120, pad.y + 60, { steps: 8 });
  await shop.mouse.up();
  let lost = false;
  await shop.route('**/api/collections/registrations/records*', async (route) => {
    if (lost) return route.continue();
    lost = true;
    await route.fetch(); // the server saves it
    await route.abort(); // the kiosk never hears back
  });
  const submit = shop.getByRole('button', { name: 'Submit registration' });
  await submit.click();
  await shop.getByRole('button', { name: 'Submit registration', disabled: false }).waitFor();
  await submit.click();
  const told = await shop.getByText('had already reached the studio').waitFor({ timeout: 15000 }).then(() => true, () => false);
  const screen = told ? await shop.locator('body').innerText() : '';
  // The saved order is shown (name, a package, a price), not dashes and ₱0.
  const named = /LOST, REPLY/.test(screen) && /PACKAGE\s+[^—\s]/i.test(screen) && /Full payment ₱[1-9]/.test(screen);
  console.log(named ? 'PASS: a resubmit shows the saved order and says so.' : 'FAIL: a resubmit did not show the saved order.');
  failed ||= !reloaded || !named;
  await browser.close();
} catch (error) {
  console.error(error);
  failed = true;
} finally {
  for (const child of children) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
  await delay(500);
  if (!failed) await rm(home, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
