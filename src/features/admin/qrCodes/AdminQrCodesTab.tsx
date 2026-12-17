import { useState } from 'react';
import { Archive, QrCode, Server } from 'lucide-react';
import { QrEditor } from './QrEditor';
import { SavedQrCodes } from './SavedQrCodes';
import { ServerQrCodes } from './ServerQrCodes';

const views = [
  { id: 'server', label: 'This server', icon: Server },
  { id: 'custom', label: 'Custom QR code', icon: QrCode },
  { id: 'saved', label: 'Saved QR codes', icon: Archive },
] as const;
type View = (typeof views)[number]['id'];

export function AdminQrCodesTab() {
  // Always opens on the server's own codes: they are what people come here for.
  const [view, setView] = useState<View>('server');
  const [newEditor, setNewEditor] = useState(0);

  return (
    <section className="space-y-3" aria-labelledby="qr-module-heading">
      <h1 id="qr-module-heading" className="sr-only">QR Code Generator</h1>
      <div role="group" aria-label="QR Code Generator sections" className="flex flex-wrap gap-2">
        {views.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}
            className={`btn-tactile inline-flex min-h-10 cursor-pointer items-center gap-2 border px-3 text-xs font-black uppercase tracking-wide ${
              view === id ? 'border-gold bg-gold text-on-gold' : 'border-line bg-panel text-ink hover:bg-gold-wash'}`}>
            <Icon className="size-4" aria-hidden="true" /> {label}
          </button>
        ))}
      </div>
      {view === 'custom' ? (
        <QrEditor key={newEditor} record={null} onNew={() => setNewEditor((current) => current + 1)} />
      ) : view === 'saved' ? <SavedQrCodes /> : <ServerQrCodes />}
    </section>
  );
}
