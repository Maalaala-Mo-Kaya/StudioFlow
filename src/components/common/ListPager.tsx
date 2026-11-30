import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { PAGE_SIZES, SMALL, usePagedList, type PagedList } from '../../hooks/usePagedList';

/**
 * Paging (and an optional search) for card lists that grow with the data: schools, packages,
 * add-ons, staff, histories… Tables use DataTable, which pages on its own.
 *
 * const pager = usePagedList(schools, { search: (s, q) => s.name.toLowerCase().includes(q) });
 * <ListSearch pager={pager} label="Search schools" />   (shown only once the list is long)
 * {pager.items.map(…)}
 * <ListPager pager={pager} noun="schools" />            (hidden while everything fits one page)
 */

/** The search box of a long list (hidden while the list is short). */
export function ListSearch<T>({ pager, label, className = '' }: { pager: PagedList<T>; label: string; className?: string }) {
  if (!pager.searchable && !pager.query) return null;
  return (
    <label className={`relative block ${className}`}>
      <span className="sr-only">{label}</span>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-500" aria-hidden="true" />
      <input type="search" value={pager.query} onChange={(event) => pager.setQuery(event.target.value)} placeholder={label}
        className="min-h-10 w-full border border-neutral-400 bg-canvas pl-9 pr-3 font-sans text-sm text-ink" />
    </label>
  );
}

/** "Showing 11–20 of 57 schools", page size, Previous / Next (hidden while everything fits one page). */
export function ListPager<T>({ pager, noun, className = '' }: { pager: PagedList<T>; noun: string; className?: string }) {
  const { matching, total, page, pages, pageSize, query } = pager;
  if (matching <= SMALL && total <= SMALL && !query) return null;
  const first = matching ? (page - 1) * pageSize + 1 : 0;
  const last = Math.min(page * pageSize, matching);
  const button = 'btn-tactile inline-flex min-h-9 items-center gap-1 border border-line px-2.5 text-[10px] font-black uppercase cursor-pointer disabled:cursor-default disabled:opacity-40';
  return (
    <nav aria-label={`Pages of ${noun}`} className={`flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 font-mono text-[11px] text-ink ${className}`}>
      <span role="status">
        {matching === 0 ? `No ${noun} match “${query.trim()}”.` : `Showing ${first}–${last} of ${matching} ${noun}`}
        {query && matching !== total ? ` (of ${total})` : ''}
      </span>
      <span className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-[10px] font-black uppercase">
          Per page
          <select value={pageSize} onChange={(event) => pager.setPageSize(Number(event.target.value))}
            className="min-h-9 border border-line bg-canvas px-1.5 font-mono text-[11px] text-ink">
            {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
          </select>
        </label>
        <button type="button" className={button} disabled={page <= 1} onClick={() => pager.setPage(page - 1)}>
          <ChevronLeft className="size-3.5" aria-hidden="true" /> Previous
        </button>
        <span className="min-w-12 text-center font-black">{page} / {pages}</span>
        <button type="button" className={button} disabled={page >= pages} onClick={() => pager.setPage(page + 1)}>
          Next <ChevronRight className="size-3.5" aria-hidden="true" />
        </button>
      </span>
    </nav>
  );
}

/**
 * Pages a list drawn by `children` (one page of items at a time), for lists inside a loop such as
 * one group per kind, where a hook can't be called directly.
 */
export function Paged<T>({ items, noun, pageSize, children }: {
  items: readonly T[];
  noun: string;
  pageSize?: number;
  children: (page: T[]) => ReactNode;
}) {
  const pager = usePagedList(items, { pageSize });
  return <>{children(pager.items)}<ListPager pager={pager} noun={noun} className="mt-2" /></>;
}
