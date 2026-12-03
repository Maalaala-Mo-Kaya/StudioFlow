import { DataFeedback } from '../../components/common/DataFeedback';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Aperture, Camera, CheckCircle2, ChevronDown, ChevronUp, FolderInput, Images, ListChecks, Maximize2, Undo2, Users, Volume2 } from 'lucide-react';
import { CourseBadge } from './components/CourseBadge';
import { clientDetail } from '../../utils/clientInfo';
import { Modal } from '../../components/common/Modal';
import { formatClientName, formatJobOrderNo, formatQueueNumber } from '../../utils/formatters';
import { usePhotographerQueue } from './usePhotographerQueue';
import { CopyPathButton } from '../../components/common/CopyPathButton';
import { BoughtDetails, FloorVisits, PhotographerQueueCard } from './components/PhotographerQueueCard';
import { PhotographerHistoryList } from './components/PhotographerHistoryList';
import { QueueFilters } from './components/QueueFilters';
import { emptyQueueFilters, matchesQueueFilters, queueFiltersActive, type QueueFilterValue } from './queueFilters';
import { CameraImportPanel, ShotFlowStatus } from './components/CameraImportPanel';
import { ShootGallery, type LocalReview } from './components/ShootGallery';
import { ReshootModal } from './components/ReshootModal';
import { useCameraLink } from './useCameraLink';
import type { CameraStatus } from '../camera/cameraApi';
import type { PhotographyTask, Registration } from '../../types';
import { playStudioChime } from '../../utils/audio';
import { StationLayout } from '../workflow/StationLayout';
import { StationClientQueue } from '../workflow/StationClientQueue';
import { StationTabs } from '../workflow/StationTabs';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { workflowError } from '../../hooks/useWorkflowData';
import { activePhotographyTasks, photographyAction, photographyStatus } from './photographyTasks';
import { PhotographyProgress } from './components/PhotographyProgress';
import { ShotMenuModal } from './components/ShotTypeBar';
import { shotTypeHistory, useCurrentShotType, useShotTypes } from '../camera/shotTypes';
import { typeAt } from '../camera/autoSend/typeHistory';
import { useAutoSend } from '../camera/autoSend/useAutoSend';
import { AutoSendStrip } from '../camera/autoSend/AutoSendStrip';
import { flushAutoSend, noteLinkStart } from '../camera/autoSend/registry';

function SessionActions({ registration, station, photographerId, busy, onStart, onFinish }: {
  registration: Registration;
  station: ReturnType<typeof useCameraLink>['camera'];
  photographerId?: string;
  busy: boolean;
  onStart: (reg: Registration, task: PhotographyTask) => void;
  onFinish: (reg: Registration, task: PhotographyTask) => void;
}) {
  return <PhotographyProgress registration={registration} action={(task) => {
    if (!photographerId || task.status === 'completed' || (task.photographerId && task.photographerId !== photographerId)) return null;
    const linkedHere = station?.enabled && registration.id === station.client?.id && station.taskId === task.id && station.photographerId === photographerId;
    return <button type="button" disabled={busy || !!task.finishingAt || (!linkedHere && !!station?.client)}
      className="btn-tactile mt-1 min-h-10 border border-line bg-gold px-3 font-bold text-on-gold disabled:opacity-50"
      onClick={() => linkedHere ? onFinish(registration, task) : onStart(registration, task)}>
      {task.finishingAt ? 'Syncing photos…' : linkedHere ? 'Mark Done' : `Select · ${task.name}`}
    </button>;
  }} />;
}

const onSetKey = 'studioflow-photo-floor-on-set';

function savedOnSet(): { selected: string; open: string } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(onSetKey) || '{}') as { selected?: unknown; open?: unknown };
    return {
      selected: typeof saved.selected === 'string' ? saved.selected : '',
      open: typeof saved.open === 'string' ? saved.open : '',
    };
  } catch {
    return { selected: '', open: '' };
  }
}

export const PhotographerPage: React.FC = () => {
  const {
    queue,
    photographyRecords,
    recentlyDone,
    loading,
    refreshing,
    loadError,
    activeTab,
    setActiveTab,
    fetchLiveQueue,
    startPhotography,
    handleMarkDone,
  } = usePhotographerQueue();
  const user = useAuth().user;
  const userId = user?.id;
  const photographerId = user?.role === 'photographer' ? user.id : undefined;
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
  const localReview = useMemo<LocalReview | undefined>(() => (autoSend.status === 'running' && autoSend.reviewOn ? {
    shots: localShots, decide, read: readLocal, clientAt, clientName,
    typeAt: (time: number) => typeAt(shotTypeHistory(), time),
  } : undefined), [autoSend.status, autoSend.reviewOn, localShots, decide, readLocal, clientAt, clientName]);
  const currentShotType = useCurrentShotType();
  const [shotMenuOpen, setShotMenuOpen] = useState(false);
  // New shots of the on-set client this device hasn't reviewed yet (from the shoot gallery).
  const [pendingReview, setPendingReview] = useState({ id: '', count: 0 });
  const [reviewCheck, setReviewCheck] = useState<{ registration: Registration; count: number; proceed: () => void }>();
  // Kept in this tab's sessionStorage, so a reload (or the page coming back after the Wi-Fi dropped)
  // keeps the on-set client selected and their popup open instead of dropping them into the queue.
  const [selectedWithoutCamera, setSelectedWithoutCamera] = useState(() => savedOnSet().selected);
  const [queueBusy, setQueueBusy] = useState(false);
  const queueActionPending = useRef(false);
  const station = camera.camera;
  const linkedId = !station?.taskId || station.photographerId === userId ? station?.client?.id : undefined;
  const selectedId = station?.enabled ? linkedId : selectedWithoutCamera;
  const selected = queue.find((reg) => reg.id === selectedId);
  const selectedTask = selected && activePhotographyTasks(selected).find((task) => task.id === station?.taskId && task.photographerId === userId);
  // Clients this device's camera already shot go after the rest (they wait for another camera), so
  // each station sees first who it still has to shoot.
  const shotHere = (reg: Registration) => !!station && (reg.floor_visits ?? []).some((visit) => visit.camera === station.id);
  const waiting = queue.filter((reg) => reg.id !== selectedId);
  const unselected = [...waiting.filter((reg) => !shotHere(reg)), ...waiting.filter(shotHere)];
  // Find a client fast: search and school / level / course pickers (Waiting Queue and Completed Today).
  const [find, setFind] = useState<QueueFilterValue>(emptyQueueFilters);
  const finding = queueFiltersActive(find);
  const shownUnselected = unselected.filter((reg) => matchesQueueFilters(reg, find));
  const shownDone = recentlyDone.filter((reg) => matchesQueueFilters(reg, find));
  const busy = queueBusy || camera.busy;
  // The on-set client's full card opens in a popup when they are selected. Closing it only hides the card:
  // the client stays selected (and the camera linked) until Mark Done.
  const [onSetOpenId, setOnSetOpenId] = useState(() => savedOnSet().open);
  useEffect(() => {
    try {
      sessionStorage.setItem(onSetKey, JSON.stringify({ selected: selectedWithoutCamera, open: onSetOpenId }));
    } catch { /* per-tab convenience only */ }
  }, [selectedWithoutCamera, onSetOpenId]);
  // A saved client who has left the floor (done, or finished on another device) is forgotten once the
  // queue has loaded without errors; a failed load (offline) keeps them.
  useEffect(() => {
    if (loading || loadError) return;
    const gone = (id: string) => !!id && !queue.some((reg) => reg.id === id);
    if (gone(selectedWithoutCamera)) setSelectedWithoutCamera('');
    if (gone(onSetOpenId)) setOnSetOpenId('');
  }, [loading, loadError, queue, selectedWithoutCamera, onSetOpenId]);
  const onSetOpen = !!selected && onSetOpenId === selected.id;
  const sendingHere = !!station?.enabled && !!selected && station.client?.id === selected.id;
  const [boughtOpen, setBoughtOpen] = useState(false);
  const [reshooting, setReshooting] = useState<{ registration: Registration; task?: PhotographyTask; paid?: boolean }>();
  const finishing = useRef(new Map<string, string>());
  useEffect(() => {
    for (const [registration, taskId] of finishing.current) {
      const reg = photographyRecords.find((record) => record.id === registration);
      const task = reg && activePhotographyTasks(reg).find((entry) => entry.id === taskId);
      if (!reg || task?.status !== 'completed') continue;
      finishing.current.delete(registration);
      toast.success(photographyStatus(reg) === 'Photography Officially Done'
        ? 'Photography Officially Done. The client is ready for Photo Chooser.'
        : 'Your session is complete. The client is waiting for the remaining sessions.');
    }
  }, [photographyRecords, toast]);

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

  const selectClient = (reg: Registration) => runQueueAction(async () => {
    if (reg.status !== 'shooting' && !await startPhotography(reg)) return;
    if (station?.enabled) {
      await camera.linkClient(reg.id);
    } else {
      setSelectedWithoutCamera(reg.id);
    }
    setOnSetOpenId(reg.id);
  });

  const canFinishSelected = selected?.status === 'shooting';

  // Single-session clients: several photographers may shoot the same client at once, each on their
  // own camera. Mark Done while another camera is still linked to the client asks first: leave the
  // client on the floor for the others, or finish them (the server then files the other cameras'
  // last shots and unlinks them).
  const [doneCheck, setDoneCheck] = useState<{ registration: Registration; others: CameraStatus[]; lastCamera: boolean }>();
  const finishClient = (reg: Registration) => runQueueAction(async () => {
    if (selected?.id !== reg.id || !canFinishSelected) return;
    if (linkedId === reg.id && !await camera.unlinkClient(reg.id)) return;
    if (await handleMarkDone(reg)) {
      setSelectedWithoutCamera((id) => id === reg.id ? '' : id);
      setOnSetOpenId((id) => id === reg.id ? '' : id);
    }
  });
  // With more than one camera turned on, Mark Done also asks when no other camera is linked yet: a
  // client often goes from one camera (solo) to the next (group), so finishing must be a choice.
  // Mark Done while new shots still wait for their type asks first: review them, or finish anyway
  // (they keep the type they arrived with).
  const onSetId = selected?.id ?? '';
  const onPendingReview = (count: number) => {
    setPendingReview((current) => current.id === onSetId && current.count === count ? current : { id: onSetId, count });
  };
  const askReviewed = (reg: Registration, proceed: () => void) => {
    const count = pendingReview.id === reg.id ? pendingReview.count : 0;
    if (count) setReviewCheck({ registration: reg, count, proceed });
    else proceed();
  };
  const markDone = (reg: Registration) => askReviewed(reg, () => markDoneNow(reg));
  const finishTaskChecked = (reg: Registration, task: PhotographyTask) => askReviewed(reg, () => void finishTask(reg, task));
  const markDoneNow = (reg: Registration) => {
    const others = camera.stations.filter((entry) => entry.client?.id === reg.id && !entry.taskId && entry.id !== station?.id);
    const otherCameras = camera.stations.filter((entry) => entry.enabled && entry.id !== station?.id);
    // Every other camera already shot this client: this is most likely the last stop.
    const visits = reg.floor_visits ?? [];
    const lastCamera = otherCameras.every((entry) => visits.some((visit) => visit.camera === entry.id));
    if (others.length || otherCameras.length) setDoneCheck({ registration: reg, others, lastCamera });
    else void finishClient(reg);
  };
  const leaveForOthers = (reg: Registration, others: CameraStatus[]) => runQueueAction(async () => {
    if (linkedId === reg.id && !await camera.unlinkClient(reg.id)) return;
    setSelectedWithoutCamera((id) => id === reg.id ? '' : id);
    setOnSetOpenId((id) => id === reg.id ? '' : id);
    const who = others.map((entry) => entry.photographerName || entry.name).join(', ');
    toast.success(`Your camera is free. ${formatClientName(reg)} stays on the Photo Floor for ${who || 'the next camera'}.`);
  });

  // Back to the queue at their place (the queue is ordered by queue number). Their shots stay in
  // their folder; Select on their card links the camera to them again.
  const returnToQueue = (reg: Registration) => runQueueAction(async () => {
    if (linkedId === reg.id && !await camera.unlinkClient(reg.id)) return;
    setSelectedWithoutCamera((id) => id === reg.id ? '' : id);
    setOnSetOpenId((id) => id === reg.id ? '' : id);
    toast.success(`${formatClientName(reg)} is back in the queue.`);
  });

  const startTask = (reg: Registration, task: PhotographyTask) => runQueueAction(async () => {
    if (!station?.enabled) {
      toast.error('Choose an enabled camera under Camera Auto-Import.');
      return;
    }
    try {
      // This laptop's last shots go to the client they were taken of (the server files each by the
      // time it was taken), so starting the next session never waits on them for long.
      try {
        await flushAutoSend(station.id, 5_000);
      } catch {
        toast.warning('The last shots are still on this laptop. They will still go to the client they were taken of.');
      }
      noteLinkStart(station.id);
      await photographyAction(reg.id, 'start', { taskId: task.id, cameraId: station.id });
      setOnSetOpenId(reg.id);
      playStudioChime();
      await camera.sync();
    } catch (error) {
      toast.error(workflowError(error));
    } finally {
      void fetchLiveQueue();
    }
  });

  const finishTask = (reg: Registration, task: PhotographyTask) => runQueueAction(async () => {
    if (selected?.id !== reg.id || selectedTask?.id !== task.id || !canFinishSelected) return;
    try {
      await flushAutoSend(station?.id);
      const result = await photographyAction(reg.id, 'done', { taskId: task.id });
      if (result.syncing) {
        finishing.current.set(reg.id, task.id);
        toast.success('Finishing your session. The camera stays linked while photos sync.');
        await camera.sync();
      }
    } catch (error) {
      toast.error(workflowError(error));
    } finally {
      void fetchLiveQueue();
    }
  });

  return (
    <StationLayout title={<>Photographer <span className="text-gold">Session Queue</span></>}
      badge="Photo Floor" liveLabel="Live Queue" description="Manage clients waiting for photography." refresh={fetchLiveQueue}
      actions={<><button type="button" onClick={() => setShotMenuOpen(true)} disabled={!shotTypes.data}
        title="Choose the shot types on your menu (Delete is always there)"
        className="btn-tactile flex min-h-11 items-center gap-2 border border-line bg-obsidian-2 px-4 text-xs font-black uppercase tracking-wide text-gold hover:border-gold focus-visible:outline-2 disabled:opacity-50">
        <ListChecks className="size-4" aria-hidden="true" /> My shot menu
      </button><button type="button" onClick={playStudioChime}
        className="btn-tactile flex min-h-11 items-center gap-2 border border-line bg-obsidian-2 px-4 text-xs font-black uppercase tracking-wide text-gold hover:border-gold focus-visible:outline-2">
        <Volume2 className="size-4" aria-hidden="true" /> Chime
      </button></>}>
      <StationTabs label="Photography queue views" active={activeTab} onChange={setActiveTab} tabs={[
        { id: 'queue', label: 'Waiting Queue', count: queue.length },
        { id: 'history', label: 'Completed Today', count: recentlyDone.length },
      ]}>
        <DataFeedback refreshing={refreshing} error={loadError} onRetry={fetchLiveQueue} className="p-3" />
        {activeTab === 'queue' && <CameraImportPanel link={camera} disabled={busy} autoSend={autoSend} />}

        {activeTab === 'queue' && (
          <div className="animate-enter-delay-1">
            {loading ? (
              <DataFeedback loading loadingMessage="Loading the photography queue…"
                className="border-2 border-line bg-panel p-12 text-center" />
            ) : (!loadError || queue.length > 0) && (
              <StationClientQueue
                placeholderIcon={<Camera className="size-7 text-gold" aria-hidden="true" />}
                empty={finding && unselected.length ? 'No client in the queue matches. Clear the search or filters.'
                  : selected ? 'No other clients in the queue.' : 'The studio floor queue is clear.'}
                narrow
                totalUnselected={unselected.length}
                tools={unselected.length > 0 && (
                  <QueueFilters registrations={unselected} value={find} onChange={setFind}
                    shown={shownUnselected.length} total={unselected.length} />
                )}
                selected={selected && (
                  <div className="border-2 border-gold bg-obsidian p-4 space-y-3 shadow-lux-gold">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-mono text-[10px] font-black uppercase tracking-widest text-gold">On set · {formatQueueNumber(selected.queue_number)}</p>
                        <p className="mt-0.5 text-lg font-black uppercase leading-snug text-white wrap-break-word">{formatClientName(selected)}</p>
                        <p className="font-mono text-[11px] text-neutral-400">{formatJobOrderNo(selected.job_order_no)}</p>
                        {selectedTask && <p className="mt-1 text-xs font-bold text-gold">{selectedTask.name}</p>}
                        <div className="mt-2"><CourseBadge registration={selected} dark /></div>
                      </div>
                      {station?.enabled && (
                        <span className="inline-flex shrink-0 items-center gap-1 border border-emerald-700 px-1.5 py-0.5 font-mono text-[9px] font-black uppercase text-emerald-400">
                          <Aperture className="size-3" aria-hidden="true" /> {station.name}
                        </span>
                      )}
                    </div>
                    {station?.enabled && station.client?.id === selected.id && (
                      <div role="status" className="border border-emerald-700 bg-obsidian-2 px-3 py-2 font-mono text-[11px] text-emerald-400 min-w-0">
                        <p className="m-0 flex items-center gap-2 font-black uppercase tracking-wider">
                          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-emerald-400 motion-safe:animate-status-pulse" />
                          Sending shots to this client
                          {station.client.photoCount !== null && <span className="ml-auto text-white">{station.client.photoCount} in folder</span>}
                        </p>
                        {station.client.folder && (
                          <p className="m-0 mt-1 flex items-center gap-1.5 text-neutral-400 min-w-0">
                            <FolderInput className="size-3 shrink-0 text-emerald-400" aria-hidden="true" />
                            <span className="truncate" title={station.client.folder}>{station.client.folder}</span>
                          </p>
                        )}
                      </div>
                    )}
                    <FloorVisits registration={selected} dark />
                    <div className="border border-neutral-800 bg-obsidian-2 px-3 py-2">
                      <button type="button" aria-expanded={boughtOpen} onClick={() => setBoughtOpen((open) => !open)}
                        className="flex w-full items-center justify-between gap-2 font-mono text-[11px] font-black uppercase tracking-wider text-gold cursor-pointer">
                        <span className="min-w-0 truncate">
                          {boughtOpen ? 'Hide' : 'Show'} what was bought
                          <span className="ml-2 text-neutral-400">{selected.expand?.package?.name || 'Pictorial package'}</span>
                        </span>
                        {boughtOpen ? <ChevronUp className="size-4 shrink-0" aria-hidden="true" /> : <ChevronDown className="size-4 shrink-0" aria-hidden="true" />}
                      </button>
                      {boughtOpen && <BoughtDetails registration={selected} dark />}
                    </div>
                    <div className={`grid gap-2.5 ${selectedTask ? 'grid-cols-2' : 'grid-cols-3'}`}>
                      <button type="button" onClick={() => setOnSetOpenId(selected.id)}
                        className="btn-tactile flex min-h-[46px] cursor-pointer items-center justify-center gap-1.5 border border-line bg-obsidian-2 text-xs font-black uppercase tracking-wider text-white hover:border-gold">
                        <Maximize2 className="size-4 text-gold" aria-hidden="true" /> Open
                      </button>
                      {!selectedTask && (
                        <button type="button" disabled={busy} onClick={() => returnToQueue(selected)}
                          title="Stop sending shots to this client and put them back in the queue at their place"
                          className="btn-tactile flex min-h-[46px] cursor-pointer items-center justify-center gap-1.5 border border-line bg-obsidian-2 text-xs font-black uppercase tracking-wider text-white hover:border-gold disabled:cursor-default disabled:opacity-50">
                          <Undo2 className="size-4 text-gold" aria-hidden="true" /> Return to Queue
                        </button>
                      )}
                      <button type="button" disabled={busy || !canFinishSelected || !!selectedTask?.finishingAt || (!!activePhotographyTasks(selected).length && !selectedTask)}
                        onClick={() => selectedTask ? finishTaskChecked(selected, selectedTask) : markDone(selected)}
                        className="btn-tactile flex min-h-[46px] cursor-pointer items-center justify-center gap-1.5 border border-line bg-gold text-xs font-black uppercase tracking-wider text-on-gold disabled:cursor-default disabled:opacity-50">
                        <CheckCircle2 className="size-4 stroke-[2.5]" aria-hidden="true" /> {selectedTask?.finishingAt ? 'Syncing photos…' : 'Mark Done'}
                      </button>
                    </div>
                  </div>
                )}
                unselected={shownUnselected.map((reg) => <PhotographerQueueCard
                  key={reg.id}
                  registration={reg}
                  nextUp={reg.id === unselected[0]?.id && !shotHere(reg)}
                  shotHere={shotHere(reg)}
                  compact
                  busy={busy}
                  onSelect={selectClient}
                  sessionActions={activePhotographyTasks(reg).length > 0 ? <SessionActions registration={reg} station={station}
                    photographerId={photographerId} busy={busy} onStart={startTask} onFinish={finishTaskChecked} /> : undefined}
                />)}
              />
            )}
          </div>
        )}

        {onSetOpen && selected && (
          // The on-set popup is for the shots: a slim toolbar, then the gallery across the full width.
          // What the client bought is on the Selected card (Show what was bought).
          <Modal title={formatClientName(selected)} icon={Camera} size="full"
            onClose={() => setOnSetOpenId('')}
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
              {!activePhotographyTasks(selected).length && (
                <button type="button" disabled={busy || !canFinishSelected} onClick={() => markDone(selected)}
                  className="btn-tactile ml-auto inline-flex min-h-10 cursor-pointer items-center gap-1.5 border border-line bg-gold px-4 text-xs font-black uppercase tracking-wider text-on-gold disabled:cursor-default disabled:opacity-50">
                  <CheckCircle2 className="size-4 stroke-[2.5]" aria-hidden="true" /> Mark Done
                </button>
              )}
            </div>
            {activePhotographyTasks(selected).length > 0 && (
              <div className="mt-3">
                <SessionActions registration={selected} station={station} photographerId={photographerId} busy={busy}
                  onStart={startTask} onFinish={finishTaskChecked} />
              </div>
            )}
            <ShotFlowStatus link={camera} autoSend={autoSend} clientId={selected.id} disabled={busy} />
            <ShootGallery key={selected.id} registrationId={selected.id} listing={shotTypes.data} shotType={currentShotType}
              onShotType={(code) => void camera.setShotType(code)} onEditMenu={() => setShotMenuOpen(true)}
              onPendingChange={onPendingReview} stationId={station?.enabled ? station.id : ''} userId={userId ?? ''}
              isAdmin={user?.role === 'admin'}
              statusStrip={<AutoSendStrip autoSend={autoSend} camera={camera.camera} compact />} local={localReview} />
          </Modal>
        )}

        {/* COMPLETED SHOOTS HISTORY */}
        {activeTab === 'history' && (loading && !recentlyDone.length
          ? <p role="status" className="text-sm text-neutral-600">Loading completed sessions…</p>
          : (recentlyDone.length > 0 || !loadError) && <>
            {recentlyDone.length > 0 && (
              <QueueFilters registrations={recentlyDone} value={find} onChange={setFind}
                shown={shownDone.length} total={recentlyDone.length} />
            )}
            <PhotographerHistoryList recentlyDone={shownDone} busy={busy}
            admin={user?.role === 'admin'}
            onReshoot={(registration, task) => setReshooting({ registration, task })}
            onPaidRetake={(registration) => setReshooting({ registration, paid: true })} />
          </>)}

        {doneCheck && (
          <Modal title={doneCheck.others.length ? 'Others are still shooting' : 'Next camera or finish?'}
            subtitle={formatClientName(doneCheck.registration)} icon={Users} size="md"
            busy={busy} onClose={() => setDoneCheck(undefined)}
            footer={<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" disabled={busy} onClick={() => { const { registration } = doneCheck; setDoneCheck(undefined); void finishClient(registration); }}
                className={`btn-tactile min-h-[46px] px-4 text-xs font-black uppercase tracking-wider disabled:opacity-50 ${!doneCheck.others.length && doneCheck.lastCamera
                  ? 'bg-gold text-on-gold' : 'border border-line text-ink'}`}>
                {doneCheck.others.length ? 'Finish anyway' : 'Finish → Photo Chooser'}
              </button>
              <button type="button" disabled={busy} onClick={() => { const { registration, others } = doneCheck; setDoneCheck(undefined); void leaveForOthers(registration, others); }}
                className={`btn-tactile min-h-[46px] px-5 text-xs font-black uppercase tracking-wider disabled:opacity-50 ${doneCheck.others.length || !doneCheck.lastCamera
                  ? 'bg-gold text-on-gold' : 'border border-gold text-gold'}`}>
                {doneCheck.others.length ? 'Leave them on the floor' : 'Send to next camera'}
              </button>
            </div>}>
            {doneCheck.others.length ? (
              <div className="space-y-3 text-sm text-ink">
                <p className="m-0">Another camera is still linked to this client:</p>
                <ul className="m-0 space-y-1 pl-4 list-disc">
                  {doneCheck.others.map((entry) => (
                    <li key={entry.id}><strong>{entry.name}</strong>{entry.photographerName && <> · {entry.photographerName}</>}</li>
                  ))}
                </ul>
                <p className="m-0"><strong>Leave them on the floor:</strong> your camera is freed and the client stays on the Photo Floor, so the others keep shooting. Whoever finishes last presses Mark Done.</p>
                <p className="m-0 text-neutral-600"><strong>Finish anyway:</strong> the client goes to the Photo Chooser now. The other cameras send their last shots to this client and are unlinked.</p>
              </div>
            ) : (
              <div className="space-y-3 text-sm text-ink">
                <p className="m-0">Is <strong>{formatClientName(doneCheck.registration)}</strong> going to another camera next (for example a group picture)?</p>
                {(doneCheck.registration.floor_visits ?? []).length > 0 && (
                  <div className="space-y-1">
                    <p className="m-0 text-xs font-bold text-neutral-600">Already shot at:</p>
                    <FloorVisits registration={doneCheck.registration} />
                  </div>
                )}
                {doneCheck.lastCamera && (
                  <p className="m-0 text-xs font-bold text-emerald-700">Every other camera has already shot this client, so this is probably the last stop.</p>
                )}
                <p className="m-0"><strong>Send to next camera:</strong> your camera is freed and the client stays on the Photo Floor. The next photographer calls them and presses Mark Done when they finish.</p>
                <p className="m-0 text-neutral-600"><strong>Finish → Photo Chooser:</strong> this was the last camera. The client goes to the Photo Chooser.</p>
              </div>
            )}
          </Modal>
        )}

        {reviewCheck && (
          <Modal title="New shots not reviewed yet" subtitle={formatClientName(reviewCheck.registration)} icon={Images} size="md"
            onClose={() => setReviewCheck(undefined)}
            footer={<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => {
                const { proceed, registration } = reviewCheck;
                setReviewCheck(undefined);
                // Shots still on this laptop: kept as they are (sent with the type they were taken with).
                const left = localShots.filter((shot) => clientAt(shot.takenAt) === registration.id);
                if (left.length) decide(left, { action: 'keep' });
                proceed();
              }}
                className="btn-tactile min-h-[46px] border border-line px-4 text-xs font-black uppercase tracking-wider text-ink">
                Mark Done anyway
              </button>
              <button type="button" onClick={() => { setOnSetOpenId(reviewCheck.registration.id); setReviewCheck(undefined); }}
                className="btn-tactile min-h-[46px] bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold">
                Review them now
              </button>
            </div>}>
            <p className="m-0 text-sm text-ink">
              {reviewCheck.count} new shot{reviewCheck.count === 1 ? ' has' : 's have'} not been reviewed on this device.
              {' '}<strong>Mark Done anyway</strong> keeps {reviewCheck.count === 1 ? 'it' : 'them'} with the type {reviewCheck.count === 1 ? 'it' : 'they'} arrived with.
            </p>
          </Modal>
        )}

        {shotMenuOpen && shotTypes.data && (
          <ShotMenuModal listing={shotTypes.data} onSaved={shotTypes.refresh} onClose={() => setShotMenuOpen(false)} />
        )}

        {reshooting && (
          <ReshootModal registration={reshooting.registration} task={reshooting.task} paid={reshooting.paid}
            onClose={() => setReshooting(undefined)} onDone={(reg, task) => {
              const paid = reshooting.paid;
              setReshooting(undefined);
              setActiveTab('queue');
              void fetchLiveQueue();
              if (paid) {
                toast.success(`Paid retake started: ${formatClientName(reg)} is back with the photographers. Add the retake fee in Admin → Students → Edit.`);
              } else if (!task) {
                toast.success(`${formatClientName(reg)} is back on set.`);
                // Link this device's camera and open the shots, as Select does.
                void selectClient(reg);
              } else if (task.photographerId === photographerId) {
                toast.success(`${task.name} is open again for ${formatClientName(reg)}.`);
                // Start the reopened session on this device's camera, as selecting a client does.
                void startTask(reg, task);
              } else {
                toast.success(`${task.name} is back in ${task.photographerName || 'the photographer'}'s queue for ${formatClientName(reg)}.`);
              }
            }} />
        )}
      </StationTabs>
    </StationLayout>
  );
};
