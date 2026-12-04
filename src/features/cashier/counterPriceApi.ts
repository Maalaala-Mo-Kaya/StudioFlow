import { pb } from '../../db/pocketbase';

/** Sets (or changes) one counter-priced add-on's price and note (pb_hooks/studio_counter_price.js). */
export function saveCounterPrice(registrationId: string, addOn: string, amount: number, detail: string) {
  return pb.send<{ changed: boolean; total?: number; balance?: number }>(
    `/api/studioflow/registrations/${registrationId}/counter-price`,
    { method: 'POST', body: { addOn, amount, detail }, requestKey: null },
  );
}
