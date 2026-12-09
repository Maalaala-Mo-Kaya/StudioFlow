import type { Registration } from '../types';
import { pb } from '../db/pocketbase';

export interface PriorityHolder { id: string; name: string; jobOrder: string }
export interface PriorityCheck { number: number; day: string; free: boolean; holder?: PriorityHolder; next?: number }

/** Is this number free on the client's day (today for a new one)? */
export function checkPriorityNumber(number: number, id?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ number: String(number), ...(id ? { id } : {}) });
  return pb.send<PriorityCheck>(`/api/studioflow/priority-number/check?${query}`, { method: 'GET', requestKey: null, signal });
}

/** Correct a client's priority number; `swapWith` exchanges it with the client who holds it. */
export function changePriorityNumber(id: string, number: number, swapWith?: string) {
  return pb.send<{ changed: boolean; day: string; swapped?: PriorityHolder; registration: Registration }>(
    `/api/studioflow/registrations/${id}/priority-number`,
    { method: 'POST', body: { number, ...(swapWith ? { swapWith } : {}) }, requestKey: null },
  );
}
