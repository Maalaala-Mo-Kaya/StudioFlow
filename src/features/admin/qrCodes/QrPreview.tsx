import { useId, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Download, Printer, QrCode } from 'lucide-react';
import { downloadBlob } from '../../../utils/downloadBlob';
import type { QrImage } from '../../../utils/qrImage';
import { stationButton, stationCard } from '../../workflow/StationLayout';
import { managedQrUrl, type QrKind } from './qrCodes';

const quiet = `${stationButton} bg-canvas! text-ink! hover:text-gold!`;

export interface QrPreviewData {
  kind: QrKind;
  title: string;
  detail: string;
  security?: string;
  image: QrImage;
}

export function QrGraphic({ image, className }: { image: QrImage; className: string }) {
  return (
    <svg role="img" aria-label="Scannable QR code" viewBox={`0 0 ${image.size} ${image.size}`}
      className={className} shapeRendering="crispEdges">
      <rect width={image.size} height={image.size} fill="#fff" />
      <path d={image.path} fill="#000" />
    </svg>
  );
}

export function ManagedQrAddress({ slug }: { slug: string }) {
  const address = managedQrUrl(slug);
  const { hostname } = new URL(address);
  const loopback = hostname === 'localhost' || hostname === '[::1]' || /^127\./.test(hostname);
  return (
    <div className="space-y-1">
      <p className="break-all font-mono text-xs text-neutral-700">{address}</p>
      {loopback && (
        <p className="text-sm text-gold">This address works on the server computer. Open StudioFlow at its network address before downloading a code for phones.</p>
      )}
    </div>
  );
}

async function exportImage({ title, image }: QrPreviewData, format: 'png' | 'svg') {
  const filename = title.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'studioflow-qr';
  const { size, path } = image;
  // Use a whole number of pixels per module to preserve crisp edges in PNG.
  const pixels = size * Math.ceil(1024 / size);
  const svg = new Blob([
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`,
  ], { type: 'image/svg+xml' });
  if (format === 'svg') {
    downloadBlob(svg, `${filename}.svg`);
    return;
  }
  const url = URL.createObjectURL(svg);
  try {
    const graphic = new Image();
    graphic.src = url;
    await graphic.decode();
    const canvas = document.createElement('canvas');
    canvas.width = pixels;
    canvas.height = pixels;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable.');
    context.imageSmoothingEnabled = false;
    context.drawImage(graphic, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG conversion failed.');
    downloadBlob(blob, `${filename}.png`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function QrPreview({
  preview, children, heading = 'QR Preview', empty = 'Generate a QR code to preview it here.', scanLine, side = false, bare = false, compact = false,
}: {
  preview: QrPreviewData | null;
  children?: ReactNode;
  heading?: string;
  empty?: string;
  /** The line printed under the code, instead of the one for its kind. */
  scanLine?: string;
  /** A short card: the code on the left, its link and buttons beside it. */
  side?: boolean;
  /** Inside a popup, which has its own frame and title: no card, heading or title of its own. */
  bare?: boolean;
  /** With bare: a small code and short button names, for a popup that must not scroll. */
  compact?: boolean;
}) {
  const headingId = useId();
  const [printing, setPrinting] = useState<QrPreviewData | null>(null);
  const [downloadError, setDownloadError] = useState('');

  function print(data: QrPreviewData) {
    window.addEventListener('afterprint', () => setPrinting(null), { once: true });
    flushSync(() => setPrinting(data));
    window.print();
  }

  async function download(data: QrPreviewData, format: 'png' | 'svg') {
    setDownloadError('');
    try {
      await exportImage(data, format);
    } catch {
      setDownloadError('The download could not be created. Try again.');
    }
  }

  const short = side || compact;
  const actions = (data: QrPreviewData) => (
    <div className={short ? 'grid grid-cols-2 gap-2' : 'flex flex-wrap gap-2'}>
      <button type="button" className={short ? `${stationButton} col-span-2` : stationButton} onClick={() => print(data)}><Printer size={15} /> {short ? 'Print' : 'Print QR Code'}</button>
      <button type="button" className={short ? quiet : stationButton} aria-label="Download PNG" onClick={() => void download(data, 'png')}><Download size={15} /> {short ? 'PNG' : 'Download PNG'}</button>
      <button type="button" className={short ? quiet : stationButton} aria-label="Download SVG" onClick={() => void download(data, 'svg')}><Download size={15} /> {short ? 'SVG' : 'Download SVG'}</button>
    </div>
  );

  return (
    <section className={`${bare ? '' : stationCard} min-w-0 ${side ? 'space-y-2 p-3! sm:p-3!' : 'space-y-4'}`} aria-labelledby={bare ? undefined : headingId}>
      {!bare && <h2 id={headingId} className="font-black uppercase tracking-wide text-ink">{heading}</h2>}
      {side ? (
        <div className="flex items-center gap-3">
          {preview ? <QrGraphic image={preview.image} className="block size-32 shrink-0 2xl:size-40" /> : (
            <div className="grid size-32 shrink-0 2xl:size-40 place-content-center justify-items-center gap-2 border border-dashed border-line bg-canvas p-2 text-center text-xs text-neutral-700">
              <QrCode className="size-8 text-gold" aria-hidden="true" />
              <p>{empty}</p>
            </div>
          )}
          {preview && (
            <div className="min-w-0 flex-1 space-y-2">
              <p className="break-all text-sm font-bold text-ink">{preview.detail}</p>
              {actions(preview)}
              {downloadError && <p role="alert" className="text-sm text-red-600">{downloadError}</p>}
            </div>
          )}
        </div>
      ) : preview ? (
        <>
          <div className={`bg-obsidian border border-line text-center ${compact ? 'p-2' : 'p-4'}`}>
            {!bare && <h3 className="text-lg font-black text-gold break-words">{preview.title}</h3>}
            <p className="mt-1 text-sm text-ink break-words">{preview.detail}</p>
            {preview.security && <p className="text-xs text-gold-soft">{preview.security}</p>}
            <QrGraphic image={preview.image} className={`mx-auto block w-full ${compact ? 'mt-2 max-w-48' : 'mt-4 max-w-64'}`} />
          </div>
          {actions(preview)}
          {downloadError && <p role="alert" className="text-sm text-red-600">{downloadError}</p>}
        </>
      ) : (
        <div className="grid min-h-52 place-content-center justify-items-center gap-3 border border-dashed border-line bg-canvas p-4 text-center text-sm text-neutral-700">
          <QrCode className="size-12 text-gold" aria-hidden="true" />
          <p>{empty}</p>
        </div>
      )}
      {side && preview?.security && <p className="text-xs text-gold-soft">{preview.security}</p>}
      {children}
      {printing && createPortal(
        <div className="sf-print-root theme-paper">
          <section style={{ color: '#111', background: '#fff', textAlign: 'center', padding: '0.6in' }}>
            <p style={{ letterSpacing: '.18em', fontSize: '11pt' }}>STUDIOFLOW</p>
            <h1 style={{ fontSize: '25pt', overflowWrap: 'anywhere' }}>{printing.title}</h1>
            <p style={{ overflowWrap: 'anywhere' }}>{printing.detail}</p>
            <QrGraphic image={printing.image} className="mx-auto block w-full max-w-[4in]" />
            <p style={{ fontWeight: 'bold', fontSize: '14pt' }}>
              {scanLine ?? (printing.kind === 'wifi' ? 'SCAN TO CONNECT TO WI-FI' : 'SCAN TO OPEN THE LINK')}
            </p>
          </section>
        </div>, document.body,
      )}
    </section>
  );
}
