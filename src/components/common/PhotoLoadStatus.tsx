import { useEffect, useState } from 'react';
import { ImageOff, LoaderCircle, RotateCcw } from 'lucide-react';
import type { PhotoProgress } from '../../hooks/useAuthedImage';

const mb = (bytes: number) => (bytes / 1_048_576).toFixed(bytes < 10_485_760 ? 1 : 0);

/** What a photo that isn't on screen yet is waiting for, with the seconds, and Retry once it failed. */
export function PhotoLoadStatus({ progress, error, onRetry, compact = false }: {
  progress: PhotoProgress | undefined; error: string; onRetry: () => void; compact?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  const waiting = !error && progress?.phase !== 'done';
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [waiting]);

  if (error) {
    return (
      <div role="alert" className={`flex flex-col items-center justify-center gap-1.5 text-center ${compact ? 'px-2 text-[10px]' : 'max-w-md px-4 text-xs'} text-red-300`}>
        <ImageOff size={compact ? 16 : 28} aria-hidden="true" />
        <p className="m-0 font-bold">{compact ? 'Not loaded' : 'This shot could not be loaded.'}</p>
        <p className={`m-0 text-neutral-300 ${compact ? 'line-clamp-3' : ''}`} title={error}>{error}</p>
        <button type="button" onClick={(event) => { event.stopPropagation(); onRetry(); }}
          className={`btn-tactile inline-flex items-center gap-1 border border-gold font-black uppercase tracking-wider text-gold cursor-pointer ${compact ? 'min-h-8 px-2 text-[9px]' : 'mt-1 min-h-10 px-4 text-[11px]'}`}>
          <RotateCcw size={compact ? 12 : 14} aria-hidden="true" /> Retry
        </button>
      </div>
    );
  }

  const seconds = progress ? Math.max(0, Math.round((now - progress.since) / 1000)) : 0;
  const time = seconds >= 2 ? ` · ${seconds} s` : '';
  let text = 'Loading…';
  let detail = '';
  if (progress?.phase === 'queued') {
    text = progress.ahead > 0 ? `Waiting · ${progress.ahead} photo${progress.ahead === 1 ? '' : 's'} ahead` : 'Waiting…';
  } else if (progress?.phase === 'connecting') {
    text = `Asking the server${progress.attempt > 1 ? ` (try ${progress.attempt})` : ''}${time}`;
    if (seconds >= 6) detail = 'Slow to answer: the server PC or Wi-Fi is busy. It gives up and retries on its own after 20 s.';
  } else if (progress?.phase === 'downloading') {
    text = progress.total
      ? `Downloading ${mb(progress.loaded)} of ${mb(progress.total)} MB${time}`
      : `Downloading ${mb(progress.loaded)} MB${time}`;
    if (seconds >= 8) detail = 'Slow download: the Wi-Fi may be weak or busy.';
  } else if (progress?.phase === 'retrying') {
    text = 'Trying again…';
    detail = progress.error;
  }
  const percent = progress?.phase === 'downloading' && progress.total ? Math.min(100, (progress.loaded / progress.total) * 100) : null;

  return (
    <div role="status" className={`flex flex-col items-center justify-center gap-1.5 text-center ${compact ? 'px-2 text-[10px]' : 'max-w-md px-4 text-xs'} text-neutral-300`}>
      <LoaderCircle size={compact ? 14 : 22} className="motion-safe:animate-spin text-gold" aria-hidden="true" />
      <p className="m-0 font-mono">{text}</p>
      {percent !== null && (
        <span className={`block h-1 overflow-hidden bg-neutral-700 ${compact ? 'w-3/4' : 'w-56'}`} aria-hidden="true">
          <span className="block h-full bg-gold transition-[width]" style={{ width: `${percent}%` }} />
        </span>
      )}
      {detail && <p className={`m-0 ${progress?.phase === 'retrying' ? 'text-amber-300' : 'text-neutral-400'} ${compact ? 'line-clamp-2' : ''}`}>{detail}</p>}
    </div>
  );
}
