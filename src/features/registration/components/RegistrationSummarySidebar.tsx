import { readsByName } from '../../../utils/levelNoun';
import React from 'react';
import { ShoppingBag, Check, ShieldCheck } from 'lucide-react';
import { JobOrderBreakdown } from '../../../components/common/JobOrderBreakdown';
import type { Package, AddOn, Organization, Course } from '../../../types';
import { isFreeAddOn } from '../registrationAddOns';
import { formatCurrency } from '../../../utils/formatters';

interface RegistrationSummarySidebarProps {
  familyName: string;
  givenName: string;
  middleName?: string;
  organizations: Organization[];
  selectedOrgId: string;
  courses: Course[];
  /** The chosen level: a grade reads by name, a course by code. */
  levelName?: string;
  selectedCourseId: string;
  packages: Package[];
  selectedPackageId: string | null;
  addOnsList: AddOn[];
  defaultAddOn?: AddOn;
  selectedAddOns: string[];
  totalAmount: number;
  amountDueNow: number;
  /** The review and sign step: the terms and signature are ticked off here. */
  signing: boolean;
  termsAccepted: boolean;
  hasSignature: boolean;
  /** Overrides the school line, e.g. for walk-in clients. */
  profileLine?: string;
  /** "Attire: Filipiniana" lines for the options picked so far. */
  optionLines?: string[];
}

export const RegistrationSummarySidebar: React.FC<RegistrationSummarySidebarProps> = ({
  familyName,
  givenName,
  middleName,
  organizations,
  selectedOrgId,
  courses,
  levelName,
  selectedCourseId,
  packages,
  selectedPackageId,
  addOnsList,
  defaultAddOn,
  selectedAddOns,
  totalAmount,
  amountDueNow,
  signing,
  termsAccepted,
  hasSignature,
  profileLine,
  optionLines = [],
}) => {
  const selectedOrg = organizations.find((o) => o.id === selectedOrgId);
  const selectedCourse = courses.find((c) => c.id === selectedCourseId);
  const selectedPkg = packages.find((p) => p.id === selectedPackageId);

  // Add-ons the package lists as free (packages.free_add_ons) show as FREE, not added to the total.
  const isFree = (item: AddOn) => isFreeAddOn(selectedPkg, item);
  const activeAddOns = addOnsList.filter((a) => selectedAddOns.includes(a.id)).map((item) => ({ ...item, auto_applied: false, included: isFree(item) }));
  if (defaultAddOn) activeAddOns.push({ ...defaultAddOn, auto_applied: true, included: isFree(defaultAddOn) });

  const remainingBalance = totalAmount - amountDueNow;

  const fullName = [
    familyName.trim(),
    [givenName.trim(), middleName?.trim()].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ')
    .toUpperCase();

  return (
    <aside
      aria-label="Your order"
      className="hidden lg:block w-full bg-obsidian text-white border-2 border-line shadow-lux-gold p-5 font-mono text-xs sticky top-6 space-y-5 animate-enter"
    >
      {/* Masthead Header */}
      <div className="pb-3 border-b-2 border-neutral-800 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShoppingBag className="w-4 h-4 text-gold" />
          <h3 className="font-mono text-xs font-black uppercase tracking-[0.2em] text-gold">
            Your order
          </h3>
        </div>
      </div>

      {/* Who it is for */}
      <div className="p-3 bg-obsidian-2 border border-neutral-800 space-y-1.5">
        <span className="text-[9px] uppercase font-bold text-neutral-400 block tracking-widest">
          Your name
        </span>
        <div className="font-black text-sm text-white truncate">
          {fullName || 'Not typed yet'}
        </div>
        <div className="text-[11px] text-neutral-400 truncate">
          {profileLine ?? ([selectedOrg?.code || selectedOrg?.name, readsByName(levelName) ? selectedCourse?.name : selectedCourse?.code || selectedCourse?.name]
            .filter(Boolean).join(' • ') || 'School not chosen yet')}
        </div>
      </div>

      <JobOrderBreakdown selectedPackage={selectedPkg} optionLines={optionLines} addOns={activeAddOns}
        addOnsClassName="max-h-[120px] overflow-y-auto pr-1" />

      {/* What it costs (how to pay is chosen on the Add-ons step) */}
      <div className="border-t border-neutral-800 pt-3 space-y-1.5 text-xs font-mono">
        <div className="flex justify-between text-neutral-400">
          <span>Total:</span>
          <span className="font-bold text-white">{selectedPkg ? formatCurrency(totalAmount, { exact: true }) : '₱0.00'}</span>
        </div>
        <div className="flex justify-between text-gold font-black">
          <span>To pay at the cashier:</span>
          <span className="text-sm">{selectedPkg ? formatCurrency(amountDueNow, { exact: true }) : '₱0.00'}</span>
        </div>
        {remainingBalance > 0 && (
          <div className="flex justify-between text-neutral-400 text-[11px]">
            <span>Balance to pay later:</span>
            <span className="text-red-400 font-bold">{formatCurrency(remainingBalance)}</span>
          </div>
        )}
      </div>

      {/* Done on the last step */}
      {signing && <div className="border-t border-neutral-800 pt-3 space-y-1.5 text-[11px]">
        <div className="flex items-center gap-2">
          <div
            className={`w-3.5 h-3.5 flex items-center justify-center border ${
              termsAccepted
                ? 'bg-gold border-gold text-on-gold'
                : 'border-neutral-600'
            }`}
          >
            {termsAccepted && <Check className="w-3 h-3 stroke-[3]" />}
          </div>
          <span className={termsAccepted ? 'text-neutral-200 font-bold' : 'text-neutral-400'}>
            Terms accepted
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div
            className={`w-3.5 h-3.5 flex items-center justify-center border ${
              hasSignature
                ? 'bg-gold border-gold text-on-gold'
                : 'border-neutral-600'
            }`}
          >
            {hasSignature && <Check className="w-3 h-3 stroke-[3]" />}
          </div>
          <span className={hasSignature ? 'text-neutral-200 font-bold' : 'text-neutral-400'}>
            Signed
          </span>
        </div>
      </div>}

      <div className="text-center text-[10px] text-neutral-400 font-mono flex items-center justify-center gap-1.5 pt-1">
        <ShieldCheck className="w-3.5 h-3.5 text-gold" />
        <span>Job Order issued after payment</span>
      </div>
    </aside>
  );
};
