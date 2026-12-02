import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { pb } from '../db/pocketbase';
import { makePreview, PREVIEW_ABOVE_BYTES } from '../utils/photoPreview';

// Staff-only photos are fetched with the staff token and shown through object URLs. One download
// per photo is shared by everything that shows it (a gallery tile and the full-screen view), and
// the most recent ones stay ready, so opening a photo or moving to the next one is instant.
//
// Downloads go through a small queue: a browser opens only ~6 connections to the server, and the
// gallery's checks for new shots, the camera scans and Auto-send need some of them. Without the
// queue, a gallery full of full-size photos took every connection and the photo the photographer
// was waiting for (and the check for new shots) sat behind them with nothing on screen.
// Each download has a time limit while nothing arrives, is retried on a network or server error,
// and reports how far it is, so the screen can say what is happening.

/** Where a photo's download is, for the "Loading…" text. */
export interface PhotoProgress {
  phase: 'queued' | 'connecting' | 'downloading' | 'retrying' | 'done' | 'failed';
  /** Photos ahead of this one in the queue (while queued). */
  ahead: number;
  loaded: number;
  /** Bytes expected (0 when the server doesn't say). */
  total: number;
  attempt: number;
  /** When this phase began (Date.now()). */
  since: number;
  /** Why the last attempt failed (retrying / failed). */
  error: string;
}

/** Lower is sooner: the full-screen photo, then the next one to review, then gallery tiles. */
export type PhotoPriority = 0 | 1 | 2;

/**
 * For a preview URL (the Photo Floor gallery): when the server sent the full-size shot (no preview
 * yet), keep only a small copy of it here (photoPreview.ts) and hand that to `upload`, so the server
 * keeps it for the next look and for other devices.
 */
export interface ShrinkOptions { upload?: (preview: Blob) => void }

interface Entry {
  url: string;
  promise: Promise<string>;
  users: number;
  used: number;
  objectUrl?: string;
  priority: PhotoPriority;
  order: number;
  progress: PhotoProgress;
  listeners: Set<(progress: PhotoProgress) => void>;
  run: () => void;
  shrink?: ShrinkOptions;
}

const entries = new Map<string, Entry>();
/** Photos kept ready after nothing shows them any more (about 3 MB each). */
const KEEP_IDLE = 24;
/** Downloads at once, leaving the browser's other connections for the rest of the page. */
const MAX_ACTIVE = 3;
/** Give up on an attempt when the server sends nothing for this long. */
const STALL_MS = 20_000;
const ATTEMPTS = 3;

const queue: Entry[] = [];
let active = 0;
let order = 0;

function notify(entry: Entry, change: Partial<PhotoProgress>) {
  entry.progress = { ...entry.progress, ...change };
  for (const listener of entry.listeners) listener(entry.progress);
}

function reportQueue() {
  queue.sort((a, b) => a.priority - b.priority || a.order - b.order);
  queue.forEach((entry, index) => {
    if (entry.progress.ahead !== index + active) notify(entry, { ahead: index + active });
  });
}

function pump() {
  queue.sort((a, b) => a.priority - b.priority || a.order - b.order);
  while (active < MAX_ACTIVE && queue.length) {
    const next = queue.shift()!;
    active++;
    next.run();
  }
  reportQueue();
}

class PhotoError extends Error {
  readonly retry: boolean;
  constructor(message: string, retry: boolean) { super(message); this.retry = retry; }
}

/** A short, plain reason a photo didn't arrive. */
function describeStatus(status: number, serverMessage: string) {
  if (status === 401) return 'Your login has expired. Sign in again, then Retry.';
  if (status === 403) return serverMessage || 'This account may not open this photo.';
  if (status === 404) return 'The photo is not in the client\'s folder any more (deleted, renamed or moved). The list updates in a few seconds.';
  if (status === 503) return serverMessage || 'The photo storage on the server PC is not available right now (drive or share disconnected?).';
  return `${serverMessage || 'The server could not send the photo'} (error ${status}).`;
}

async function attempt(entry: Entry): Promise<Blob> {
  const controller = new AbortController();
  let stalled = false;
  let watchdog = 0;
  const arm = () => {
    window.clearTimeout(watchdog);
    watchdog = window.setTimeout(() => { stalled = true; controller.abort(); }, STALL_MS);
  };
  arm();
  try {
    let response: Response;
    try {
      response = await fetch(pb.buildURL(entry.url), { headers: { Authorization: pb.authStore.token }, signal: controller.signal });
    } catch {
      if (stalled) throw new PhotoError(`The server did not answer for ${STALL_MS / 1000} s (server PC busy or Wi-Fi weak).`, true);
      if (!navigator.onLine) throw new PhotoError('This device is offline. Check the Wi-Fi.', true);
      throw new PhotoError('Can\'t reach the server PC. Check the Wi-Fi and that StudioFlow is running there.', true);
    }
    if (!response.ok) {
      const reply = await response.json().catch(() => ({})) as { message?: string };
      throw new PhotoError(describeStatus(response.status, String(reply.message || '')), response.status >= 500 || response.status === 429);
    }
    const total = Number(response.headers.get('Content-Length')) || 0;
    const type = response.headers.get('Content-Type') || 'application/octet-stream';
    notify(entry, { phase: 'downloading', loaded: 0, total, since: Date.now() });
    if (!response.body) return await response.blob();
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let loaded = 0;
    let shown = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        arm();
        chunks.push(value);
        loaded += value.byteLength;
        // About 5 updates a second is plenty for a progress bar.
        if (Date.now() - shown > 200) { shown = Date.now(); notify(entry, { loaded }); }
      }
    } catch {
      if (stalled) throw new PhotoError(`The photo stopped arriving for ${STALL_MS / 1000} s (Wi-Fi weak or server PC busy).`, true);
      throw new PhotoError('The connection broke while the photo was downloading.', true);
    }
    if (total && loaded < total) throw new PhotoError('The photo arrived incomplete.', true);
    notify(entry, { loaded });
    return new Blob(chunks, { type });
  } finally {
    window.clearTimeout(watchdog);
  }
}

function acquire(url: string, priority: PhotoPriority, shrink?: ShrinkOptions) {
  let entry = entries.get(url);
  if (!entry) {
    const created = {
      url, users: 0, used: Date.now(), priority, order: order++, listeners: new Set(), shrink,
      progress: { phase: 'queued', ahead: 0, loaded: 0, total: 0, attempt: 1, since: Date.now(), error: '' },
    } as unknown as Entry;
    created.promise = new Promise<string>((resolve, reject) => {
      created.run = () => {
        void (async () => {
          try {
            for (let tries = 1; ; tries++) {
              notify(created, { phase: 'connecting', attempt: tries, since: Date.now(), loaded: 0 });
              try {
                let blob = await attempt(created);
                if (created.shrink && blob.size > PREVIEW_ABOVE_BYTES) {
                  // The full-size shot came: keep only its small copy (a full one is ~100 MB opened).
                  const small = await makePreview(blob);
                  if (small) {
                    blob = small;
                    created.shrink.upload?.(small);
                  }
                }
                created.objectUrl = URL.createObjectURL(blob);
                notify(created, { phase: 'done', since: Date.now(), error: '' });
                resolve(created.objectUrl);
                return;
              } catch (error) {
                const problem = error instanceof PhotoError ? error : new PhotoError(String(error), true);
                if (!problem.retry || tries >= ATTEMPTS) throw problem;
                notify(created, { phase: 'retrying', since: Date.now(), error: problem.message });
                await new Promise((wait) => window.setTimeout(wait, 1_500 * tries));
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            notify(created, { phase: 'failed', since: Date.now(), error: message });
            reject(new Error(message));
          } finally {
            active--;
            pump();
          }
        })();
      };
    });
    // A failed download is not kept: the next look (or Retry) tries again.
    created.promise.catch(() => { if (entries.get(url) === created) entries.delete(url); });
    entries.set(url, created);
    queue.push(created);
    entry = created;
    pump();
  } else if (priority < entry.priority) {
    entry.priority = priority;
    if (queue.includes(entry)) reportQueue();
  }
  entry.users++;
  entry.used = Date.now();
  return entry;
}

function release(entry: Entry) {
  entry.users = Math.max(0, entry.users - 1);
  entry.used = Date.now();
  // Nothing shows it any more and it hasn't started: don't download it.
  const waiting = queue.indexOf(entry);
  if (entry.users === 0 && waiting >= 0) {
    queue.splice(waiting, 1);
    if (entries.get(entry.url) === entry) entries.delete(entry.url);
    reportQueue();
  }
  const idle = [...entries].filter(([, item]) => item.users === 0 && item.objectUrl).sort((a, b) => a[1].used - b[1].used);
  for (const [url, item] of idle.slice(0, Math.max(0, idle.length - KEEP_IDLE))) {
    URL.revokeObjectURL(item.objectUrl!);
    entries.delete(url);
  }
}

/** Starts downloading a photo now (e.g. the next one to review), so it shows at once later. */
export function prefetchAuthedImage(url: string, shrink?: ShrinkOptions) {
  const entry = acquire(url, 1, shrink);
  void entry.promise.catch(() => {}).finally(() => release(entry));
}

// Loads a staff-only photo once its element scrolls near the screen.
export function useAuthedImage(url: string | null, ref: RefObject<Element | null>, priority: PhotoPriority = 2, shrink?: ShrinkOptions) {
  const [state, setState] = useState<{ key: string; objectUrl: string; failed: boolean; progress?: PhotoProgress }>();
  const [tries, setTries] = useState(0);
  // Read when the download starts (not a reason to download again).
  const shrinkRef = useRef(shrink);
  useEffect(() => { shrinkRef.current = shrink; });
  const key = `${tries}|${url}`;

  useEffect(() => {
    if (!url) return;
    let live = true;
    let entry: Entry | null = null;
    const listen = (progress: PhotoProgress) => {
      if (live) setState((current) => ({ key, objectUrl: '', failed: false, ...(current?.key === key ? current : {}), progress }));
    };
    const observer = new IntersectionObserver(([seen]) => {
      if (!seen?.isIntersecting || entry) return;
      observer.disconnect();
      entry = acquire(url, priority, shrinkRef.current);
      entry.listeners.add(listen);
      listen(entry.progress);
      entry.promise
        .then((objectUrl) => { if (live) setState({ key, objectUrl, failed: false }); })
        .catch(() => { if (live) setState((current) => ({ key, objectUrl: '', failed: true, progress: current?.key === key ? current.progress : undefined })); });
    }, { rootMargin: '250px' });
    if (ref.current) observer.observe(ref.current);
    return () => {
      live = false;
      observer.disconnect();
      if (entry) { entry.listeners.delete(listen); release(entry); }
    };
  }, [url, ref, priority, key]);

  const retry = useCallback(() => setTries((count) => count + 1), []);
  const current = state?.key === key ? state : undefined;
  return {
    src: current?.objectUrl ?? '',
    failed: current?.failed ?? false,
    /** Where the download is; undefined until it starts (the element isn't near the screen yet). */
    progress: current?.progress,
    error: current?.failed ? current.progress?.error || 'The photo could not be loaded.' : '',
    retry,
  };
}
