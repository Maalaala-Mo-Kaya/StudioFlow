import type { AddOn, Package } from '../../types';

/** An add-on the package lists as free (packages.free_add_ons): shown as FREE, not added to the total (server: markIncluded). */
export const isFreeAddOn = (pkg: Pick<Package, 'free_add_ons'> | undefined, item: Pick<AddOn, 'id' | 'revenue_category'>) =>
  !!pkg?.free_add_ons?.includes(item.id) && item.revenue_category === 'mua';

export const isMakeupArtistService = (item: AddOn) => item.revenue_category === 'mua' || !!item.requires_mua;

/** The registration catalog supplies effective MUA requirements for new orders. */
export function registrationAddOns(
  selectedPackage: Package | undefined, offeredAddOns: AddOn[], selectedIds: string[],
) {
  const manualAddOns = offeredAddOns.filter((item) => !item.default_when_no_mua);
  // Everything the package gives this client free is on the order, and then no paid makeup is. Worked out
  // here, never stored, so it leaves with the package.
  const free = offeredAddOns.filter((item) => isFreeAddOn(selectedPackage, item));
  const selected = manualAddOns.filter((item) => free.includes(item)
    || (selectedIds.includes(item.id) && !(free.length && isMakeupArtistService(item))));
  const requiresMua = !!selectedPackage && (!!selectedPackage.requires_mua || selected.some((item) => item.requires_mua));
  // The automatic add-on: only the free one when the package gives any; else one for clients without makeup,
  // the client's level's own winning over one for every level (as on the server).
  const defaultAddOn = free.length ? free.find((item) => item.default_when_no_mua)
    : selectedPackage && !requiresMua
      ? offeredAddOns.filter((item) => item.default_when_no_mua).sort((a, b) => (b.levels?.length ?? 0) - (a.levels?.length ?? 0))[0]
      : undefined;
  // Add-ons the package lists as free (packages.free_add_ons) are not added to the total (server: markIncluded).
  const totalAmount = selectedPackage
    ? [selectedPackage, ...selected, ...(defaultAddOn ? [defaultAddOn] : [])]
      .reduce((total, item) => total + (item !== selectedPackage && isFreeAddOn(selectedPackage, item as AddOn) ? 0 : Math.round(item.amount * 100)), 0) / 100
    : 0;

  return { manualAddOns, selected, requiresMua, defaultAddOn, totalAmount };
}
