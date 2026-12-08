/**
 * Auto-send's loop, in a dedicated worker so it keeps its pace while the Photo Floor page is in
 * the background (see workerProtocol.ts). The rules are engine.ts, unchanged; this file only runs
 * them: a look at the folder every `roundMs`, the uploads, and the heartbeat the Camera Auto-Import
 * panel shows ("Auto-send online").
 */
import { createEngine, TWIN_WITHIN_MS, UploadError, type AutoSendEngine, type Decision, type ShotInfo } from './engine';
import { browserFolder } from './browserFolder';
import { typeAt } from './typeHistory';
import type { Asleep, FromWorker, ToWorker, WorkerConfig } from './workerProtocol';
import { makePreview, PREVIEW_ABOVE_BYTES, uploadPreview } from '../../../utils/photoPreview';

// The app is type-checked with the DOM lib only (adding the webworker lib would clash with it).
const scope = self as unknown as {
  postMessage(message: FromWorker): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
  addEventListener(type: 'offline', listener: () => void): void;
};
/**
 * An upload gets 30 s plus 4 s per MB (a slow Wi-Fi still sends 250 KB/s), at most 10 min: a
 * connection that dropped mid-upload is given up on and the shot is sent again, instead of waiting
 * on a fixed 3 min for every size.
 */
const uploadTimeoutMs = (bytes: number) => Math.min(600_000, 30_000 + Math.ceil(bytes / 250_000) * 1_000);
/** Uploads under way: given up on at once when this laptop loses its network (sent again when it is back). */
const inFlight = new Set<AbortController>();
scope.addEventListener('offline', () => { for (const abort of inFlight) abort.abort(); });
/** Ticks are every second; a gap this long means the tab was frozen or asleep. */
const asleepAfterMs = 10_000;

let config: WorkerConfig = { stationId: '', enabled: false, apiBase: '', token: '', linkedSince: null, clientId: '', types: [], source: '', review: false, reviewCounts: {}, unsentCounts: {} };
/** The photographer's choices made on the page: by photo upload id, and by twin key for the RAW files. */
const decisions = new Map<string, Decision>();
const twins = new Map<string, { at: number; decision: Decision }>();
let engine: AutoSendEngine | null = null;
let asleep: Asleep | null = null;
/** The camera's "Also import RAW files", from the last heartbeat (null: not heard yet; RAW files wait). */
let importRaw: { value: boolean; at: number } | null = null;

const post = (message: FromWorker) => scope.postMessage(message);

async function uploadShot(name: string, body: Blob, uploadId: string, shot: ShotInfo) {
  const { stationId, apiBase, token } = config;
  if (!stationId) throw new UploadError('Choose this device’s camera first.', 409);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), uploadTimeoutMs(body.size));
  inFlight.add(abort);
  let response: Response;
  try {
    // The server files the shot to the client the camera had when it was taken (both times are this
    // laptop's, so only their difference counts); one taken with no client linked stays here.
    const headers: Record<string, string> = {
      Authorization: token, 'Content-Type': 'application/octet-stream', 'X-Upload-Id': uploadId,
      'X-Shot-Time': String(Math.round(shot.takenAt)), 'X-Sender-Now': String(Date.now()), 'X-When-Unassigned': 'keep',
    };
    if (shot.forClient) headers['X-Shot-For'] = shot.forClient;
    response = await fetch(`${apiBase}/camera-sender/${stationId}/upload?${new URLSearchParams({ name })}`, {
      method: 'POST', body, signal: abort.signal, headers,
    });
  } catch (error) {
    throw new UploadError(error instanceof Error ? error.message : String(error), 0);
  } finally {
    clearTimeout(timer);
    inFlight.delete(abort);
  }
  const reply = await response.json().catch(() => ({})) as { status?: string; name?: string; message?: string; registration?: string };
  if (!response.ok) {
    const code = reply.status === 'unassigned' || reply.status === 'raw-off' || reply.status === 'client-changed' ? reply.status : '';
    throw new UploadError(reply.message || `StudioFlow answered ${response.status}.`, response.status, code);
  }
  // The gallery's small copy, made here from the bytes just sent, so the Photo Floor never has to
  // download (and open) the full-size shot. In the background: the next shot doesn't wait for it.
  if (reply.status === 'saved' && reply.registration && reply.name && /\.jpe?g$/i.test(reply.name) && body.size > PREVIEW_ABOVE_BYTES) {
    previews = previews.then(() => sendPreview(apiBase, token, reply.registration!, reply.name!, body)).catch(() => {});
  }
  return { status: reply.status as 'saved' | 'already', name: reply.name || name };
}

/** One preview at a time, so a burst of shots doesn't decode several full-size photos at once. */
let previews: Promise<void> = Promise.resolve();

async function sendPreview(apiBase: string, token: string, registration: string, name: string, shot: Blob) {
  const preview = await makePreview(shot);
  if (preview) await uploadPreview(apiBase, token, registration, name, preview);
}

async function heartbeat() {
  const current = engine?.state();
  if (!current || !config.stationId) return;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 15_000);
  const stationId = config.stationId;
  try {
    const response = await fetch(`${config.apiBase}/camera-sender/${stationId}/status`, {
      method: 'POST', signal: abort.signal,
      headers: { Authorization: config.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        host: 'Photo Floor page', source: config.source, waiting: current.waiting + current.held + current.rejected.length,
        lastSentName: current.lastSentName,
        lastSentSecondsAgo: current.lastSentAt === null ? null : Math.round((Date.now() - current.lastSentAt) / 1000),
        error: current.error || (current.retrying[0] ? `Trying ${current.retrying[0].name} again: ${current.retrying[0].reason}` : ''),
        via: 'browser',
        review: config.review ? config.reviewCounts : {},
        unsent: config.unsentCounts,
      }),
    });
    // The camera's settings come back: RAW files are sent only while "Also import RAW files" is on.
    const reply = await response.json().catch(() => null) as { importRaw?: unknown } | null;
    if (response.ok && reply && typeof reply.importRaw === 'boolean' && config.stationId === stationId) {
      importRaw = { value: reply.importRaw, at: Date.now() };
    }
  } catch { /* shown by the next round's upload */ } finally {
    clearTimeout(timer);
  }
}


function start(message: Extract<ToWorker, { type: 'start' }>) {
  engine = createEngine({
    folder: browserFolder(message.folder),
    upload: uploadShot,
    typeAt: (time) => typeAt(config.types, time),
    linkedSince: () => config.linkedSince,
    currentClient: () => config.clientId,
    importRaw: () => importRaw,
    deviceId: message.deviceId,
    settleMs: message.settleMs,
    review: {
      on: () => config.review,
      decision: (id) => decisions.get(id),
      twinDecision: (key, rawTime) => {
        const twin = twins.get(key);
        return twin && Math.abs(twin.at - rawTime) <= TWIN_WITHIN_MS ? twin.decision : undefined;
      },
      // The RAW beside it still finds the choice through `twins`; the photo itself is asked about again.
      discarded: (id) => {
        decisions.delete(id);
        post({ type: 'forget', ids: [id] });
      },
    },
  });
  let lastTick = Date.now();
  let lastBeat = 0;
  let inRound = false;
  let beating = false;
  // Every tick: the state goes to the page (also in the middle of a long round, so the page knows
  // the worker is alive), the heartbeat goes to the server on its own pace, and a new round starts
  // when the last one has finished. Nothing here waits on a round.
  setInterval(() => {
    const now = Date.now();
    if (now - lastTick > asleepAfterMs) asleep = { at: now, ms: now - lastTick };
    lastTick = now;
    const current = engine;
    if (!current || !config.stationId || !config.enabled) return;
    post({ type: 'state', state: current.state(), asleep });
    if (!beating && now - lastBeat >= message.heartbeatMs) {
      lastBeat = now;
      beating = true;
      void heartbeat().finally(() => { beating = false; });
    }
    if (inRound) return;
    inRound = true;
    current.round()
      .then((state) => post({ type: 'state', state, asleep }))
      .catch(() => { /* engine rounds report their own problems; the next tick tries again */ })
      .finally(() => { inRound = false; });
  }, message.roundMs);
}

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === 'start') start(message);
  else if (message.type === 'config') {
    // Another camera: its own RAW setting is heard on the next heartbeat.
    if (message.config.stationId !== undefined && message.config.stationId !== config.stationId) importRaw = null;
    config = { ...config, ...message.config };
  }
  else if (message.type === 'sendHeld') engine?.sendHeld();
  else if (message.type === 'setAside') engine?.setAside();
  else if (message.type === 'choose') {
    for (const choice of message.choices) {
      decisions.set(choice.id, choice.decision);
      twins.set(choice.key, { at: choice.at, decision: choice.decision });
    }
  }
  else if (message.type === 'flush') {
    if (!engine || !config.stationId || !config.enabled) {
      post({ type: 'flushed', id: message.id, state: engine?.state() ?? null });
      return;
    }
    engine.flush(message.timeoutMs).then(
      (state) => post({ type: 'flushed', id: message.id, state }),
      (error: unknown) => post({ type: 'flushFailed', id: message.id, message: error instanceof Error ? error.message : String(error) }),
    );
  }
};
