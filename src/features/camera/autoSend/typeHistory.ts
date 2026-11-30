import type { TypeChange } from '../shotTypes';

/** The shot type that was on at `time` (ms), from the changes oldest first (no browser APIs: used in the worker). */
export function typeAt(changes: readonly TypeChange[], time: number) {
  let code = changes[0]?.code ?? '';
  for (const change of changes) {
    if (change.at <= time) code = change.code;
    else break;
  }
  return code;
}
