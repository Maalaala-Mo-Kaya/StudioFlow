import type { Registration, RegistrationAddOn } from '../types';
import { getRegistrationAddOns } from './registrationAddOns';

/** Shown instead of a price for an add-on the cashier prices (kiosk, summaries). */
export const COUNTER_PRICE_LABEL = 'Price at the cashier';

/** The order's add-ons the cashier prices (big frames), set or not. */
export function counterItems(reg: Pick<Registration, 'add_ons'>): RegistrationAddOn[] {
  return getRegistrationAddOns(reg.add_ons).filter((item) => item.counter_priced);
}

/** Those still waiting for their price: no payment is taken until they have one. */
export function unpricedItems(reg: Pick<Registration, 'add_ons'>): RegistrationAddOn[] {
  return counterItems(reg).filter((item) => !item.priced);
}

/** An add-on's name with the cashier's note ("Big frame (20x24 gold, wood)"). */
export function addOnLabel(item: Pick<RegistrationAddOn, 'name' | 'detail' | 'included'>): string {
  const name = item.included ? `${item.name} (free with package)` : item.name;
  return item.detail ? `${name} (${item.detail})` : name;
}
