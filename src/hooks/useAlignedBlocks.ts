import { useLayoutEffect, useRef } from 'react';

/**
 * Centred column, left-aligned text: every `[data-block]` of a column gets the width of its longest
 * one, so the block sits under the centred header and all its lines start at the same place.
 * Give each block `mx-auto w-fit max-w-full`, and `data-block` the column's name.
 */
export function useAlignedBlocks() {
  const ref = useRef<HTMLTableElement>(null);
  // Every render: a search, a page change or an edit brings other rows.
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table) return;
    const fit = () => {
      const blocks = Array.from(table.querySelectorAll<HTMLElement>(':scope > :is(tbody, tfoot) > tr > :is(th, td) > [data-block]'));
      blocks.forEach((block) => { block.style.width = ''; });
      const widest: Record<string, number> = {};
      blocks.forEach((block) => {
        const column = block.dataset.block!;
        widest[column] = Math.max(widest[column] ?? 0, Math.ceil(block.getBoundingClientRect().width));
      });
      blocks.forEach((block) => { if (widest[block.dataset.block!]) block.style.width = `${widest[block.dataset.block!]}px`; });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(table);
    return () => observer.disconnect();
  });
  return ref;
}
