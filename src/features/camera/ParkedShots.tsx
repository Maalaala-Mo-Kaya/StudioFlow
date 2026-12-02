import React, { useState } from 'react';
import { Archive, ImagePlus, Inbox } from 'lucide-react';
import { DataFeedback } from '../../components/common/DataFeedback';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import { pb } from '../../db/pocketbase';
import { useToast } from '../../context/ToastContext';
import { useWorkflowData, workflowApi, workflowError } from '../../hooks/useWorkflowData';
import { formatJobOrderNo } from '../../utils/formatters';

/** A late shot kept on the server: its client could no longer take photos when it arrived. */
interface ParkedShot {
  station: string;
  stationName: string;
  registration: string;
  client: { id: string; name: string; jobOrderNo: string; status: string } | null;
  name: string;
  size: number;
  modified: string;
  /** Why it can't be added to the client now ('' = it can). */
  block: string;
}

type Action = 'add' | 'set-aside';

const sizeLabel = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * Admin → Camera Import: shots taken of a client who could no longer take photos when they arrived
 * (order closed, Chooser or production started). They were kept on the server instead of being filed
 * to anyone; the admin adds each to its client after all, or sets it aside (kept, never deleted).
 */
export const ParkedShots: React.FC = () => {
  const { toast } = useToast();
  const { data, loading, refreshing, error, refresh } = useWorkflowData<ParkedShot[]>('/camera-parked', 30_000, true, undefined, undefined, true);
  const [override, setOverride] = useState<{ base?: ParkedShot[]; shots: ParkedShot[] }>();
  const [asking, setAsking] = useState<{ shot: ParkedShot; action: Action } | null>(null);
  const shots = override && override.base === data ? override.shots : data;

  const run = async () => {
    if (!asking) return;
    const { shot, action } = asking;
    try {
      const result = await pb.send<{ status: string; name: string; shots: ParkedShot[] }>(`${workflowApi}/camera-parked`, {
        method: 'POST', requestKey: null,
        body: { station: shot.station, registration: shot.registration, name: shot.name, action },
      });
      setOverride({ base: data, shots: result.shots });
      const who = shot.client?.name || 'the client';
      if (result.status === 'added') toast.success(`${result.name} was added to ${who}'s photos.`);
      else if (result.status === 'already') toast.success(`${who} already has this photo; the kept copy was removed from the list.`);
      else toast.success(`${shot.name} was set aside (kept on the server, not shown to anyone).`);
    } catch (err) {
      toast.error(workflowError(err));
      refresh();
    } finally {
      setAsking(null);
    }
  };

  return (
    <div className="bg-panel border-2 border-line shadow-lux p-6">
      <div className="flex items-center gap-3 pb-3 border-b-2 border-line mb-4">
        <div className="w-8 h-8 bg-obsidian text-gold flex items-center justify-center shrink-0">
          <Inbox className="w-4 h-4" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-ink m-0">
            Late shots kept on the server{shots?.length ? ` (${shots.length})` : ''}
          </h3>
          <p className="m-0 mt-0.5 text-[11px] text-neutral-500">
            Shots that arrived after their client's order was closed or their photo choosing or production had started.
            They were not given to anyone else.
          </p>
        </div>
      </div>
      <DataFeedback loading={loading} refreshing={refreshing} error={error} onRetry={refresh}
        loadingMessage="Loading kept shots…" className="min-h-16 p-4 text-center"
        emptyMessage={shots?.length === 0 ? 'No late shots are waiting.' : undefined} />
      {!!shots?.length && (
        <ul className="space-y-2">
          {shots.map((shot) => (
            <li key={`${shot.station}/${shot.registration}/${shot.name}`} className="border border-neutral-300 bg-canvas p-3 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="m-0 font-mono text-xs font-black text-ink break-all">{shot.name}</p>
                <p className="m-0 mt-0.5 text-[11px] text-neutral-600">
                  {shot.client
                    ? <>{shot.client.name} · {formatJobOrderNo(shot.client.jobOrderNo)}</>
                    : 'Removed job order'}
                  {' · '}{shot.stationName} · {new Date(shot.modified).toLocaleString()} · {sizeLabel(shot.size)}
                </p>
                {shot.block && <p className="m-0 mt-1 text-[11px] font-bold text-amber-600">{shot.block}</p>}
              </div>
              <div className="flex gap-2 shrink-0">
                <button type="button" disabled={!!shot.block} title={shot.block || `Add to ${shot.client?.name ?? 'the client'}'s photos`}
                  onClick={() => setAsking({ shot, action: 'add' })}
                  className="btn-tactile min-h-[36px] px-2.5 inline-flex items-center gap-1.5 bg-gold text-on-gold text-[10px] font-black uppercase tracking-wider cursor-pointer disabled:cursor-default disabled:opacity-50">
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" /> Add to client
                </button>
                <button type="button" onClick={() => setAsking({ shot, action: 'set-aside' })}
                  className="btn-tactile min-h-[36px] px-2.5 inline-flex items-center gap-1.5 border border-line text-ink text-[10px] font-black uppercase tracking-wider cursor-pointer">
                  <Archive className="w-3.5 h-3.5" aria-hidden="true" /> Set aside
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmModal
        isOpen={!!asking}
        title={asking?.action === 'add' ? 'Add to client' : 'Set aside'}
        message={asking?.action === 'add'
          ? <>Add <strong>{asking.shot.name}</strong> to <strong>{asking.shot.client?.name}</strong>'s photos? If photo choosing has started,
            it shows there as a new photo.</>
          : <>Set <strong>{asking?.shot.name}</strong> aside? It stays on the server PC (in the camera folder's
            <span className="font-mono"> .studioflow-set-aside</span> folder) but is not shown to anyone.</>}
        confirmText={asking?.action === 'add' ? 'Add to client' : 'Set aside'}
        onConfirm={run}
        onClose={() => setAsking(null)}
      />
    </div>
  );
};
