import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pb } from '../../../db/pocketbase';
import { workflowApi } from '../../../hooks/useWorkflowData';
import type { CameraStatus } from '../cameraApi';
import { onShotTypeChange, shotTypeHistory } from '../shotTypes';
import { twinKey, type Decision, type EngineState, type ReviewShot } from './engine';
import {
  folderAccessSupported, folderPermission, isCameraFolder, pickFolder, readShot, rememberFolder, savedFolder, WRONG_FOLDER,
  type DirectoryHandle,
} from './browserFolder';
import { registerFlush, takeLinkStart } from './registry';
import type { Asleep, Choice, FromWorker, ToWorker, WorkerConfig } from './workerProtocol';

export type AutoSendStatus =
  | 'loading'
  /** The page is plain http: the browser hides folder access until the setting in the panel is on. */
  | 'insecure'
  /** Not Chrome or Edge. */
  | 'unsupported'
  | 'off'
  /** A folder is remembered, but the browser wants a click before the page may read it again. */
  | 'needs-permission'
  | 'running'
  /** Another tab of this browser is already sending. */
  | 'other-tab';

const prefKey = 'studioflow-auto-send';
const linksKey = 'studioflow-auto-send-links';
const deviceKey = 'studioflow-device-id';
const reviewKey = 'studioflow-auto-send-review';
const choicesKey = 'studioflow-auto-send-choices';
const linkLogKey = 'studioflow-auto-send-link-log';
/** Choices are kept this long (a shot not sent by then was set aside or removed by hand). */
const choiceKeepMs = 3 * 24 * 3600_000;
/** The laptop's own list of which client its camera had when: this long, at most this many entries. */
const linkLogKeepMs = 24 * 3600_000;
const linkLogMax = 400;
/** How often the worker looks at the folder; a shot goes once it is unchanged on two looks and 1.5 s old. */
const roundMs = 1_000;
const settleMs = 1_500;
const heartbeatMs = 5_000;

function readPref() {
  try { return localStorage.getItem(prefKey) === 'on'; } catch { return false; }
}
/** Check before sending: on unless turned off on this laptop. */
function readReviewPref() {
  try { return localStorage.getItem(reviewKey) !== 'off'; } catch { return true; }
}

function readChoices(): Map<string, Choice & { saved: number }> {
  try {
    const list = JSON.parse(localStorage.getItem(choicesKey) || '[]') as (Choice & { saved: number })[];
    const fresh = list.filter((choice) => Date.now() - choice.saved < choiceKeepMs);
    return new Map(fresh.map((choice) => [choice.id, choice]));
  } catch { return new Map(); }
}
function writeChoices(choices: Map<string, Choice & { saved: number }>) {
  try { localStorage.setItem(choicesKey, JSON.stringify([...choices.values()].slice(-3000))); } catch { /* this visit only */ }
}

/** When the camera had which client, on this laptop's clock (client '' = none), oldest first. */
export interface LinkEntry { at: number; client: string }
function readLinkLog(): LinkEntry[] {
  try {
    const log = JSON.parse(localStorage.getItem(linkLogKey) || '[]') as LinkEntry[];
    return Array.isArray(log) ? log : [];
  } catch { return []; }
}
function noteLink(entry: LinkEntry) {
  const log = readLinkLog();
  const last = log[log.length - 1];
  if (last && last.client === entry.client) return log;
  // A link noted late (its start came from another device) goes in its place.
  const next = [...log.filter((item) => item.at < entry.at), entry]
    .filter((item, index, all) => index === all.length - 1 || Date.now() - item.at < linkLogKeepMs).slice(-linkLogMax);
  try { localStorage.setItem(linkLogKey, JSON.stringify(next)); } catch { /* this visit only */ }
  return next;
}
/** The client the camera had at `time` ('' = none or not known on this laptop). */
export function clientAt(log: readonly LinkEntry[], time: number) {
  let client = '';
  for (const entry of log) {
    if (entry.at <= time) client = entry.client;
    else break;
  }
  return client;
}
function writePref(on: boolean) {
  try { localStorage.setItem(prefKey, on ? 'on' : 'off'); } catch { /* per-device convenience only */ }
}
function deviceId() {
  try {
    let id = localStorage.getItem(deviceKey);
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(deviceKey, id);
    }
    return id;
  } catch {
    return 'browser';
  }
}

/** When each camera session was linked, on this laptop's clock (kept across page reloads). */
function linkTime(key: string, stationId: string) {
  let links: Record<string, number> = {};
  try { links = JSON.parse(localStorage.getItem(linksKey) || '{}') || {}; } catch { /* start over */ }
  if (typeof links[key] === 'number') return links[key];
  const at = takeLinkStart(stationId) ?? Date.now();
  links[key] = at;
  const recent = Object.entries(links).sort(([, a], [, b]) => b - a).slice(0, 20);
  try { localStorage.setItem(linksKey, JSON.stringify(Object.fromEntries(recent))); } catch { /* this visit only */ }
  return at;
}

/** The worker running the sending loop (one per started folder). */
interface SendWorker {
  post(message: ToWorker): void;
  flush(timeoutMs?: number): Promise<void>;
  stop(): void;
  /** When the worker last said anything (it sends its state every second while sending). */
  lastHeard(): number;
}

/** The worker silent this long (while the page itself ran) counts as dead and is started again. */
const silentRestartMs = 60_000;
const watchdogMs = 15_000;
/** The flush the worker runs is limited by `timeoutMs`; the page waits this much longer at most. */
const flushGraceMs = 10_000;

function startWorker(onState: (state: EngineState, asleep: Asleep | null) => void, onCrash: () => void, onForget: (ids: string[]) => void): SendWorker {
  const worker = new Worker(new URL('./autoSend.worker.ts', import.meta.url), { type: 'module', name: 'studioflow-auto-send' });
  const flushes = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  let nextId = 1;
  let heard = Date.now();
  worker.onmessage = (event: MessageEvent<FromWorker>) => {
    heard = Date.now();
    const message = event.data;
    if (message.type === 'state') onState(message.state, message.asleep);
    else if (message.type === 'forget') onForget(message.ids);
    else {
      const waiting = flushes.get(message.id);
      flushes.delete(message.id);
      if (message.type === 'flushed') {
        if (message.state) onState(message.state, null);
        waiting?.resolve();
      } else waiting?.reject(new Error(message.message));
    }
  };
  // An error the worker didn't catch (or a worker the browser stopped): start a new one.
  worker.onerror = (event) => { event.preventDefault(); onCrash(); };
  return {
    lastHeard: () => heard,
    post: (message) => worker.postMessage(message),
    // Never waits forever (a dead worker would hold selecting a client).
    flush: (timeoutMs = 15_000) => new Promise<void>((resolve, reject) => {
      const id = nextId++;
      const timer = window.setTimeout(() => {
        flushes.delete(id);
        reject(new Error('Auto-send did not answer. Wait a moment and try again, or turn off Auto-send.'));
      }, timeoutMs + flushGraceMs);
      flushes.set(id, {
        resolve: () => { window.clearTimeout(timer); resolve(); },
        reject: (error) => { window.clearTimeout(timer); reject(error); },
      });
      worker.postMessage({ type: 'flush', id, timeoutMs } satisfies ToWorker);
    }),
    stop: () => {
      worker.terminate();
      for (const waiting of flushes.values()) waiting.resolve();
      flushes.clear();
    },
  };
}

/**
 * Auto-send on this device: while the Photo Floor is open, sends the finished shots in the chosen
 * laptop folder to this device's camera on the server. The loop runs in a worker
 * (autoSend.worker.ts), so it keeps going while EOS Utility covers the browser; engine.ts holds the rules.
 */
export function useAutoSend(camera: CameraStatus | null) {
  const [status, setStatus] = useState<AutoSendStatus>('loading');
  const [folderName, setFolderName] = useState('');
  const [engineState, setEngineState] = useState<EngineState>();
  const [asleep, setAsleep] = useState<Asleep | null>(null);
  const [problem, setProblem] = useState('');
  const [restarted, setRestarted] = useState<{ at: number; why: string } | null>(null);
  const restart = useRef<(why: string) => void>(() => {});
  const handle = useRef<DirectoryHandle | null>(null);
  const worker = useRef<SendWorker | null>(null);
  const releaseLock = useRef<(() => void) | null>(null);
  // What the worker needs from the page; every change is passed on to it.
  const config = useRef<WorkerConfig>({
    stationId: '', enabled: false, apiBase: pb.buildURL(workflowApi), token: pb.authStore.token,
    linkedSince: null, clientId: '', types: shotTypeHistory(), source: '', review: readReviewPref(), reviewCounts: {}, unsentCounts: {},
  });
  const [reviewOn, setReviewOnState] = useState(readReviewPref);
  // The photographer's choices on this laptop, sent to the worker (all of them again when it starts).
  const [savedChoices] = useState(readChoices);
  const choices = useRef(savedChoices);
  const [chosen, setChosen] = useState(() => new Set(savedChoices.keys()));
  // Delete choices the worker used up: forgotten here too, so a shot moved back is asked about again.
  const forget = useRef<(ids: string[]) => void>(() => {});
  useEffect(() => {
    forget.current = (ids) => {
      for (const id of ids) choices.current.delete(id);
      writeChoices(choices.current);
      setChosen((current) => new Set([...current].filter((id) => !ids.includes(id))));
    };
  });
  const [linkLog, setLinkLog] = useState(readLinkLog);
  const configure = useCallback((patch: Partial<WorkerConfig>) => {
    config.current = { ...config.current, ...patch };
    worker.current?.post({ type: 'config', config: patch });
  }, []);

  // The current link (null: no client). It tells held shots (taken while no client was linked) from
  // the rest; which client each shot goes to is decided by the server, from when it was taken.
  const clientId = camera?.enabled && camera.client ? camera.client.id : '';
  const linkKey = clientId ? `${camera?.id}|${clientId}|${camera?.sessionStarted}` : '';
  const cameraId = camera?.id ?? '';
  const enabled = !!camera?.enabled;
  useEffect(() => {
    const linkedSince = linkKey && cameraId ? linkTime(linkKey, cameraId) : null;
    configure({ linkedSince, clientId });
    // Which client each shot on this laptop is of (the review shows it; the server decides on its own).
    if (cameraId && enabled) setLinkLog(noteLink({ at: linkedSince ?? Date.now(), client: clientId }));
  }, [linkKey, cameraId, clientId, enabled, configure]);
  useEffect(() => { configure({ stationId: cameraId, enabled }); }, [cameraId, enabled, configure]);
  // A refreshed login, and each change of the shot type, reach the worker at once.
  useEffect(() => pb.authStore.onChange((token) => configure({ token })), [configure]);
  useEffect(() => onShotTypeChange(() => configure({ types: shotTypeHistory() })), [configure]);

  const stopEngine = useCallback(() => {
    worker.current?.stop();
    worker.current = null;
    releaseLock.current?.();
    releaseLock.current = null;
  }, []);

  const startEngine = useCallback(async (folder: DirectoryHandle) => {
    stopEngine();
    // One sending tab per browser: two would read the same folder.
    const locks = navigator.locks;
    if (locks) {
      const acquired = await new Promise<boolean>((resolve) => {
        void locks.request('studioflow-auto-send', { ifAvailable: true }, (lock) => {
          if (!lock) { resolve(false); return undefined; }
          resolve(true);
          return new Promise<void>((release) => { releaseLock.current = release; });
        });
      });
      if (!acquired) { setStatus('other-tab'); return; }
    }
    handle.current = folder;
    setFolderName(folder.name);
    const started = startWorker((state, gap) => {
      setEngineState(state);
      if (gap) setAsleep((current) => current?.at === gap.at ? current : gap);
    }, () => restart.current('crashed'), (ids) => forget.current(ids));
    worker.current = started;
    config.current = { ...config.current, source: folder.name };
    started.post({ type: 'config', config: config.current });
    started.post({ type: 'choose', choices: [...choices.current.values()] });
    started.post({ type: 'start', folder, deviceId: deviceId(), settleMs, roundMs, heartbeatMs });
    setProblem('');
    setStatus('running');
  }, [stopEngine]);

  // A folder remembered from last time starts again on its own when the browser still allows it.
  useEffect(() => {
    let live = true;
    void (async () => {
      if (!window.isSecureContext) { setStatus('insecure'); return; }
      if (!folderAccessSupported()) { setStatus('unsupported'); return; }
      const saved = await savedFolder();
      if (!live) return;
      if (!saved) { setStatus('off'); return; }
      handle.current = saved;
      setFolderName(saved.name);
      if (!readPref()) { setStatus('off'); return; }
      try {
        if (await folderPermission(saved, false) === 'granted') await startEngine(saved);
        else if (live) setStatus('needs-permission');
      } catch {
        if (live) setStatus('needs-permission');
      }
    })();
    return () => { live = false; stopEngine(); };
  }, [startEngine, stopEngine]);

  // A worker that crashed or went silent is started again on the same folder (at most every 30 s).
  // What it had sent is safe: a shot sent twice is answered "already" by the server.
  const lastRestart = useRef(0);
  useEffect(() => {
    restart.current = (why) => {
      const folder = handle.current;
      if (!folder || !worker.current || Date.now() - lastRestart.current < 30_000) return;
      lastRestart.current = Date.now();
      console.warn(`Auto-send ${why}; starting it again.`);
      setRestarted({ at: Date.now(), why });
      void startEngine(folder);
    };
  }, [startEngine]);
  useEffect(() => {
    if (status !== 'running' || !cameraId || !enabled) return;
    let lastCheck = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      // The page itself was frozen or slowed down: the worker was too, so its silence means nothing yet.
      const pageRan = now - lastCheck < watchdogMs * 2;
      lastCheck = now;
      const current = worker.current;
      if (pageRan && current && now - current.lastHeard() > silentRestartMs) restart.current('stopped answering');
    }, watchdogMs);
    return () => window.clearInterval(timer);
  }, [status, cameraId, enabled]);

  // Before a camera changes client, the page asks the worker to send the last shots first.
  // (The rounds and the heartbeat run in the worker.)
  useEffect(() => {
    if (status !== 'running' || !cameraId || !enabled) return;
    return registerFlush(cameraId, async (timeoutMs) => { await worker.current?.flush(timeoutMs); });
  }, [status, cameraId, enabled]);

  const choose = useCallback(async () => {
    try {
      const folder = await pickFolder();
      if (await folderPermission(folder, true) !== 'granted') {
        setProblem('The browser did not allow access to this folder.');
        return;
      }
      if (await isCameraFolder(folder)) {
        setProblem(WRONG_FOLDER);
        return;
      }
      await rememberFolder(folder);
      writePref(true);
      await startEngine(folder);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, [startEngine]);

  const resume = useCallback(async () => {
    const folder = handle.current;
    if (!folder) { await choose(); return; }
    try {
      if (await folderPermission(folder, true) !== 'granted') {
        setProblem('The browser did not allow access to this folder. Choose it again.');
        return;
      }
      writePref(true);
      await startEngine(folder);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  }, [choose, startEngine]);

  const stop = useCallback(() => {
    writePref(false);
    stopEngine();
    setEngineState(undefined);
    setStatus('off');
  }, [stopEngine]);

  const sendHeld = useCallback(() => {
    worker.current?.post({ type: 'sendHeld' });
  }, []);

  const setAside = useCallback(() => {
    worker.current?.post({ type: 'setAside' });
  }, []);

  const setReviewOn = useCallback((on: boolean) => {
    try { localStorage.setItem(reviewKey, on ? 'on' : 'off'); } catch { /* this visit only */ }
    setReviewOnState(on);
    configure({ review: on });
  }, [configure]);

  /** The photographer chose what these shots are: kept ones start uploading at once, deleted ones are moved aside. */
  const decide = useCallback((shots: ReviewShot[], decision: Decision) => {
    const made: Choice[] = shots.map((shot) => ({ id: shot.id, key: twinKey(shot.path), at: shot.lastModified, decision }));
    for (const choice of made) {
      choices.current.delete(choice.id);
      choices.current.set(choice.id, { ...choice, saved: Date.now() });
    }
    writeChoices(choices.current);
    worker.current?.post({ type: 'choose', choices: made });
    setChosen((current) => new Set([...current, ...made.map((choice) => choice.id)]));
  }, []);

  // The shots still to review: the worker's list, without the ones chosen since its last look.
  const allReview = engineState?.review;
  const review = useMemo(
    () => (status === 'running' && reviewOn ? (allReview ?? []).filter((shot) => !chosen.has(shot.id)) : []),
    [allReview, status, reviewOn, chosen],
  );

  // How many shots each client still has here to check: for the page (check before the next client)
  // and the heartbeat (the Chooser can't close a client's photography while some wait). The worker
  // posts its state every second, so the counts keep their identity while they don't change.
  const counted = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const shot of review) {
      const client = clientAt(linkLog, shot.takenAt);
      if (client) counts[client] = (counts[client] ?? 0) + 1;
    }
    return JSON.stringify(counts);
  }, [review, linkLog]);
  const reviewCounts = useMemo(() => JSON.parse(counted) as Record<string, number>, [counted]);
  useEffect(() => { configure({ reviewCounts }); }, [reviewCounts, configure]);
  // The same for the shots still to send (Wi-Fi down, server busy), whoever they are of.
  const allUnsent = engineState?.unsent;
  const unsentCounted = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const time of status === 'running' ? allUnsent ?? [] : []) {
      const client = clientAt(linkLog, time);
      if (client) counts[client] = (counts[client] ?? 0) + 1;
    }
    return JSON.stringify(counts);
  }, [allUnsent, status, linkLog]);
  const unsentCounts = useMemo(() => JSON.parse(unsentCounted) as Record<string, number>, [unsentCounted]);
  useEffect(() => { configure({ unsentCounts }); }, [unsentCounts, configure]);

  /** A shot on this laptop, to show it (straight from the folder: no network). */
  const readLocal = useCallback(async (path: string) => {
    if (!handle.current) throw new Error('The EOS folder is not open.');
    return readShot(handle.current, path);
  }, []);

  /** The last time the browser froze or slept this tab (sending stopped for `ms`), or null. */
  /** `restarted`: the last time the sending worker crashed or went silent and was started again. */
  return {
    status, folderName, state: engineState, asleep, restarted, problem, choose, resume, stop, sendHeld, setAside,
    /** Check before sending (this laptop's setting) and the photos waiting for a choice, oldest first. */
    reviewOn, setReviewOn, review, decide, readLocal,
    /** Shots still to check on this laptop, per client id. */
    reviewCounts,
    /** Shots of a client this laptop still holds (to check or to send): Mark done reports it. */
    heldFor: useCallback((id: string) => (reviewCounts[id] ?? 0) + (unsentCounts[id] ?? 0), [reviewCounts, unsentCounts]),
    /** Which client a shot taken at a time was of, on this laptop's list ('' = none / not known). */
    clientAt: useCallback((time: number) => clientAt(linkLog, time), [linkLog]),
  };
}

export type AutoSend = ReturnType<typeof useAutoSend>;
