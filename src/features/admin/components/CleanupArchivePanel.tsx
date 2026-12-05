import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { useToast } from '../../../context/ToastContext';
import { DataFeedback } from '../../../components/common/DataFeedback';
import { Modal } from '../../../components/common/Modal';
import { useWorkflowData, workflowApi, workflowError } from '../../../hooks/useWorkflowData';
import { formatBytes } from './storageFormat';

interface ArchiveDay { day: string; files: number; bytes: number; age: number }
interface Archive { path: string; days: ArchiveDay[]; files: number; bytes: number }
interface Emptied { removed: string[]; failed: string[]; bytes: number }

/**
 * Admin → Storage: the _CLEANUP folder that Clean up moves files into, one folder per day
 * (pb_hooks/studio_storage_cleanup.js). The admin ticks the days to delete (today's too; "Tick" ticks
 * those at least N days old) and deletes them for good with
 * their password; copying a day to an external drive first is up to them.
 */
export const CleanupArchivePanel: React.FC = () => {
  const { toast } = useToast();
  const { data, loading, error, refresh } = useWorkflowData<Archive>('/storage-cleanup/archive', 60_000, true);
  const [olderThan, setOlderThan] = useState('7');
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const days = Number(olderThan);
  const valid = /^\d+$/.test(olderThan) && days <= 3650;
  // The days ticked (today's too); days no longer in the folder drop out.
  const picked = data ? data.days.filter((item) => ticked.has(item.day)) : [];
  const toggle = (day: string) => setTicked((current) => {
    const next = new Set(current);
    if (next.has(day)) next.delete(day); else next.add(day);
    return next;
  });
  const tickOlder = () => { if (valid && data) setTicked(new Set(data.days.filter((item) => item.age >= days).map((item) => item.day))); };
  const pickedBytes = picked.reduce((sum, item) => sum + item.bytes, 0);

  const close = () => { setAsking(false); setPassword(''); };
  const empty = async () => {
    setBusy(true);
    try {
      const result = await pb.send<Emptied>(`${workflowApi}/storage-cleanup/archive/empty`, {
        method: 'POST', body: { days: picked.map((item) => item.day), password }, requestKey: null,
      });
      if (result.removed.length) toast.success(`Deleted ${result.removed.length} day folder${result.removed.length === 1 ? '' : 's'} (${formatBytes(result.bytes)} freed).`);
      if (result.failed.length) toast.error(`Could not delete ${result.failed.join(', ')} (a file may be open). Close it and try again.`);
      if (!result.removed.length && !result.failed.length) toast.success('Nothing that old to delete.');
      close();
      setTicked(new Set());
      refresh();
    } catch (err) {
      toast.error(workflowError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="cleanup-archive" className="space-y-3 border-2 border-line bg-panel p-4 shadow-lux">
      <div className="flex flex-wrap items-start gap-3">
        <Trash2 className="size-6 shrink-0 text-gold" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1 text-xs text-neutral-700">
          <h2 id="cleanup-archive" className="m-0 text-sm font-black uppercase tracking-wider text-ink">Cleanup folder</h2>
          <p className="m-0">
            What Clean up moved, by day, in <span className="font-mono break-all">{data?.path ?? '_CLEANUP'}</span>. The drive space
            is only freed when these are deleted. Copy a day to an external drive first if you want to keep it.
          </p>
        </div>
        {data && <span className="font-mono text-sm font-black text-ink">{formatBytes(data.bytes)} · {data.files} file{data.files === 1 ? '' : 's'}</span>}
      </div>

      <DataFeedback loading={loading && !data} error={error} onRetry={refresh} loadingMessage="Measuring the cleanup folder…" />

      {data && (data.days.length === 0
        ? <p className="m-0 text-xs text-neutral-600">The cleanup folder is empty.</p>
        : <>
          <ul className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {data.days.map((item) => (
              <li key={item.day}>
                <label className={`flex cursor-pointer items-center justify-between gap-2 border px-3 py-2 text-xs ${
                  ticked.has(item.day) ? 'border-red-400 bg-red-50' : 'border-line bg-canvas hover:border-gold'}`}>
                  <span className="flex items-center gap-2">
                    <input type="checkbox" checked={ticked.has(item.day)} onChange={() => toggle(item.day)} className="size-4 accent-red-600" />
                    <span className="font-mono font-bold text-ink">{item.day}</span>
                  </span>
                  <span className="text-neutral-600">{item.age === 0 ? 'today' : `${item.age} day${item.age === 1 ? '' : 's'} ago`}</span>
                  <span className="font-mono">{formatBytes(item.bytes)}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-end justify-end gap-3">
            <label className="block">
              <span className="mb-1 block text-[11px] font-black uppercase tracking-wider text-ink">Tick days at least this old</span>
              <span className="flex items-center gap-2">
                <input value={olderThan} inputMode="numeric" onChange={(event) => setOlderThan(event.target.value.replace(/[^\d]/g, ''))}
                  className="min-h-[42px] w-20 border border-neutral-400 bg-canvas px-3 font-mono text-sm" />
                <span className="text-xs text-neutral-600">days</span>
                <button type="button" disabled={!valid} onClick={tickOlder}
                  className="btn-tactile min-h-[42px] border border-line bg-canvas px-3 text-[11px] font-black uppercase tracking-wider text-ink cursor-pointer disabled:opacity-50">Tick</button>
                <button type="button" onClick={() => setTicked(new Set(data.days.map((item) => item.day)))}
                  className="btn-tactile min-h-[42px] border border-line bg-canvas px-3 text-[11px] font-black uppercase tracking-wider text-ink cursor-pointer">All</button>
              </span>
            </label>
            <button type="button" disabled={!picked.length} onClick={() => setAsking(true)}
              className="btn-tactile inline-flex min-h-[46px] items-center gap-2 border-2 border-red-600 bg-canvas px-5 text-xs font-black uppercase tracking-wider text-red-700 cursor-pointer disabled:opacity-50">
              <Trash2 className="size-4" aria-hidden="true" />
              {picked.length ? `Delete ${picked.length} ${picked.length === 1 ? 'day' : 'days'} · ${formatBytes(pickedBytes)}` : 'Tick the days to delete'}
            </button>
          </div>
        </>)}

      {asking && (
        <Modal title="Delete for good?" icon={Trash2} size="md" busy={busy} onClose={close}
          footer={<div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={close}
              className="btn-tactile min-h-[46px] border border-line px-4 text-xs font-black uppercase tracking-wider text-ink">Cancel</button>
            <button type="button" disabled={busy || !password} onClick={() => void empty()}
              className="btn-tactile min-h-[46px] bg-red-600 px-5 text-xs font-black uppercase tracking-wider text-white disabled:opacity-50">
              {busy ? 'Deleting…' : `Delete ${formatBytes(pickedBytes)}`}
            </button>
          </div>}>
          <div className="space-y-3 text-sm text-ink">
            <p className="m-0">
              Delete {picked.map((item) => item.day).join(', ')} from the cleanup folder? This <strong>can&apos;t be undone</strong> (it
              does not go to the Recycle Bin): the deleted shots, photos not chosen and previews in them are gone.
            </p>
            <p className="m-0 text-xs text-neutral-600">Clients&apos; chosen photos and FOR EDITS are never in this folder and are not touched.</p>
            <label className="block">
              <span className="mb-1 block text-[11px] font-black uppercase tracking-wider">Your admin password</span>
              <input type="password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && password && !busy) void empty(); }}
                className="min-h-[42px] w-full border border-neutral-400 bg-canvas px-3 text-sm" />
            </label>
          </div>
        </Modal>
      )}
    </section>
  );
};
