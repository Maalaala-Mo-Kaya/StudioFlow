import React, { useEffect, useState } from 'react';
import { DatabaseBackup } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { useToast } from '../../../context/ToastContext';

interface Backups {
  folder: string;
  backups: { name: string; size: number; at: string }[];
}

const when = (value: string) => new Date(value).toLocaleString('en-PH', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila',
});

/** The server's own database backups: made every day by itself, or here at once. */
export const BackupPanel: React.FC = () => {
  const { toast } = useToast();
  const [data, setData] = useState<Backups | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    pb.send<Backups>('/api/studioflow/backups', { requestKey: null }).then(setData)
      .catch((error: Error) => toast.error(error.message));
  }, [toast]);

  const backUp = async () => {
    setBusy(true);
    try {
      setData(await pb.send<Backups>('/api/studioflow/backups', { method: 'POST', requestKey: null }));
      toast.success('Backup made.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The backup could not be made.');
    } finally {
      setBusy(false);
    }
  };

  const latest = data?.backups[0];
  return (
    <section className="border border-line bg-panel p-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink flex items-center gap-2"><DatabaseBackup className="w-4 h-4" /> Database backups</h3>
        <button type="button" onClick={() => void backUp()} disabled={busy}
          className="btn-tactile min-h-[42px] border border-line bg-canvas px-4 text-[11px] font-black uppercase tracking-wider text-ink cursor-pointer disabled:opacity-50">
          {busy ? 'Backing up…' : 'Back up now'}
        </button>
      </div>
      <p className="text-xs text-neutral-500">
        Made by itself every day (when the server runs, and again from 5 PM). Photos are not included.
      </p>
      <p className="text-xs text-ink">
        {!data ? 'Loading…' : latest ? <>Latest: <strong>{when(latest.at)}</strong> · {data.backups.length} kept</> : 'No backup yet.'}
      </p>
      {data && (
        <p className="text-[11px] text-neutral-500 break-all">
          Folder on the server: {data.folder}. Copy it to a USB drive now and then: a broken disk loses these too.
        </p>
      )}
    </section>
  );
};
