import React from 'react';
import { CloudOff, Globe, RefreshCw } from 'lucide-react';
import { DataFeedback } from '../../../components/common/DataFeedback';
import { useWorkflowData } from '../../../hooks/useWorkflowData';
import { stationCard } from '../../workflow/StationLayout';

interface SyncReport {
  at: string; by: string; host: string; project: string; online: boolean; error: string;
  summaryAt: string; filesAt: string; pending: number; sentFiles: number; sentBytes: number;
}

const when = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
const at = (value: string) => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? when.format(new Date(time)) : '—';
};

/**
 * Admin → Owner Online: whether the owner sync on this PC is running and reaching Firebase. The owner
 * sees the studio's figures, each cashier's day close and the Excel files on their website.
 */
export const AdminOwnerTab: React.FC = () => {
  const { data, loading, error, refresh } = useWorkflowData<{ report: SyncReport | null; now: string }>('/owner-online/status', 15_000);
  const report = data?.report;
  const silentFor = report ? Date.parse(data.now) - Date.parse(report.at) : Infinity;
  const running = silentFor < 5 * 60_000;
  return (
    <section className={`${stationCard} space-y-4`} aria-label="Owner online">
      <div>
        <h2 className="m-0 flex items-center gap-2 text-sm font-black uppercase tracking-wider"><Globe className="size-4 text-gold" aria-hidden="true" /> Owner Online</h2>
        <p className="m-0 text-[11px] text-neutral-500">
          The owner checks the studio from home: the Analytics figures, each cashier's day close and every Excel export. The owner sync on this PC sends
          them whenever the PC has internet; StudioFlow itself stays on the studio network, and nothing online can change it.
        </p>
      </div>
      <DataFeedback loading={loading} error={error} onRetry={refresh} loadingMessage="Loading the sync status…" />
      {data && !report && (
        <p className="m-0 border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
          The owner sync has not reported yet. Set it up once (scripts/owner-sync/README.md); run.bat then starts it with the server.
        </p>
      )}
      {report && (
        <div className={`space-y-2 border p-3 text-xs ${!running ? 'border-amber-300 bg-amber-50 text-amber-900' : report.online
          ? 'border-emerald-400 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
          <p className="m-0 flex items-center gap-2 text-sm font-black">
            {running && report.online ? <RefreshCw className="size-4" aria-hidden="true" /> : <CloudOff className="size-4" aria-hidden="true" />}
            {!running ? 'The owner sync is not running (no report in the last 5 minutes).'
              : report.online ? 'Running and online: the owner sees up-to-date figures.' : 'Running, but not reaching Firebase.'}
          </p>
          {report.error && <p className="m-0 font-mono">{report.error}</p>}
          <dl className="m-0 grid gap-x-4 gap-y-1 font-mono text-[11px] sm:grid-cols-2">
            <div><dt className="inline font-bold">Last report: </dt><dd className="inline">{at(report.at)} · {report.host}</dd></div>
            <div><dt className="inline font-bold">Firebase project: </dt><dd className="inline">{report.project}</dd></div>
            <div><dt className="inline font-bold">Figures last sent: </dt><dd className="inline">{report.summaryAt ? at(report.summaryAt) : 'not yet'}</dd></div>
            <div><dt className="inline font-bold">Files last built: </dt><dd className="inline">{report.filesAt ? at(report.filesAt) : 'not yet'}</dd></div>
            <div><dt className="inline font-bold">Files waiting to send: </dt><dd className="inline">{report.pending}</dd></div>
            <div><dt className="inline font-bold">Sent since it started: </dt><dd className="inline">{report.sentFiles} files · {(report.sentBytes / 1_048_576).toFixed(1)} MB</dd></div>
            <div><dt className="inline font-bold">StudioFlow account: </dt><dd className="inline">{report.by}</dd></div>
          </dl>
        </div>
      )}
    </section>
  );
};
