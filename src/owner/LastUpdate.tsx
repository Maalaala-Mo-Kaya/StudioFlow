import { useEffect, useState } from 'react';
import { CloudOff, RefreshCw } from 'lucide-react';
import type { OwnerStatus, OwnerSummary } from './ownerTypes';

const when = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function ago(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/**
 * How fresh the figures are. The studio works offline; it sends when the PC has internet, so the
 * owner always sees when that last happened and when the figures were made.
 */
export function LastUpdate({ summary, status }: { summary: OwnerSummary | null | undefined; status: OwnerStatus | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!summary) return null;
  const built = Date.parse(summary.builtAt);
  const seen = status ? Date.parse(status.at) : NaN;
  const lastContact = Number.isFinite(seen) ? Math.max(seen, built) : built;
  const quiet = now - lastContact > 15 * 60_000;
  return (
    <div role="status" className={`flex flex-wrap items-center gap-x-3 gap-y-1 border p-3 text-xs ${quiet
      ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-line bg-panel text-neutral-600'}`}>
      {quiet ? <CloudOff className="size-4 shrink-0" aria-hidden="true" /> : <RefreshCw className="size-4 shrink-0 text-gold" aria-hidden="true" />}
      <span>
        {/* The figures are sent again only when they change; the heartbeat says the studio was checking. */}
        <strong className="text-ink">Studio last in touch {ago(now - lastContact)}</strong>
        {' · '}figures last changed {when.format(new Date(built))} (studio time)
      </span>
      {quiet && <span className="w-full">The studio PC is off or has no internet. You see what it sent last; it catches up by itself once it is back online.</span>}
      {!quiet && status?.pending ? <span>{status.pending} file{status.pending === 1 ? '' : 's'} still on the way.</span> : null}
      {status?.error && !quiet && <span className="w-full text-amber-800">Studio PC: {status.error}</span>}
    </div>
  );
}
