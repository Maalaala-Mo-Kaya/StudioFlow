// StudioFlow owner sync (runs on the studio PC, next to the StudioFlow server).
//
// The studio works offline on its own network. Whenever this PC has internet, even slow, each round:
// 1. Heartbeat: owner/status, so the owner sees when the studio was last in touch.
// 2. Figures: the Analytics figures (today, this month, all time) and the cashier day close of the
//    last weeks, as one small document (owner/summary). Sent only when they changed.
// 3. Files: the Admin exports (Audit, Overall Excel, MUA, day close, ledger CSV), rebuilt only when
//    what they are made from changed, and uploaded in pieces of 700 KB. A piece that got through is
//    not sent again, so a weak connection still finishes over a few rounds. The owner keeps seeing
//    the previous copy until the new one is complete.
// 4. Requests: files for dates the owner chose on the website, built and uploaded here.
//
// Everything comes from StudioFlow's own code (src/owner/ownerReports.ts, loaded through Vite), so
// the owner's numbers and files are the admin's. Nothing online can change StudioFlow.
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword } from 'firebase/auth';
import {
  Bytes, collection, connectFirestoreEmulator, deleteDoc, doc, getDoc, getDocs, initializeFirestore, query, setDoc, updateDoc, where,
} from 'firebase/firestore';
import PocketBase from 'pocketbase';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';

const CHUNK_BYTES = 700_000;
const DAY_CLOSE_DAYS = 62;
const VERSION = 1;
const hash = (text) => createHash('sha256').update(text).digest('hex');
/** JSON with the keys sorted: the server may list an object's keys in any order. */
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
/** What a file or the figures are made of, as a hash that ignores key order. */
const contentHash = (json) => { try { return hash(stable(JSON.parse(json))); } catch { return hash(json); } };

/**
 * Firestore waits for the connection as long as it takes; a round must not. An operation that
 * hasn't answered in time counts as "no internet" and is tried again next round (writes are safe to
 * repeat: each piece and each file entry is written whole, under the same name).
 */
function timed(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('timed out'), { code: 'deadline-exceeded' })), ms); }),
  ]).finally(() => clearTimeout(timer));
}
const QUICK_MS = 60_000;
/** One 700 KB piece: about 4 KB/s at worst. */
const PIECE_MS = 180_000;

/** Job orders without a number come back as null, as in the app (src/db/pocketbase.ts). */
function absentNumbersAsNull(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return;
  if (Array.isArray(value)) { for (const item of value) absentNumbersAsNull(item, depth + 1); return; }
  if (value.job_order_no === '') value.job_order_no = null;
  if (value.queue_number === 0 && 'job_order_no' in value) value.queue_number = null;
  for (const key of ['items', 'expand']) if (value[key]) absentNumbersAsNull(value[key], depth + 1);
  if (value.expand && typeof value.expand === 'object') for (const nested of Object.values(value.expand)) absentNumbersAsNull(nested, depth + 1);
}

/**
 * @param config  see owner-sync.mjs
 * @param reports src/owner/ownerReports.ts (loaded by the caller)
 */
export function createOwnerSync(config, reports, log = console.log) {
  const app = initializeApp(config.firebase, 'studioflow-owner-sync-' + Math.random().toString(36).slice(2));
  const auth = getAuth(app);
  const db = initializeFirestore(app, { ignoreUndefinedProperties: true });
  if (config.emulator) {
    connectAuthEmulator(auth, `http://${config.emulator.auth}`, { disableWarnings: true });
    const [host, port] = config.emulator.firestore.split(':');
    connectFirestoreEmulator(db, host, Number(port));
  }
  const studio = new PocketBase(config.studioflow.replace(/\/+$/, ''));
  studio.autoCancellation(false);
  studio.afterSend = (_response, data) => { absentNumbersAsNull(data); return data; };
  const filesEveryMs = Math.max(1, Number(config.filesEveryMinutes) || 15) * 60_000;
  // Smaller pieces only in tests (to check a file in several pieces).
  const chunkBytes = Math.min(CHUNK_BYTES, Math.max(1000, Number(config.chunkBytes) || CHUNK_BYTES));

  const state = {
    summaryHash: '', summaryAt: '', filesAt: 0, dataHash: '', error: '', sent: { files: 0, bytes: 0 },
    /** key → fingerprint hash of the copy online. */
    online: new Map(),
    /** key → { spec info, bytes, version, hash, done: Set of piece numbers } waiting to finish uploading. */
    pending: new Map(),
    loadedOnline: false,
  };

  async function signIn() {
    if (!auth.currentUser) await timed(signInWithEmailAndPassword(auth, config.firebaseEmail, config.firebasePassword), QUICK_MS);
    if (!studio.authStore.isValid) await studio.collection('users').authWithPassword(config.staffUser, config.staffPassword);
  }

  const send = (path, options = {}) => studio.send(path, { requestKey: null, cache: 'no-store', ...options });

  /** The records, with the same queries as Admin → Analytics. */
  async function readSource(now) {
    const day = reports.manilaDay(now);
    // Expenses and the ledger check, as on Admin → Analytics (left out if the server can't give them).
    const optional = (promise) => promise.catch((error) => { log('Owner sync: ' + (error?.message || error)); return undefined; });
    const [registrations, payments, refunds, organizations, packages, addOns, dayClose, expenses, ledgerCheck] = await Promise.all([
      studio.collection('registrations').getFullList({ sort: '-created', expand: 'organization,level,course,package,session_type', requestKey: null }),
      studio.collection('payments').getFullList({ sort: 'created', requestKey: null }),
      studio.collection('refunds').getFullList({ sort: 'created', requestKey: null }),
      studio.collection('organizations').getFullList({ requestKey: null }),
      studio.collection('packages').getFullList({ requestKey: null }),
      studio.collection('add_ons').getFullList({ requestKey: null }),
      send('/api/studioflow/day-close/report', { query: { from: addDays(day, -(DAY_CLOSE_DAYS - 1)), to: day } }),
      optional(send('/api/studioflow/expenses')),
      optional(send('/api/studioflow/ledger-check')),
    ]);
    return {
      registrations, payments, refunds, organizations, packages, addOns, dayClose,
      expenses: Array.isArray(expenses?.rows) ? expenses.rows : undefined,
      ledgerMismatches: Array.isArray(ledgerCheck?.mismatches) ? ledgerCheck.mismatches.length : undefined,
    };
  }

  async function putSummary(summary) {
    const json = JSON.stringify(summary);
    // The build time changes every round; only a change in the figures is worth sending.
    const key = hash(stable({ ...summary, builtAt: '' }));
    if (key === state.summaryHash) return false;
    if (json.length > 900_000) throw new Error('The figures are too large to send (over 900 KB).');
    await timed(setDoc(doc(db, 'owner', 'summary'), { json, builtAt: summary.builtAt, version: VERSION }), QUICK_MS);
    state.summaryHash = key;
    state.summaryAt = summary.builtAt;
    return true;
  }

  async function loadOnline() {
    if (state.loadedOnline) return;
    const files = await timed(getDocs(collection(db, 'ownerFiles')), QUICK_MS);
    for (const file of files.docs) state.online.set(file.id, { fingerprint: file.data().fingerprint || '', version: file.data().version, chunks: file.data().chunks });
    state.loadedOnline = true;
  }

  /** Builds a file whose contents changed and queues it for upload. */
  async function prepare(spec, request) {
    // The records it is made of, and the version of the code that makes it (owner-sync.mjs, codeVersion).
    const fingerprint = contentHash(spec.fingerprint) + (config.codeVersion ? ':' + config.codeVersion : '');
    const online = state.online.get(spec.key);
    const waiting = state.pending.get(spec.key);
    if (online?.fingerprint === fingerprint && !waiting) return;
    if (waiting?.fingerprint === fingerprint) return;
    // A newer copy replaces one that was still uploading: its pieces so far are not needed.
    if (waiting) for (const n of waiting.done) void deleteDoc(doc(db, 'ownerChunks', `${spec.key}~${waiting.version}~${n}`)).catch(() => {});
    const bytes = await spec.build();
    state.pending.set(spec.key, {
      info: { key: spec.key, group: spec.group, title: spec.title, period: spec.period, fileName: spec.fileName, mime: spec.mime, ...(request ? { request } : {}) },
      bytes, fingerprint, version: hash(fingerprint + ':' + bytes.length).slice(0, 12) + Date.now().toString(36), done: new Set(),
    });
  }

  /** Uploads one queued file, piece by piece; the file entry switches to it when every piece is there. */
  async function upload(job) {
    const chunks = Math.max(1, Math.ceil(job.bytes.length / chunkBytes));
    for (let n = 0; n < chunks; n++) {
      if (job.done.has(n)) continue;
      const piece = job.bytes.subarray(n * chunkBytes, (n + 1) * chunkBytes);
      await timed(setDoc(doc(db, 'ownerChunks', `${job.info.key}~${job.version}~${n}`), { data: Bytes.fromUint8Array(piece) }), PIECE_MS);
      job.done.add(n);
      state.sent.bytes += piece.length;
    }
    const previous = state.online.get(job.info.key);
    await timed(setDoc(doc(db, 'ownerFiles', job.info.key), {
      ...job.info, size: job.bytes.length, version: job.version, chunks, fingerprint: job.fingerprint, builtAt: new Date().toISOString(),
    }), QUICK_MS);
    state.online.set(job.info.key, { fingerprint: job.fingerprint, version: job.version, chunks });
    state.pending.delete(job.info.key);
    state.sent.files++;
    // The old copy's pieces are no longer used.
    if (previous?.version && previous.version !== job.version) {
      for (let n = 0; n < (previous.chunks || 0); n++) await timed(deleteDoc(doc(db, 'ownerChunks', `${job.info.key}~${previous.version}~${n}`)), QUICK_MS).catch(() => {});
    }
    log(`Sent ${job.info.title} · ${job.info.period} (${Math.round(job.bytes.length / 1024)} KB).`);
  }

  async function removeFile(key) {
    const online = state.online.get(key);
    if (online) for (let n = 0; n < (online.chunks || 0); n++) await timed(deleteDoc(doc(db, 'ownerChunks', `${key}~${online.version}~${n}`)), QUICK_MS).catch(() => {});
    await timed(deleteDoc(doc(db, 'ownerFiles', key)), QUICK_MS);
    state.online.delete(key);
    state.pending.delete(key);
  }

  async function standardSpecs(source, now) {
    const calendar = await send('/api/studioflow/studio-calendar');
    const periods = reports.muaPeriods(now, calendar.start);
    const day = reports.manilaDay(now);
    const [excel, today, month, all, dayCloseMonth] = await Promise.all([
      send('/api/studioflow/student-excel'),
      send('/api/studioflow/mua-export', { query: periods.today }),
      send('/api/studioflow/mua-export', { query: periods.month }),
      send('/api/studioflow/mua-export', { query: periods.all }),
      send('/api/studioflow/day-close/report', { query: { from: day.slice(0, 8) + '01', to: day } }),
    ]);
    return reports.standardFiles(source, { excel, mua: { today, month, all }, dayCloseMonth, firstDay: calendar.start }, now);
  }

  async function handleRequests(source, now) {
    const open = await timed(getDocs(query(collection(db, 'ownerRequests'), where('status', '==', 'new'))), QUICK_MS);
    for (const snapshot of open.docs) {
      const request = snapshot.data();
      const key = `request-${snapshot.id}`;
      try {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(request.from) || !/^\d{4}-\d{2}-\d{2}$/.test(request.to) || request.from > request.to) {
          throw new Error('Choose a valid period.');
        }
        await timed(updateDoc(snapshot.ref, { status: 'building' }), QUICK_MS);
        const inputs = { source };
        if (request.kind === 'overall') inputs.excel = await send('/api/studioflow/student-excel');
        if (request.kind === 'mua') inputs.mua = await send('/api/studioflow/mua-export', { query: { from: request.from, to: request.to } });
        if (request.kind === 'dayclose') inputs.dayClose = await send('/api/studioflow/day-close/report', { query: { from: request.from, to: request.to } });
        await prepare(reports.requestedFile(request.kind, request.from, request.to, key, inputs, now), snapshot.id);
        await upload(state.pending.get(key));
        await timed(updateDoc(snapshot.ref, { status: 'ready', fileKey: key }), QUICK_MS);
      } catch (error) {
        // Offline again: leave it for the next round. Anything else: tell the owner.
        if (isNetwork(error)) { await timed(updateDoc(snapshot.ref, { status: 'new' }), QUICK_MS).catch(() => {}); throw error; }
        await timed(updateDoc(snapshot.ref, { status: 'failed', error: String(error?.message || error).slice(0, 300) }), QUICK_MS).catch(() => {});
        log(`Request ${snapshot.id} (${request.kind}) failed: ${error?.message || error}`);
      }
    }
    // Requests answered more than 3 days ago go, with their files.
    const cutoff = now - 3 * 86400_000;
    for (const snapshot of (await timed(getDocs(collection(db, 'ownerRequests')), QUICK_MS)).docs) {
      const made = snapshot.data().createdAt?.toMillis?.() ?? now;
      if (made < cutoff && snapshot.data().status !== 'new') {
        if (snapshot.data().fileKey) await removeFile(snapshot.data().fileKey).catch(() => {});
        await timed(deleteDoc(snapshot.ref), QUICK_MS);
      }
    }
  }

  async function heartbeat() {
    await timed(setDoc(doc(db, 'owner', 'status'), {
      at: new Date().toISOString(), host: hostname(), pending: state.pending.size, error: state.error, version: VERSION,
    }), QUICK_MS);
  }

  async function report() {
    try {
      await send('/api/studioflow/owner-online/status', {
        method: 'POST',
        body: {
          host: hostname(), project: config.firebase.projectId, online: !state.error, error: state.error,
          summaryAt: state.summaryAt, filesAt: state.filesAt ? new Date(state.filesAt).toISOString() : '',
          pending: state.pending.size, sentFiles: state.sent.files, sentBytes: state.sent.bytes,
        },
      });
    } catch { /* StudioFlow is down: the next round reports */ }
  }

  /** One round. `force` rebuilds the files now instead of waiting for filesEveryMinutes. */
  async function round({ force = false, now = Date.now() } = {}) {
    let summary = false;
    try {
      await signIn();
      const source = await readSource(now);
      summary = await putSummary(reports.buildSummary(source, now));
      await loadOnline();
      // Files: when the records changed (and not more often than filesEveryMinutes), or a new day.
      const dataHash = hash(stable([reports.manilaDay(now), source.registrations.length, source.payments.length, source.refunds.length,
        source.registrations.reduce((latest, reg) => (reg.updated > latest ? reg.updated : latest), ''),
        source.payments.reduce((latest, pay) => (pay.updated > latest ? pay.updated : latest), ''), source.dayClose]));
      if (force || (dataHash !== state.dataHash && now - state.filesAt >= filesEveryMs) || !state.filesAt) {
        for (const spec of await standardSpecs(source, now)) await prepare(spec);
        state.dataHash = dataHash;
        state.filesAt = now;
      }
      for (const job of [...state.pending.values()]) await upload(job);
      await handleRequests(source, now);
      state.error = '';
      await heartbeat();
    } catch (error) {
      state.error = describe(error);
      log('Sync problem: ' + state.error);
      await heartbeat().catch(() => {});
    }
    await report();
    return { summary, pending: state.pending.size, error: state.error };
  }

  return { round, state, close: () => deleteApp(app) };
}

function addDays(day, count) {
  return new Date(Date.parse(day + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10);
}

function isNetwork(error) {
  const code = String(error?.code || '');
  return code === 'unavailable' || code === 'deadline-exceeded' || code === 'auth/network-request-failed' || error?.status === 0;
}

function describe(error) {
  const code = String(error?.code || '');
  if (code === 'unavailable' || code === 'auth/network-request-failed' || code === 'deadline-exceeded') return 'No internet (or too slow): will try again.';
  if (code.startsWith('auth/')) return `Firebase sign-in refused (${code}). Check the studio account in owner-sync.config.json.`;
  if (code === 'permission-denied') return 'Firebase refused the upload: deploy the rules with this studio account (README step 5).';
  if (error?.status === 0) return 'StudioFlow is not running on this PC (or not at the address in the settings).';
  if (error?.status === 400 && error?.url?.includes('auth-with-password')) return 'StudioFlow refused the staff login in owner-sync.config.json.';
  if (error?.status === 403) return 'The StudioFlow account in owner-sync.config.json must be an admin.';
  return String(error?.message || error).slice(0, 300);
}
