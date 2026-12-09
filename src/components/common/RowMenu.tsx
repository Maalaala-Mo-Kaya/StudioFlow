import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';

export interface RowMenuItem {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  /** Said under the label: why it is blocked, or what it does. */
  note?: string;
  disabled?: boolean;
  /** Red, and set apart from the other items. */
  danger?: boolean;
}

/**
 * A row's "⋯" button with the actions that don't have their own button. The list is drawn on the page
 * itself (not inside the table), so the table can't cut it off; it opens upward near the bottom.
 */
export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; right: number }>();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !button.current || !menu.current) return;
    const anchor = button.current.getBoundingClientRect();
    const height = menu.current.offsetHeight;
    const below = anchor.bottom + 4;
    setPlace({
      top: below + height > window.innerHeight - 8 ? Math.max(8, anchor.top - height - 4) : below,
      right: Math.max(8, document.documentElement.clientWidth - anchor.right),
    });
    menu.current.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', close);
    // Scrolling moves the row away from the list.
    window.addEventListener('scroll', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', outside, true);
    };
  }, [open]);

  if (!items.length) return null;
  return (
    <>
      <button ref={button} type="button" aria-label={label} title="More actions" aria-haspopup="true" aria-expanded={open}
        onClick={() => { setPlace(undefined); setOpen((value) => !value); }}
        className="btn-tactile inline-flex h-11 w-11 shrink-0 items-center justify-center border border-line bg-panel text-gold-soft hover:border-gold hover:bg-gold-wash cursor-pointer">
        <MoreHorizontal className="size-5" aria-hidden="true" />
      </button>
      {open && createPortal(
        <div ref={menu} role="group" aria-label={label}
          style={{ position: 'fixed', top: place?.top ?? 0, right: place?.right ?? 0, visibility: place ? 'visible' : 'hidden' }}
          className="z-30 w-56 border-2 border-line bg-panel py-1 shadow-lux">
          {items.map(({ label: name, icon: Icon, onClick, note, disabled, danger }) => (
            <button key={name} type="button" disabled={disabled} onClick={() => { setOpen(false); onClick(); }}
              className={`flex w-full items-center gap-3 px-3 py-2.5 text-left text-xs font-black uppercase tracking-wider cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                danger ? 'mt-1 border-t border-line text-red-700 enabled:hover:bg-red-50' : 'text-ink enabled:hover:bg-gold-wash'}`}>
              <Icon className="size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0">
                {name}
                {note && <span className="block text-[10px] font-medium normal-case tracking-normal text-neutral-500">{note}</span>}
              </span>
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
