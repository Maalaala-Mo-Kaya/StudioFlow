/**
 * The messages between the Photo Floor page and Auto-send's worker (autoSend.worker.ts).
 *
 * Why a worker: the page's own timers are slowed down by Chrome / Edge when its window is hidden
 * or covered (EOS Utility on top), down to about once a minute, so shots arrived late or not until
 * someone touched the browser. A dedicated worker's timers keep running while the page is in the
 * background. A tab the browser freezes or puts to sleep stops the worker too; the worker notices the
 * gap when it runs again and reports it (`asleep`), so the page can say so.
 */
import type { Decision, EngineState } from './engine';
import type { DirectoryHandle } from './browserFolder';
import type { TypeChange } from '../shotTypes';

export interface WorkerConfig {
  /** This device's camera ('' = none chosen). Rounds run only with a camera that is on. */
  stationId: string;
  enabled: boolean;
  /** `pb.buildURL('/api/studioflow')`. */
  apiBase: string;
  /** The staff login (sent as Authorization, like pb.send). */
  token: string;
  /** When the current client was linked (this laptop's clock), null when none is. */
  linkedSince: number | null;
  /** The camera's client now ('' = none): held shots sent on purpose go to them. */
  clientId: string;
  /** The shot type changes on this device, oldest first. */
  types: readonly TypeChange[];
  /** The folder name, for the heartbeat. */
  source: string;
  /** Check before sending: photos wait on this laptop until the photographer chose what each is. */
  review: boolean;
  /** Shots waiting to be checked here, per client (the heartbeat tells the server: the Chooser waits for them). */
  reviewCounts: Record<string, number>;
  /** Shots still to send from here (checked or not needing a check), per client: the Chooser waits for them too. */
  unsentCounts: Record<string, number>;
}

/** A choice made on the page, for one photo (and through `key`, its RAW twin). */
export interface Choice {
  /** The photo's upload id. */
  id: string;
  /** twinKey of the photo, and its file time: the RAW file beside it follows the same choice. */
  key: string;
  at: number;
  decision: Decision;
}

export type ToWorker =
  | { type: 'start'; folder: DirectoryHandle; deviceId: string; settleMs: number; roundMs: number; heartbeatMs: number }
  | { type: 'config'; config: Partial<WorkerConfig> }
  | { type: 'sendHeld' }
  /** Move the files that can't be sent (HEIF, video) and the refused ones into `_NOT SENT`. */
  | { type: 'setAside' }
  /** Choices made on the page (all the remembered ones when the worker starts). */
  | { type: 'choose'; choices: Choice[] }
  | { type: 'flush'; id: number; timeoutMs?: number };

/** A gap in the worker's ticks: the browser froze or slept the tab. */
export interface Asleep { at: number; ms: number }

export type FromWorker =
  | { type: 'state'; state: EngineState; asleep: Asleep | null }
  | { type: 'flushed'; id: number; state: EngineState | null }
  | { type: 'flushFailed'; id: number; message: string }
  /** Delete choices used up (the shots were moved aside): forget them, so a shot moved back is asked about again. */
  | { type: 'forget'; ids: string[] };
