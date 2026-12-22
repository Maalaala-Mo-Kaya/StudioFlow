import type { AddOn, Package } from '../../types';

export const isMakeupArtistService = (item: AddOn) => item.revenue_category === 'mua' || !!item.requires_mua;

/** The registration catalog supplies effective MUA requirements for new orders. */
export function registrationAddOns(
  selectedPackage: Package | undefined, offeredAddOns: AddOn[], selectedIds: string[],
) {
  const manualAddOns = offeredAddOns.filter((item) => !item.default_when_no_mua);
  const selected = manualAddOns.filter((item) => selectedIds.includes(item.id));
  const requiresMua = !!selectedPackage && (!!selectedPackage.requires_mua || selected.some((item) => item.requires_mua));
  // A default made for the client's level wins over one for every level (as on the server).
  const defaultAddOn = selectedPackage && !requiresMua
    ? offeredAddOns.filter((item) => item.default_when_no_mua).sort((a, b) => (b.levels?.length ?? 0) - (a.levels?.length ?? 0))[0]
    : undefined;
  // Add-ons the package lists as free (packages.free_add_ons) are not added to the total (server: markIncluded).
  const freeIds = selectedPackage?.free_add_ons ?? [];
  const totalAmount = selectedPackage
    ? [selectedPackage, ...selected, ...(defaultAddOn ? [defaultAddOn] : [])]
      .reduce((total, item) => total + (item !== selectedPackage && freeIds.includes(item.id) && item.revenue_category === 'mua' ? 0 : Math.round(item.amount * 100)), 0) / 100
    : 0;

  return { manualAddOns, selected, requiresMua, defaultAddOn, totalAmount };
}
