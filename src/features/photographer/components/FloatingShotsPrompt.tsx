import React, { useEffect, useState } from 'react';
import { ImageOff, Send, Trash2, TriangleAlert } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import type { AutoSend } from '../../camera/autoSend/useAutoSend';

/** A shot taken while the camera had no client, still on this laptop. */
export interface FloatingShot { key: string; path: string; name: string; lastModified: number }

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString('en-PH', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', second: '2-digit' });

/** Read straight from the laptop's EOS folder (nothing is uploaded to show it). */
function LocalPhoto({ read, path, name, at }: { read: AutoSend['readLocal']; path: string; name: string; at: number }) {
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
    <figure className="relative m-0 aspect-[3/4] overflow-hidden border-2 border-amber-500 bg-black" title={name}>
      {url ? <img src={url} alt={name} className="size-full object-contain" />
        : <span className="grid size-full place-items-center text-neutral-500">{failed ? <ImageOff className="size-6" aria-hidden="true" /> : 'Loading…'}</span>}
      <figcaption className="absolute inset-x-0 bottom-0 bg-black/80 px-2 py-0.5 font-mono text-[11px] text-white">{timeOf(at)}</figcaption>
    </figure>
  );
}

/**
 * Pops up on the Photo Floor as soon as a shot arrives while the camera has no client (sending paused,
 * the shots popup closed, or nobody selected): it shows the shots and sends them to the client on set,
 * or waits ("Not now") while the photographer selects the right client.
 */
export const FloatingShotsPrompt: React.FC<{
  shots: FloatingShot[];
  read: AutoSend['readLocal'];
  /** The client on set (linked or paused); '' when nobody is. */
  targetName: string;
  busy: boolean;
  onSend: () => void;
  /** Only shots still to check can be deleted here (the others were refused by the server already). */
  onDelete?: () => void;
  onClose: () => void;
}> = ({ shots, read, targetName, busy, onSend, onDelete, onClose }) => {
  const count = shots.length;
  return (
    <Modal title={`${count} shot${count === 1 ? '' : 's'} with no client`} icon={TriangleAlert} size="lg" busy={busy} onClose={onClose}
      subtitle="Taken while the camera wasn't sending to anyone. They wait on this laptop."
      footer={<div className="flex flex-wrap items-center justify-end gap-2">
        {onDelete && (
          <button type="button" onClick={onDelete} disabled={busy}
            className="btn-tactile mr-auto inline-flex min-h-11 items-center gap-1.5 border border-red-600 px-4 text-xs font-black uppercase tracking-wider text-red-700 cursor-pointer disabled:opacity-50">
            <Trash2 className="size-4" aria-hidden="true" /> Delete {count === 1 ? 'it' : 'them'}
          </button>
        )}
        <button type="button" onClick={onClose} disabled={busy}
          className="btn-tactile min-h-11 border border-line px-4 text-xs font-black uppercase tracking-wider text-ink cursor-pointer">
          {targetName ? 'Not now' : 'Select a client first'}
        </button>
        {targetName && (
          <button type="button" onClick={onSend} disabled={busy}
            className="btn-tactile inline-flex min-h-11 items-center gap-1.5 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer disabled:opacity-50">
            <Send className="size-4" aria-hidden="true" /> {busy ? 'Sending…' : `Send to ${targetName}`}
          </button>
        )}
      </div>}>
      <div className="space-y-3 text-sm">
        <p className="m-0 text-ink">
          {targetName
            ? <>Are {count === 1 ? 'this' : 'these'} of <strong>{targetName}</strong>? Send {count === 1 ? 'it' : 'them'} to their folder (sending to them resumes). If {count === 1 ? 'it is' : 'they are'} of someone else, choose Not now and select that client in the queue.</>
            : <>Select the client {count === 1 ? 'it is' : 'they are'} of in the queue, then send {count === 1 ? 'it' : 'them'} from the amber box on the Photo Floor.</>}
        </p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {shots.map((shot) => <LocalPhoto key={shot.key} read={read} path={shot.path} name={shot.name} at={shot.lastModified} />)}
        </div>
      </div>
    </Modal>
  );
};
