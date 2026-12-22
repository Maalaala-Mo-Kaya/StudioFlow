import type { ReactNode } from 'react';

/** Page numbers to show: all when 7 or fewer, otherwise the first, the last and the ones around the current, with "…" between. */
// eslint-disable-next-line react-refresh/only-export-components
export function pageNumbers(page: number, pages: number): (number | '…')[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const keep = new Set([1, pages, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pages));
  if (page <= 3) [2, 3, 4].forEach((n) => keep.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => keep.add(n));
  const sorted = [...keep].sort((a, b) => a - b);
  return sorted.flatMap((n, i) => (i && n - sorted[i - 1] > 1 ? ['…' as const, n] : [n]));
}

/** Previous · 1 2 3 … 12 · Next, shared by every table and card list. */
export function PageButtons({ page, pages, onPage, className = '' }: { page: number; pages: number; onPage: (page: number) => void; className?: string }) {
  const button = 'min-h-8 min-w-8 border border-line bg-panel px-2 py-1 font-black uppercase focus-visible:outline-2 disabled:opacity-40 cursor-pointer disabled:cursor-default';
  return (
    <div className={`flex flex-wrap items-center gap-1 ${className}`}>
      <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} className={button}>Previous</button>
      {pageNumbers(page, pages).map((n, i) => n === '…'
        ? <span key={`gap${i}`} aria-hidden="true" className="px-1">…</span>
        : <button key={n} type="button" aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}
          className={`${button} ${n === page ? 'border-gold bg-gold text-on-gold' : ''}`}>{n}</button>)}
      <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)} className={button}>Next</button>
    </div>
  );
}

export function TablePagination({ label, summary, controls, page, pages, onPage }: {
  label: string;
  summary?: string;
  controls?: ReactNode;
  page: number;
  pages: number;
  /** Absent while loading: the buttons are then off. */
  onPage?: (page: number) => void;
}) {
  return (
    <nav aria-label={label} className="flex shrink-0 flex-wrap items-center gap-2 border-t border-neutral-300 bg-panel px-3 py-2 font-mono text-[10px]">
      {summary && <span aria-live="polite" className="font-bold text-neutral-600">{summary}</span>}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {controls}
        <PageButtons page={onPage ? page : 1} pages={onPage ? pages : 1} onPage={onPage ?? (() => undefined)} />
      </div>
    </nav>
  );
}
