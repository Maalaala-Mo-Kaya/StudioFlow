import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Info, ArrowRight, ArrowLeft, Check, Gift, ListChecks, Printer, Camera, Frame, Images } from 'lucide-react';
import { type OptionPicks } from '../../../utils/packageOptions';
import { parseInclusionTree, topLevelLabels } from '../../../utils/inclusions';
import type { Package, AddOn, Gender } from '../../../types';
import { formatCurrency } from '../../../utils/formatters';
import { COUNTER_PRICE_LABEL } from '../../../utils/counterPrice';
import { packageSummary } from '../../../utils/packageSummary';
import { PackageDetailsModal } from './PackageDetailsModal';
import { validationProps, type RegistrationErrors } from '../registrationValidation';
import { RegistrationFieldError } from './RegistrationFieldError';
import { isFreeAddOn, isMakeupArtistService } from '../registrationAddOns';

const preferredPackageWidth = 320;
const packagePeekWidth = 32;
const scrollTolerance = 1;
const navigationButton = 'grid size-11 shrink-0 place-items-center cursor-pointer outline-gold focus-visible:outline-2 aria-disabled:cursor-default aria-disabled:opacity-40 aria-[disabled=false]:hover:[&>span]:bg-gold-bright aria-[disabled=false]:active:[&>span]:bg-gold-soft sm:size-12';
const navigationIcon = 'grid size-8 place-items-center border-2 border-gold bg-gold text-on-gold transition-colors motion-reduce:transition-none sm:size-10';

interface PackageSelectionSectionProps {
  packages: Package[];
  selectedPackageId: string | null;
  onSelectPackage: (id: string) => void;
  addOnsList: AddOn[];
  /** Every add-on offered to this client, the automatic ones too (to tell which packages give free makeup). */
  offeredAddOns?: AddOn[];
  /** The same, whatever the client's gender: the package popup and cards list every free add-on and who gets it. */
  offeredAnyGender?: AddOn[];
  defaultAddOn?: AddOn;
  selectedAddOns: string[];
  onToggleAddOn: (id: string) => void;
  onSelectMakeupService: (id: string) => void;
  /** The note for the makeup artist, shown right under the makeup choices. */
  makeupNote?: React.ReactNode;
  paymentType: 'full' | 'downpayment';
  onPaymentTypeChange: (type: 'full' | 'downpayment') => void;
  totalAmount: number;
  amountDueNow: number;
  /** The downpayment typed by the client (whole pesos), with paymentType 'downpayment'. */
  downpayment?: string;
  onDownpaymentChange?: (value: string) => void;
  errors: RegistrationErrors;
  /** Shown instead of the package list when it is empty. */
  emptyMessage?: string;
  /** The client's gender and option picks, so the package popup can take the picks too. */
  gender?: Gender | '';
  optionPicks?: OptionPicks;
  /** Kiosk steps: "cards" = the packages, "extras" = add-ons, payment mode and total. */
  part?: 'cards' | 'extras' | 'all';
  onOptionPicksChange?: (picks: OptionPicks) => void;
}

export const PackageSelectionSection: React.FC<PackageSelectionSectionProps> = ({
  packages,
  selectedPackageId,
  onSelectPackage,
  addOnsList,
  offeredAddOns,
  offeredAnyGender,
  defaultAddOn,
  selectedAddOns,
  onToggleAddOn,
  onSelectMakeupService,
  makeupNote,
  paymentType,
  onPaymentTypeChange,
  totalAmount,
  amountDueNow,
  downpayment = '',
  onDownpaymentChange,
  errors,
  emptyMessage,
  gender,
  optionPicks,
  part = 'all',
  onOptionPicksChange,
}) => {
  const makeupServiceGroup = useId();
  const trackId = useId();
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [navigation, setNavigation] = useState({ back: false, forward: false });
  const trackRef = useRef<HTMLDivElement>(null);
  const geometry = useRef<{ end: number; stops: number[] }>({ end: 0, stops: [] });
  const target = useRef<number | null>(null);
  const viewingPackage = packages.find((pkg) => pkg.id === detailsId) ?? null;
  // Add-ons the chosen package gives free: shown as FREE, not added to the total.
  const freeIds = packages.find((pkg) => pkg.id === selectedPackageId)?.free_add_ons ?? [];
  // The MUA add-ons (makeup, grooming, the automatic one) a package gives free, among those offered to this client.
  const offered = offeredAddOns ?? addOnsList;
  const freeFor = (pkg: Package | null | undefined) => offered.filter((item) => isFreeAddOn(pkg ?? undefined, item));
  const freeAnyGender = (pkg: Package | null | undefined) => (offeredAnyGender ?? offered).filter((item) => isFreeAddOn(pkg ?? undefined, item));

  const cards = useMemo(() => part === 'extras' ? [] : packages.map((pkg) => {
    const summary = packageSummary(pkg);
    const photoCount = (pkg.photos ?? []).filter(Boolean).length;
    const highlights = [...new Set([...summary.printPoses.map((pose) => pose.title), ...summary.poses])];
    const fallback = summary.prints || summary.frame ? [] : topLevelLabels(parseInclusionTree(pkg.inclusions));
    const labels = highlights.length ? highlights : fallback;
    const listed = labels.slice(0, 4);
    return { pkg, summary, photoCount, listed, remainingCount: labels.length - listed.length };
  }), [packages, part]);

  // A position update should only change the navigation, keeping the card elements stable.
  const packageCards = useMemo(() => cards.map(({ pkg, summary, photoCount, listed, remainingCount }) => {
    const isSelected = selectedPackageId === pkg.id;
    const freebieCount = summary.freebies.length;
    const freeMakeup = freeAnyGender(pkg).length > 0;
    const choiceGroups = summary.options;
    const chip = `flex items-center gap-1 px-1.5 py-0.5 border text-[10px] font-black uppercase ${
      isSelected ? 'border-gold/60 text-gold' : 'border-gold/50 text-gold-soft bg-gold-wash'
    }`;

    return (
      <div
        key={pkg.id}
        onClick={() => onSelectPackage(pkg.id)}
        // Hover: lifts 4px (the track's pt-3 leaves room, so the top border isn't clipped),
        // glows gold, and a gold bar sweeps across the top. The chosen card keeps the bar.
        className={`group p-5 short:p-4 tight:p-3.5 border-2 flex flex-col justify-between relative shrink-0 w-(--package-width) snap-start cursor-pointer
          transition-[transform,border-color,box-shadow,background-color] duration-300 ease-out hover-any:-translate-y-1 motion-reduce:hover-any:translate-y-0
          before:absolute before:inset-x-0 before:top-0 before:h-1 before:bg-gold before:origin-left before:transition-transform before:duration-300 before:ease-out motion-reduce:before:transition-none ${
          // hover-any: (index.css) applies on every screen, unlike Tailwind's hover:. Touch screens also get
          // the look while the finger is down (active:), and the chosen card keeps the bar.
          isSelected ? 'before:scale-x-100' : 'before:scale-x-0 hover-any:before:scale-x-100 active:before:scale-x-100 active:border-gold active:shadow-lux-gold'
        } ${
          isSelected
            ? 'bg-obsidian text-white border-line shadow-lux-gold'
            : 'bg-panel text-ink border-neutral-300 hover-any:border-gold hover-any:shadow-lux-gold'
        }`}
      >
        {isSelected && (
          <span className="absolute z-10 top-3 right-3 bg-gold text-on-gold px-2 py-0.5 font-mono text-[9px] font-black uppercase tracking-widest">
            SELECTED
          </span>
        )}

        <div>
          <span
            className={`font-mono text-[11px] font-black uppercase tracking-widest block ${
              isSelected ? 'text-gold' : 'text-gold-soft'
            }`}
          >
            {pkg.code}
          </span>

          <h3
            className={`text-sm sm:text-base font-black uppercase mt-1 mb-2 line-clamp-2 ${
              isSelected ? 'text-white' : 'text-ink'
            }`}
          >
            {pkg.name}
          </h3>

          <div
            className={`font-mono text-2xl short:text-xl tight:text-xl font-black mb-0.5 ${
              isSelected ? 'text-gold' : 'text-ink'
            }`}
          >
            {formatCurrency(pkg.amount)}
          </div>
          {/* A line even without a tagline, so the buttons of the cards line up. */}
          <p className={`mb-3 min-h-4 text-xs font-bold line-clamp-1 ${isSelected ? 'text-neutral-200' : 'text-neutral-700'}`}>{summary.tagline}</p>

          {/* Under the price, so it is on the screen without scrolling on a laptop or a small phone. */}
          <div className="mb-3 space-y-2">
            <button
              type="button"
              aria-pressed={isSelected}
              onClick={(event) => { event.stopPropagation(); onSelectPackage(pkg.id); }}
              className={`btn-tactile w-full min-h-14 short:min-h-11 tight:min-h-11 px-3 flex items-center justify-center gap-2 border-2 text-sm short:text-xs tight:text-xs font-black uppercase tracking-widest short:tracking-wider tight:tracking-wider cursor-pointer ${
                isSelected
                  ? 'bg-transparent text-gold border-gold'
                  : 'bg-gold text-on-gold border-gold shadow-lux-gold hover:bg-gold-bright'
              }`}
            >
              {isSelected
                ? <><Check className="w-5 h-5 shrink-0" strokeWidth={3} aria-hidden="true" /> Chosen</>
                : 'Select this package'}
            </button>
            {isSelected && (
              <p className="text-center text-[10px] font-bold uppercase tracking-wider text-neutral-300">
                Tap Next below to continue
              </p>
            )}
          </div>

          {(summary.frame || summary.prints > 0 || summary.shots || freebieCount > 0 || freeMakeup) && (
            <div className="flex flex-wrap gap-1 mb-3">
              {summary.frame && <span className={chip}><Frame className="w-3 h-3" /> Frame</span>}
              {summary.prints > 0 && <span className={chip}><Printer className="w-3 h-3" /> {summary.prints} prints</span>}
              {summary.shots && <span className={chip}><Camera className="w-3 h-3" /> {summary.pick ? `Pick ${summary.pick} shot${summary.pick === 1 ? '' : 's'}` : 'Unlimited shots'}</span>}
              {freebieCount > 0 && <span className={chip}><Gift className="w-3 h-3" /> {freebieCount} free</span>}
              {freeMakeup && <span className={chip}><Gift className="w-3 h-3" /> Free hair &amp; makeup</span>}
            </div>
          )}

          {pkg.description && (
            <p
              className={`text-xs mb-3 leading-relaxed line-clamp-2 short:hidden tight:hidden ${
                isSelected ? 'text-neutral-300' : 'text-neutral-600'
              }`}
            >
              {pkg.description}
            </p>
          )}

          {listed.length > 0 && (
            <div className={`border-t pt-3 mb-4 short:mb-2 short:pt-2 tight:mb-2 tight:pt-2 squat:hidden ${isSelected ? 'border-neutral-800' : 'border-neutral-200'}`}>
              <ul className={`text-[11px] space-y-1.5 short:space-y-1 short:[&>li:nth-child(n+3)]:hidden tight:[&>li:nth-child(n+3)]:hidden ${isSelected ? 'text-neutral-300' : 'text-neutral-600'}`}>
                {listed.map((inc, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <Check className="w-3.5 h-3.5 text-gold shrink-0 mt-0.5" />
                    <span className="line-clamp-1">{inc}</span>
                  </li>
                ))}
              </ul>
              {remainingCount > 0 && (
                <div className="mt-2">
                  <span className="text-[10px] font-mono font-bold text-gold bg-gold/10 px-1.5 py-0.5 border border-gold/30">
                    +{remainingCount} more
                  </span>
                </div>
              )}
            </div>
          )}

          {choiceGroups.length > 0 && (
            <div className={`flex items-start gap-1.5 mb-2 text-[11px] font-black uppercase ${isSelected ? 'text-white' : 'text-ink'}`}>
              <ListChecks className="w-3.5 h-3.5 shrink-0 text-gold" />
              <span>Choose your {choiceGroups.map((group) => group.name.toLowerCase()).join(' & ')}</span>
            </div>
          )}
        </div>

        <div className="space-y-2 pt-2">
          <button
            type="button"
            onClick={(event) => { event.stopPropagation(); setDetailsId(pkg.id); }}
            className={`w-full py-1.5 text-[11px] font-bold uppercase tracking-wider underline flex items-center justify-center gap-1.5 cursor-pointer ${
              isSelected
                ? 'text-gold hover:text-white'
                : 'text-gold-soft hover:text-ink'
            }`}
          >
            <Info className="w-3.5 h-3.5" />
            <span>View full package</span>
            {photoCount > 0 && (
              <span className="flex items-center gap-1 no-underline">· <Images className="w-3.5 h-3.5" /> {photoCount} photo{photoCount === 1 ? '' : 's'}</span>
            )}
          </button>
        </div>
      </div>
    );
  }), [cards, onSelectPackage, selectedPackageId, offered, offeredAnyGender]);

  const syncNavigation = useCallback((track: HTMLDivElement) => {
    const position = track.scrollLeft;
    const { end } = geometry.current;
    if (target.current !== null && Math.abs(position - target.current) <= scrollTolerance) target.current = null;
    const back = end > scrollTolerance && position > scrollTolerance;
    const forward = end - position > scrollTolerance && end > scrollTolerance;
    setNavigation((current) => current.back === back && current.forward === forward ? current : { back, forward });
  }, []);

  function move(track: HTMLDivElement, direction: 'back' | 'forward' | 'start' | 'end') {
    const { end, stops } = geometry.current;
    const position = target.current ?? track.scrollLeft;
    const next = direction === 'back' ? stops.findLast((stop) => stop < position - scrollTolerance)
      : direction === 'forward' ? stops.find((stop) => stop > position + scrollTolerance)
        : direction === 'start' ? 0 : end;
    if (next === undefined || Math.abs(next - position) <= scrollTolerance) return;
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.current = smooth ? next : null;
    track.scrollTo({ left: next, behavior: smooth ? 'smooth' : 'instant' });
  }

  const browsing = packages.length > 0 && (navigation.back || navigation.forward);
  const muaServices = addOnsList.filter(isMakeupArtistService);
  const studioItems = addOnsList.filter((addon) => !isMakeupArtistService(addon));
  // A package that comes with a free makeup service for this client: nothing to pick. It is put on the
  // order for them (and the automatic no-makeup add-on is not shown), as the server prices it.
  const freeService = muaServices.find((item) => freeIds.includes(item.id)) ?? null;
  // The package gives free makeup: no automatic add-on strip. A free automatic add-on is shown like a free service.
  const packageFree = freeFor(packages.find((pkg) => pkg.id === selectedPackageId));
  const hasFree = packageFree.length > 0;
  const freeShown = freeService ?? packageFree[0] ?? null;
  useEffect(() => {
    if (freeService && part !== 'cards' && !selectedAddOns.includes(freeService.id)) onSelectMakeupService(freeService.id);
  }, [freeService, part, selectedAddOns, onSelectMakeupService]);

  const addOnGroup = (title: string, description: string, single: boolean, list: AddOn[]) => list.length > 0 && (
    <fieldset className="mb-6 mt-5 min-w-0 border-t border-line pt-3">
      <legend className="pr-3 font-mono text-[11px] font-black text-ink uppercase tracking-widest">
        {title}
      </legend>
      <p className="mb-3 text-xs text-neutral-600">{description}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {(single ? [...list, { id: '', name: list.some((item) => freeIds.includes(item.id)) ? "I won't use the free service" : 'No additional service' }] : list).map((addon) => {
          const isChecked = addon.id ? selectedAddOns.includes(addon.id)
            : !list.some((item) => selectedAddOns.includes(item.id));
          return (
            <label key={addon.id}
              className={`btn-tactile min-h-[48px] flex items-center justify-between gap-3 p-3.5 border text-left cursor-pointer focus-within:outline-2 focus-within:outline-gold ${
                isChecked
                  ? 'border-line bg-gold-wash shadow-lux'
                  : 'border-neutral-300 bg-panel hover:border-line'
              }`}
            >
              <span className="flex min-w-0 items-center gap-3">
                <input type={single ? 'radio' : 'checkbox'} name={single ? makeupServiceGroup : undefined}
                  checked={isChecked} onChange={() => single ? onSelectMakeupService(addon.id) : onToggleAddOn(addon.id)}
                  className="size-4 shrink-0 accent-gold" />
                <span className="text-xs font-bold text-ink uppercase">{addon.name}</span>
              </span>
              {'amount' in addon && <span className="font-mono text-xs font-black text-gold-soft shrink-0">
                {freeIds.includes(addon.id) ? 'FREE' : 'counter_priced' in addon && addon.counter_priced ? COUNTER_PRICE_LABEL : `+${formatCurrency(addon.amount)}`}
              </span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const elements = Array.from(track.querySelectorAll<HTMLElement>(':scope > div'));
    const resizeObserver = new ResizeObserver(() => {
      const style = getComputedStyle(track);
      const gap = parseFloat(style.columnGap);
      const availableWidth = track.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (elements.length && availableWidth > 0) {
        const preferredWidth = Math.min(preferredPackageWidth, availableWidth);
        const fittedCount = Math.max(1, Math.round((availableWidth - packagePeekWidth) / (preferredWidth + gap)));
        const count = Math.min(fittedCount, elements.length);
        const needsPeek = elements.length > count;
        const reserved = needsPeek ? Math.min(gap + packagePeekWidth, availableWidth / 2) : 0;
        const fittedWidth = (availableWidth - reserved - (count - 1) * gap) / count;
        const cardWidth = needsPeek ? fittedWidth : Math.min(preferredWidth, fittedWidth);
        const width = `${cardWidth}px`;
        if (track.style.getPropertyValue('--package-width') !== width) track.style.setProperty('--package-width', width);
      }

      const end = Math.max(0, track.scrollWidth - track.clientWidth);
      const start = elements[0]?.offsetLeft ?? 0;
      // A wide track can reach its end before the last card can align to the left.
      const stops = elements.map((card) => card.offsetLeft - start).filter((stop) => stop < end - scrollTolerance);
      geometry.current = { end, stops: [...stops, end] };
      target.current = null;
      syncNavigation(track);
    });
    resizeObserver.observe(track);
    elements.forEach((card) => resizeObserver.observe(card));
    const clearTarget = () => { target.current = null; };
    track.addEventListener('scrollend', clearTarget);
    return () => {
      resizeObserver.disconnect();
      track.removeEventListener('scrollend', clearTarget);
    };
  }, [cards, syncNavigation]);

  return (
    <section
      {...validationProps('package', errors.package)}
      aria-labelledby="sec-packages"
      tabIndex={-1}
      className="scroll-mt-(--registration-scroll-offset) aria-invalid:outline-2 aria-invalid:outline-offset-8 aria-invalid:outline-red-600"
    >
      {part !== 'extras' && (<>
      <div className="mb-3 flex items-center justify-between gap-3 border-b-2 border-line pb-2.5">
        <div className="min-w-0">
        <h2
          id="sec-packages"
          className="text-xs sm:text-sm font-black uppercase tracking-[0.15em] text-ink m-0"
        >
          {part === 'cards' ? 'Choose your package' : <>Job Order Package &amp; Add-Ons</>}
        </h2>
        {packages.length > 0 && <p className="m-0 mt-1 font-mono text-[11px] font-black tabular-nums text-gold-soft">{packages.length} {packages.length === 1 ? 'package' : 'packages'}</p>}
        </div>
        {packages.length > 0 && browsing && (
          <div className="shrink-0 font-mono">
            {(
              <div role="group" aria-label="Package navigation" className="flex items-center">
                {(['back', 'forward'] as const).map((direction) => {
                  const Icon = direction === 'back' ? ArrowLeft : ArrowRight;
                  return <button key={direction} type="button" aria-label={direction === 'back' ? 'Previous package' : 'Next package'}
                    aria-controls={trackId} aria-disabled={!navigation[direction]} className={navigationButton}
                    onClick={() => { if (navigation[direction] && trackRef.current) move(trackRef.current, direction); }}>
                    <span className={navigationIcon}><Icon className="size-4 sm:size-5" strokeWidth={3} aria-hidden="true" /></span>
                  </button>;
                })}
              </div>
            )}
          </div>
        )}
      </div>
      {errors.package && (
        <div className="mb-4">
          <RegistrationFieldError field="package" errors={errors} />
        </div>
      )}

      <div
        id={trackId}
        ref={trackRef}
        onScroll={(event) => syncNavigation(event.currentTarget)}
        onPointerDown={() => { target.current = null; }}
        onWheel={() => { target.current = null; }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget || !browsing) return;
          const direction = { ArrowLeft: 'back', ArrowRight: 'forward', Home: 'start', End: 'end' } as const;
          const action = direction[event.key as keyof typeof direction];
          if (!action) return;
          event.preventDefault();
          move(event.currentTarget, action);
        }}
        role="group"
        aria-label="Available packages"
        tabIndex={0}
        className={`${packages.length ? 'flex' : 'hidden'} relative -mx-2 snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain scroll-px-2 px-2 pt-3 pb-4 scrollbar-thin [--package-width:min(320px,100%)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold`}
      >
        {packageCards}
      </div>
      {packages.length === 0 && (
        <p className="border border-dashed border-neutral-300 p-4 text-sm text-neutral-600">
          {emptyMessage ?? 'No Job Order Packages are currently available.'}
        </p>
      )}
      {part === 'cards' && defaultAddOn && !hasFree && !freeAnyGender(packages.find((pkg) => pkg.id === selectedPackageId)).length && (
        <p role="status" className="mt-1 border border-gold bg-gold-wash p-3 text-xs text-ink">
          <b>{defaultAddOn.name} {formatCurrency(defaultAddOn.amount, { exact: true })}</b> is added automatically, so your total is the package price plus this.
          Choose a Hair &amp; Makeup service later and it is taken off.
        </p>
      )}

      </>)}

      {part !== 'cards' && (<>
      {part === 'extras' && <h2 id="sec-packages" className="mb-5 border-b-2 border-line pb-2.5 text-sm font-black uppercase tracking-widest text-ink">Add-ons &amp; Payment</h2>}
      {freeShown ? (
        <fieldset className="mb-6 mt-5 min-w-0 border-t border-line pt-3">
          <legend className="pr-3 text-[10px] font-black uppercase tracking-widest text-gold-soft">Hair &amp; Makeup</legend>
          <div className="flex min-h-[48px] items-center justify-between gap-3 border border-line bg-gold-wash p-3.5 shadow-lux">
            <span className="flex min-w-0 items-center gap-3">
              <Check className="size-4 shrink-0 text-gold" aria-hidden="true" />
              <span className="text-xs font-bold uppercase text-ink">{freeShown.name}</span>
            </span>
            <span className="shrink-0 font-mono text-xs font-black text-gold-soft">FREE</span>
          </div>
          <p className="mt-1 text-xs text-neutral-600">Included in your package. Your price stays the same.</p>
        </fieldset>
      ) : (
      addOnGroup('Hair & Makeup', muaServices.some((item) => freeIds.includes(item.id)) ? 'Included free with your package. Use it, or choose not to.' : 'Pick one, or none. Added on top of your package price.', true, muaServices)
      )}

      {defaultAddOn && !hasFree && (
        <div className="mt-4 border border-gold bg-gold-wash p-3.5" aria-live="polite">
          <p className="text-[10px] font-black uppercase tracking-wider text-gold-soft">Automatically applied services</p>
          <div className="flex items-start justify-between gap-3 text-sm font-bold text-ink">
            <span>{defaultAddOn.name}</span>
            <span className="shrink-0 font-mono">{freeIds.includes(defaultAddOn.id) ? 'FREE' : formatCurrency(defaultAddOn.amount, { exact: true })}</span>
          </div>
          <p className="mt-1 text-xs text-neutral-600">Automatically included because no Makeup / Grooming service was selected.</p>
        </div>
      )}

      {makeupNote && <div className="mt-4">{makeupNote}</div>}

      {addOnGroup('Studio Extras', 'Optional: prints, frames, soft copies and more.', false, studioItems)}

      {/* Payment preference and what to pay now; the total is in the bottom bar. */}
      <div className="mt-6 p-4 sm:p-5 bg-obsidian text-white border-2 border-line flex flex-col sm:flex-row items-start justify-between gap-4">
        <div className="w-full sm:w-auto shrink-0">
          <span className="font-mono text-[10px] text-gold uppercase font-bold tracking-widest block mb-2">
            How will you pay?
          </span>
          <div className="grid grid-cols-2 sm:flex gap-2">
            <button
              type="button"
              disabled={!selectedPackageId}
              aria-pressed={!!selectedPackageId && paymentType === 'full'}
              onClick={() => onPaymentTypeChange('full')}
              className={`btn-tactile min-h-11 px-2 sm:px-4 py-2 text-[11px] font-black uppercase tracking-wider border cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                selectedPackageId && paymentType === 'full'
                  ? 'bg-gold text-on-gold border-gold'
                  : 'bg-transparent text-neutral-300 border-neutral-700 hover:border-neutral-500'
              }`}
            >
              Full Payment
            </button>
            <button
              type="button"
              disabled={!selectedPackageId}
              aria-pressed={!!selectedPackageId && paymentType === 'downpayment'}
              onClick={() => onPaymentTypeChange('downpayment')}
              className={`btn-tactile min-h-11 px-2 sm:px-4 py-2 text-[11px] font-black uppercase tracking-wider border cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                selectedPackageId && paymentType === 'downpayment'
                  ? 'bg-gold text-on-gold border-gold'
                  : 'bg-transparent text-neutral-300 border-neutral-700 hover:border-neutral-500'
              }`}
            >
              Downpayment
            </button>
          </div>
          {/* Downpayment: the client says how much they will pay now (any amount, less than the total). */}
          {selectedPackageId && paymentType === 'downpayment' && onDownpaymentChange && (() => {
            // Checked as the client types: a downpayment is at least ₱1 and less than the total.
            const typed = downpayment.trim();
            const liveError = typed === '' ? ''
              : Number(typed) < 1 ? 'Enter at least ₱1.'
              : Number(typed) >= totalAmount
                ? `That is ${Number(typed) === totalAmount ? 'the whole total' : 'more than the total'} (${formatCurrency(totalAmount, { exact: true })}). A downpayment must be less: enter a smaller amount, or choose Full Payment.`
                : '';
            // The error from Next shows only while the box is still empty (a typed amount is checked live).
            const shownError = liveError || (typed ? '' : errors.downpayment);
            return (
            <div className="mt-3">
              <label htmlFor="registration-downpayment" className="block font-mono text-[10px] font-bold uppercase tracking-widest text-gold">
                How much will you pay now? (₱)
              </label>
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={downpayment}
                placeholder="e.g. 500"
                onChange={(event) => { if (/^\d{0,7}$/.test(event.target.value)) onDownpaymentChange(event.target.value); }}
                {...validationProps('downpayment', shownError)}
                className={`mt-1 block min-h-11 w-full max-w-56 border-2 bg-panel px-3 text-right font-mono text-lg font-black text-ink ${shownError ? 'border-red-500' : 'border-neutral-600'}`}
              />
              {shownError
                ? <p id="registration-downpayment-error" role="alert" className="mt-1 max-w-64 text-[11px] font-bold text-red-400">{shownError}</p>
                : (
                  <p className="mt-1 max-w-64 text-[11px] text-neutral-400">
                    Any amount less than {formatCurrency(totalAmount, { exact: true })}.
                    {typed && Number(typed) < totalAmount
                      ? ` You pay the other ${formatCurrency(totalAmount - Number(typed), { exact: true })} before your photos are printed.`
                      : ' You pay the rest before your photos are printed.'}
                  </p>
                )}
            </div>
            );
          })()}
        </div>

        <dl aria-live="polite" className="w-full min-w-0 border-t border-neutral-800 pt-3 font-mono sm:w-auto sm:border-t-0 sm:pt-0 sm:text-right">
          <dt className="text-[10px] font-bold uppercase tracking-widest text-neutral-400">
            {paymentType === 'downpayment' ? 'Downpayment to pay now' : 'To pay at the cashier'}
          </dt>
          <dd className="text-2xl font-black text-gold [overflow-wrap:anywhere] sm:text-3xl">
            {selectedPackageId ? formatCurrency(amountDueNow, { exact: true }) : '₱0.00'}
          </dd>
        </dl>
      </div>

      </>)}

      {/* Package Inclusions Details Modal */}
      <PackageDetailsModal
        pkg={viewingPackage}
        isSelected={viewingPackage?.id === selectedPackageId}
        onSelect={onSelectPackage}
        onClose={() => setDetailsId(null)}
        gender={gender}
        picks={optionPicks}
        onPicksChange={onOptionPicksChange}
        freeServices={viewingPackage ? freeAnyGender(viewingPackage).map((item) => ({ name: item.name, gender: item.gender || 'both' })) : []}
      />
    </section>
  );
};
