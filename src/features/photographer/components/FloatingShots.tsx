import React, { useEffect, useState } from 'react';
import { Eye, ImageOff, Send } from 'lucide-react';
import type { AutoSend } from '../../camera/autoSend/useAutoSend';
import type { FloatingShot } from './FloatingShotsPrompt';

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit' });

/** A waiting photo, read straight from the laptop's EOS folder (nothing is uploaded to show it). */
function LocalThumb({ read, path, name, at }: { read: AutoSend['readLocal']; path: string; name: string; at: number }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    let made = '';
    void read(path).then((file) => {
      if (!live) return;
      made = URL.createObjectURL(file);
      setUrl(made);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [read, path]);
  return (
    <figure className="relative m-0 aspect-[3/4] w-24 shrink-0 overflow-hidden border-2 border-amber-500 bg-obsidian" title={name}>
      {url ? <img src={url} alt={name} className="size-full object-cover" />
        : <span className="grid size-full place-items-center text-neutral-500">{failed ? <ImageOff className="size-5" aria-hidden="true" /> : '…'}</span>}
      <figcaption className="absolute inset-x-0 bottom-0 bg-obsidian/80 px-1 font-mono text-[10px] text-white">{timeOf(at)}</figcaption>
    </figure>
  );
}

/**
 * The shots taken while the camera had no client, kept in view on the Photo Floor (the prompt pops up
 * when one arrives; this stays until they are sent or deleted).
 */
export const FloatingShots: React.FC<{
  shots: FloatingShot[];
  read: AutoSend['readLocal'];
  /** The client on set ('' = nobody): Send these goes to them (sending to them resumes). */
  clientName: string;
  busy: boolean;
  onSend: () => void;
  onView: () => void;
}> = ({ shots, read, clientName, busy, onSend, onView }) => {
  if (!shots.length) return null;
  const count = shots.length;
  return (
    <section aria-label="Shots waiting for a client" className="border-2 border-amber-500 bg-amber-50 p-3 text-amber-950">
      <div className="flex flex-wrap items-center gap-2">
        <p className="m-0 min-w-0 flex-1 text-sm font-bold">
          {count} shot{count === 1 ? ' was' : 's were'} taken with no client. {count === 1 ? 'It waits' : 'They wait'} on this laptop
          {clientName ? `: send ${count === 1 ? 'it' : 'them'} to ${clientName} if ${count === 1 ? 'it is' : 'they are'} theirs.` : ' until you select a client.'}
        </p>
        <button type="button" onClick={onView}
          className="btn-tactile inline-flex min-h-11 items-center gap-1.5 border border-amber-600 px-3 text-xs font-black uppercase tracking-wider text-amber-900 cursor-pointer">
          <Eye className="size-4" aria-hidden="true" /> View
        </button>
        {clientName && (
          <button type="button" onClick={onSend} disabled={busy}
            className="btn-tactile inline-flex min-h-11 items-center gap-1.5 bg-gold px-4 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
            <Send className="size-4" aria-hidden="true" /> Send {count === 1 ? 'it' : `these ${count}`} to {clientName}
          </button>
        )}
      </div>
      <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
        {shots.map((shot) => <LocalThumb key={shot.key} read={read} path={shot.path} name={shot.name} at={shot.lastModified} />)}
      </div>
    </section>
  );
};
