import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, Loader2, Trash2 } from 'lucide-react';
import { downloadFile, removeRequest, requestFile, watchFiles, watchRequests } from './firebase';
import { REQUEST_KINDS, type OwnerFileGroup, type OwnerFileInfo, type OwnerRequest, type OwnerRequestKind } from './ownerTypes';

const GROUPS: { id: OwnerFileGroup; title: string; about: string }[] = [
  { id: 'audit', title: 'Audit Export', about: 'Summary with checks, every job order, payment, refund and discount, by school and package.' },
  { id: 'overall', title: 'Overall Excel', about: 'Every job order by school (or by level), with the Studio / MUA split and the MUA payout sheets; and the owner master list, with Studio and MUA money apart and who gets each MUA charge.' },
  { id: 'mua', title: 'MUA performance & payouts', about: 'Each artist\'s completed services, earnings, what was paid and what is owed.' },
  { id: 'dayclose', title: 'Cashier day close', about: 'Each cashier\'s count beside the system, with every recount.' },
  { id: 'ledger', title: 'Settlement & ledger', about: 'Every client\'s billing, payments, balance and refunds (CSV, opens in Excel).' },
];
const PERIOD_ORDER = ['Today', 'This month', 'This Month', 'All time', 'All Time'];
const when = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const size = (bytes: number) => (bytes < 1_048_576 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`);
const manilaDay = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);

/** The Excel files the studio PC keeps ready, and files for other dates on request. */
export const OwnerDownloads: React.FC = () => {
  const [files, setFiles] = useState<OwnerFileInfo[]>();
  const [requests, setRequests] = useState<OwnerRequest[]>([]);
  const [error, setError] = useState('');
  useEffect(() => watchFiles(setFiles, setError), []);
  useEffect(() => watchRequests(setRequests), []);

  const standard = (files ?? []).filter((file) => !file.request);
  const byKey = new Map((files ?? []).map((file) => [file.key, file]));
  return (
    <div className="space-y-4">
      {error && <p role="alert" className="m-0 border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!files && !error && <p role="status" className="text-sm text-neutral-500">Loading the list of files…</p>}
      {files && !standard.length && (
        <p className="m-0 border border-dashed border-line p-6 text-center text-sm text-neutral-600">
          No files yet. The studio PC sends them once it is on with the owner sync running and has internet.
        </p>
      )}
      {GROUPS.map((group) => {
        const list = standard.filter((file) => file.group === group.id)
          .sort((a, b) => PERIOD_ORDER.indexOf(a.period) - PERIOD_ORDER.indexOf(b.period) || a.title.localeCompare(b.title));
        if (!list.length) return null;
        return (
          <section key={group.id} className="border-2 border-line bg-panel p-4">
            <h2 className="m-0 flex items-center gap-2 text-xs font-black uppercase tracking-wider"><FileSpreadsheet className="size-4 text-gold" aria-hidden="true" /> {group.title}</h2>
            <p className="m-0 mb-2 text-[11px] text-neutral-500">{group.about}</p>
            <ul className="m-0 list-none divide-y divide-[var(--color-line)] p-0">
              {list.map((file) => <FileRow key={file.key} file={file} />)}
            </ul>
          </section>
        );
      })}
      <RequestForm requests={requests} files={byKey} />
    </div>
  );
};

function FileRow({ file, label }: { file: OwnerFileInfo; label?: string }) {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState('');
  const start = async () => {
    if (progress !== null) return;
    setError('');
    setProgress(0);
    try {
      await downloadFile(file, setProgress);
    } catch (err) {
      setError(err instanceof Error && !/offline|network|unavailable/i.test(err.message) ? err.message : 'The download stopped: check your internet connection, then try again.');
    } finally {
      setProgress(null);
    }
  };
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0">
        <p className="m-0 text-sm font-black">{label ?? `${file.title} · ${file.period}`}</p>
        <p className="m-0 font-mono text-[11px] text-neutral-500">{file.fileName} · {size(file.size)} · made {when.format(new Date(file.builtAt))}</p>
        {error && <p role="alert" className="m-0 text-[11px] text-red-700">{error}</p>}
      </div>
      <button type="button" onClick={() => void start()} disabled={progress !== null}
        className="btn-tactile inline-flex min-h-10 shrink-0 items-center gap-1.5 bg-gold px-4 text-[10px] font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-70">
        {progress === null ? <Download className="size-3.5" aria-hidden="true" /> : <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />}
        {progress === null ? 'Download' : `Downloading ${Math.round(progress * 100)}%`}
      </button>
    </li>
  );
}

const STATUS_TEXT: Record<OwnerRequest['status'], string> = {
  new: 'Waiting for the studio PC (it makes the file the next time it is online)',
  building: 'The studio PC is making it…', ready: 'Ready', failed: 'Could not be made',
};

function RequestForm({ requests, files }: { requests: OwnerRequest[]; files: Map<string, OwnerFileInfo> }) {
  const today = manilaDay();
  const [kind, setKind] = useState<OwnerRequestKind>('audit');
  const [from, setFrom] = useState(today.slice(0, 8) + '01');
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || from > to) return;
    setBusy(true);
    setError('');
    try { await requestFile(kind, from, to); } catch { setError('Could not send the request. Check your internet connection.'); }
    setBusy(false);
  };
  return (
    <section className="border-2 border-line bg-panel p-4">
      <h2 className="m-0 text-xs font-black uppercase tracking-wider">A file for other dates</h2>
      <p className="m-0 mb-3 text-[11px] text-neutral-500">The studio PC makes it with the same numbers as StudioFlow and sends it here, usually within a minute or two while it is online.</p>
      <form onSubmit={(event) => void submit(event)} className="flex flex-wrap items-end gap-2">
        <label className="text-[11px] font-black uppercase tracking-wider">
          File
          <select value={kind} onChange={(event) => setKind(event.target.value as OwnerRequestKind)}
            className="mt-1 block min-h-10 border border-neutral-400 bg-canvas px-2 text-xs font-bold normal-case tracking-normal">
            {(Object.keys(REQUEST_KINDS) as OwnerRequestKind[]).map((id) => <option key={id} value={id}>{REQUEST_KINDS[id]}</option>)}
          </select>
        </label>
        <label className="text-[11px] font-black uppercase tracking-wider">
          {kind === 'audit' ? 'Since' : 'From'}
          <input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)}
            className="mt-1 block min-h-10 border border-neutral-400 bg-canvas px-2 font-mono text-xs" />
        </label>
        {kind !== 'audit' && (
          <label className="text-[11px] font-black uppercase tracking-wider">
            To
            <input type="date" value={to} min={from} max={today} onChange={(event) => setTo(event.target.value)}
              className="mt-1 block min-h-10 border border-neutral-400 bg-canvas px-2 font-mono text-xs" />
          </label>
        )}
        <button type="submit" disabled={busy || from > to}
          className="btn-tactile min-h-10 bg-gold px-4 text-[10px] font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-60">
          {busy ? 'Sending…' : 'Ask the studio PC'}
        </button>
      </form>
      {kind === 'audit' && <p className="m-0 mt-1 text-[11px] text-neutral-500">The Audit Export counts from that day up to now, like Admin → Analytics.</p>}
      {error && <p role="alert" className="m-0 mt-2 text-xs text-red-700">{error}</p>}
      {requests.length > 0 && (
        <ul className="m-0 mt-3 list-none divide-y divide-[var(--color-line)] border-t border-line p-0">
          {requests.map((request) => {
            const file = request.fileKey ? files.get(request.fileKey) : undefined;
            const label = `${REQUEST_KINDS[request.kind]} · ${request.kind === 'audit' ? `since ${request.from}` : request.from === request.to ? request.from : `${request.from} to ${request.to}`}`;
            if (request.status === 'ready' && file) return <FileRow key={request.id} file={file} label={label} />;
            return (
              <li key={request.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                <span>
                  <b>{label}</b>
                  <span className={`block text-[11px] ${request.status === 'failed' ? 'text-red-700' : 'text-neutral-500'}`}>
                    {STATUS_TEXT[request.status]}{request.error ? `: ${request.error}` : ''}
                  </span>
                </span>
                <button type="button" onClick={() => void removeRequest(request.id)} aria-label="Remove this request"
                  className="p-2 text-neutral-500 hover:text-red-700 cursor-pointer"><Trash2 className="size-4" /></button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
