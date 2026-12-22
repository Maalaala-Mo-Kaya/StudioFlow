import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, Columns2, GitCompareArrows, ImageOff, Link2, Maximize2, Minus, Plus, Scan, X } from 'lucide-react';
import { useAuthedImage } from '../../hooks/useAuthedImage';
import { workflowApi } from '../../hooks/useWorkflowData';
import { untagged } from '../camera/shotTypes';

/** `w` × `h`: the photo's shape as shown (from the server), when known. */
export interface ViewerPhoto { id: string; name: string; group: string; w?: number; h?: number }

// `preview`: the photo's small copy when there is one (side by side views); the full-size photo otherwise.
const photoUrl = (path: string, photo: ViewerPhoto, preview = false) =>
  `${workflowApi}${path}/image/${photo.id}?${new URLSearchParams({ group: photo.group, name: photo.name, ...(preview ? { preview: '1' } : {}) })}`;

/** View all: portrait shots side by side, this many per screen; landscape shots as big as they fit, this many. */
const PORTRAITS_PER_PAGE = 7;
const LANDSCAPES_PER_PAGE = 4;

/** Pages of View all: the portrait shots (in one row each) first, then the landscape ones. */
function pagesOf(photos: ViewerPhoto[], aspectOf: (photo: ViewerPhoto) => number) {
  const chunk = (list: ViewerPhoto[], size: number, portrait: boolean) =>
    Array.from({ length: Math.ceil(list.length / size) }, (_, i) => ({ portrait, photos: list.slice(i * size, i * size + size) }));
  const portraits = photos.filter((photo) => aspectOf(photo) < 0.95);
  const landscapes = photos.filter((photo) => aspectOf(photo) >= 0.95);
  return [...chunk(portraits, PORTRAITS_PER_PAGE, true), ...chunk(landscapes, LANDSCAPES_PER_PAGE, false)];
}

/**
 * One photo. `fill`: it fits inside a box of fixed size (side by side on one screen). Otherwise it
 * takes the full width of its column at its own shape (wide for landscape, tall for portrait).
 */
function ViewerImage({ path, photo, fill, preview = false, view, onShape }: {
  path: string; photo: ViewerPhoto; fill: boolean; preview?: boolean;
  /** Zoom and pan (Compare). */
  view?: ZoomView;
  /** Reports the photo's width / height once it has loaded. */
  onShape?: (aspect: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const image = useAuthedImage(photoUrl(path, photo, preview), box);
  return (
    <div ref={box} className={fill ? 'flex size-full min-h-0 items-center justify-center overflow-hidden' : 'flex w-full items-center justify-center'}>
      {image.src
        ? <img src={image.src} alt={untagged(photo.name)}
          onLoad={(event) => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            if (width && height) onShape?.(width / height);
          }}
          draggable={false} style={view ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } : undefined}
          className={fill ? 'max-h-full max-w-full object-contain' : 'h-auto max-h-[85dvh] w-full object-contain'} />
        : <p className={`m-0 flex flex-col items-center justify-center gap-1 text-xs text-neutral-400 ${fill ? '' : 'aspect-[3/2] w-full'}`}>
          {image.failed && <ImageOff size={18} />}{image.failed ? 'Image unavailable' : 'Loading photo…'}
        </p>}
    </div>
  );
}

interface ZoomView { scale: number; x: number; y: number }
const FIT: ZoomView = { scale: 1, x: 0, y: 0 };
const ZOOM_MAX = 8;

/** Compare: a photo's area where the wheel zooms around the pointer, drag pans, two fingers pinch, double-click toggles 2.5×, and − / + / Fit buttons. */
function ZoomBox({ view, onView, children }: { view: ZoomView; onView: (change: (current: ZoomView) => ZoomView) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // Fingers on the photo: one drags, two pinch (`distance` = how far apart they were when the pinch began).
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ x: number; y: number; distance: number; start: ZoomView } | null>(null);
  const clamp = (next: ZoomView): ZoomView => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect || next.scale <= 1) return FIT;
    const limitX = (rect.width * (next.scale - 1)) / 2;
    const limitY = (rect.height * (next.scale - 1)) / 2;
    return { scale: next.scale, x: Math.max(-limitX, Math.min(limitX, next.x)), y: Math.max(-limitY, Math.min(limitY, next.y)) };
  };
  /** Zoom to `scale` (or by a factor) keeping the point (clientX, clientY) still; the centre when none. */
  const zoom = (change: (scale: number) => number, clientX?: number, clientY?: number) => onView((current) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return current;
    const target = Math.max(1, Math.min(ZOOM_MAX, change(current.scale)));
    const px = (clientX ?? rect.left + rect.width / 2) - (rect.left + rect.width / 2);
    const py = (clientY ?? rect.top + rect.height / 2) - (rect.top + rect.height / 2);
    const ratio = target / current.scale;
    return clamp({ scale: target, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio });
  });
  // The wheel needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoom((scale) => scale * (event.deltaY < 0 ? 1.2 : 1 / 1.2), event.clientX, event.clientY);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  });
  const release = (event: React.PointerEvent) => {
    pointers.current.delete(event.pointerId);
    const rest = [...pointers.current.values()][0];
    drag.current = rest ? { x: rest.x, y: rest.y, distance: 0, start: view } : null;
  };
  const zoomed = view.scale > 1;
  const control = 'grid size-8 place-items-center border border-neutral-600 bg-black/70 text-white hover:border-gold cursor-pointer disabled:opacity-40';
  const stop = { onPointerDown: (event: React.PointerEvent) => event.stopPropagation(), onDoubleClick: (event: React.MouseEvent) => event.stopPropagation() };
  return (
    <div ref={box} className={`relative size-full min-h-0 touch-none select-none overflow-hidden ${zoomed ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const [a, b] = [...pointers.current.values()];
        drag.current = b
          ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y), start: view }
          : { x: a.x, y: a.y, distance: 0, start: view };
      }}
      onPointerMove={(event) => {
        if (!pointers.current.has(event.pointerId) || !drag.current) return;
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        const [a, b] = [...pointers.current.values()];
        const { x, y, distance, start } = drag.current;
        if (b && distance) {
          const ratio = Math.hypot(a.x - b.x, a.y - b.y) / distance;
          zoom(() => start.scale * ratio, (a.x + b.x) / 2, (a.y + b.y) / 2);
        } else if (start.scale > 1) onView(() => clamp({ scale: start.scale, x: start.x + event.clientX - x, y: start.y + event.clientY - y }));
      }}
      onPointerUp={release} onPointerCancel={release}
      onDoubleClick={(event) => zoom((scale) => (scale > 1 ? 1 : 2.5), event.clientX, event.clientY)}>
      {children}
      <div className="absolute bottom-1 right-1 flex items-center gap-1" {...stop}>
        <button type="button" aria-label="Zoom out" title="Zoom out" disabled={!zoomed} onClick={() => zoom((scale) => scale / 1.4)} className={control}><Minus size={14} /></button>
        <span className="min-w-11 bg-black/70 px-1 py-1 text-center font-mono text-[11px] text-white" aria-live="polite">{Math.round(view.scale * 100)}%</span>
        <button type="button" aria-label="Zoom in" title="Zoom in" disabled={view.scale >= ZOOM_MAX} onClick={() => zoom((scale) => scale * 1.4)} className={control}><Plus size={14} /></button>
        <button type="button" aria-label="Fit the whole photo" title="Fit the whole photo" disabled={!zoomed} onClick={() => onView(() => FIT)} className={control}><Scan size={14} /></button>
      </div>
    </div>
  );
}

type View = { kind: 'all' } | { kind: 'compare' } | { kind: 'one'; index: number };

/**
 * Columns for `count` photos of shape `aspect` (width / height) on a `width` × `height` area:
 * the number that shows each photo biggest. Landscape photos stack (2 over 1), portraits sit in a row.
 */
function bestColumns(count: number, aspect: number, width: number, height: number, gap = 12) {
  let best = 1;
  let bestSize = 0;
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const cellWidth = (width - gap * (columns - 1)) / columns;
    const cellHeight = (height - gap * (rows - 1)) / rows - 40; // the name and buttons under each photo
    const size = Math.min(cellWidth, cellHeight * aspect);
    if (size > bestSize + 1) { best = columns; bestSize = size; }
  }
  return best;
}

function useScreenSize() {
  const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

/**
 * One shot type group full screen for the Chooser, three ways:
 * - All: portrait shots side by side in one row, up to 7 a screen; landscape shots as big as they fit,
 *   up to 4 a screen; more go on the next pages (← → or the arrows). Shown from the small copies.
 * - Compare: the photos ticked (2 or more) "Compare", side by side on one screen, as big as they fit.
 * - One by one: one photo, ← → to move.
 * The client chooses in every view; the same rules apply as on the page (one per type: choosing
 * another swaps it).
 */
export function ChooserGroupViewer({ title, photos, path, selected, disabled, summary, startIndex, onToggle, onClose }: {
  title: string;
  photos: ViewerPhoto[];
  path: string;
  selected: Set<string>;
  disabled: boolean;
  /** "1 selected of 3", shown in the header. */
  summary: string;
  /** null: all; a number: that photo on its own. */
  startIndex: number | null;
  onToggle: (id: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>(startIndex === null ? { kind: 'all' } : { kind: 'one', index: startIndex });
  // Where Esc goes back to from one by one (or compare): the view it was opened from.
  const [back, setBack] = useState<View | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  // Compare zoom: each photo on its own, or (linked) one zoom shared by all of them under the key '*'.
  const [zooms, setZooms] = useState<Record<string, ZoomView>>({});
  const [linked, setLinked] = useState(false);
  const zoomOf = (id: string) => zooms[linked ? '*' : id] ?? FIT;
  const changeZoom = (id: string) => (change: (current: ZoomView) => ZoomView) => {
    const key = linked ? '*' : id;
    setZooms((all) => ({ ...all, [key]: change(all[key] ?? FIT) }));
  };
  // Each photo's shape: from the server, or measured once it loads (landscape until then).
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const aspectOf = (photo: ViewerPhoto) => (photo.w && photo.h ? photo.w / photo.h : measured[photo.id] ?? 1.5);
  const pages = pagesOf(photos, aspectOf);
  const [pageAt, setPageAt] = useState(0);
  const page = Math.min(pageAt, Math.max(0, pages.length - 1));
  const screen = useScreenSize();
  const comparing = photos.filter((photo) => compare.includes(photo.id));
  const index = view.kind === 'one' ? Math.min(view.index, photos.length - 1) : -1;
  const current = index >= 0 ? photos[index] : undefined;

  const open = (next: View) => {
    setBack(view.kind === 'one' ? back : view);
    if (next.kind === 'compare') setZooms({});
    setView(next);
  };
  const toggleCompare = (id: string) => setCompare((list) => list.includes(id)
    ? list.filter((value) => value !== id)
    : [...list, id]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (view.kind !== 'all' && back) { setView(back); setBack(null); } else onClose();
      } else if (view.kind === 'all' && event.key === 'ArrowLeft' && page > 0) setPageAt(page - 1);
      else if (view.kind === 'all' && event.key === 'ArrowRight' && page < pages.length - 1) setPageAt(page + 1);
      else if (view.kind === 'one' && event.key === 'ArrowLeft' && index > 0) setView({ kind: 'one', index: index - 1 });
      else if (view.kind === 'one' && event.key === 'ArrowRight' && index < photos.length - 1) setView({ kind: 'one', index: index + 1 });
      else if (current && !disabled && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onToggle(current.id); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [view, back, index, photos.length, current, disabled, onToggle, onClose, page, pages.length]);

  const nav = 'flex size-11 shrink-0 items-center justify-center border border-line bg-canvas text-ink cursor-pointer disabled:opacity-30';
  const headerButton = 'btn-tactile inline-flex min-h-11 items-center gap-1.5 border border-line px-3 text-xs font-black uppercase tracking-wider text-white cursor-pointer';
  const chooseButton = (photo: ViewerPhoto) => {
    const chosen = selected.has(photo.id);
    return (
      <button type="button" disabled={disabled} onClick={() => onToggle(photo.id)} aria-pressed={chosen}
        className={`btn-tactile inline-flex min-h-11 items-center gap-1.5 px-4 text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-40 ${chosen
          ? 'bg-gold text-on-gold' : 'border border-gold text-gold'}`}>
        {chosen ? <><Check size={16} /> Chosen</> : 'Choose this photo'}
      </button>
    );
  };

  /** A photo's box in the All and Compare views. */
  const cell = (photo: ViewerPhoto, fill: boolean) => {
    const chosen = selected.has(photo.id);
    const marked = compare.includes(photo.id);
    return (
      <div key={photo.id} className={`flex min-w-0 flex-col border-4 bg-black ${fill ? 'min-h-0' : ''} ${chosen ? 'border-gold' : 'border-neutral-800'}`}>
        {view.kind === 'compare' ? (
          // Compare: the photo zooms and pans, so choosing is the button below instead of a tap on the photo.
          <div className="relative min-h-0 flex-1">
            <ZoomBox view={zoomOf(photo.id)} onView={changeZoom(photo.id)}>
              <ViewerImage path={path} photo={photo} fill={fill} preview view={zoomOf(photo.id)} />
            </ZoomBox>
            {chosen && <span className="pointer-events-none absolute left-2 top-2 bg-gold p-1 text-black"><Check size={18} /></span>}
          </div>
        ) : (
          <button type="button" disabled={disabled} onClick={() => onToggle(photo.id)} aria-pressed={chosen}
            aria-label={`${chosen ? 'Chosen' : 'Choose'} ${untagged(photo.name)}`}
            className={`relative cursor-pointer disabled:cursor-default ${fill ? 'min-h-0 flex-1' : ''}`}>
            <ViewerImage path={path} photo={photo} fill={fill} preview
              onShape={(aspect) => setMeasured((known) => (known[photo.id] === aspect ? known : { ...known, [photo.id]: aspect }))} />
            {chosen && <span className="absolute left-2 top-2 bg-gold p-1 text-black"><Check size={18} /></span>}
          </button>
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 p-1.5">
          <span className="min-w-0 truncate font-mono text-[11px] text-neutral-300">{untagged(photo.name)}</span>
          <span className="flex shrink-0 items-center gap-3">
            {view.kind === 'all' && (
              <label className={`inline-flex min-h-8 items-center gap-1.5 text-[10px] font-black uppercase tracking-wider cursor-pointer ${marked ? 'text-gold' : 'text-neutral-300'}`}>
                <input type="checkbox" checked={marked}
                  onChange={() => toggleCompare(photo.id)} className="size-4" />
                Compare
              </label>
            )}
            {view.kind === 'compare' && (
              <button type="button" disabled={disabled} onClick={() => onToggle(photo.id)} aria-pressed={chosen}
                className={`inline-flex min-h-8 items-center gap-1 px-2 text-[10px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-40 ${chosen ? 'bg-gold text-on-gold' : 'border border-gold text-gold'}`}>
                {chosen ? <><Check size={13} /> Chosen</> : 'Choose'}
              </button>
            )}
            <button type="button" onClick={() => open({ kind: 'one', index: photos.indexOf(photo) })}
              className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-gold underline cursor-pointer">
              <Maximize2 size={13} /> One by one
            </button>
          </span>
        </div>
      </div>
    );
  };

  // All: one page of portrait shots (one row) or of landscape shots; Compare: the ticked photos.
  const current_page = pages[page];
  const shown = view.kind === 'compare' ? comparing : current_page?.photos ?? [];
  const layout = (() => {
    const count = Math.max(1, shown.length);
    if (view.kind === 'all' && current_page?.portrait) return { columns: count, rows: 1 };
    const aspect = shown.length ? shown.reduce((sum, photo) => sum + aspectOf(photo), 0) / shown.length : 1.5;
    // Header and footer take about 7rem; the rest is shared by the photos.
    const columns = bestColumns(count, aspect, screen.width - 24, screen.height - 112);
    return { columns, rows: Math.ceil(count / columns) };
  })();

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`${title}: ${current ? untagged(current.name) : view.kind === 'compare' ? 'compare' : 'all photos'}`}
      className="theme-night no-print fixed inset-0 z-50 flex flex-col gap-3 bg-black p-3 text-white">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 min-w-0 text-sm font-black uppercase tracking-wider text-gold">
          {title}{view.kind === 'compare' && ' · compare'}
          <span className="ml-2 font-mono text-[11px] font-normal normal-case text-neutral-300">
            {current ? `${index + 1} of ${photos.length}` : `${view.kind === 'compare' ? shown.length : photos.length} photo${(view.kind === 'compare' ? shown.length : photos.length) === 1 ? '' : 's'}`} · {summary}
          </span>
        </p>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {view.kind === 'all' && pages.length > 1 && (
            <div role="group" aria-label="Pages" className="flex items-center gap-1">
              <button type="button" aria-label="Previous page" disabled={page === 0} onClick={() => setPageAt(page - 1)} className={nav}>
                <ChevronLeft size={18} />
              </button>
              <span className="min-w-20 text-center font-mono text-[11px] text-neutral-300">Page {page + 1} of {pages.length}</span>
              <button type="button" aria-label="Next page" disabled={page >= pages.length - 1} onClick={() => setPageAt(page + 1)} className={nav}>
                <ChevronRight size={18} />
              </button>
            </div>
          )}
          {view.kind === 'all' && compare.length > 0 && (
            <>
              <button type="button" disabled={compare.length < 2} onClick={() => open({ kind: 'compare' })}
                className={`${headerButton} border-gold bg-gold text-on-gold disabled:opacity-50`}>
                <GitCompareArrows size={16} /> {compare.length < 2 ? 'Tick 1 more to compare' : `Compare ${compare.length} side by side`}
              </button>
              <button type="button" onClick={() => setCompare([])} className={headerButton}>Clear</button>
            </>
          )}
          {view.kind === 'compare' && (
            <button type="button" aria-pressed={linked} onClick={() => setLinked((on) => !on)}
              title="On: zooming or moving one photo does the same to all of them"
              className={`${headerButton} ${linked ? 'border-gold bg-gold text-on-gold' : ''}`}>
              <Link2 size={16} /> Zoom all together {linked ? 'on' : 'off'}
            </button>
          )}
          {view.kind !== 'all' && photos.length > 1 && (
            <button type="button" onClick={() => { setView({ kind: 'all' }); setBack(null); }} className={headerButton}>
              <Columns2 size={16} /> All photos
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Close" className={nav}><X size={18} /></button>
        </div>
      </div>

      {current ? (
        <>
          <div className="flex min-h-0 flex-1 items-center gap-2">
            <button type="button" aria-label="Previous photo" disabled={index === 0} onClick={() => setView({ kind: 'one', index: index - 1 })} className={nav}>
              <ChevronLeft size={20} />
            </button>
            <div className={`flex min-h-0 min-w-0 flex-1 self-stretch border-4 ${selected.has(current.id) ? 'border-gold' : 'border-transparent'}`}>
              <ViewerImage key={current.id} path={path} photo={current} fill />
            </div>
            <button type="button" aria-label="Next photo" disabled={index >= photos.length - 1} onClick={() => setView({ kind: 'one', index: index + 1 })} className={nav}>
              <ChevronRight size={20} />
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <span className="font-mono text-xs text-neutral-300">{untagged(current.name)}</span>
            {chooseButton(current)}
          </div>
          <p className="m-0 text-center text-[11px] text-neutral-400">
            ← → to move · Enter or Space to choose · Esc {back ? 'back' : 'to close'}
          </p>
        </>
      ) : (
        <>
          <div className="grid min-h-0 flex-1 gap-3"
            style={{ gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))` }}>
            {shown.map((photo) => cell(photo, true))}
          </div>
          <p className="m-0 text-center text-[11px] text-neutral-400">
            {view.kind === 'compare'
              ? 'Wheel or double-click a photo to zoom, drag to move · Choose under each photo · Esc back to all'
              : `Tap a photo to choose it · ${pages.length > 1 ? '← → more photos · ' : ''}tick Compare on 2 or more to see them side by side · One by one to see it on its own · Esc to close`}
          </p>
        </>
      )}
    </div>,
    document.body,
  );
}
