/**
 * The messages between the Photo Floor page and Auto-send's worker (autoSend.worker.ts).
 *
 * Why a worker: the page's own timers are slowed down by Chrome / Edge when its window is hidden
 * or covered (EOS Utility on top), down to about once a minute, so shots arrived late or not until
 * someone touched the browser. A dedicated worker's timers keep running while the page is in the
 * background. A tab the browser freezes or puts to sleep stops the worker too; the worker notices the
 * gap when it runs again and reports it (`asleep`), so the page can say so.
 */
import type { EngineState } from './engine';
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
}

export type ToWorker =
  | { type: 'start'; folder: DirectoryHandle; deviceId: string; settleMs: number; roundMs: number; heartbeatMs: number }
  | { type: 'config'; config: Partial<WorkerConfig> }
  | { type: 'sendHeld' }
  | { type: 'flush'; id: number; timeoutMs?: number };

/** A gap in the worker's ticks: the browser froze or slept the tab. */
export interface Asleep { at: number; ms: number }

export type FromWorker =
  | { type: 'state'; state: EngineState; asleep: Asleep | null }
  | { type: 'flushed'; id: number; state: EngineState | null }
  | { type: 'flushFailed'; id: number; message: string };
