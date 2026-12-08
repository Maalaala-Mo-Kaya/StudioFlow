import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Minus, Plus, Scan } from 'lucide-react';

const MIN = 1;
const MAX = 8;
/** Zoomed in past this, the full-size photo is asked for (the quick preview would look soft). */
const NEEDS_FULL = 1.5;

interface View { scale: number; x: number; y: number }
const FIT: View = { scale: 1, x: 0, y: 0 };

/**
 * A photo the photographer can zoom into and move around, inside its own area: the menus beside it
 * never move. Wheel zooms around the pointer, double-click toggles 2.5×, drag pans, two fingers pinch;
 * + / − keys and the corner buttons (Fit back to the whole photo). Mount with a key per shot, so each
 * shot opens fitted.
 */
export function ZoomableImage({ src, alt, onNeedFull }: { src: string; alt: string; onNeedFull?: () => void }) {
  const area = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(FIT);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ x: number; y: number; distance: number; start: View } | null>(null);
  const askedFull = useRef(false);
  // The latest view, for the listeners below (set up once).
  const viewRef = useRef(view);
  useEffect(() => { viewRef.current = view; }, [view]);

  /** Keeps the photo from being dragged away: at most half its extra size each way. */
  const clamp = useCallback((next: View): View => {
    const box = area.current?.getBoundingClientRect();
    if (!box || next.scale <= 1) return FIT;
    const limitX = (box.width * (next.scale - 1)) / 2;
    const limitY = (box.height * (next.scale - 1)) / 2;
    return { scale: next.scale, x: Math.max(-limitX, Math.min(limitX, next.x)), y: Math.max(-limitY, Math.min(limitY, next.y)) };
  }, []);

  /** Zoom to `scale` keeping the point (clientX, clientY) where it is (the centre when none). */
  const zoomTo = useCallback((scale: number, clientX?: number, clientY?: number) => {
    setView((current) => {
      const target = Math.max(MIN, Math.min(MAX, scale));
      const box = area.current?.getBoundingClientRect();
      if (!box) return current;
      const px = (clientX ?? box.left + box.width / 2) - (box.left + box.width / 2);
      const py = (clientY ?? box.top + box.height / 2) - (box.top + box.height / 2);
      const ratio = target / current.scale;
      return clamp({ scale: target, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio });
    });
  }, [clamp]);

  useEffect(() => {
    if (view.scale >= NEEDS_FULL && onNeedFull && !askedFull.current) { askedFull.current = true; onNeedFull(); }
  }, [view.scale, onNeedFull]);

  // The wheel needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const element = area.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomTo(viewRef.current.scale * (event.deltaY < 0 ? 1.2 : 1 / 1.2), event.clientX, event.clientY);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [zoomTo]);

  // + / − keys (0 stays "No type" in the viewer).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomTo(viewRef.current.scale * 1.4); }
      else if (event.key === '-' || event.key === '_') { event.preventDefault(); zoomTo(viewRef.current.scale / 1.4); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zoomTo]);

  const onPointerDown = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...pointers.current.values()];
    const distance = points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0;
    const centre = points.length === 2 ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 } : points[0];
    gesture.current = { x: centre.x, y: centre.y, distance, start: viewRef.current };
  };
  const onPointerMove = (event: React.PointerEvent) => {
    if (!pointers.current.has(event.pointerId) || !gesture.current) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const points = [...pointers.current.values()];
    const { start } = gesture.current;
    if (points.length === 2 && gesture.current.distance) {
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      zoomTo(start.scale * (distance / gesture.current.distance), (points[0].x + points[1].x) / 2, (points[0].y + points[1].y) / 2);
      return;
    }
    if (start.scale <= 1) return;
    setView(clamp({ scale: start.scale, x: start.x + event.clientX - gesture.current.x, y: start.y + event.clientY - gesture.current.y }));
  };
  const onPointerUp = (event: React.PointerEvent) => {
    pointers.current.delete(event.pointerId);
    const rest = [...pointers.current.values()][0];
    gesture.current = rest ? { x: rest.x, y: rest.y, distance: 0, start: viewRef.current } : null;
  };

  const zoomed = view.scale > 1;
  const control = 'grid size-9 place-items-center border border-neutral-600 bg-black/70 text-white hover:border-gold cursor-pointer disabled:opacity-40';
  return (
    <div ref={area} className={`relative flex size-full touch-none select-none items-center justify-center overflow-hidden ${zoomed ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onDoubleClick={(event) => zoomTo(zoomed ? 1 : 2.5, event.clientX, event.clientY)}>
      <img src={src} alt={alt} draggable={false}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
        className="max-h-full max-w-full object-contain motion-safe:transition-transform motion-safe:duration-75" />
      <div className="absolute bottom-2 right-2 flex items-center gap-1" onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}>
        <button type="button" aria-label="Zoom out (−)" title="Zoom out (−)" disabled={!zoomed} onClick={() => zoomTo(view.scale / 1.4)} className={control}>
          <Minus size={16} />
        </button>
        <span className="min-w-12 bg-black/70 px-1.5 py-1 text-center font-mono text-xs text-white" aria-live="polite">{Math.round(view.scale * 100)}%</span>
        <button type="button" aria-label="Zoom in (+)" title="Zoom in (+)" disabled={view.scale >= MAX} onClick={() => zoomTo(view.scale * 1.4)} className={control}>
          <Plus size={16} />
        </button>
        <button type="button" aria-label="Fit the whole photo" title="Fit the whole photo" disabled={!zoomed} onClick={() => setView(FIT)} className={control}>
          <Scan size={16} />
        </button>
      </div>
    </div>
  );
}
