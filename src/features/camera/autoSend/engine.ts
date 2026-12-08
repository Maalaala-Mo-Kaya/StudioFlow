/**
 * Auto-send: the Photo Floor page sends each finished shot from a folder on this laptop (the
 * folder EOS Utility saves into) to the camera's folder on the StudioFlow server, which files it
 * into the linked client's folder. This file holds the rules, with no browser APIs, so they can be
 * tested on their own (scripts/test-auto-send.mjs).
 *
 * Safety rules:
 * - A shot is sent only once it has stopped changing (same size and time on two looks, and older
 *   than `settleMs`), so a file EOS is still writing is never sent half done. It is read in full
 *   before the upload starts, so a file that can't be read just waits.
 * - Each shot has an upload id (device, path, size, time). A retry of a shot that already arrived
 *   is answered "already" by the server and is not saved twice.
 * - The laptop copy is deleted only after the server has the whole file. If it can't be deleted
 *   (EOS or a preview still has it open), the shot is remembered as sent: it is never sent again,
 *   only deleted later, and it does not hold up the shots behind it.
 * - Each shot says when it was taken (its file time and this laptop's time now, so the laptop's
 *   clock being off doesn't matter), and the server files it to the client the camera was linked
 *   to then, however late it arrives: a shot taken just before Mark Done, or before someone switched
 *   the camera from another device, still goes to the client it was taken of. A shot taken while no
 *   client was linked is refused ("unassigned") and stays on the laptop: it waits while no client
 *   is linked, and is "held" once one is, until someone sends it to that client on purpose.
 * - A file time that can't be this laptop's save time (much older or newer than when the file
 *   appeared, e.g. EOS stamping the camera's own clock) is replaced by the time the file appeared.
 * - A shot the server refuses (not a photo, too large) is set aside, so it doesn't block the rest,
 *   and tried again every few minutes. No answer or a refused login stops the round; it is tried
 *   again next round.
 * - Sending never stops for good on an error (the studio is busy):
 *   - A shot that fails on its own (any other error) waits a little longer before each next try
 *     (5 s … 2 min) while the shots behind it go on. Two shots failing in one round means it is
 *     the server (camera off, server busy): the round stops and they are tried again next round.
 *   - Every call to the folder has a time limit, so one that never answers can't hold a round.
 *   - A round stops starting uploads after `budgetMs`; a big backlog goes over several rounds, and
 *     the state (shots sent, last sent) is updated after each shot.
 *
 * Check before sending (`review`): a finished photo is not sent until the photographer chose what it
 * is on this laptop (the page shows it straight from the folder, `state.review`):
 * - Keep: sent with the type that was on when it was taken; a type: sent with that type; Delete: never
 *   sent, moved into the folder's `_DELETED` (never erased).
 * - A RAW file follows its photo (same folder and name): sent when the photo is kept, moved aside
 *   when it is deleted, waiting while the photo waits. A RAW with no photo beside it (RAW only) goes
 *   as it is once it has been alone for `rawAloneMs`.
 * - A deleted shot moved back from `_DELETED` (same file) is asked about again: a Delete is used once.
 * - A shot taken of another client (or with none linked) may be sent to the client linked now
 *   (`forClient` on the choice).
 *
 * Copied files: a JPEG whose end marker (FF D9) isn't written yet may still be being copied in (a copy
 * keeps its full size and old time while it is written): it waits until it has its end, or hasn't
 * changed for `INCOMPLETE_WAIT_MS` (some cameras write data after the marker). Files StudioFlow can't
 * use (HEIF, TIFF, video) are listed in `state.unsupported` instead of being left behind silently.
 */
import { tagOf, tagged, untagged } from '../shotTag';

export interface FolderEntry {
  /** Path inside the chosen folder ("IMG_0001.JPG", "100CANON/IMG_0002.CR3"). */
  path: string;
  name: string;
  size: number;
  /** File time, ms (this laptop's clock). */
  lastModified: number;
}

export interface SendFolder {
  list(): Promise<FolderEntry[]>;
  /** The whole file. Throws while another program is still writing it. */
  read(path: string): Promise<Blob>;
  /** Throws while another program has the file open. */
  remove(path: string): Promise<void>;
  /** Moves the file into the folder's `_DELETED` (a shot the photographer deleted: never sent, never erased). */
  discard?(path: string): Promise<void>;
  /** Moves the file into the folder's `_NOT SENT` (one Auto-send can't send: never sent, never erased). */
  setAside?(path: string): Promise<void>;
}

/** What the photographer chose for a shot on this laptop. */
export type Decision =
  /** `forClient`: send it to this client (the camera's client now) whenever it was taken. */
  | { action: 'keep'; forClient?: string }
  /** This type ('' = no type). */
  | { action: 'type'; code: string; forClient?: string }
  | { action: 'delete' };

/** A finished photo waiting for the photographer's choice (shown from the laptop folder). */
export interface ReviewShot {
  path: string;
  name: string;
  /** Its upload id: the choice is given for this. */
  id: string;
  size: number;
  lastModified: number;
  /** When it was taken (this laptop's clock): which client, and the type Keep gives it. */
  takenAt: number;
}

/** A photo and its RAW twin: same folder and name, whatever the type label and extension. */
export function twinKey(path: string) {
  const slash = path.lastIndexOf('/');
  const name = untagged(path.slice(slash + 1));
  const dot = name.lastIndexOf('.');
  return (path.slice(0, slash + 1) + (dot > 0 ? name.slice(0, dot) : name)).toLowerCase();
}

/** An upload the server answered with an error (status 0: no answer at all). */
export class UploadError extends Error {
  status: number;
  /** "unassigned": no client was linked to the camera when the shot was taken. */
  code: string;
  constructor(message: string, status: number, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface ShotInfo {
  /** When the shot was taken (this laptop's clock). */
  takenAt: number;
  /** Send it to this client (the camera's client now) whenever it was taken: a held shot sent on purpose. */
  forClient?: string;
}

export type Upload = (name: string, body: Blob, uploadId: string, shot: ShotInfo) => Promise<{ status: 'saved' | 'already'; name: string }>;

export type Phase = 'sending' | 'idle' | 'no-client' | 'offline' | 'refused' | 'paused';

export interface EngineState {
  phase: Phase;
  /** Shots still to send (being written, waiting for the server, or no client linked). */
  waiting: number;
  /** Shots taken while no client was linked (the server said so), with a client linked now: sent only through sendHeld(). */
  held: number;
  /**
   * The photos taken while no client was linked (waiting or held), newest first, at most 30: the Photo
   * Floor shows them, so the photographer sees what is waiting for a client and sends it on purpose.
   */
  floating: { path: string; name: string; lastModified: number }[];
  /** Sent, but the laptop copy is still open in another program; deleted later. */
  stuck: number;
  /** Shots the server refused (left on the laptop; tried again every few minutes). */
  rejected: { name: string; reason: string }[];
  /** Shots whose last upload failed on their own: each waits a little longer before its next try, and the others go on. */
  retrying: { name: string; reason: string; tries: number }[];
  sent: number;
  /** RAW files kept on this laptop because RAW import is off for the camera (not waiting: never sent while off). */
  rawKept: number;
  /**
   * The last new shot whose file time was far from when it appeared (EOS stamping the camera's own
   * clock, set wrong): `offsetMs` > 0 the camera is ahead. Its time of appearing was used instead, so
   * it still went to the right client. Cleared by the next new shot with a right time.
   */
  clockOff: { name: string; offsetMs: number } | null;
  lastSentName: string;
  lastSentAt: number | null;
  error: string;
  /** Check before sending: the finished photos waiting for the photographer's choice, oldest first. */
  review: ReviewShot[];
  /** Shots the photographer deleted on this laptop (moved to `_DELETED`), since the page opened. */
  discarded: number;
  /** Files in the folder StudioFlow can't use (HEIF, TIFF, video…): never sent (first 20 names). */
  unsupported: string[];
  /**
   * When each shot counted in `waiting` was taken (this laptop's clock, first 2000): the page counts them
   * per client for the heartbeat, so the Chooser can't close a client whose shots are still here.
   */
  unsent: number[];
}

export interface EngineOptions {
  folder: SendFolder;
  upload: Upload;
  /** The shot type a photo gets from the time it was taken ('' = none). */
  typeAt: (time: number) => string;
  /** When the current client was linked (this laptop's clock), or null when none is. */
  linkedSince: () => number | null;
  /** The camera's client now (its id), for held shots sent on purpose. */
  currentClient?: () => string;
  /**
   * The camera's "Also import RAW files" setting, as last heard from the server (`at`: when, this
   * engine's clock), or null while not known yet. RAW files are sent only while it is on. Leave it
   * out to send every RAW file.
   */
  importRaw?: () => { value: boolean; at: number } | null;
  /** Part of every upload id, so two laptops never share one. */
  deviceId: string;
  /**
   * Check before sending: on while it returns true. `decision` gives the photographer's choice for a
   * photo (its upload id), or for a RAW file its photo's (by `twinKey`, `photoTime` = the RAW's file
   * time, so an old choice for a reused name never counts); undefined while not chosen.
   */
  review?: {
    on: () => boolean;
    decision: (id: string) => Decision | undefined;
    twinDecision: (key: string, photoTime: number) => Decision | undefined;
    /** A shot chosen for Delete was moved aside: its choice is used up (moved back, it is asked about again). */
    discarded?: (id: string) => void;
  };
  /** A RAW file with no photo beside it is sent as it is after this long (RAW-only shooting). */
  rawAloneMs?: number;
  now?: () => number;
  settleMs?: number;
  /** A round stops starting uploads after this long, so a big backlog never freezes the state (the next round goes on). */
  budgetMs?: number;
  /** How long a look at the folder, a read and a delete may take before they count as failed. */
  limits?: { list: number; read: number; remove: number };
}

/** A shot that failed on its own waits this long before its next try (by the number of failures). */
const retryDelaysMs = [5_000, 15_000, 45_000, 120_000];
/** A shot the server refused is tried again after this long (it may have been a passing problem). */
export const REJECT_RETRY_MS = 5 * 60_000;
/** This many different shots failing in one round means the server has a problem, not the shots: stop the round. */
const failuresToStop = 2;

/** `work`, or a failure after `ms` (a call to the folder that never answers must not stop sending). */
function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s.`)), ms);
    work.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); },
    );
  });
}

/** A file time further than this from when the file appeared is not this laptop's save time. */
export const FILE_TIME_TRUST_MS = { before: 120_000, after: 5_000 };

const photoFile = /\.(jpe?g|png|webp|gif|avif)$/i;
const rawFile = /\.(3fr|arw|cr2|cr3|crw|dng|erf|iiq|kdc|mef|mos|nef|nrw|orf|pef|raf|rw2|rwl|sr2|srf|srw|x3f)$/i;

export const isPhoto = (name: string) => photoFile.test(name);
export const isRaw = (name: string) => rawFile.test(name);
export const isSendable = (name: string) => !/^[.~$]/.test(name) && (photoFile.test(name) || rawFile.test(name));
/** Pictures and videos a camera may save that StudioFlow can't use: reported, never sent. */
const unusableFile = /\.(hif|heic|heif|tiff?|bmp|mov|mp4|avi|mts|m2ts|crm)$/i;
export const isUnsupported = (name: string) => !/^[.~$]/.test(name) && unusableFile.test(name);

/** A JPEG without its end marker that stops changing is sent after this long (it may have data after the marker). */
export const INCOMPLETE_WAIT_MS = 10_000;
const isJpeg = (name: string) => /\.jpe?g$/i.test(name);
async function endsJpeg(body: Blob) {
  if (body.size < 2) return false;
  const tail = new Uint8Array(await body.slice(body.size - 2).arrayBuffer());
  return tail[0] === 0xff && tail[1] === 0xd9;
}

/** A short stable hash (two FNV-1a passes), as hex. */
function hash(text: string) {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code ^ (a >>> 7), 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

export function uploadId(deviceId: string, entry: FolderEntry) {
  return `b-${hash([deviceId, entry.path.toLowerCase(), entry.size, entry.lastModified].join('|'))}-${entry.size}`;
}

/**
 * The name a shot is sent under: a photo gets the type it was taken with, unless it has one; a type
 * the photographer chose on this laptop (`decision`) wins.
 */
export function sendName(entry: FolderEntry, typeAt: (time: number) => string, takenAt = entry.lastModified, decision?: Decision) {
  if (!isPhoto(entry.name)) return untagged(entry.name);
  if (decision?.action === 'type') return tagged(entry.name, decision.code);
  return tagOf(entry.name) ? entry.name : tagged(entry.name, typeAt(takenAt));
}

/** A RAW file and its photo are saved together; this far apart in time they are not one shot. */
export const TWIN_WITHIN_MS = 10 * 60_000;

const initial: EngineState = {
  phase: 'idle', waiting: 0, held: 0, floating: [], stuck: 0, rejected: [], retrying: [], sent: 0, rawKept: 0, clockOff: null, lastSentName: '', lastSentAt: null, error: '',
  review: [], discarded: 0, unsupported: [], unsent: [],
};

export function createEngine(options: EngineOptions) {
  const now = options.now ?? Date.now;
  const settleMs = options.settleMs ?? 2_000;
  const rawAloneMs = options.rawAloneMs ?? 20_000;
  const budgetMs = options.budgetMs ?? 15_000;
  const limits = options.limits ?? { list: 30_000, read: 60_000, remove: 15_000 };
  /** Each file's size and time at the last look, and since when they haven't changed. */
  const seen = new Map<string, { size: number; lastModified: number; since: number }>();
  const delivered = new Map<string, string>();
  const rejected = new Map<string, { id: string; name: string; reason: string; at: number }>();
  const failing = new Map<string, { id: string; name: string; reason: string; tries: number; until: number }>();
  /** Shots the server said no client was linked for when they were taken (path → upload id). */
  const unassigned = new Map<string, string>();
  /** When each file was first seen; `first`: in the first look, when the time it appeared is unknown. */
  const appeared = new Map<string, { at: number; first: boolean }>();
  let looks = 0;
  let clockOff: EngineState['clockOff'] = null;
  /** Shots sent on purpose to a client the camera is no longer linked to: sent by their time instead. */
  const notFor = new Set<string>();
  /** When the server last refused a RAW file because RAW import is off (it wins over an older setting heard before). */
  let rawRefusedAt = -Infinity;
  const rawAllowed = () => {
    if (!options.importRaw) return true;
    const setting = options.importRaw();
    return !!setting?.value && setting.at > rawRefusedAt;
  };
  let heldReleasedFor: number | null = null;
  let asideRequested = false;
  let running: Promise<EngineState> | null = null;
  let state: EngineState = initial;

  const remove = (path: string) => within(options.folder.remove(path), limits.remove, 'Deleting the laptop copy');

  async function pass(flush: boolean): Promise<EngineState> {
    const started = now();
    let entries: FolderEntry[];
    let unsupported: string[];
    let all: FolderEntry[];
    try {
      all = await within(options.folder.list(), limits.list, 'The folder');
      entries = all.filter((entry) => isSendable(entry.name));
      unsupported = all.filter((entry) => isUnsupported(entry.name)).map((entry) => entry.path).sort().slice(0, 20);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A folder the rules refuse says why on its own; anything else is a read problem.
      state = { ...state, phase: 'paused', error: /^This is a StudioFlow camera folder/.test(message) ? message : `The folder can't be read: ${message}` };
      return state;
    }
    // The photographer set aside the files that can't be sent (HEIF, video) and the ones the server
    // refused: moved into `_NOT SENT` in the folder (never sent, never erased), so the warning goes.
    if (asideRequested && options.folder.setAside) {
      asideRequested = false;
      const moved = new Set<string>();
      for (const path of new Set([...all.filter((entry) => isUnsupported(entry.name)).map((entry) => entry.path), ...rejected.keys()])) {
        try {
          await within(options.folder.setAside(path), limits.remove, 'Moving the file aside');
          moved.add(path);
        } catch { /* still open in another program: it stays listed, and the button stays */ }
      }
      entries = entries.filter((entry) => !moved.has(entry.path));
      unsupported = unsupported.filter((path) => !moved.has(path));
    }
    entries.sort((a, b) => a.lastModified - b.lastModified || (a.path < b.path ? -1 : Number(a.path > b.path)));
    const present = new Set(entries.map((entry) => entry.path));
    for (const map of [seen, delivered, rejected, failing, unassigned, appeared]) {
      for (const path of [...map.keys()]) if (!present.has(path)) map.delete(path);
    }
    const firstLook = looks++ === 0;
    for (const entry of entries) {
      if (!appeared.has(entry.path)) appeared.set(entry.path, { at: now(), first: firstLook });
    }
    // When the shot was taken: its file time, unless that can't be this laptop's save time.
    const timeOf = (entry: FolderEntry) => {
      const seenAt = appeared.get(entry.path);
      if (!seenAt || seenAt.first) return { time: entry.lastModified, trusted: true, seenAt: entry.lastModified };
      const trusted = entry.lastModified >= seenAt.at - FILE_TIME_TRUST_MS.before && entry.lastModified <= seenAt.at + FILE_TIME_TRUST_MS.after;
      return { time: trusted ? entry.lastModified : seenAt.at, trusted, seenAt: seenAt.at };
    };
    const takenAt = (entry: FolderEntry) => {
      const { time, trusted, seenAt } = timeOf(entry);
      // A new shot says whether the camera's clock is right (shown on the Photo Floor).
      if (appeared.get(entry.path)?.first === false) clockOff = trusted ? null : { name: entry.name, offsetMs: entry.lastModified - seenAt };
      return time;
    };
    /** When each shot still on this laptop to send was taken (the page counts them per client). */
    const unsent: number[] = [];

    const linked = options.linkedSince();
    // Held shots go to the client linked now once someone chose to send them there.
    const released = linked !== null && heldReleasedFor === linked ? options.currentClient?.() ?? '' : '';
    let waiting = 0;
    let held = 0;
    const floating: EngineState['floating'] = [];
    const float = (entry: FolderEntry) => {
      if (!isRaw(entry.name)) floating.push({ path: entry.path, name: entry.name, lastModified: entry.lastModified });
    };
    let stuck = 0;
    let rawKept = 0;
    let stop: UploadError | null = null;
    /** Shots that failed on their own in this round (if the round then stops, it was the server, not them). */
    const failedNow: string[] = [];
    let lastFailure: UploadError | null = null;
    let sentNow = 0;
    let { sent, lastSentName, lastSentAt, discarded } = state;
    const reviewing = !!options.review?.on();
    const review: ReviewShot[] = [];
    // Photos by twin key, for the RAW files beside them (a RAW follows its photo's own choice).
    const photoAt = new Map<string, { id: string; lastModified: number }>();
    if (reviewing) {
      for (const entry of entries) {
        if (isPhoto(entry.name)) photoAt.set(twinKey(entry.path), { id: uploadId(options.deviceId, entry), lastModified: entry.lastModified });
      }
    }
    const wait = (entry: FolderEntry) => {
      waiting++;
      if (unsent.length < 2000) unsent.push(timeOf(entry).time);
    };
    for (const entry of entries) {
      const id = uploadId(options.deviceId, entry);
      if (delivered.has(entry.path)) {
        if (delivered.get(entry.path) === id) {
          try {
            await remove(entry.path);
            delivered.delete(entry.path);
          } catch {
            stuck++;
          }
          continue;
        }
        // A new shot under the same name: send it like any other.
        delivered.delete(entry.path);
      }
      // Finished: unchanged since the last look (and old enough, unless sending everything now).
      const before = seen.get(entry.path);
      const unchanged = before?.size === entry.size && before.lastModified === entry.lastModified;
      const since = unchanged && before ? before.since : now();
      seen.set(entry.path, { size: entry.size, lastModified: entry.lastModified, since });
      const settled = entry.size > 0 && unchanged && (flush || now() - entry.lastModified >= settleMs);

      // Check before sending: the photographer's choice (a RAW file follows its photo).
      let decision: Decision | undefined;
      if (reviewing && options.review) {
        if (isPhoto(entry.name)) {
          decision = options.review.decision(id);
        } else if (isRaw(entry.name)) {
          const key = twinKey(entry.path);
          const photo = photoAt.get(key);
          if (photo && Math.abs(photo.lastModified - entry.lastModified) <= TWIN_WITHIN_MS) {
            // Its photo is here: the photo's own choice (none yet: it waits for the review).
            decision = options.review.decision(photo.id);
            if (!decision) continue;
          } else {
            // Its photo was sent (or moved aside) already: the choice made for it.
            decision = options.review.twinDecision(key, entry.lastModified);
            // No photo beside it (yet): it may still be on its way; RAW only, it goes as it is.
            if (!decision && now() - (appeared.get(entry.path)?.at ?? 0) < rawAloneMs) { wait(entry); continue; }
          }
        }
        if (decision?.action === 'delete') {
          if (!options.folder.discard) continue;
          try {
            await within(options.folder.discard(entry.path), limits.remove, 'Moving the deleted shot aside');
            discarded++;
            seen.delete(entry.path);
            // Used up: the same file moved back from _DELETED is asked about again.
            if (isPhoto(entry.name)) options.review.discarded?.(id);
          } catch {
            waiting++; // (a deleted shot: not counted for its client) still open in EOS: moved on a later look
          }
          continue;
        }
        if (isPhoto(entry.name) && !decision) {
          if (!settled) { wait(entry); continue; }
          review.push({ path: entry.path, name: entry.name, id, size: entry.size, lastModified: entry.lastModified, takenAt: takenAt(entry) });
          continue;
        }
      }
      // RAW import off for the camera (or not known yet): the RAW stays here, not waiting (Mark Done
      // never waits on it), and goes once it is turned on.
      // (Checked for each file: a refusal in this round stops the other RAW files at once.)
      if (isRaw(entry.name) && !rawAllowed()) { rawKept++; continue; }
      const refusal = rejected.get(entry.path);
      if (refusal?.id === id && now() - refusal.at < REJECT_RETRY_MS) continue;
      rejected.delete(entry.path);
      // Sent on purpose to the client linked now (chosen at the review), whenever it was taken.
      const chosenFor = decision && decision.action !== 'delete' && !notFor.has(id) ? decision.forClient ?? '' : '';
      // Taken while no client was linked: it waits (no client now) or is held (until sent on purpose).
      const noClient = unassigned.get(entry.path) === id;
      if (noClient && !released && !chosenFor) {
        float(entry);
        if (linked === null) wait(entry);
        else held++;
        continue;
      }
      // Out of time for this round (a big backlog): the next round goes on, so the state stays fresh.
      if (stop || now() - started >= budgetMs) { wait(entry); continue; }
      const failed = failing.get(entry.path);
      if (failed && failed.id !== id) failing.delete(entry.path);
      else if (failed && !flush && now() < failed.until) { wait(entry); continue; }

      if (!settled) { wait(entry); continue; }

      let body: Blob;
      try {
        body = await within(options.folder.read(entry.path), limits.read, 'Reading the shot');
      } catch {
        // Still being written (or just removed, or the disk is slow): look again next time.
        wait(entry);
        continue;
      }
      if (body.size !== entry.size) { wait(entry); continue; }
      // A JPEG still being copied in has its full size before its end is written.
      if (isJpeg(entry.name) && now() - since < INCOMPLETE_WAIT_MS && !await endsJpeg(body)) { wait(entry); continue; }

      let reply: Awaited<ReturnType<Upload>>;
      try {
        const taken = takenAt(entry);
        const forClient = chosenFor || (noClient ? released : '');
        reply = await options.upload(sendName(entry, options.typeAt, taken, decision), body, id,
          forClient ? { takenAt: taken, forClient } : { takenAt: taken });
        if (reply?.status !== 'saved' && reply?.status !== 'already') throw new UploadError('StudioFlow did not confirm the upload.', 502);
      } catch (error) {
        const failure = error instanceof UploadError ? error : new UploadError(error instanceof Error ? error.message : String(error), 0);
        if (failure.code === 'client-changed') {
          // The camera moved to another client before it was sent: it goes by the time it was taken.
          notFor.add(id);
          wait(entry);
          continue;
        }
        if (failure.code === 'raw-off') {
          // The setting was turned off since it was last heard: keep this and the other RAW files here.
          rawRefusedAt = now();
          rawKept++;
          continue;
        }
        if (failure.code === 'unassigned') {
          unassigned.set(entry.path, id);
          failing.delete(entry.path);
          float(entry);
          if (linked === null) wait(entry);
          else held++;
          continue;
        }
        if (failure.status === 400 || failure.status === 413) {
          rejected.set(entry.path, { id, name: entry.name, reason: failure.message, at: now() });
          continue;
        }
        wait(entry);
        // No answer or a refused login: nothing will go now. Stop the round, try again next one.
        if (failure.status === 0 || failure.status === 401 || failure.status === 403) { stop = failure; continue; }
        // Any other failure may be this shot's own: it waits a little longer each time, the others go on.
        const tries = (failed?.id === id ? failed.tries : 0) + 1;
        failing.set(entry.path, {
          id, name: entry.name, reason: failure.message, tries,
          until: now() + retryDelaysMs[Math.min(tries, retryDelaysMs.length) - 1],
        });
        failedNow.push(entry.path);
        lastFailure = failure;
        if (failedNow.length >= failuresToStop) stop = failure;
        continue;
      }
      seen.delete(entry.path);
      failing.delete(entry.path);
      unassigned.delete(entry.path);
      sent++;
      sentNow++;
      lastSentName = entry.name;
      lastSentAt = now();
      // Progress shows while a long round is still going (heartbeat, Photo Floor strip).
      state = { ...state, sent, lastSentName, lastSentAt, discarded };
      try {
        await remove(entry.path);
      } catch {
        delivered.set(entry.path, id);
        stuck++;
      }
    }
    // The server had a problem, not the shots: they are tried again next round, without the extra wait.
    if (stop && stop.status !== 0 && stop.status !== 401 && stop.status !== 403) {
      for (const path of failedNow) failing.delete(path);
    }

    let phase: Phase = linked === null ? 'no-client' : waiting ? 'sending' : 'idle';
    let error = '';
    if (stop) {
      phase = stop.status === 0 ? 'offline' : stop.status === 401 || stop.status === 403 ? 'refused' : 'paused';
      error = stop.status === 0 ? "StudioFlow can't be reached. Shots wait on this laptop." : stop.message;
    } else if (lastFailure && !sentNow) {
      // Only failures this round (e.g. the one shot left keeps failing): not sending right now.
      phase = 'paused';
      error = lastFailure.message;
    }
    state = {
      phase, waiting, held, floating: floating.sort((a, b) => b.lastModified - a.lastModified).slice(0, 30), stuck, sent, rawKept, clockOff, lastSentName, lastSentAt, error, review, discarded, unsupported, unsent,
      rejected: [...rejected.values()].map(({ name, reason }) => ({ name, reason })),
      retrying: [...failing.values()].map(({ name, reason, tries }) => ({ name, reason, tries })),
    };
    return state;
  }

  /** One look at the folder. Rounds never overlap: a second call waits for the running one. */
  function round(flush = false): Promise<EngineState> {
    if (running) return running;
    running = pass(flush).finally(() => { running = null; });
    return running;
  }

  return {
    round,
    state: () => state,
    /** Sends the held shots (taken while no client was linked) to the current client. */
    sendHeld() {
      heldReleasedFor = options.linkedSince();
    },
    /** On the next look, moves the files that can't be sent and the refused ones into `_NOT SENT`. */
    setAside() {
      asideRequested = true;
    },
    /**
     * Sends every finished shot now (before the camera changes client). Resolves when none is
     * left to send; throws when they can't all go within `timeoutMs`.
     */
    async flush(timeoutMs = 15_000) {
      if (options.linkedSince() === null) return state;
      const deadline = now() + timeoutMs;
      for (;;) {
        if (running) await running;
        const result = await round(true);
        if (!result.waiting) return result;
        if (result.phase === 'offline' || result.phase === 'refused' || result.phase === 'paused' || now() >= deadline) {
          throw new Error(`${result.waiting} shot${result.waiting === 1 ? ' is' : 's are'} still on this laptop`
            + (result.error ? ` (${result.error})` : '') + '. Wait a moment and try again, or turn off Auto-send.');
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    },
  };
}

export type AutoSendEngine = ReturnType<typeof createEngine>;
