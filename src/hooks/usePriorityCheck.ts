import { useEffect, useState } from 'react';
import { checkPriorityNumber, type PriorityHolder } from '../utils/priorityApi';

export type PriorityCheckState =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'free' }
  | { state: 'taken'; holder: PriorityHolder; next?: number }
  | { state: 'error' };

/**
 * Tells the cashier while typing whether a priority number is already given to another active
 * client that day (checked on the server 300 ms after the last key). `number` 0 = nothing to check;
 * `id` = the client it is for (their own day, and not themselves).
 */
export function usePriorityCheck(number: number, id?: string): PriorityCheckState {
  const [result, setResult] = useState<{ key: string; check: PriorityCheckState }>({ key: '', check: { state: 'idle' } });
  const key = number >= 1 && number <= 9999 ? `${number}:${id ?? ''}` : '';

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      checkPriorityNumber(number, id, controller.signal)
        .then((answer) => setResult({ key, check: answer.free || !answer.holder ? { state: 'free' } : { state: 'taken', holder: answer.holder, next: answer.next } }))
        .catch((error: unknown) => {
          if (controller.signal.aborted || (error && typeof error === 'object' && 'isAbort' in error && error.isAbort)) return;
          setResult({ key, check: { state: 'error' } });
        });
    }, 300);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [key, number, id]);

  if (!key) return { state: 'idle' };
  return result.key === key ? result.check : { state: 'checking' };
}
