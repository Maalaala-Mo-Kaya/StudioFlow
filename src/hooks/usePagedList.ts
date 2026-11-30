import { useState } from 'react';

// Paging (and an optional search) for card lists; drawn by components/common/ListPager.tsx.

export const PAGE_SIZES = [10, 25, 50] as const;
/** Lists at most this long show neither the pager nor the search. */
export const SMALL = PAGE_SIZES[0];

export interface PagedList<T> {
  /** The items on this page. */
  items: T[];
  /** Items after the search (all pages). */
  matching: number;
  /** Items before the search. */
  total: number;
  page: number;
  pages: number;
  pageSize: number;
  query: string;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  setQuery: (query: string) => void;
  /** Opens the page holding the first item that matches (e.g. the one being edited). */
  showItem: (match: (item: T) => boolean) => void;
  searchable: boolean;
}

export function usePagedList<T>(all: readonly T[], options: {
  pageSize?: number;
  /** Matches an item against the lower-cased search text; without it there is no search box. */
  search?: (item: T, query: string) => boolean;
} = {}): PagedList<T> {
  const [pageSize, setPageSize] = useState(options.pageSize ?? SMALL);
  const [wanted, setPage] = useState(1);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matching = needle && options.search ? all.filter((item) => options.search!(item, needle)) : [...all];
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  // A list that shrank (an item deleted, a search typed) keeps a page that exists.
  const page = Math.min(Math.max(1, wanted), pages);
  return {
    items: matching.slice((page - 1) * pageSize, page * pageSize),
    matching: matching.length,
    total: all.length,
    page, pages, pageSize, query,
    setPage,
    setPageSize: (size) => { setPageSize(size); setPage(1); },
    setQuery: (value) => { setQuery(value); setPage(1); },
    showItem: (match) => {
      const index = matching.findIndex(match);
      if (index >= 0) setPage(Math.floor(index / pageSize) + 1);
    },
    searchable: Boolean(options.search) && all.length > SMALL,
  };
}
