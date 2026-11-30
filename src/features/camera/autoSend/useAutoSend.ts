import { useCallback, useEffect, useRef, useState } from 'react';
import { pb } from '../../../db/pocketbase';
import { workflowApi } from '../../../hooks/useWorkflowData';
import type { CameraStatus } from '../cameraApi';
import { onShotTypeChange, shotTypeHistory } from '../shotTypes';
import type { EngineState } from './engine';
import {
  folderAccessSupported, folderPermission, isCameraFolder, pickFolder, rememberFolder, savedFolder, WRONG_FOLDER,
  type DirectoryHandle,
} from './browserFolder';
import { registerFlush, takeLinkStart } from './registry';
import type { Asleep, FromWorker, ToWorker, WorkerConfig } from './workerProtocol';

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
/** How often the worker looks at the folder; a shot goes once it is unchanged on two looks and 1.5 s old. */
const roundMs = 1_000;
const settleMs = 1_500;
const heartbeatMs = 5_000;

function readPref() {
  try { return localStorage.getItem(prefKey) === 'on'; } catch { return false; }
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

function startWorker(onState: (state: EngineState, asleep: Asleep | null) => void, onCrash: () => void): SendWorker {
  const worker = new Worker(new URL('./autoSend.worker.ts', import.meta.url), { type: 'module', name: 'studioflow-auto-send' });
  const flushes = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  let nextId = 1;
  let heard = Date.now();
  worker.onmessage = (event: MessageEvent<FromWorker>) => {
    heard = Date.now();
    const message = event.data;
    if (message.type === 'state') onState(message.state, message.asleep);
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
    // Never waits forever (a dead worker would hold Call Client / Mark Done).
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
    linkedSince: null, clientId: '', types: shotTypeHistory(), source: '',
  });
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
    configure({ linkedSince: linkKey && cameraId ? linkTime(linkKey, cameraId) : null, clientId });
  }, [linkKey, cameraId, clientId, configure]);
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
    }, () => restart.current('crashed'));
    worker.current = started;
    config.current = { ...config.current, source: folder.name };
    started.post({ type: 'config', config: config.current });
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

  /** The last time the browser froze or slept this tab (sending stopped for `ms`), or null. */
  /** `restarted`: the last time the sending worker crashed or went silent and was started again. */
  return { status, folderName, state: engineState, asleep, restarted, problem, choose, resume, stop, sendHeld };
}

export type AutoSend = ReturnType<typeof useAutoSend>;
