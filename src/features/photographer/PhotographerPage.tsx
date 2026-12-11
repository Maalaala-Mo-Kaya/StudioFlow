import { DataFeedback } from '../../components/common/DataFeedback';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Aperture, ArrowRightLeft, Camera, CheckCircle2, Pause, Play, ChevronDown, ChevronUp, Images, ListChecks, Maximize2, Undo2, Volume2 } from 'lucide-react';
import { pb } from '../../db/pocketbase';
import { workflowApi, workflowError } from '../../hooks/useWorkflowData';
import { useClosePhotography } from '../workflow/useClosePhotography';
import { CourseBadge } from './components/CourseBadge';
import { clientDetail } from '../../utils/clientInfo';
import { Modal } from '../../components/common/Modal';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import { formatClientName, formatJobOrderNo, formatQueueNumber } from '../../utils/formatters';
import { usePhotographerQueue } from './usePhotographerQueue';
import { CopyPathButton } from '../../components/common/CopyPathButton';
import { BoughtDetails, FloorVisits, PhotographerQueueCard } from './components/PhotographerQueueCard';
import { PhotographerHistoryList } from './components/PhotographerHistoryList';
import { QueueFilters } from './components/QueueFilters';
import { DayFilter } from '../../components/common/DayFilter';
import { emptyQueueFilters, matchesQueueDay, matchesQueueFilters, queueFiltersActive, type QueueFilterValue } from './queueFilters';
import { CameraImportPanel, ShotFlowStatus } from './components/CameraImportPanel';
import { ShootGallery, type LocalReview } from './components/ShootGallery';
import { ReshootModal } from './components/ReshootModal';
import { MoveShotsModal } from './components/MoveShotsModal';
import { FloatingShots } from './components/FloatingShots';
import { FloatingShotsPrompt, type FloatingShot } from './components/FloatingShotsPrompt';
import { useCameraLink } from './useCameraLink';
import type { Registration } from '../../types';
import { playStudioChime } from '../../utils/audio';
import { StationLayout } from '../workflow/StationLayout';
import { StationTabs } from '../workflow/StationTabs';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { ShotMenuModal } from './components/ShotTypeBar';
import { shotTypeHistory, useCurrentShotType, useShotTypes } from '../camera/shotTypes';
import { typeAt } from '../camera/autoSend/typeHistory';
import { useAutoSend } from '../camera/autoSend/useAutoSend';
import { AutoSendStrip } from '../camera/autoSend/AutoSendStrip';

const onSetKey = 'studioflow-photo-floor-on-set';
/** Whether the camera setup panel is open on this laptop. */
const cameraOpenKey = 'studioflow-photo-floor-camera-open';

function savedOnSet(): { selected: string; open: string; paused: string } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(onSetKey) || '{}') as { selected?: unknown; open?: unknown; paused?: unknown };
    return {
      selected: typeof saved.selected === 'string' ? saved.selected : '',
      open: typeof saved.open === 'string' ? saved.open : '',
      paused: typeof saved.paused === 'string' ? saved.paused : '',
    };
  } catch {
    return { selected: '', open: '', paused: '' };
  }
}

/**
 * The Photo Floor. There is no Mark Done: the photographer finishes a client by selecting the next
 * one (their camera moves on; the client stays on the floor and may be shot again on any camera).
 * The Chooser closes the photography once the client has chosen ("Is the client done?").
 * - One camera per client: a client another camera is on shows who is shooting them and can't be selected.
 * - Check before sending: the current client's shots still to check on this laptop must be checked
 *   before moving to another client.
 * - Tabs: Waiting Queue (not shot on this camera yet), Shot here (this camera shot them; Select shoots
 *   them again), Completed Today (the Chooser marked them done).
 */
export const PhotographerPage: React.FC = () => {
  const {
    queue,
    photographyRecords,
    recentlyDone,
    loading,
    loadError,
    activeTab,
    setActiveTab,
    setSearchingDone,
    fetchLiveQueue,
    startPhotography,
  } = usePhotographerQueue();
  const user = useAuth().user;
  const userId = user?.id;
  const { toast } = useToast();
  const camera = useCameraLink();
  const autoSend = useAutoSend(camera.camera);
  const shotTypes = useShotTypes();
  // Check before sending: this laptop's shots are reviewed from the EOS folder, then sent.
  const clientName = useCallback((id: string) => {
    const reg = photographyRecords.find((record) => record.id === id);
    return reg ? formatClientName(reg) : 'another client';
  }, [photographyRecords]);
  const { review: localShots, decide, readLocal, clientAt } = autoSend;
  const checking = autoSend.status === 'running' && autoSend.reviewOn;
  const linkedClient = camera.camera?.enabled ? camera.camera.client?.id ?? '' : '';
  const localReview = useMemo<LocalReview | undefined>(() => (checking ? {
    shots: localShots, decide, read: readLocal, clientAt, clientName, linkedClient,
    typeAt: (time: number) => typeAt(shotTypeHistory(), time),
  } : undefined), [checking, localShots, decide, readLocal, clientAt, clientName, linkedClient]);
  /** Shots of a client still to check on this laptop. */
  const uncheckedOf = (id: string) => (checking ? autoSend.reviewCounts[id] ?? 0 : 0);
  const currentShotType = useCurrentShotType();
  const [shotMenuOpen, setShotMenuOpen] = useState(false);
  // Moving on while the current client still has shots to check here: check them first.
  const [checkFirst, setCheckFirst] = useState<{ registration: Registration; count: number }>();
  // Kept in this tab's sessionStorage, so a reload (or the page coming back after the Wi-Fi dropped)
  // keeps the on-set client selected and their popup open instead of dropping them into the queue.
  const [selectedWithoutCamera, setSelectedWithoutCamera] = useState(() => savedOnSet().selected);
  const [queueBusy, setQueueBusy] = useState(false);
  const queueActionPending = useRef(false);
  const station = camera.camera;
  const linkedId = station?.client?.id;
  // Sending paused: the client stays on set, the camera is linked to nobody (new shots wait on the
  // laptop) until Resume or another client is selected.
  const [pausedId, setPausedId] = useState(() => savedOnSet().paused);
  const selectedId = station?.enabled ? linkedId || pausedId : selectedWithoutCamera;
  const paused = !!station?.enabled && !linkedId && !!pausedId;
  const selected = queue.find((reg) => reg.id === selectedId);
  const selectedUnchecked = selected ? uncheckedOf(selected.id) : 0;
  // One queue (priority order). Clients this device's camera already shot (and kept photos of) are
  // marked Shot here; another camera's client can't be selected. A camera whose shots of the client
  // were all deleted didn't really shoot them.
  const shotHere = (reg: Registration) => !!station && (reg.floor_visits ?? [])
    .some((visit) => visit.camera === station.id && (visit.kept ?? visit.shots) > 0);
  const lockedClients = new Map(camera.stations
    .filter((entry) => entry.enabled && entry.client && entry.id !== station?.id)
    .map((entry) => [entry.client!.id, `${entry.photographerName || 'another photographer'} · ${entry.name}`]));
  const lockedBy = (reg: Registration) => lockedClients.get(reg.id) ?? '';
  const waiting = queue.filter((reg) => reg.id !== selectedId);
  // Find a client fast: search and school / level / course pickers (both tabs).
  const [find, setFind] = useState<QueueFilterValue>(emptyQueueFilters);
  const finding = queueFiltersActive(find);
  // Only the chosen day's clients (today by default): a number repeats every day, so yesterday's #77
  // must not turn up when today's #77 is searched. Filters, counts and the pickers follow the day.
  const dayWaiting = waiting.filter((reg) => matchesQueueDay(reg, find.day, 'queue'));
  const dayDone = recentlyDone.filter((reg) => matchesQueueDay(reg, find.day, 'history'));
  // Next up: the first in line of the day shown, not shot here yet and not on another camera (a leftover of
  // another day, hidden by the day filter, doesn't hold the mark where it can't be seen).
  const nextUpId = dayWaiting.find((reg) => !shotHere(reg) && !lockedBy(reg))?.id;
  // A typed search with nobody on the chosen day looks at every day, so any client can be found and
  // shot again.
  const searching = !!find.search.trim();
  useEffect(() => setSearchingDone(searching), [searching, setSearchingDone]);
  const matching = (list: Registration[]) => list.filter((reg) => matchesQueueFilters(reg, find));
  const waitingElsewhere = searching && !matching(dayWaiting).length;
  const doneElsewhere = searching && !matching(dayDone).length;
  const shownWaiting = matching(waitingElsewhere ? waiting : dayWaiting);
  const shownDone = matching(doneElsewhere ? recentlyDone : dayDone);
  const fromOtherDays = activeTab === 'queue' ? waitingElsewhere && shownWaiting.length > 0 : doneElsewhere && shownDone.length > 0;
  const otherDays = activeTab === 'queue' ? waiting.length - dayWaiting.length : recentlyDone.length - dayDone.length;
  const busy = queueBusy || camera.busy;
  // The on-set client's full card opens in a popup when they are selected. Closing it only hides the card:
  // the client stays selected (and the camera linked) until the next client is selected.
  const [onSetOpenId, setOnSetOpenId] = useState(() => savedOnSet().open);
  useEffect(() => {
    try {
      sessionStorage.setItem(onSetKey, JSON.stringify({ selected: selectedWithoutCamera, open: onSetOpenId, paused: pausedId }));
    } catch { /* per-tab convenience only */ }
  }, [selectedWithoutCamera, onSetOpenId, pausedId]);
  // The camera was linked to someone (here or on another device): no longer paused.
  // (Not the paused client still showing for a moment after the unlink: the camera's status lags.)
  useEffect(() => { if (linkedId && linkedId !== pausedId) setPausedId(''); }, [linkedId, pausedId]);
  // A saved client who has left the floor (the Chooser marked them done) is forgotten once the
  // queue has loaded without errors; a failed load (offline) keeps them.
  useEffect(() => {
    if (loading || loadError) return;
    const gone = (id: string) => !!id && !queue.some((reg) => reg.id === id);
    if (gone(selectedWithoutCamera)) setSelectedWithoutCamera('');
    if (gone(onSetOpenId)) setOnSetOpenId('');
    if (gone(pausedId)) setPausedId('');
  }, [loading, loadError, queue, selectedWithoutCamera, onSetOpenId, pausedId]);
  const onSetOpen = !!selected && onSetOpenId === selected.id;
  const closePhotography = useClosePhotography(() => void fetchLiveQueue());
  // The camera setup is a settings panel: folded away behind its toggle unless it needs attention.
  // Open the first time on a laptop (the Auto-send walk-through is in it); after that as left.
  const [cameraOpen, setCameraOpen] = useState(() => {
    try { const saved = localStorage.getItem(cameraOpenKey); return saved === null || saved === '1'; } catch { return true; }
  });
  const toggleCamera = () => setCameraOpen((open) => {
    try { localStorage.setItem(cameraOpenKey, open ? '0' : '1'); } catch { /* per device only */ }
    return !open;
  });
  const sendingHere = !!station?.enabled && !!selected && station.client?.id === selected.id;
  const [boughtOpen, setBoughtOpen] = useState(false);
  const [retaking, setRetaking] = useState<Registration>();
  const [joining, setJoining] = useState<Registration>();
  // Shots that went to the wrong client (the next one wasn't selected): moved to the one on set.
  const [moveOpen, setMoveOpen] = useState(false);
  const moveCandidates = useMemo(() => {
    const lastHere = (reg: Registration) => Math.max(0, ...(reg.floor_visits ?? [])
      .filter((visit) => visit.camera === station?.id).map((visit) => Date.parse(visit.at) || 0));
    return queue.filter((reg) => reg.id !== selectedId && (reg.floor_visits ?? []).some((visit) => (visit.kept ?? visit.shots) > 0))
      .sort((a, b) => lastHere(b) - lastHere(a));
  }, [queue, selectedId, station?.id]);

  const runQueueAction = async (action: () => Promise<void>) => {
    if (queueActionPending.current || camera.busy) return;
    queueActionPending.current = true;
    setQueueBusy(true);
    try {
      await action();
    } finally {
      queueActionPending.current = false;
      setQueueBusy(false);
    }
  };

  /** Leaving the current client: refused while their shots on this laptop still wait to be checked. */
  const mayLeave = () => {
    if (selected && selectedUnchecked) setCheckFirst({ registration: selected, count: selectedUnchecked });
    return !selectedUnchecked;
  };

  // Selecting the next client is how a client is finished here: the camera moves straight to them
  // (the server files the last shots to the previous client and records the visit).
  const selectClient = (reg: Registration) => {
    if (reg.id === selected?.id) { openShots(reg); return; }
    if (!mayLeave()) return;
    // Another camera is on them: shoot them too, once the photographer says so.
    if (station?.enabled && lockedBy(reg)) { setJoining(reg); return; }
    goOnSet(reg);
  };
  const goOnSet = (reg: Registration, join = false) => void runQueueAction(async () => {
    if (reg.status !== 'shooting' && !await startPhotography(reg)) return;
    await putOnSet(reg, join);
  });
  /** Links this camera to the client (or only selects them without a camera) and opens their shots. */
  const putOnSet = async (reg: Registration, join = false) => {
    if (station?.enabled) {
      if (!await camera.linkClient(reg.id, join || !!lockedBy(reg))) return;
    } else {
      setSelectedWithoutCamera(reg.id);
    }
    setOnSetOpenId(reg.id);
  };

  // Back to the queue at their place (the queue is ordered by queue number). Their shots stay in
  // their folder; Select on their card links the camera to them again.
  const returnToQueue = (reg: Registration) => {
    if (!mayLeave()) return;
    void runQueueAction(async () => {
      if (linkedId === reg.id && !await camera.unlinkClient(reg.id)) return;
      setSelectedWithoutCamera((id) => id === reg.id ? '' : id);
      setOnSetOpenId((id) => id === reg.id ? '' : id);
      setPausedId((id) => id === reg.id ? '' : id);
      toast.success(`${formatClientName(reg)} is back in the queue.`);
    });
  };

  // Pause sending: the camera sends this client's last shots and links to nobody; the client stays on
  // set. Shots taken meanwhile wait on the laptop (shown above the On set bar) for a client to be chosen.
  const pauseSending = (reg: Registration) => {
    if (!mayLeave()) return;
    void runQueueAction(async () => {
      if (!await camera.unlinkClient(reg.id)) return;
      setPausedId(reg.id);
      toast.success('Sending paused: new shots wait on this laptop until you resume or select a client.');
    });
  };
  const resumeSending = (reg: Registration) => void runQueueAction(async () => {
    if (!await camera.linkClient(reg.id, !!lockedBy(reg))) return;
    setPausedId('');
  });

  // The shots popup is where the camera works: closing it (×, Esc, outside) pauses sending, so a shot
  // taken with the popup closed waits on the laptop instead of landing on this client; Open shots
  // resumes sending to them.
  const closeShots = () => {
    setOnSetOpenId('');
    const reg = selected;
    if (!reg || !sendingHere) return;
    void runQueueAction(async () => {
      if (await camera.unlinkClient(reg.id)) setPausedId(reg.id);
    });
  };
  const openShots = (reg: Registration) => {
    setOnSetOpenId(reg.id);
    if (paused && pausedId === reg.id) resumeSending(reg);
  };

  // Shots with no client: still to check and taken while the camera had nobody, or (checking off)
  // refused by the server for that reason and held. A new one opens the prompt at once.
  const floatingReview = useMemo(() => (checking ? localShots.filter((shot) => !clientAt(shot.takenAt)) : []), [checking, localShots, clientAt]);
  const heldList = autoSend.state?.floating;
  const floatingShots = useMemo<FloatingShot[]>(() => [
    ...floatingReview.map((shot) => ({ key: shot.id, path: shot.path, name: shot.name, lastModified: shot.takenAt })),
    ...(checking ? [] : (heldList ?? []).map((shot) => ({ key: shot.path, path: shot.path, name: shot.name, lastModified: shot.lastModified }))),
  ], [floatingReview, heldList, checking]);
  const floatingKeys = floatingShots.map((shot) => shot.key).join('|');
  const [promptOpen, setPromptOpen] = useState(false);
  const seenFloating = useRef(new Set<string>());
  useEffect(() => {
    const keys = floatingKeys ? floatingKeys.split('|') : [];
    const fresh = keys.some((key) => !seenFloating.current.has(key));
    for (const key of keys) seenFloating.current.add(key);
    if (fresh) setPromptOpen(true);
    if (!keys.length) setPromptOpen(false);
  }, [floatingKeys]);

  // Send them to the client on set: link the camera to them first when sending is paused (a held or
  // chosen shot goes to the camera's client now), then send.
  const sendFloating = () => {
    const reg = selected;
    if (!reg) return;
    const review = floatingReview;
    void runQueueAction(async () => {
      if (linkedId !== reg.id) {
        if (!await camera.linkClient(reg.id, !!lockedBy(reg))) return;
        setPausedId('');
      }
      if (review.length) decide(review, { action: 'keep', forClient: reg.id });
      // Held shots go once the worker knows the new link (it hears it within a moment).
      if (!checking) window.setTimeout(() => autoSend.sendHeld(), linkedId === reg.id ? 0 : 1500);
      setPromptOpen(false);
      toast.success(`Sending ${floatingShots.length} shot${floatingShots.length === 1 ? '' : 's'} to ${formatClientName(reg)}.`);
    });
  };

  // Mark done: the camera sends the client's last shots and moves off them, then their photography is
  // closed (the same checks as the Chooser's "Done with photos"). They go to the Done list, where
  // they can be re-shot at any time until the order is released.
  const markDone = (reg: Registration) => {
    if (!mayLeave()) return;
    void runQueueAction(async () => {
      if (linkedId === reg.id && !await camera.unlinkClient(reg.id)) return;
      setOnSetOpenId((id) => id === reg.id ? '' : id);
      // Kept on set (sending paused) while closing: if it can't close, they don't vanish from the screen.
      if (station?.enabled) setPausedId(reg.id);
      // This laptop has just sent their last shots: it reports its own count for its camera, so the
      // server closes at once instead of waiting for the next heartbeat.
      const laptop = station?.enabled && autoSend.status === 'running' ? { station: station.id, held: autoSend.heldFor(reg.id) } : undefined;
      const closed = await closePhotography.close(reg.id, formatClientName(reg), true, laptop);
      if (closed) {
        setSelectedWithoutCamera((id) => id === reg.id ? '' : id);
        setPausedId((id) => id === reg.id ? '' : id);
      }
    });
  };

  // Re-shoot a finished client, at any time: they go straight on set on this camera.
  const reshoot = (reg: Registration) => {
    if (!mayLeave()) return;
    void runQueueAction(async () => {
      try {
        await pb.send(`${workflowApi}/shoot/${reg.id}/reshoot`, { method: 'POST', body: { reason: 'Re-shoot' }, requestKey: null });
      } catch (error) {
        toast.error(workflowError(error));
        return;
      }
      toast.success(`${formatClientName(reg)} is on set again for a re-shoot.`);
      setActiveTab('queue');
      await fetchLiveQueue();
      await putOnSet({ ...reg, status: 'shooting' });
    });
  };

  const emptyText = finding && (searching || dayWaiting.length) ? 'No client matches. Clear the search or filters.'
    : waiting.length && !dayWaiting.length ? 'Nobody numbered on this day. Pick another day or Show all days.'
    : selected ? 'Nobody else is waiting.' : 'Nobody is waiting for photos.';
  const sending = autoSend.status === 'running' || autoSend.status === 'other-tab';
  const cameraTone = !station ? 'border-neutral-500 text-neutral-400'
    : station.enabled && sending && !station.lastError && !autoSend.problem ? 'border-emerald-600 text-emerald-400' : 'border-amber-500 text-amber-300';
  const cameraLabel = !station ? 'Choose camera' : !station.enabled ? `${station.name} is off`
    : sending ? `${station.name} · Auto-send on` : `${station.name} · Auto-send off`;
  const packageName = (reg: Registration) => reg.package_snapshot?.name || reg.expand?.package?.name || '';
  const packageCode = (reg: Registration) => reg.package_snapshot?.code || reg.expand?.package?.code || '';

  return (
    <StationLayout title={<>Photographer <span className="text-gold">Session Queue</span></>}
      badge="Photo Floor" liveLabel="Live Queue" description="Manage clients waiting for photography." refresh={fetchLiveQueue}
      actions={<>
        {/* The camera is set up once per laptop: a toggle with its state, the panel only when opened. */}
        <button type="button" onClick={toggleCamera} aria-expanded={cameraOpen} aria-controls="photo-floor-camera"
          title="Camera and Auto-send setup for this laptop"
          className={`btn-tactile flex min-h-11 items-center gap-2 border bg-obsidian-2 px-4 text-xs font-black uppercase tracking-wide hover:border-gold focus-visible:outline-2 ${cameraTone}`}>
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current" />
          <Aperture className="size-4" aria-hidden="true" /> {cameraLabel}
          {cameraOpen ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
        </button>
        <button type="button" onClick={() => setShotMenuOpen(true)} disabled={!shotTypes.data}
          title="Choose the shot types on your menu (Delete is always there)"
          className="btn-tactile flex min-h-11 items-center gap-2 border border-line bg-obsidian-2 px-4 text-xs font-black uppercase tracking-wide text-gold hover:border-gold focus-visible:outline-2 disabled:opacity-50">
          <ListChecks className="size-4" aria-hidden="true" /> My shot menu
        </button>
        <button type="button" onClick={playStudioChime}
          className="btn-tactile flex min-h-11 items-center gap-2 border border-line bg-obsidian-2 px-4 text-xs font-black uppercase tracking-wide text-gold hover:border-gold focus-visible:outline-2">
          <Volume2 className="size-4" aria-hidden="true" /> Chime
        </button>
      </>}>
      {cameraOpen ? (
        <div id="photo-floor-camera">
          <CameraImportPanel link={camera} disabled={busy} autoSend={autoSend} />
        </div>
      ) : !station ? (
        // Folded away, but the laptop still needs its camera: say so, with the way to fix it.
        <p role="status" className="m-0 mb-3 flex flex-wrap items-center gap-2 border border-amber-500 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <Aperture className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">No camera is chosen on this laptop, so its shots are not sent to clients.</span>
          <button type="button" onClick={toggleCamera}
            className="btn-tactile min-h-9 bg-gold px-3 text-[11px] font-black uppercase tracking-wider text-on-gold cursor-pointer">Set up camera</button>
        </p>
      ) : !['running', 'other-tab', 'loading'].includes(autoSend.status) && (
        // Auto-send off, or the browser wants a click after a restart (Resume): the strip has the button.
        <div className="mb-3"><AutoSendStrip autoSend={autoSend} camera={camera.camera} /></div>
      )}
      <StationTabs label="Photo Floor lists" active={activeTab} onChange={setActiveTab} variant="underline"
        tabs={[
          { id: 'queue', label: 'Queue', count: dayWaiting.length },
          { id: 'history', label: 'Done', count: dayDone.length },
        ]}
        toolbar={(activeTab === 'queue' ? waiting.length : recentlyDone.length) > 0 && (
          <QueueFilters registrations={activeTab === 'queue' ? (waitingElsewhere ? waiting : dayWaiting) : (doneElsewhere ? recentlyDone : dayDone)} value={find} onChange={setFind}
            shown={activeTab === 'queue' ? shownWaiting.length : shownDone.length}
            total={activeTab === 'queue' ? (waitingElsewhere ? waiting : dayWaiting).length : (doneElsewhere ? recentlyDone : dayDone).length} inline />
        )}>
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
          <DayFilter id="photo-floor-day" value={find.day} onChange={(day) => setFind({ ...find, day })}
            label={activeTab === 'queue' ? 'Numbered' : 'Done'} />
          {fromOtherDays ? (
            <p role="status" className="m-0 text-xs font-bold text-neutral-700">Nothing on this day: showing matches from every day.</p>
          ) : otherDays > 0 && (
            <p role="status" className="m-0 text-xs font-bold text-neutral-700">
              {otherDays} more on other days ·{' '}
              <button type="button" onClick={() => setFind({ ...find, day: 'all' })}
                className="cursor-pointer font-black text-gold underline">Show all days</button>
            </p>
          )}
        </div>
        <DataFeedback refreshing={false} error={loadError} onRetry={fetchLiveQueue} className="p-3" />

        {activeTab === 'queue' && (loading ? (
          <DataFeedback loading loadingMessage="Loading the photography queue…" className="border-2 border-line bg-panel p-8 text-center" />
        ) : (!loadError || queue.length > 0) && <>
          {/* The queue first: one row that slides sideways, so the page itself doesn't scroll. */}
          <section aria-label="Queue">
            {shownWaiting.length > 0 ? (
              <div role="group" aria-label="Clients waiting, slide sideways for more" tabIndex={0}
                className="grid auto-cols-[minmax(13.5rem,15rem)] grid-flow-col gap-3 overflow-x-auto overscroll-x-contain snap-x pb-2 focus-visible:outline-2 focus-visible:outline-gold [&>article]:snap-start">
                {shownWaiting.map((reg) => <PhotographerQueueCard
                  key={reg.id}
                  registration={reg}
                  nextUp={reg.id === nextUpId}
                  shotHere={shotHere(reg)}
                  lockedBy={lockedBy(reg)}
                  compact
                  busy={busy}
                  onSelect={selectClient}
                />)}
              </div>
            ) : (
              <p className="m-0 border-2 border-dashed border-line bg-panel p-4 text-center text-sm text-neutral-600">{emptyText}</p>
            )}
          </section>

          {/* Shots taken with no client selected: shown, and sent on purpose to the client on set. */}
          <FloatingShots shots={floatingShots} read={readLocal} clientName={selected ? formatClientName(selected) : ''}
            busy={busy} onSend={sendFloating} onView={() => setPromptOpen(true)} />

          {/* On set: the client in front of the camera, one wide bar with everything needed now. */}
          {selected ? (
            <section aria-label={`On set: ${formatClientName(selected)}`} className="border-2 border-gold bg-obsidian p-3 text-white shadow-lux-gold sm:p-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <span className="bg-gold px-3 py-1.5 font-mono text-2xl font-black text-on-gold">{formatQueueNumber(selected.queue_number)}</span>
                <div className="min-w-0">
                  <p className="m-0 text-xl font-black uppercase leading-tight text-white wrap-break-word">{formatClientName(selected)}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-neutral-400">{formatJobOrderNo(selected.job_order_no)}</span>
                    <CourseBadge registration={selected} dark compact />
                  </div>
                </div>
                {packageName(selected) && (
                  <span className="inline-flex items-center gap-2 border-2 border-gold bg-gold px-2.5 py-1 text-sm font-black uppercase text-on-gold">
                    {packageCode(selected) && <span className="border border-on-gold/40 px-1.5 font-mono text-[11px]">{packageCode(selected)}</span>}
                    {packageName(selected)}
                  </span>
                )}
                <div className="ml-auto flex flex-wrap gap-2">
                  <button type="button" onClick={() => openShots(selected)}
                    title={paused ? 'Open the shots and resume sending to this client' : 'Open the shots'}
                    className="btn-tactile flex min-h-11 cursor-pointer items-center gap-1.5 border border-line bg-gold px-4 text-xs font-black uppercase tracking-wider text-on-gold">
                    <Maximize2 className="size-4" aria-hidden="true" /> Open shots
                  </button>
                  {station?.enabled && (paused ? (
                    <button type="button" disabled={busy} onClick={() => resumeSending(selected)}
                      title="Send new shots to this client again"
                      className="btn-tactile flex min-h-11 cursor-pointer items-center gap-1.5 border-2 border-amber-400 bg-amber-400 px-4 text-xs font-black uppercase tracking-wider text-obsidian disabled:opacity-50">
                      <Play className="size-4" aria-hidden="true" /> Resume sending
                    </button>
                  ) : (
                    <button type="button" disabled={busy} onClick={() => pauseSending(selected)}
                      title="Stop sending new shots to anyone: they wait on this laptop until you resume or select a client"
                      className="btn-tactile flex min-h-11 cursor-pointer items-center gap-1.5 border border-amber-500 bg-obsidian-2 px-3 text-xs font-black uppercase tracking-wider text-amber-300 hover:bg-amber-950 disabled:opacity-50">
                      <Pause className="size-4" aria-hidden="true" /> Pause sending
                    </button>
                  ))}
                  <button type="button" disabled={busy || closePhotography.closing} onClick={() => markDone(selected)}
                    title="Send the last shots, free the camera and mark this client done with photos"
                    className="btn-tactile flex min-h-11 cursor-pointer items-center gap-1.5 border-2 border-emerald-500 bg-obsidian-2 px-4 text-xs font-black uppercase tracking-wider text-emerald-300 hover:bg-emerald-950 disabled:cursor-default disabled:opacity-50">
                    <CheckCircle2 className="size-4" aria-hidden="true" /> {closePhotography.closing ? 'Finishing…' : 'Mark done'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => returnToQueue(selected)}
                    title="Stop sending shots to this client and put them back in the queue at their place"
                    className="btn-tactile flex min-h-11 cursor-pointer items-center gap-1.5 border border-neutral-700 bg-obsidian-2 px-3 text-xs font-black uppercase tracking-wider text-neutral-300 hover:border-gold disabled:cursor-default disabled:opacity-50">
                    <Undo2 className="size-4 text-gold" aria-hidden="true" /> Back to queue
                  </button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-neutral-800 pt-3 text-[11px]">
                {paused ? (
                  <span role="status" className="inline-flex items-center gap-2 border border-amber-500 px-2 py-1 font-mono font-black uppercase text-amber-300">
                    <Pause className="size-3.5" aria-hidden="true" /> Sending paused: new shots wait on this laptop
                  </span>
                ) : station?.enabled && station.client?.id === selected.id ? (
                  <span role="status" className="inline-flex min-w-0 items-center gap-2 border border-emerald-700 px-2 py-1 font-mono font-black uppercase text-emerald-400"
                    title={station.client.folder || undefined}>
                    <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-emerald-400 motion-safe:animate-status-pulse" />
                    {station.name} sending here{station.client.photoCount !== null && ` · ${station.client.photoCount} in folder`}
                  </span>
                ) : (
                  <span className="text-neutral-400">No camera is sending to this client.</span>
                )}
                <FloorVisits registration={selected} dark />
                <button type="button" onClick={() => setMoveOpen(true)}
                  title="The next client wasn't selected and their shots went to the previous client: move them here"
                  className="inline-flex items-center gap-1 font-black text-gold cursor-pointer hover:underline">
                  <ArrowRightLeft className="size-3.5" aria-hidden="true" /> Shots went to another client?
                </button>
                <button type="button" aria-expanded={boughtOpen} onClick={() => setBoughtOpen((open) => !open)}
                  className="ml-auto inline-flex items-center gap-1 font-black text-gold cursor-pointer hover:underline">
                  {boughtOpen ? 'Hide what was bought' : 'What was bought'}
                  {boughtOpen ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronDown className="size-3.5" aria-hidden="true" />}
                </button>
              </div>
              {station?.enabled && camera.offline && (
                <p role="alert" className="m-0 mt-2 border border-red-500 bg-obsidian-2 px-3 py-2 text-[11px] font-bold text-red-300">
                  No connection to StudioFlow (check the Wi-Fi). The camera stays on {formatClientName(selected)} until it is back:
                  {' '}shoot only them for now. New shots wait on this laptop and are sent when the connection returns.
                </p>
              )}
              {selectedUnchecked > 0 && (
                <p role="status" className="m-0 mt-2 border border-amber-500 bg-obsidian-2 px-3 py-2 text-[11px] font-bold text-amber-300">
                  {selectedUnchecked} new shot{selectedUnchecked === 1 ? '' : 's'} to check on this laptop. Check them before the next client or Mark done.
                </p>
              )}
              {boughtOpen && <div className="mt-2 border border-neutral-800 bg-obsidian-2 px-3 pb-2"><BoughtDetails registration={selected} dark /></div>}
            </section>
          ) : (
            <p className="m-0 flex items-center gap-3 border-2 border-dashed border-line bg-panel p-4 text-sm text-neutral-600">
              <Camera className="size-5 shrink-0 text-gold" aria-hidden="true" />
              {waiting.length ? 'Tap a client in the queue to put them on set.' : 'Nobody on set.'}
            </p>
          )}
        </>)}

        {onSetOpen && selected && (
          // The on-set popup is for the shots: a slim toolbar, then the gallery across the full width.
          // What the client bought is on the Selected card (Show what was bought).
          <Modal icon={Camera} size="full"
            // The package beside the name, so the photographer knows at a glance what to shoot (the name
            // it was sold under; the catalog's if older orders have no snapshot).
            title={<span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1.5">
              {formatClientName(selected)}
              {(selected.package_snapshot?.name || selected.expand?.package?.name) && (
                <span className="inline-flex items-center gap-2 border-2 border-gold bg-gold px-2.5 py-1 font-sans text-sm font-black uppercase tracking-wide text-on-gold shadow-lux-gold">
                  {(selected.package_snapshot?.code || selected.expand?.package?.code) && (
                    <span className="border border-on-gold/40 px-1.5 font-mono text-[11px]">{selected.package_snapshot?.code || selected.expand?.package?.code}</span>
                  )}
                  {selected.package_snapshot?.name || selected.expand?.package?.name}
                </span>
              )}
            </span>}
            onClose={closeShots}
            subtitle={<>On set · {formatJobOrderNo(selected.job_order_no)} · {formatQueueNumber(selected.queue_number)}
              {clientDetail(selected, true) && <> · <strong className="text-gold">{clientDetail(selected)}</strong>{clientDetail(selected, true) !== clientDetail(selected) && ` (${clientDetail(selected, true)})`}</>}</>}>
            <div className="flex flex-wrap items-center gap-2">
              {sendingHere ? (
                <span role="status" className="inline-flex min-h-10 items-center gap-2 border border-emerald-700 bg-obsidian-2 px-3 font-mono text-[11px] font-black uppercase tracking-wider text-emerald-400">
                  <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-emerald-400 motion-safe:animate-status-pulse" />
                  {station?.name} → sending shots here
                </span>
              ) : (
                <span className="text-[11px] text-neutral-600">No camera is sending to this client. Shot on a memory card? Use Add photos from card below.</span>
              )}
              <CopyPathButton registrationId={selected.id} className="min-h-10 px-3 text-[10px]" />
              <button type="button" onClick={() => setMoveOpen(true)}
                className="btn-tactile inline-flex min-h-10 items-center gap-1.5 border border-line px-3 text-[11px] font-black uppercase tracking-wider text-ink cursor-pointer hover:border-gold">
                <ArrowRightLeft className="size-4 text-gold" aria-hidden="true" /> Get shots from another client
              </button>
              <button type="button" disabled={busy || closePhotography.closing} onClick={() => markDone(selected)}
                className="btn-tactile ml-auto inline-flex min-h-10 items-center gap-1.5 border-2 border-emerald-600 px-3 text-[11px] font-black uppercase tracking-wider text-emerald-700 cursor-pointer disabled:opacity-50">
                <CheckCircle2 className="size-4" aria-hidden="true" /> {closePhotography.closing ? 'Finishing…' : 'Mark done'}
              </button>
            </div>
            <ShotFlowStatus link={camera} autoSend={autoSend} clientId={selected.id} disabled={busy} />
            <ShootGallery key={selected.id} registrationId={selected.id} listing={shotTypes.data} shotType={currentShotType}
              onShotType={(code) => void camera.setShotType(code)} onEditMenu={() => setShotMenuOpen(true)}
              stationId={station?.enabled ? station.id : ''} userId={userId ?? ''}
              isAdmin={user?.role === 'admin'}
              statusStrip={<AutoSendStrip autoSend={autoSend} camera={camera.camera} compact />} local={localReview} />
          </Modal>
        )}

        {/* COMPLETED: marked done today (here, or by the Chooser). */}
        {activeTab === 'history' && (loading && !recentlyDone.length
          ? <p role="status" className="text-sm text-neutral-600">Loading completed sessions…</p>
          : (recentlyDone.length > 0 || !loadError) && <>
            <PhotographerHistoryList recentlyDone={shownDone} busy={busy}
              admin={user?.role === 'admin'} onReshoot={reshoot}
              onPaidRetake={(registration) => setRetaking(registration)} />
          </>)}

        {checkFirst && (
          <Modal title="Check the new shots first" subtitle={formatClientName(checkFirst.registration)} icon={Images} size="md"
            onClose={() => setCheckFirst(undefined)}
            footer={<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setCheckFirst(undefined)}
                className="btn-tactile min-h-[46px] border border-line px-4 text-xs font-black uppercase tracking-wider text-ink">
                Later
              </button>
              <button type="button" onClick={() => { openShots(checkFirst.registration); setCheckFirst(undefined); }}
                className="btn-tactile min-h-[46px] bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold">
                Check them now
              </button>
            </div>}>
            <p className="m-0 text-sm text-ink">
              {checkFirst.count} new shot{checkFirst.count === 1 ? '' : 's'} of <strong>{formatClientName(checkFirst.registration)}</strong>
              {checkFirst.count === 1 ? ' is' : ' are'} still on this laptop. Keep, type or delete {checkFirst.count === 1 ? 'it' : 'each one'},
              then select the next client.
            </p>
          </Modal>
        )}

        {shotMenuOpen && shotTypes.data && (
          <ShotMenuModal listing={shotTypes.data} onSaved={shotTypes.refresh} onClose={() => setShotMenuOpen(false)} />
        )}

        {retaking && (
          <ReshootModal registration={retaking}
            onClose={() => setRetaking(undefined)} onDone={(reg, summary) => {
              setRetaking(undefined);
              setActiveTab('queue');
              void fetchLiveQueue();
              toast.success(`Retake started: ${formatClientName(reg)} is back with the photographers. ${summary}`);
            }} />
        )}
        {closePhotography.dialog}
        <ConfirmModal isOpen={!!joining} title="Another camera is on this client" confirmText="Shoot them too"
          message={joining && <><strong>{formatClientName(joining)}</strong> is being shot by {lockedBy(joining) || 'another photographer'}.
            If you shoot them too, the shots from both cameras go to this client.</>}
          onClose={() => setJoining(undefined)} onConfirm={() => { if (joining) goOnSet(joining, true); }} />
        {promptOpen && floatingShots.length > 0 && (
          <FloatingShotsPrompt shots={floatingShots} read={readLocal} targetName={selected ? formatClientName(selected) : ''}
            busy={busy} onSend={sendFloating} onClose={() => setPromptOpen(false)}
            onDelete={floatingReview.length === floatingShots.length ? () => { decide(floatingReview, { action: 'delete' }); setPromptOpen(false); } : undefined} />
        )}
        {moveOpen && selected && (
          <MoveShotsModal target={selected} candidates={moveCandidates} stationId={station?.enabled ? station.id : ''} onClose={() => setMoveOpen(false)}
            onMoved={() => { setMoveOpen(false); void fetchLiveQueue(); }} />
        )}
      </StationTabs>
    </StationLayout>
  );
};
