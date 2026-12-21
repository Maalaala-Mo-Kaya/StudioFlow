import { useEffect, useState } from 'react';
import { AlertTriangle, Package as PackageIcon, Plus } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { Modal } from '../../../components/common/Modal';
import type { AddOn, Level, Organization, Package } from '../../../types';
import { levelKindsOf, levelLabel, packageLevels } from '../../../utils/levelKinds';
import { addOnsOfSchoolLevel, packagesOfSchoolLevel, schoolsOf } from '../../../utils/schoolOffer';
import { formatCurrency } from '../../../utils/formatters';

/** Where Schools & Courses hands a "new package for this school" to Packages & Add-ons (read once there). */
export const NEW_PACKAGE_FOR = 'studioflow-new-package-for';

/**
 * Admin → Schools & Courses → a school's Packages: what its students get, level by level (its own
 * packages, then the general ones, then add-ons), with the levels that have no package flagged and a
 * button to make one for this school (it opens in Packages & Add-ons with the school and level filled in).
 */
export function SchoolOfferModal({ school, levels, onNewPackage, onClose }: Readonly<{
  school: Organization; levels: Level[]; onNewPackage: () => void; onClose: () => void;
}>) {
  const [offer, setOffer] = useState<{ packages: Package[]; addOns: AddOn[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all([
      pb.collection('packages').getFullList<Package>({ filter: 'is_active = true', sort: 'name', requestKey: null }),
      pb.collection('add_ons').getFullList<AddOn>({ filter: 'is_active = true', sort: 'name', requestKey: null }),
    ]).then(([packages, addOns]) => { if (live) setOffer({ packages, addOns }); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  const kinds = levelKindsOf(levels.filter((level) => level.organization === school.id));
  const own = (item: { schools?: unknown }) => schoolsOf(item).includes(school.id);
  return (
    <Modal title={`${school.name}: packages & add-ons`} subtitle="What its students can get, by level." icon={PackageIcon} size="lg" onClose={onClose}
      footer={<>
        <button type="button" onClick={onClose} className="btn-tactile min-h-11 cursor-pointer border border-line px-4 text-xs font-black uppercase">Close</button>
        <button type="button" onClick={onNewPackage}
          className="btn-tactile inline-flex min-h-11 cursor-pointer items-center gap-2 bg-gold px-5 text-xs font-black uppercase text-on-gold">
          <Plus className="size-4" aria-hidden="true" /> New package for this school
        </button>
      </>}>
      <div className="flex flex-col gap-3 font-sans text-ink">
        {school.own_packages_only && (
          <p className="m-0 border border-line bg-canvas px-3 py-2 text-[11px] text-neutral-600">This school offers only its own packages: the general ones are hidden from its students.</p>
        )}
        {failed && <p role="alert" className="m-0 text-xs font-bold text-red-600">Could not load the packages. Close and try again.</p>}
        {!offer && !failed && <p role="status" className="m-0 text-xs text-neutral-600">Loading…</p>}
        {offer && !kinds.length && <p className="m-0 text-xs text-neutral-600">This school has no levels yet. Add them in “Levels &amp; courses”.</p>}
        {offer && kinds.map((kind) => {
          const packages = packagesOfSchoolLevel(offer.packages, school, kind.key);
          const addOns = addOnsOfSchoolLevel(offer.addOns, school, kind.key);
          return (
            <section key={kind.key} className="border-2 border-line bg-canvas p-3">
              <h4 className="m-0 mb-2 flex flex-wrap items-center gap-2 text-xs font-black uppercase tracking-wider">
                {kind.label}
                <span className="font-sans text-[11px] font-normal normal-case text-neutral-600">{packages.length} package{packages.length === 1 ? '' : 's'} · {addOns.length} add-on{addOns.length === 1 ? '' : 's'}</span>
              </h4>
              {!packages.length && (
                <p role="alert" className="m-0 mb-2 flex items-start gap-2 border-2 border-red-500 bg-red-50 px-3 py-2 text-[11px] font-bold text-red-900">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> No package yet for {kind.label} students here. Make one with the button below.
                </p>
              )}
              <ul className="m-0 grid list-none gap-1.5 p-0 sm:grid-cols-2">
                {packages.map((pkg) => (
                  <li key={pkg.id} className="flex items-center justify-between gap-2 border border-line bg-panel px-2 py-1.5 text-[11px]">
                    <span className="min-w-0 wrap-anywhere">
                      <b>{pkg.name}</b>
                      <span className="block text-neutral-600">
                        {own(pkg) ? 'Only this school' : 'General'}{packageLevels(pkg).length > 0 && ` · ${levelLabel(packageLevels(pkg), kinds)} only`}
                      </span>
                    </span>
                    <b className="shrink-0">{formatCurrency(pkg.amount)}</b>
                  </li>
                ))}
              </ul>
              {addOns.length > 0 && (
                <p className="m-0 mt-2 text-[11px] text-neutral-600 wrap-anywhere">
                  <b className="text-ink">Add-ons:</b> {addOns.map((add) => `${add.name}${own(add) ? ' (this school)' : ''}`).join(', ')}
                </p>
              )}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
