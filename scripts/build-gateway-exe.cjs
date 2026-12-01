#!/usr/bin/env node
/**
 * Builds studioflow-gateway.exe: the client port (scripts/client-gateway.cjs) as one Windows program
 * with Node.js inside it, so the studio's server PC runs the kiosk without installing Node.js.
 * run.bat starts the exe when it is there (and falls back to `node` otherwise).
 *
 *   npm run build:gateway           rebuild only when client-gateway.cjs is newer than the exe
 *   npm run build:gateway -- --force
 *   --optional (used by `npm run build`): a problem is a warning and the build goes on; run.bat then
 *   starts the client port with Node.js, as before.
 *
 * Uses Node's single executable applications (`node --build-sea`, Node 25.5+), with the Node.js
 * that runs this script. Run it on Windows: the exe is a copy of this PC's node.exe. About 100 MB,
 * not committed (a build output: each rebuild would add ~96 MB to the git history, and it sits just
 * under GitHub's 100 MB per-file limit): copy it to the server PC with the
 * built pb_public / pb_public_kiosk folders.
 */
'use strict';

const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, statSync, writeFileSync, renameSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(__dirname, 'client-gateway.cjs');
const OUTPUT = path.join(ROOT, 'studioflow-gateway.exe');

const optional = process.argv.includes('--optional');
function fail(message) {
  console.error(`[build:gateway] ${optional ? 'Skipped' : 'Failed'}: ${message}`);
  process.exit(optional ? 0 : 1);
}

if (process.platform !== 'win32') fail('Build it on Windows: the exe is a copy of this PC\'s node.exe.');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 25 || (major === 25 && minor < 5)) fail(`Node.js 25.5 or newer is needed (this is ${process.versions.node}).`);

const mtime = (file) => { try { return statSync(file).mtimeMs; } catch { return 0; } };
if (!process.argv.includes('--force') && mtime(OUTPUT) > Math.max(mtime(SOURCE), mtime(__filename), mtime(process.execPath))) {
  console.log('[build:gateway] studioflow-gateway.exe is up to date.');
  process.exit(0);
}

const work = mkdtempSync(path.join(tmpdir(), 'studioflow-gateway-'));
try {
  const built = path.join(work, 'studioflow-gateway.exe');
  const config = path.join(work, 'sea-config.json');
  // Forward slashes: JSON has no raw backslashes, and Windows accepts both.
  writeFileSync(config, JSON.stringify({
    main: SOURCE.replace(/\\/g, '/'),
    output: built.replace(/\\/g, '/'),
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    useSnapshot: false,
  }));
  const result = spawnSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' });
  if (result.status !== 0 || !existsSync(built)) fail('node --build-sea failed (see above).');

  // Smoke test before replacing the old exe: it must start and say where it listens.
  const check = spawnSync(built, ['--http=127.0.0.1:0', '--upstream=http://127.0.0.1:9', `--publicDir=${work}`], {
    encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
  });
  if (!/Client port listening/.test(`${check.stdout}${check.stderr}`)) {
    fail(`The new exe did not start:\n${check.stdout}${check.stderr}`);
  }

  try {
    rmSync(OUTPUT, { force: true });
  } catch {
    fail('studioflow-gateway.exe is in use. Stop the client port window ("StudioFlow Client Port 8090") and run this again.');
  }
  renameSync(built, OUTPUT);
  console.log(`[build:gateway] Built ${path.relative(ROOT, OUTPUT)} (${Math.round(statSync(OUTPUT).size / 1048576)} MB, Node ${process.versions.node}).`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
