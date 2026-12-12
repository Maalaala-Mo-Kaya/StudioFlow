import { useState } from 'react';
import { Images } from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { stationButton } from './StationLayout';

/** The usual reasons a client has no photo in their folder: one tap fills the reason. */
const HAND_REASONS = [
  'Photos copied from the camera card',
  'Client picked on the camera screen',
  'Photographed without the system (another camera or phone)',
  'Photos sent another way (flash drive, chat)',
];

/**
 * Why a client with no photos in the folder counts as done / picked by hand: asked every time and saved
 * with the record (the Chooser's Done with photos, Picked by hand, and the Photo Floor's Mark done).
 * `onSubmit` does the work; the popup closes when it returns.
 */
export function PickByHandModal({ ask, confirmText, onClose, onSubmit }: {
  ask: { name: string; onFloor: boolean };
  /** The button that saves (default depends on whether the client is still on the floor). */
  confirmText?: string;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = reason.trim().length >= 3;
  return (
    <Modal title={`${ask.name}: no photos in the folder`} icon={Images} size="md" busy={busy} onClose={onClose}
      footer={<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className={stationButton} disabled={busy} onClick={onClose}>Not yet</button>
        <button type="button" className={`${stationButton} bg-gold text-on-gold`} disabled={busy || !ready}
          onClick={() => { setBusy(true); void onSubmit(reason.trim()).finally(() => { setBusy(false); onClose(); }); }}>
          {busy ? 'Saving…' : confirmText ?? (ask.onFloor ? 'Done · picked by hand' : 'Record as picked by hand')}
        </button>
      </div>}>
      <div className="space-y-3 text-sm">
        <p className="m-0">No photo of this client is in their folder (they may have been photographed without the system). This records them as <strong>already picked</strong>{ask.onFloor ? ' and takes them off the Photo Floor' : ''}: they chose by hand. If they still need to be shot, press Not yet.</p>
        <div className="flex flex-wrap gap-2">
          {HAND_REASONS.map((text) => (
            <button key={text} type="button" onClick={() => setReason(text)}
              className={`${stationButton} text-[11px] ${reason === text ? 'border-gold bg-gold-wash' : ''}`}>{text}</button>
          ))}
        </div>
        <label className="block">
          <span className="mb-1 block text-[11px] font-bold uppercase">Reason (required)</span>
          <textarea value={reason} maxLength={300} rows={3} onChange={(event) => setReason(event.target.value)}
            placeholder="Why are there no photos here?" className="w-full border border-neutral-400 bg-canvas px-2 py-1.5 text-sm" />
        </label>
      </div>
    </Modal>
  );
}
