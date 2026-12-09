import type { Cell, Style } from 'exceljs';
import { CELL_STYLE, STYLES } from './studioBookStyles';

/**
 * Copies the look of one cell of the owner's workbook (font, fill, borders, alignment, number format) onto a cell.
 * `key` is the sheet kind + the original cell address, e.g. `dF4` (a date sheet's F4), `oA1`, `xA1` (EXPENSES).
 */
export function borrow(cell: Cell, key: string, override: Partial<Style> = {}) {
  const id = CELL_STYLE[key];
  const base = id === undefined ? {} : structuredClone(STYLES[id]);
  cell.style = { ...base, ...override } as Style;
}
