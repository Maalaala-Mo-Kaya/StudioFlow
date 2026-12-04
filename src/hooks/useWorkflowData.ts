import { useCallback, useEffect, useRef, useState } from 'react';
import { kioskPb, pb } from '../db/pocketbase';
import { mountSubscription, useRealtimeClient } from './useRealtimeClient';

export const workflowApi = '/api/studioflow';

export function workflowError(error: unknown) {
  return error instanceof Error ? error.message : 'The station could not complete the request.';
}

/** The request never reached the server: Wi-Fi down, server PC off, or the server moved to another address. */
export function isNoConnection(error: unknown) {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  const status = (error as { status?: unknown } | null)?.status;
  return status === 0 || error instanceof TypeError;
}

/** Selecting or leaving a client failed for lack of a connection: the camera did not move. */
export const CAMERA_STAYED = 'No connection to StudioFlow (check the Wi-Fi), so the camera did not change client. '
  + 'It is still on the current client: shots you take now go to them. Wait until the connection is back, then select again.';

/** Why a refresh failed, in words the station can act on. */
function loadError(error: unknown, timedOut: boolean, timeoutMs: number) {
  if (timedOut) return `The server did not answer within ${Math.round(timeoutMs / 1000)} s (server PC busy or Wi-Fi weak). Trying again…`;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 'This device is offline. Check the Wi-Fi.';
  const { status, response } = (error ?? {}) as { status?: number; response?: { message?: string } };
  if (!status) return 'Can\'t reach the server PC. Check the Wi-Fi and that StudioFlow is running there.';
  if (status === 401) return 'Your login has expired. Sign in again.';
  return response?.message ? `Could not load the latest data: ${response.message}` : `Could not load the latest data (error ${status}).`;
}

/** Shots filed, deleted, restored or retyped (pb_hooks/studio_station_events.js notifyCamera). */
export const CAMERA_TOPIC = 'studioflow-camera';

/**
 * `timeoutMs`: a request that takes longer is dropped and the next refresh tries again. Without it,
 * one request that never answered (Wi-Fi drop mid-request) stopped every later refresh for good.
 * `cameraEvents`: also refresh on each shot (camera screens only; other stations ignore shots).
 */
export function useWorkflowData<T>(path: string | null, interval = 8_000, keepPreviousData = false, publicTopic?: string, timeoutMs = 60_000,
  cameraEvents = false) {
  const [result, setResult] = useState<{ path: string; dataPath?: string; data?: T; error?: string; pending?: boolean; at?: number }>();
  const refreshRef = useRef<() => void>(() => {});
  const refresh = useCallback(() => refreshRef.current(), []);
  const staffRealtime = useRealtimeClient();
  const realtime = publicTopic ? kioskPb : staffRealtime;

  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    let generation = 0;
    let inFlight = false;
    let queued = false;
    let debounce: number | undefined;
    const load = async () => {
      const request = ++generation;
      inFlight = true;
      setResult((current) => ({
        ...(current?.dataPath === path || keepPreviousData ? current : undefined),
        path, pending: true, error: undefined,
      }));
      const attempt = new AbortController();
      let timedOut = false;
      const timer = window.setTimeout(() => { timedOut = true; attempt.abort(); }, timeoutMs);
      const stopAttempt = () => attempt.abort();
      signal.addEventListener('abort', stopAttempt);
      try {
        const data = await (publicTopic ? kioskPb : pb).send<T>(
          workflowApi + path, { signal: attempt.signal, ...(publicTopic ? { cache: 'no-store' } : {}) },
        );
        if (!signal.aborted && request === generation) setResult({ path, dataPath: path, data, at: Date.now() });
      } catch (error) {
        if (!signal.aborted && request === generation) {
          console.error('Failed to refresh workflow data:', error);
          setResult((current) => ({
            ...current, path, pending: false, error: loadError(error, timedOut, timeoutMs),
          }));
        }
      } finally {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', stopAttempt);
        if (!signal.aborted && request === generation) {
          inFlight = false;
          if (queued) {
            queued = false;
            scheduleRefresh();
          }
        }
      }
    };
    refreshRef.current = () => {
      window.clearTimeout(debounce);
      void load();
    };
    const scheduleRefresh = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => {
        if (inFlight) queued = true;
        else refresh();
      }, 120);
    };
    void load();
    const stop = mountSubscription((listener) => realtime.realtime.subscribe(publicTopic || 'studioflow-workflow', listener), scheduleRefresh);
    const stopCamera = cameraEvents && !publicTopic
      ? mountSubscription((listener) => realtime.realtime.subscribe(CAMERA_TOPIC, listener), scheduleRefresh)
      : () => {};
    const timer = window.setInterval(scheduleRefresh, interval);
    window.addEventListener('focus', scheduleRefresh);
    return () => {
      controller.abort();
      refreshRef.current = () => {};
      window.clearTimeout(debounce);
      window.clearInterval(timer);
      window.removeEventListener('focus', scheduleRefresh);
      stop();
      stopCamera();
    };
  }, [path, interval, keepPreviousData, refresh, realtime, publicTopic, timeoutMs, cameraEvents]);

  const data = path !== null && (result?.dataPath === path || keepPreviousData) ? result?.data : undefined;
  const pending = path !== null && (result?.path !== path || !!result.pending);
  return {
    data,
    error: path !== null && result?.path === path ? result.error : undefined,
    loading: pending && data === undefined,
    refreshing: pending && data !== undefined,
    /** When the data last arrived (Date.now()), for "checked 5 s ago". */
    updatedAt: path !== null && result?.dataPath === path ? result.at : undefined,
    refresh,
  };
}
