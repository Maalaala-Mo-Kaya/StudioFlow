// Runs the owner sync (see sync.mjs) every minute, for as long as the window is open.
// Settings: scripts/owner-sync/owner-sync.config.json (never committed; README step 6):
// {
//   "studioflow": "http://127.0.0.1:8091",                StudioFlow's staff port on this PC
//   "staffUser": "owner-sync", "staffPassword": "…",       a StudioFlow admin account for the sync
//   "firebase": { "apiKey": "…", "authDomain": "…", "projectId": "…", "appId": "…" },
//   "firebaseEmail": "…", "firebasePassword": "…",         the studio's Firebase sync account
//   "everySeconds": 60,                                     how often the figures are checked
//   "filesEveryMinutes": 15                                 at most this often the files are rebuilt
// }
// Run: node scripts/owner-sync/owner-sync.mjs   (run.bat starts it when the settings file exists)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOwnerSync } from './sync.mjs';
import { loadReports } from './loadReports.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const configPath = process.env.STUDIOFLOW_OWNER_CONFIG || join(here, 'owner-sync.config.json');
let config;
try {
  config = JSON.parse(readFileSync(configPath, 'utf8'));
} catch (error) {
  console.error(`[owner sync] No settings at ${configPath}: ${error.message}`);
  process.exit(1);
}

// The figures and files are made by the app's own code (src/owner/ownerReports.ts).
const { reports, code } = await loadReports();

const every = Math.max(20, Number(config.everySeconds) || 60) * 1000;
const stamp = () => new Date().toLocaleTimeString();
const log = (message) => console.log(`[owner sync ${stamp()}] ${message}`);
// `code`: a file built with other export code (an update) is rebuilt, even if the records are the same.
const sync = createOwnerSync({ ...config, codeVersion: code }, reports, log);
console.log(`[owner sync] Started: StudioFlow ${config.studioflow} → Firebase project ${config.firebase.projectId}, every ${every / 1000}s.`);

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { stopping = true; void sync.close().then(() => process.exit(0)); });
let wasOffline = false;
while (!stopping) {
  const { summary, pending, error } = await sync.round();
  if (summary) log('Figures sent to the owner.');
  if (pending) log(`${pending} file${pending === 1 ? '' : 's'} still to send.`);
  if (error && !wasOffline) log(`Will keep trying every ${every / 1000}s.`);
  if (!error && wasOffline) log('Back online: everything is up to date.');
  wasOffline = !!error;
  await new Promise((done) => setTimeout(done, every));
}
