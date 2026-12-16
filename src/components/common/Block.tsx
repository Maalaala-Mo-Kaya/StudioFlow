import type { ReactNode } from 'react';

/** A table cell's content in a centred column: left aligned, sized by `useAlignedBlocks`. */
export const Block = ({ column, children }: { column: string; children: ReactNode }) => (
  <div data-block={column} className="mx-auto w-fit max-w-full">{children}</div>
);
