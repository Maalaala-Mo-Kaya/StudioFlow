import { DataFeedback } from '../../components/common/DataFeedback';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Aperture, Camera, ChevronDown, ChevronUp, FolderInput, Images, ListChecks, Maximize2, Undo2, Volume2 } from 'lucide-react';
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
import type { Registration } from '../../types';
import { playStudioChime } from '../../utils/audio';
import { StationLayout } from '../workflow/StationLayout';
import { StationClientQueue } from '../workflow/StationClientQueue';
import { StationTabs } from '../workflow/StationTabs';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { ShotMenuModal } from './components/ShotTypeBar';
import { shotTypeHistory, useCurrentShotType, useShotTypes } from '../camera/shotTypes';
import { typeAt } from '../camera/autoSend/typeHistory';
import { useAutoSend } from '../camera/autoSend/useAutoSend';
import { AutoSendStrip } from '../camera/autoSend/AutoSendStrip';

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
    refreshing,
    loadError,
    activeTab,
    setActiveTab,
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
  const selectedId = station?.enabled ? linkedId : selectedWithoutCamera;
  const selected = queue.find((reg) => reg.id === selectedId);
  const selectedUnchecked = selected ? uncheckedOf(selected.id) : 0;
  // Clients this device's camera already shot go to Shot here; another camera's client can't be selected.
  // A camera whose shots of the client were all deleted didn't really shoot them: Waiting Queue again.
  const shotHere = (reg: Registration) => !!station && (reg.floor_visits ?? [])
    .some((visit) => visit.camera === station.id && (visit.kept ?? visit.shots) > 0);
  const lockedClients = new Map(camera.stations
    .filter((entry) => entry.enabled && entry.client && entry.id !== station?.id)
    .map((entry) => [entry.client!.id, `${entry.photographerName || 'another photographer'} · ${entry.name}`]));
  const lockedBy = (reg: Registration) => lockedClients.get(reg.id) ?? '';
  const waiting = queue.filter((reg) => reg.id !== selectedId);
  const fresh = waiting.filter((reg) => !shotHere(reg));
  const shotList = waiting.filter(shotHere);
  const unselected = activeTab === 'shot' ? shotList : fresh;
  // Find a client fast: search and school / level / course pickers (every tab).
  const [find, setFind] = useState<QueueFilterValue>(emptyQueueFilters);
  const finding = queueFiltersActive(find);
  const shownUnselected = unselected.filter((reg) => matchesQueueFilters(reg, find));
  const shownDone = recentlyDone.filter((reg) => matchesQueueFilters(reg, find));
  const busy = queueBusy || camera.busy;
  // The on-set client's full card opens in a popup when they are selected. Closing it only hides the card:
  // the client stays selected (and the camera linked) until the next client is selected.
  const [onSetOpenId, setOnSetOpenId] = useState(() => savedOnSet().open);
  useEffect(() => {
    try {
      sessionStorage.setItem(onSetKey, JSON.stringify({ selected: selectedWithoutCamera, open: onSetOpenId }));
    } catch { /* per-tab convenience only */ }
  }, [selectedWithoutCamera, onSetOpenId]);
  // A saved client who has left the floor (the Chooser marked them done) is forgotten once the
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
  const [retaking, setRetaking] = useState<Registration>();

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
    if (reg.id === selected?.id) { setOnSetOpenId(reg.id); return; }
    if (!mayLeave()) return;
    void runQueueAction(async () => {
      if (reg.status !== 'shooting' && !await startPhotography(reg)) return;
      if (station?.enabled) {
        if (!await camera.linkClient(reg.id)) return;
      } else {
        setSelectedWithoutCamera(reg.id);
      }
      setOnSetOpenId(reg.id);
    });
  };

  // Back to the queue at their place (the queue is ordered by queue number). Their shots stay in
  // their folder; Select on their card links the camera to them again.
  const returnToQueue = (reg: Registration) => {
    if (!mayLeave()) return;
    void runQueueAction(async () => {
      if (linkedId === reg.id && !await camera.unlinkClient(reg.id)) return;
      setSelectedWithoutCamera((id) => id === reg.id ? '' : id);
      setOnSetOpenId((id) => id === reg.id ? '' : id);
      toast.success(`${formatClientName(reg)} is back in the queue.`);
    });
  };

  const emptyText = finding && unselected.length ? 'No client here matches. Clear the search or filters.'
    : activeTab === 'shot' ? 'No client shot on this camera is waiting on the floor.'
      : selected ? 'No other clients in the queue.' : 'The studio floor queue is clear.';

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
        { id: 'queue', label: 'Waiting Queue', count: fresh.length },
        { id: 'shot', label: 'Shot here', count: shotList.length },
        { id: 'history', label: 'Completed Today', count: recentlyDone.length },
      ]}>
        <DataFeedback refreshing={refreshing} error={loadError} onRetry={fetchLiveQueue} className="p-3" />
        {activeTab !== 'history' && <CameraImportPanel link={camera} disabled={busy} autoSend={autoSend} />}

        {activeTab !== 'history' && (
          <div className="animate-enter-delay-1">
            {loading ? (
              <DataFeedback loading loadingMessage="Loading the photography queue…"
                className="border-2 border-line bg-panel p-12 text-center" />
            ) : (!loadError || queue.length > 0) && (
              <StationClientQueue
                placeholderIcon={<Camera className="size-7 text-gold" aria-hidden="true" />}
                empty={emptyText}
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
                    {station?.enabled && camera.offline && (
                      <p role="alert" className="m-0 border border-red-500 bg-obsidian-2 px-3 py-2 text-[11px] font-bold text-red-300">
                        No connection to StudioFlow (check the Wi-Fi). The camera stays on {formatClientName(selected)} until it is back:
                        {' '}shoot only them for now. New shots wait on this laptop and are sent when the connection returns.
                      </p>
                    )}
                    {selectedUnchecked > 0 && (
                      <p role="status" className="m-0 border border-amber-500 bg-obsidian-2 px-3 py-2 text-[11px] font-bold text-amber-300">
                        {selectedUnchecked} new shot{selectedUnchecked === 1 ? '' : 's'} to check on this laptop. Check them before the next client.
                      </p>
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
                    <div className="grid grid-cols-2 gap-2.5">
                      <button type="button" onClick={() => setOnSetOpenId(selected.id)}
                        className="btn-tactile flex min-h-[46px] cursor-pointer items-center justify-center gap-1.5 border border-line bg-gold text-xs font-black uppercase tracking-wider text-on-gold">
                        <Maximize2 className="size-4" aria-hidden="true" /> Open shots
                      </button>
                      <button type="button" disabled={busy} onClick={() => returnToQueue(selected)}
                        title="Stop sending shots to this client and put them back in the queue at their place"
                        className="btn-tactile flex min-h-[46px] cursor-pointer items-center justify-center gap-1.5 border border-line bg-obsidian-2 text-xs font-black uppercase tracking-wider text-white hover:border-gold disabled:cursor-default disabled:opacity-50">
                        <Undo2 className="size-4 text-gold" aria-hidden="true" /> Return to Queue
                      </button>
                    </div>
                    <p className="m-0 text-[11px] text-neutral-400">
                      Done with this client? Just select the next one. They stay on the floor until the Chooser marks them done.
                    </p>
                  </div>
                )}
                unselected={shownUnselected.map((reg) => <PhotographerQueueCard
                  key={reg.id}
                  registration={reg}
                  nextUp={activeTab === 'queue' && reg.id === fresh[0]?.id && !lockedBy(reg)}
                  shotHere={activeTab === 'shot'}
                  lockedBy={lockedBy(reg)}
                  compact
                  busy={busy}
                  onSelect={selectClient}
                />)}
              />
            )}
          </div>
        )}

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
              <span className="ml-auto text-[11px] text-neutral-600">Done? Close this and select the next client.</span>
            </div>
            <ShotFlowStatus link={camera} autoSend={autoSend} clientId={selected.id} disabled={busy} />
            <ShootGallery key={selected.id} registrationId={selected.id} listing={shotTypes.data} shotType={currentShotType}
              onShotType={(code) => void camera.setShotType(code)} onEditMenu={() => setShotMenuOpen(true)}
              stationId={station?.enabled ? station.id : ''} userId={userId ?? ''}
              isAdmin={user?.role === 'admin'}
              statusStrip={<AutoSendStrip autoSend={autoSend} camera={camera.camera} compact />} local={localReview} />
          </Modal>
        )}

        {/* COMPLETED: the Chooser marked these clients done today. */}
        {activeTab === 'history' && (loading && !recentlyDone.length
          ? <p role="status" className="text-sm text-neutral-600">Loading completed sessions…</p>
          : (recentlyDone.length > 0 || !loadError) && <>
            {recentlyDone.length > 0 && (
              <QueueFilters registrations={recentlyDone} value={find} onChange={setFind}
                shown={shownDone.length} total={recentlyDone.length} />
            )}
            <PhotographerHistoryList recentlyDone={shownDone} busy={busy}
              admin={user?.role === 'admin'}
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
              <button type="button" onClick={() => { setOnSetOpenId(checkFirst.registration.id); setCheckFirst(undefined); }}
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
      </StationTabs>
    </StationLayout>
  );
};
