import React, { useState } from 'react';
import { Block } from '../../../components/common/Block';
import { useAlignedBlocks } from '../../../hooks/useAlignedBlocks';
import { Archive, HardDrive } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { useToast } from '../../../context/ToastContext';
import { DataFeedback } from '../../../components/common/DataFeedback';
import { Modal } from '../../../components/common/Modal';
import { useWorkflowData, workflowApi, workflowError } from '../../../hooks/useWorkflowData';
import { studioDate } from '../../../utils/studioDay';
import { formatJobOrderNo } from '../../../utils/formatters';
import { CleanupArchivePanel } from './CleanupArchivePanel';
import { BackupPanel } from './BackupPanel';
import { formatBytes } from './storageFormat';

type Kind = 'deleted' | 'previews' | 'unpicked';
interface Size { files: number; bytes: number }
interface ClientRow {
  id: string; name: string; jobOrder: string; school: string; folder?: string; skip?: string;
  kinds: Partial<Record<Kind, Size>>;
  /** Why a kind is kept for this client (e.g. "No photos chosen yet."). */
  kept: Partial<Record<Kind, string>>;
}
interface Preview { day: string; clients: ClientRow[]; totals: Record<Kind, Size>; archive: string }
interface CleanResult { clients: { id: string; name: string; skip?: string; bytes?: number }[]; bytes: number; archive: string }

const kindInfo: { kind: Kind; label: string; help: string }[] = [
  { kind: 'deleted', label: 'Deleted shots', help: 'Shots the photographers deleted (each client\'s _DELETED folder).' },
  { kind: 'unpicked', label: 'Photos not chosen', help: 'The photos the client didn\'t pick. Only for clients who have chosen; chosen photos and RAW files stay.' },
  { kind: 'previews', label: 'Small previews', help: 'The quick-view copies the Photo Floor and Chooser show. They are made again if needed.' },
];


/**
 * Admin → Storage: frees the photo drive of what isn't needed once the Chooser marked a client done
 * (pb_hooks/studio_storage_cleanup.js). Shows what would be freed for a day's clients first; Clean up
 * (with the admin's password) MOVES those files into <photo root>/_CLEANUP/<day>/: nothing is erased,
 * the owner copies that folder to an external drive or empties it.
 */
export const AdminStorageTab: React.FC = () => {
  const { toast } = useToast();
  const [day, setDay] = useState(() => studioDate());
  const { data, loading, refreshing, error, refresh } = useWorkflowData<Preview>(`/storage-cleanup?day=${day}`, 60_000, true);
  const [kinds, setKinds] = useState<Set<Kind>>(() => new Set<Kind>(['deleted', 'unpicked', 'previews']));
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  // Bumped after a Clean up, so the cleanup folder panel measures again.
  const [moved, setMoved] = useState(0);
  const tableRef = useAlignedBlocks();
  const shown = data?.day === day ? data : undefined;
  const freed = shown ? [...kinds].reduce((sum, kind) => sum + shown.totals[kind].bytes, 0) : 0;

  const toggle = (kind: Kind) => setKinds((current) => {
    const next = new Set(current);
    if (next.has(kind)) next.delete(kind); else next.add(kind);
    return next;
  });

  const clean = async () => {
    setBusy(true);
    try {
      const result = await pb.send<CleanResult>(`${workflowApi}/storage-cleanup`, {
        method: 'POST', body: { day, kinds: [...kinds], password }, requestKey: null,
      });
      toast.success(`Moved ${formatBytes(result.bytes)} to ${result.archive}.`);
      setAsking(false);
      setPassword('');
      refresh();
      setMoved((count) => count + 1);
    } catch (err) {
      toast.error(workflowError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Storage" className="space-y-4">
      <div className="flex flex-wrap items-start gap-3 border-2 border-line bg-panel p-4 shadow-lux">
        <HardDrive className="size-6 shrink-0 text-gold" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1 text-xs text-neutral-700">
          <h2 className="m-0 text-sm font-black uppercase tracking-wider text-ink">Storage cleanup</h2>
          <p className="m-0">
            Photos are moved, never copied, so these are the only extras on the photo drive. For the clients the Chooser marked
            <strong> done</strong> on the day below, <strong>Clean up</strong> moves them out of the client folders into
            {' '}<span className="font-mono break-all">{shown?.archive ?? '_CLEANUP'}</span>. Nothing is erased: copy that folder to
            an external drive, or delete old days below (Cleanup folder).
          </p>
        </div>
        <label className="block">
          <span className="mb-1 block text-[11px] font-black uppercase tracking-wider text-ink">Marked done on</span>
          <input type="date" value={day} max={studioDate()} onChange={(event) => { if (event.target.value) setDay(event.target.value); }}
            className="min-h-[42px] border border-neutral-400 bg-canvas px-3 text-sm" />
        </label>
      </div>

      <DataFeedback loading={loading && !shown} refreshing={refreshing} error={error} onRetry={refresh} loadingMessage="Measuring the photo folders…" />

      {shown && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            {kindInfo.map(({ kind, label, help }) => (
              <label key={kind} className={`flex cursor-pointer gap-3 border-2 p-3 ${kinds.has(kind) ? 'border-gold bg-gold-wash' : 'border-line bg-panel'}`}>
                <input type="checkbox" className="mt-1 size-4 shrink-0" checked={kinds.has(kind)} onChange={() => toggle(kind)} />
                <span className="min-w-0 space-y-1">
                  <span className="block text-xs font-black uppercase tracking-wider text-ink">{label}</span>
                  <span className="block font-mono text-lg font-black text-ink">{formatBytes(shown.totals[kind].bytes)}</span>
                  <span className="block text-[11px] text-neutral-600">{shown.totals[kind].files} file{shown.totals[kind].files === 1 ? '' : 's'} · {help}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="overflow-x-auto border-2 border-line bg-panel">
            <table ref={tableRef} className="[&_th]:text-center w-full min-w-[640px] text-xs">
              <thead>
                <tr className="border-b-2 border-line text-center uppercase tracking-wide">
                  <th className="p-2">Job Order №</th><th className="p-2">Client</th>
                  {kindInfo.map(({ kind, label }) => <th key={kind} className="p-2">{label}</th>)}
                </tr>
              </thead>
              <tbody>
                {shown.clients.length === 0 && (
                  <tr><td colSpan={5} className="p-4 text-center text-neutral-600">No client was marked done with photos on this day.</td></tr>
                )}
                {shown.clients.map((client) => (
                  <tr key={client.id} className="border-b border-line align-top">
                    <td className="p-2 font-mono font-bold"><Block column="c0">{formatJobOrderNo(client.jobOrder)}</Block></td>
                    <td className="p-2"><Block column="c1"><span className="font-bold">{client.name}</span>{client.school && <span className="block text-neutral-500">{client.school}</span>}</Block></td>
                    {client.skip
                      ? <td colSpan={3} className="p-2 text-right text-amber-700">{client.skip}</td>
                      : kindInfo.map(({ kind }) => (
                        <td key={kind} className="p-2 text-right font-mono"><Block column={kind}>
                          {client.kept[kind]
                            ? <span className="font-sans text-amber-700">Kept: {client.kept[kind]}</span>
                            : `${formatBytes(client.kinds[kind]?.bytes ?? 0)} · ${client.kinds[kind]?.files ?? 0}`}
                        </Block></td>
                      ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3">
            <span className="text-sm font-bold text-ink">Frees about {formatBytes(freed)}</span>
            <button type="button" disabled={!kinds.size || !freed} onClick={() => setAsking(true)}
              className="btn-tactile inline-flex min-h-[46px] items-center gap-2 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
              <Archive className="size-4" aria-hidden="true" /> Clean up
            </button>
          </div>
        </>
      )}

      {asking && shown && (
        <Modal title="Clean up the photo drive" icon={Archive} size="md" busy={busy} onClose={() => { setAsking(false); setPassword(''); }}
          footer={<div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => { setAsking(false); setPassword(''); }}
              className="btn-tactile min-h-[46px] border border-line px-4 text-xs font-black uppercase tracking-wider text-ink">Cancel</button>
            <button type="button" disabled={busy || !password} onClick={() => void clean()}
              className="btn-tactile min-h-[46px] bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold disabled:opacity-50">
              {busy ? 'Moving…' : `Move ${formatBytes(freed)}`}
            </button>
          </div>}>
          <div className="space-y-3 text-sm text-ink">
            <p className="m-0">
              Move the {kindInfo.filter(({ kind }) => kinds.has(kind)).map(({ label }) => label.toLowerCase()).join(', ')} of the
              {' '}{shown.clients.length} client{shown.clients.length === 1 ? '' : 's'} marked done on {day} into
              {' '}<span className="font-mono break-all">{shown.archive}</span>?
            </p>
            {kinds.has('unpicked') && (
              <p className="m-0 text-amber-800">The clients can't choose from the photos they didn't pick any more (unless they are moved back).</p>
            )}
            <label className="block">
              <span className="mb-1 block text-[11px] font-black uppercase tracking-wider">Your admin password</span>
              <input type="password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && password && !busy) void clean(); }}
                className="min-h-[42px] w-full border border-neutral-400 bg-canvas px-3 text-sm" />
            </label>
          </div>
        </Modal>
      )}

      <CleanupArchivePanel key={moved} />

      <BackupPanel />
    </section>
  );
};
