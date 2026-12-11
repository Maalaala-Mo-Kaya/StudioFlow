import { useCallback, useEffect, useRef, useState } from 'react';
import { CAMERA_STAYED, isNoConnection, useWorkflowData, workflowError } from '../../hooks/useWorkflowData';
import { useToast } from '../../context/ToastContext';
import { cameraAction, setCameraShotType, type CameraStatus } from '../camera/cameraApi';
import { flushAutoSend, noteLinkStart } from '../camera/autoSend/registry';
import { currentShotType, noteShotType } from '../camera/shotTypes';

const storageKey = 'studioflow-camera-station';
const scanInterval = 4_000;
const scanTimeout = 20_000;

function savedStation() {
  try { return localStorage.getItem(storageKey) || ''; } catch { return ''; }
}

/**
 * The camera this photographer device controls. While the Photo Floor is open
 * the station is scanned every few seconds, so new shots reach the linked
 * client's folder almost immediately (the server also scans once a minute).
 */
export function useCameraLink() {
  const { toast } = useToast();
  const stationList = useWorkflowData<CameraStatus[]>('/camera', undefined, false, undefined, undefined, true);
  const { data: stations, refresh } = stationList;
  const [selectedId, setSelectedId] = useState(savedStation);
  const [live, setLive] = useState<CameraStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // The last camera check could not reach the server (Wi-Fi down): the camera can't change client now.
  const [offline, setOffline] = useState(false);
  const actionPending = useRef(false);
  const actionVersion = useRef(0);

  const listed = stations?.find((station) => station.id === selectedId) ?? null;
  const camera = live?.id === selectedId ? live : listed;

  const select = useCallback((id: string) => {
    if (actionPending.current) return;
    setSelectedId(id);
    setLive(null);
    setError('');
    try {
      if (id) localStorage.setItem(storageKey, id);
      else localStorage.removeItem(storageKey);
    } catch { /* per-device convenience only */ }
  }, []);

  const enabled = !!listed?.enabled;
  useEffect(() => {
    if (!selectedId || !enabled) return;
    let active = true;
    let scanning = false;
    const tick = async () => {
      if (actionPending.current || scanning) return;
      scanning = true;
      const version = actionVersion.current;
      // A scan that never answers would stop every later one (`scanning` stays set), so it has a limit.
      const abort = new AbortController();
      let timedOut = false;
      const limit = window.setTimeout(() => { timedOut = true; abort.abort(); }, scanTimeout);
      try {
        const status = await cameraAction(selectedId, 'scan', undefined, abort.signal);
        if (active && version === actionVersion.current) { setLive(status); setError(''); }
        if (active) setOffline(false);
      } catch (err) {
        if (active) setOffline(timedOut || isNoConnection(err));
        if (active && version === actionVersion.current) {
          setError(timedOut
            ? `The server did not answer the camera check within ${scanTimeout / 1000} s (server PC busy or Wi-Fi weak). New shots may be late; it keeps trying.`
            : !navigator.onLine ? 'This device is offline. Check the Wi-Fi: new shots can\'t reach the client until it is back.'
              : workflowError(err));
        }
      } finally {
        window.clearTimeout(limit);
        scanning = false;
      }
    };
    void tick();
    const timer = window.setInterval(tick, scanInterval);
    return () => { active = false; window.clearInterval(timer); };
  }, [selectedId, enabled]);

  const run = useCallback(async (action: 'start' | 'end' | 'claim-waiting' | 'scan', registration?: string, join?: boolean) => {
    if (!selectedId || actionPending.current) return false;
    actionPending.current = true;
    actionVersion.current++;
    setBusy(true);
    try {
      if (action === 'end') {
        // Ending (Return to Queue): the last shots on this laptop are filed first, so the
        // client never reaches the Chooser without them. Waits if they can't go.
        await flushAutoSend(selectedId);
      } else if (action === 'start') {
        // Calling the next client never waits on the last shots: each one still goes to the client it
        // was taken of when it is sent (the server files it by the time it was taken).
        try {
          await flushAutoSend(selectedId, 5_000);
        } catch {
          toast.warning('The last shots are still on this laptop. They will still go to the client they were taken of.');
        }
        noteLinkStart(selectedId);
      }
      setLive(await cameraAction(selectedId, action, registration, undefined, join));
      setError('');
      setOffline(false);
      refresh();
      return true;
    } catch (err) {
      if (isNoConnection(err)) {
        setOffline(true);
        toast.error(CAMERA_STAYED);
      } else toast.error('Camera import: ' + workflowError(err));
      return false;
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }, [selectedId, refresh, toast]);

  // The shot type: the camera's (saved on the server, so every device sees it).
  // A change made here is shown at once; the server's value is taken again once it has it.
  const localChange = useRef(0);
  const serverType = camera?.enabled ? camera.shotType ?? '' : null;
  useEffect(() => {
    if (serverType === null || Date.now() - localChange.current < 8_000) return;
    if (serverType !== currentShotType()) noteShotType(serverType);
  }, [serverType]);
  const setShotType = useCallback(async (code: string) => {
    localChange.current = Date.now();
    noteShotType(code);
    if (!selectedId || !enabled) return true;
    try {
      setLive(await setCameraShotType(selectedId, code));
      return true;
    } catch (err) {
      toast.error('Shot type: ' + workflowError(err));
      return false;
    }
  }, [selectedId, enabled, toast]);

  return {
    setShotType,
    stations: stations ?? [],
    stationList,
    selectedId: listed ? selectedId : '',
    select,
    camera: listed ? camera : null,
    error,
    /** The server can't be reached from here: the camera keeps its client until it can. */
    offline,
    busy,
    /** `join`: another camera is on this client too, and both shoot them. */
    linkClient: (registrationId: string, join?: boolean) => run('start', registrationId, join),
    unlinkClient: (registrationId?: string) => run('end', registrationId),
    claimWaiting: () => run('claim-waiting'),
  };
}
