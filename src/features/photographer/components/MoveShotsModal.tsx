import React, { useEffect, useRef, useState } from 'react';
import { ClientResponseError } from 'pocketbase';
import { ArrowRightLeft, Check } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { Modal } from '../../../components/common/Modal';
import { DataFeedback } from '../../../components/common/DataFeedback';
import { useToast } from '../../../context/ToastContext';
import { useWorkflowData, workflowApi, workflowError } from '../../../hooks/useWorkflowData';
import { useAuthedImage } from '../../../hooks/useAuthedImage';
import { formatClientName, formatQueueNumber } from '../../../utils/formatters';
import type { Registration } from '../../../types';

/** One shot, with the client it is filed to (from: the camera's latest across clients, or one client's). */
interface Shot { id: string; name: string; modified: number; size: number; registration: string; client?: string; queueNumber?: number; canMove?: boolean }
interface ShotList { photos: Omit<Shot, 'registration'>[]; canEdit: boolean; reason: string }
interface Recent { shots: Shot[] }

const thumbUrl = (shot: Shot) => `${workflowApi}/shoot/${shot.registration}/image/${shot.id}?${new URLSearchParams({
  name: shot.name, v: String(shot.modified), preview: '1',
})}`;

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });

function Thumb({ shot, on, onToggle, label }: { shot: Shot; on: boolean; onToggle: () => void; label?: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const image = useAuthedImage(thumbUrl(shot), ref, 2);
  const blocked = shot.canMove === false;
  return (
    <button ref={ref} type="button" role="checkbox" aria-checked={on} onClick={onToggle} disabled={blocked}
      aria-label={`${shot.name}${label ? `, in ${label}` : ''}, taken ${timeOf(shot.modified)}`}
      title={blocked ? "This client can't take photos any more (done or in production)" : undefined}
      className={`relative block aspect-[3/4] w-full overflow-hidden border-4 bg-obsidian cursor-pointer focus-visible:outline-2 focus-visible:outline-gold disabled:cursor-not-allowed disabled:opacity-40 ${on ? 'border-gold' : 'border-transparent hover:border-line'}`}>
      {image.src && !image.failed
        ? <img src={image.src} alt="" className="size-full object-cover" />
        : <span className="grid size-full place-items-center text-[11px] text-neutral-500">{image.failed ? 'No preview' : 'Loading…'}</span>}
      {label && <span className="absolute inset-x-0 top-0 truncate bg-obsidian/85 px-1.5 py-0.5 text-left text-[10px] font-black text-gold">{label}</span>}
      <span className="absolute inset-x-0 bottom-0 bg-obsidian/80 px-1.5 py-0.5 text-left font-mono text-[10px] text-white">{timeOf(shot.modified)}</span>
      {on && <span className="absolute right-1 top-6 grid size-6 place-items-center bg-gold text-on-gold"><Check className="size-4" aria-hidden="true" /></span>}
    </button>
  );
}

/**
 * The photographer forgot to select the next client, so shots went to the client the camera still had.
 * "Latest from this camera": the camera's newest shots across every client, labelled with where they went,
 * so the wrong ones are found at a glance. "By client": one client's shots. Move here sends the ticked ones
 * to the client on set (POST /shoot/:from/move per client: photos with their RAW files and previews).
 */
export const MoveShotsModal: React.FC<{
  target: Registration;
  /** Clients on the floor the shots may have gone to; the first is suggested. */
  candidates: Registration[];
  /** This laptop's camera ('' = none): its latest shots across clients. */
  stationId: string;
  onClose: () => void;
  onMoved: () => void;
}> = ({ target, candidates, stationId, onClose, onMoved }) => {
  const { toast } = useToast();
  const [mode, setMode] = useState<'camera' | 'client'>(stationId ? 'camera' : 'client');
  const [fromId, setFromId] = useState(candidates[0]?.id ?? '');
  const [ticked, setTicked] = useState<Map<string, Shot>>(() => new Map());
  const [busy, setBusy] = useState(false);
  const recent = useWorkflowData<Recent>(mode === 'camera' && stationId ? `/camera/${stationId}/recent-shots?limit=60` : null, 10_000);
  const byClient = useWorkflowData<ShotList>(mode === 'client' && fromId ? `/shoot/${fromId}/photos` : null, 10_000);
  const shots: Shot[] = mode === 'camera'
    ? (recent.data?.shots ?? []).filter((shot) => shot.registration !== target.id)
    : (byClient.data?.photos ?? []).map((shot) => ({ ...shot, registration: fromId, canMove: byClient.data?.canEdit }));
  const feed = mode === 'camera' ? recent : byClient;
  // A shot that moved (or was deleted) meanwhile can no longer be moved: it leaves the selection.
  const present = shots.map((shot) => shot.id).join('|');
  useEffect(() => {
    if (!feed.data) return;
    const ids = new Set(present ? present.split('|') : []);
    setTicked((current) => {
      const kept = new Map([...current].filter(([id]) => ids.has(id)));
      return kept.size === current.size ? current : kept;
    });
  }, [present, feed.data]);
  const chosen = [...ticked.values()];
  const nameOf = (shot: Shot) => shot.client ? `${shot.queueNumber ? formatQueueNumber(shot.queueNumber) + ' ' : ''}${shot.client}` : '';

  const toggle = (shot: Shot) => setTicked((current) => {
    const next = new Map(current);
    if (next.has(shot.id)) next.delete(shot.id); else next.set(shot.id, shot);
    return next;
  });

  const move = async () => {
    if (!chosen.length) return;
    setBusy(true);
    // One move per client the ticked shots are in.
    const bySource = new Map<string, Shot[]>();
    for (const shot of chosen) bySource.set(shot.registration, [...(bySource.get(shot.registration) ?? []), shot]);
    let moved = 0;
    try {
      for (const [source, list] of bySource) {
        const result = await pb.send<{ moved: string[] }>(`${workflowApi}/shoot/${source}/move`, {
          method: 'POST', requestKey: null, body: { to: target.id, photos: list.map(({ id, name }) => ({ id, name })) },
        });
        moved += result.moved.length;
      }
      toast.success(`Moved ${moved} shot${moved === 1 ? '' : 's'} to ${formatClientName(target)}.`);
      onMoved();
    } catch (failure) {
      // "Only Ana can change IMG_0001.JPG": shots of another photographer are theirs or the admin's to move.
      const notYours = failure instanceof ClientResponseError && failure.status === 403
        && /^Only .* can change /.test(failure.message);
      toast.error(workflowError(failure) + (notYours ? ' Ask them, or the admin, to move it.' : '')
        + (moved ? ` (${moved} moved before that.)` : ''));
      // A move may have got part way (the server keeps what moved): read the list again; the ticks of
      // shots that are gone are dropped below, so the rest can be tried again.
      feed.refresh();
      if (moved) onMoved();
      setBusy(false);
    }
  };

  const tab = (id: 'camera' | 'client', label: string) => (
    <button type="button" role="tab" aria-selected={mode === id} onClick={() => { setMode(id); setTicked(new Map()); }}
      className={`min-h-10 border-b-2 px-3 text-sm font-black cursor-pointer ${mode === id ? 'border-gold text-ink' : 'border-transparent text-neutral-500 hover:text-ink'}`}>
      {label}
    </button>
  );

  return (
    <Modal title="Get shots from another client" icon={ArrowRightLeft} size="xl" busy={busy} onClose={onClose}
      subtitle={<>Into {formatQueueNumber(target.queue_number)} {formatClientName(target)}</>}
      footer={<div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs text-neutral-600">{chosen.length ? `${chosen.length} ticked` : `Tick the shots of ${formatClientName(target)}.`}</span>
        <button type="button" onClick={onClose} disabled={busy}
          className="btn-tactile min-h-11 border border-line px-4 text-xs font-black uppercase tracking-wider text-ink cursor-pointer">Cancel</button>
        <button type="button" onClick={() => void move()} disabled={busy || !chosen.length}
          className="btn-tactile inline-flex min-h-11 items-center gap-1.5 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
          <ArrowRightLeft className="size-4" aria-hidden="true" /> {busy ? 'Moving…' : chosen.length ? `Move ${chosen.length} here` : 'Move here'}
        </button>
      </div>}>
      <div className="space-y-3 text-sm">
        <p className="m-0 text-neutral-700">
          Forgot to select this client before shooting? Those shots went to the client the camera still had. Tick the ones of
          {' '}{formatClientName(target)} and move them here, with their RAW files.
        </p>
        <div role="tablist" aria-label="Find the shots" className="flex flex-wrap items-center gap-1 border-b border-line">
          {stationId && tab('camera', 'Latest from this camera')}
          {tab('client', 'By client')}
          {mode === 'client' && candidates.length > 0 && (
            <select aria-label="The shots went to" value={fromId} onChange={(event) => { setFromId(event.target.value); setTicked(new Map()); }}
              className="mb-1 ml-auto h-10 min-w-[16rem] border-2 border-line bg-panel px-3 text-sm font-bold">
              {candidates.map((reg) => <option key={reg.id} value={reg.id}>{formatQueueNumber(reg.queue_number)} {formatClientName(reg)}</option>)}
            </select>
          )}
        </div>
        {mode === 'client' && candidates.length === 0 && <p className="m-0 border border-dashed border-line p-3 text-neutral-600">No other client on the floor has shots.</p>}
        <DataFeedback loading={feed.loading && !feed.data} error={feed.error} onRetry={feed.refresh} loadingMessage="Loading the shots…" />
        {mode === 'client' && byClient.data && !byClient.data.canEdit && <p role="alert" className="m-0 font-bold text-red-700">{byClient.data.reason}</p>}
        {feed.data && shots.length === 0 && (
          <p className="m-0 text-neutral-600">{mode === 'camera' ? 'This camera has no recent shots in another client’s folder.' : 'This client has no shots in their folder.'}</p>
        )}
        {shots.length > 0 && (
          <div className="grid max-h-[55vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-5 lg:grid-cols-7">
            {shots.map((shot) => <Thumb key={shot.registration + shot.id} shot={shot} on={ticked.has(shot.id)} onToggle={() => toggle(shot)}
              label={mode === 'camera' ? nameOf(shot) : undefined} />)}
          </div>
        )}
        <p className="m-0 text-[11px] text-neutral-500">Newest first. Only the photographer who took a shot (or the admin) can move it.</p>
      </div>
    </Modal>
  );
};
