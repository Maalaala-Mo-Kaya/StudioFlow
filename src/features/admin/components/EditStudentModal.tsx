import { addOnOfferedTo, levelKey, packageLevels } from '../../../utils/levelKinds';
import { offeredToSchool } from '../../../utils/schoolOffer';
import { cleanSection, SECTION_MAX, sectionsFor } from '../../../utils/sections';
import { levelLabel } from '../../../utils/levelNoun';
import React, { useState } from 'react';
import { RecordActionButton } from '../../../components/common/RecordActionButton';
import { Modal } from '../../../components/common/Modal';
import { SearchableSelect } from '../../../components/common/SearchableSelect';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import type {
  AddOn,
  RegistrationAddOn,
  Registration,
  Organization,
  Course,
  Package,
  RegistrationStatus,
  FramingStatus,
  PhotoStatus,
  Gender,
  Level,
  SchoolCourse,
  SessionType,
} from '../../../types';
import { formatCurrency } from '../../../utils/formatters';
import { getRegistrationAddOns, sumAddOnAmounts } from '../../../utils/registrationAddOns';
import { isWalkIn } from '../../../utils/clientInfo';
import { useStudioSettings } from '../../../hooks/useStudioSettings';
import { MAKEUP_LOOKS, MAKEUP_LOOK_NOTE_MAX } from '../../../constants/makeupLook';
import { discountCents, discountRate, isRateDiscount, refitDiscount, retakeFeeCents, revenueTerms } from '../../../utils/revenue';
import { PackageOptionsPicker } from '../../../components/common/PackageOptionsPicker';
import { PhotographyProgress } from '../../photographer/components/PhotographyProgress';
import { CashierEditHistory } from './CashierEditHistory';
import { mobilePattern, registrationNameLimit } from '../../registration/registrationValidation';
import {
  chosenOptionLines, keepValidPicks, missingPicks, optionGroups, picksFromSaved, picksPayload, type OptionPicks,
} from '../../../utils/packageOptions';

export type RegistrationEdits = Omit<Partial<Registration>, 'add_ons' | 'package_options'> & {
  /** The client's picks by id; the server checks them and saves the labels. */
  package_options?: { group: string; choices: string[] }[];
  mua_correction?: 'required' | 'waived';
  /** Admin override: correct a paid order's MUA add-ons without moving the client (with a reason). */
  mua_billing_fix?: true;
  mua_billing_reason?: string;
  review_mua_amount?: number;
  review_revenue_reason?: string;
  /** A percentage (worked out by the server) or a fixed peso amount off the Studio charges. */
  order_discount?: { percentage: number; reason: string } | { studio: number; mua: number; reason: string };
  /** Add-on choices only: the server prices them from the catalog (ones already on the order keep their price). */
  add_ons?: Array<{ id?: string; code?: string; name?: string }>;
};

interface EditStudentModalProps {
  registration: Registration;
  organizations: Organization[];
  courses: Course[];
  packages: Package[];
  cashierCatalog?: { levels: Level[]; schoolCourses: SchoolCourse[]; sessionTypes: SessionType[] };
  /** The cashier may not change the discount of an order that has money on it (the admin's switch). */
  discountLocked?: boolean;
  /** Admin: the schools' levels and courses, so the client's level can be changed (with its add-ons). */
  academicCatalog?: { levels: Level[]; schoolCourses: SchoolCourse[] };
  /** Add-on catalog: active items can be added to the order. */
  addOnCatalog?: AddOn[];
  onClose: () => void;
  onSave: (id: string, data: RegistrationEdits) => Promise<void>;
}

export const EditStudentModal: React.FC<EditStudentModalProps> = ({
  registration: reg,
  organizations,
  courses,
  packages,
  cashierCatalog,
  discountLocked = false,
  academicCatalog,
  addOnCatalog = [],
  onClose,
  onSave,
}) => {
  const [givenName, setGivenName] = useState(reg.given_name || '');
  const [familyName, setFamilyName] = useState(reg.family_name || '');
  const [middleName, setMiddleName] = useState(reg.middle_name || '');
  const [gender, setGender] = useState<Gender | ''>(reg.gender || '');
  const [studentId, setStudentId] = useState(reg.student_id || '');
  const [section, setSection] = useState(reg.section || '');
  const [mobileNumber, setMobileNumber] = useState(reg.mobile_number || '');
  const [email, setEmail] = useState(reg.email || '');
  const [organizationId, setOrganizationId] = useState(reg.organization || '');
  const [levelId, setLevelId] = useState(reg.level || '');
  const [courseId, setCourseId] = useState(reg.course || '');
  const [packageId, setPackageId] = useState(reg.package || '');
  const [optionPicks, setOptionPicks] = useState<OptionPicks>(() => picksFromSaved(reg.package_options));
  const [optionsTouched, setOptionsTouched] = useState(false);
  const [pictorialDate, setPictorialDate] = useState(reg.pictorial_date?.slice(0, 10) ?? '');
  const [status, setStatus] = useState<RegistrationStatus>(reg.status);
  const [framingStatus, setFramingStatus] = useState<FramingStatus>(
    reg.framing_status || 'none'
  );
  const [photoStatus, setPhotoStatus] = useState<PhotoStatus>(
    reg.photo_status || 'pending_shoot'
  );
  const [notes, setNotes] = useState(reg.notes || '');
  // Walk-in clients have a session instead of a school and course.
  const walkIn = isWalkIn(reg);
  const { sessionTypes: adminSessionTypes } = useStudioSettings(walkIn && !cashierCatalog);
  const sessionTypes = cashierCatalog?.sessionTypes ?? adminSessionTypes;
  const [sessionTypeId, setSessionTypeId] = useState(reg.session_type || '');
  const [clientOrg, setClientOrg] = useState(reg.client_org || '');
  const [eventDate, setEventDate] = useState(reg.event_date?.slice(0, 10) ?? '');
  const [eventVenue, setEventVenue] = useState(reg.event_venue || '');
  const [muaCorrection, setMuaCorrection] = useState<NonNullable<RegistrationEdits['mua_correction']> | ''>('');
  const [makeupLook, setMakeupLook] = useState(reg.makeup_look || '');
  const [makeupLookNote, setMakeupLookNote] = useState(reg.makeup_look_note || '');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [reviewAmount, setReviewAmount] = useState('');
  const [reviewReason, setReviewReason] = useState('');
  const [studioDiscount, setStudioDiscount] = useState((reg.revenue_discount?.studio ?? 0) / 100);
  // A discount given as a rate stays a rate when edited (a peso amount only when chosen).
  const [discountKind, setDiscountKind] = useState<'percent' | 'amount'>(
    reg.revenue_discount && !isRateDiscount(reg.revenue_discount) ? 'amount' : 'percent');
  const [discountPercent, setDiscountPercent] = useState(
    reg.revenue_discount && isRateDiscount(reg.revenue_discount) ? String(reg.revenue_discount.percentage ?? '') : '');
  const [discountReason, setDiscountReason] = useState(reg.revenue_discount?.reason ?? '');

  // Add-ons: the ones on the order keep the price they were sold at; new ones show today's catalog price.
  // The server prices them again from the catalog, so only their ids are sent.
  const savedAddOns = getRegistrationAddOns(reg.add_ons);
  // Levels and courses to pick from (cashier corrections, or the admin's Students → Edit).
  const academics = cashierCatalog ?? academicCatalog;
  const [addOns, setAddOns] = useState<RegistrationAddOn[]>(savedAddOns);
  const savedIds = new Set(savedAddOns.map((item) => item.id).filter(Boolean));
  const addOnKey = (items: RegistrationAddOn[]) => items.map((item) => item.id ?? item.name).join('|');
  const addOnsChanged = addOnKey(addOns) !== addOnKey(savedAddOns);
  // Active add-ons offered to this type of client (empty type = both) and not already on the order.
  // Offered to this client: their type and school level (an add-on for some levels only is priced for them).
  const clientLevelName = academics?.levels.find((level) => level.id === levelId)?.name ?? reg.expand?.level?.name ?? '';
  const isCancelled = reg.status === 'cancelled';
  // MUA billing fix (admin override, pb_hooks/studio_mua_fix.js): on an order that already has a job
  // order, correct its MUA add-ons at any stage (paid, photographed, made up, released). Only MUA
  // add-ons change, the client stays where they are, and the money follows (refund or balance).
  // The cashier's Edit has the admin's rights over the job order itself (pb_hooks/studio_cashier_edits.js).
  const canFixMua = !isCancelled && !!reg.job_order_no;
  const [muaFix, setMuaFix] = useState(false);
  const [muaFixReason, setMuaFixReason] = useState('');
  const fixing = canFixMua && muaFix;
  const isMuaItem = (item: { id?: string; revenue_category?: string }) => item.revenue_category === 'mua'
    || addOnCatalog.find((entry) => entry.id === item.id)?.revenue_category === 'mua'
    || !!addOnCatalog.find((entry) => entry.id === item.id)?.requires_mua;
  // The MUA billing fix may charge another school level's MUA add-on (the same service at that level's
  // price), to correct what was charged; otherwise only the client's own level's add-ons are offered.
  const addableAddOns = addOnCatalog.filter((item) => item.is_active
    && (fixing && !walkIn && isMuaItem(item) && ['school', 'both'].includes(item.client_kind || 'both')
      ? true : addOnOfferedTo(item, walkIn ? 'walkin' : 'school', clientLevelName, gender)
        && offeredToSchool(item, walkIn ? 'walkin' : 'school', organizations.find((org) => org.id === organizationId), false))
    && !addOns.some((selected) => selected.id === item.id));
  // "College only" for an add-on made for some school levels, named as this studio names them.
  const levelNote = (item: AddOn) => {
    const keys = packageLevels(item);
    const forGender = item.gender === 'male' ? ' · Male only' : item.gender === 'female' ? ' · Female only' : '';
    if (!keys.length) return forGender;
    const name = (key: string) => academics?.levels.find((level) => levelKey(level.name) === key)?.name ?? key;
    return ` · ${keys.map(name).join(' / ')} only${forGender}`;
  };
  // Released orders are closed; cancelled ones owe nothing (Restore first). The server enforces both.
  const canEditAddOns = !isCancelled && (reg.status !== 'released' || fixing);
  // A discount can be set or changed on any open order, also after payment (the client then owes the
  // difference or is due a refund); released and cancelled orders keep theirs. The server enforces it.
  const canEditDiscount = !isCancelled && reg.status !== 'released'
    && !(discountLocked && (reg.paid_amount || 0) + (reg.refunded_amount || 0) > 0);
  const paidSoFar = (reg.paid_amount || 0) > 0;
  // Makeup can be added until the shoot is done: during the shoot the client goes back to the MUA queue.
  const inShoot = reg.status === 'shooting';
  const photosDone = !['pending_payment', 'paid', 'shooting'].includes(reg.status);
  // The package's free add-ons are locked (as on the server, followPackage): a new package brings its own, a
  // corrected gender, level or school swaps to the one that fits. Makeup already started or photographed stays.
  const soldFree = savedAddOns.filter((item) => item.included);
  const started = photosDone || !!reg.makeup_state;
  const followFree = (to: { packageId?: string; gender?: Gender | ''; levelId?: string; organizationId?: string }) => {
    const next = { packageId, gender, levelId, organizationId, ...to };
    if (started && next.packageId === packageId) return;
    const freeList = (id: string) => (id === reg.package ? reg.package_snapshot?.free_add_ons
      : packages.find((pkg) => pkg.id === id)?.free_add_ons) ?? [];
    const before = [...freeList(packageId), ...soldFree.map((item) => item.id ?? '')];
    const after = freeList(next.packageId);
    const asSaved = next.packageId === (reg.package || '') && next.gender === (reg.gender || '')
      && (walkIn || (next.levelId === (reg.level || '') && next.organizationId === (reg.organization || '')));
    const nextLevel = academics?.levels.find((level) => level.id === next.levelId)?.name
      ?? (next.levelId === reg.level ? reg.expand?.level?.name : '') ?? '';
    const kind = walkIn ? 'walkin' : 'school';
    const fitting: RegistrationAddOn[] = asSaved ? soldFree : addOnCatalog
      .filter((item) => after.includes(item.id) && item.revenue_category === 'mua'
        // Same package: a sold one stays even if it is no longer on sale.
        && (item.is_active || (next.packageId === reg.package && soldFree.some((free) => free.id === item.id)))
        && addOnOfferedTo(item, kind, nextLevel, next.gender)
        // Same school: a sold one stays even if it was limited to other schools since.
        && ((next.organizationId === (reg.organization || '') && soldFree.some((free) => free.id === item.id))
          || offeredToSchool(item, kind, organizations.find((org) => org.id === next.organizationId), false))
        && !(photosDone && item.requires_mua))
      .map((item) => savedAddOns.find((saved) => saved.id === item.id)
        ?? { id: item.id, code: item.code, name: item.name, amount: item.amount });
    setAddOns((current) => {
      const kept = current.filter((item) => !before.includes(item.id ?? '')
        || fitting.some((free) => free.id === item.id)
        // Bought (not given), or already made up or photographed: it stays.
        || savedAddOns.some((saved) => saved.id === item.id && (started || !saved.included)));
      return [...kept, ...fitting.filter((item) => !kept.some((line) => line.id === item.id))];
    });
  };
  const addAddOn = (id: string) => {
    const item = addOnCatalog.find((entry) => entry.id === id);
    if (!item) return;
    setAddOns((current) => current.some((selected) => selected.id === item.id)
      ? current
      : [...current, { id: item.id, code: item.code, name: item.name, amount: item.amount }]);
  };

  const cents = (value: number | undefined) => Math.round((value || 0) * 100);
  const clientKind = walkIn ? 'walkin' : 'school';
  // Packages on sale for this type of client (and a school client's level), plus the order's own
  // package (even if retired since). The server refuses a package not for the client's level.
  const levelName = clientLevelName;
  const forLevel = (pkg: Package) => walkIn || !packageLevels(pkg).length || !levelName || packageLevels(pkg).includes(levelKey(levelName));
  const clientSchool = organizations.find((org) => org.id === organizationId);
  const forSchool = (item: { schools?: unknown }, isPackage: boolean) => offeredToSchool(item, clientKind, clientSchool, isPackage);
  const packageChoices = packages.filter((pkg) => pkg.id === reg.package
    || (pkg.is_active && [clientKind, 'both'].includes(pkg.client_kind || 'school') && forLevel(pkg) && forSchool(pkg, true)));
  const selectedPkg = packages.find((p) => p.id === packageId);
  const packageChanged = Boolean(selectedPkg) && packageId !== reg.package;
  // Package options: sent only when changed (or with a new package); otherwise the picks saved at
  // sale stay as they are, even if the package's options were edited since.
  const groups = optionGroups(selectedPkg);
  const validPicks = keepValidPicks(groups, gender, optionPicks);
  // A released order keeps the options sold, so a corrected gender doesn't send them again.
  const sendOptions = packageChanged || optionsTouched
    || (!!cashierCatalog && reg.status !== 'released' && groups.length > 0 && gender !== (reg.gender || ''));
  const optionsProblem = sendOptions && gender ? missingPicks(groups, gender, validPicks)
    : cashierCatalog && sendOptions && groups.length ? 'Select a gender to choose the package options.' : null;
  const savedOptionLines = chosenOptionLines(reg.package_options);

  // Same rule as the server: when the package or add-ons change, the automatic add-on for clients
  // without makeup is added (order no longer brings makeup) or dropped (it does).
  // The client's level's own default wins over one for every level (as on the server).
  const defaultAddOn = addOnCatalog.filter((item) => item.is_active && item.default_when_no_mua
    && addOnOfferedTo(item, clientKind, clientLevelName, gender))
    .sort((a, b) => packageLevels(b).length - packageLevels(a).length)[0];
  const isAuto = (item: RegistrationAddOn) => !!item.auto_applied || (!!defaultAddOn && item.id === defaultAddOn.id);
  const categoryOf = (item: RegistrationAddOn) => item.revenue_category || addOnCatalog.find((entry) => entry.id === item.id)?.revenue_category || '';
  // Add-ons the order's package lists as free (the new package's list when it changes) are not charged; their value
  // comes out of the package price into the MUA part (as on the server, markIncluded).
  const freeIds = (packageChanged && selectedPkg ? selectedPkg.free_add_ons : reg.package_snapshot?.free_add_ons) ?? [];
  const isListed = (item: RegistrationAddOn) => freeIds.includes(item.id ?? '') && categoryOf(item) === 'mua';
  // Only the package decides its free add-ons; one already made up or photographed stays too.
  const isLocked = (item: RegistrationAddOn) => isListed(item) || (started && soldFree.some((free) => free.id === item.id));
  const bringsMakeup = !!selectedPkg?.requires_mua
    || addOns.some((item) => !isAuto(item) && addOnCatalog.find((entry) => entry.id === item.id)?.requires_mua);
  const autoAddOn = (packageChanged || addOnsChanged) && defaultAddOn && !bringsMakeup && !addOns.some(isListed)
    ? savedAddOns.find((item) => item.id === defaultAddOn.id) ?? { id: defaultAddOn.id, code: defaultAddOn.code, name: defaultAddOn.name, amount: defaultAddOn.amount }
    : undefined;
  const markFree = (items: RegistrationAddOn[]) => items.map((item) => ({ ...item, included: isListed(item) }));
  const pricedAddOns = markFree(packageChanged || addOnsChanged
    ? [...addOns.filter((item) => !isAuto(item) || isListed(item)), ...(autoAddOn ? [autoAddOn] : [])]
    : addOns);
  const includedCents = pricedAddOns.reduce((sum, item) => sum + (item.included ? cents(item.amount) : 0), 0);
  const addsMakeup = addOns.some((item) => !savedIds.has(item.id ?? '')
    && addOnCatalog.find((entry) => entry.id === item.id)?.requires_mua);
  const itemsChanged = packageChanged || addOnsChanged;
  // Same rule as the server: a new package is priced from the catalog; otherwise only the add-ons are swapped.
  const subtotal = packageChanged && selectedPkg
    ? cents(selectedPkg.amount) + cents(sumAddOnAmounts(pricedAddOns)) + cents(reg.other_fees)
    : cents(reg.total_amount) + discountCents(reg) - cents(sumAddOnAmounts(savedAddOns)) + cents(sumAddOnAmounts(pricedAddOns));
  const savedCredit = discountCents(reg);
  // The order's charges by revenue type before any discount, as they will be after this edit.
  const charges = (() => {
    if (!itemsChanged) {
      const terms = revenueTerms(reg);
      return { studio: terms.studio + (reg.revenue_discount?.studio ?? 0), mua: terms.mua + (reg.revenue_discount?.mua ?? 0), unallocated: terms.unallocated };
    }
    const lines: [string | undefined, number][] = [
      [packageChanged && selectedPkg ? selectedPkg.revenue_category : reg.package_snapshot?.revenue_category,
        subtotal - cents(sumAddOnAmounts(pricedAddOns)) - cents(reg.other_fees) - includedCents],
      ...pricedAddOns.map((item): [string, number] => [categoryOf(item), cents(item.amount)]),
    ];
    const split = { studio: cents(reg.other_fees), mua: 0, unallocated: 0 };
    for (const [category, amount] of lines) split[category === 'studio' || category === 'mua' ? category : 'unallocated'] += amount;
    return Object.values(split).some((value) => value < 0) ? { studio: 0, mua: 0, unallocated: subtotal } : split;
  })();
  // What a discount is worked out on: the Studio charges without retake fees (never discounted).
  const discountBase = Math.max(0, charges.studio - retakeFeeCents(reg));
  // The discount as edited: a percentage (worked out on that base, rounded to the peso, as on the
  // server) or a fixed peso amount; it keeps the kind it was given with.
  const savedPercent = reg.revenue_discount && isRateDiscount(reg.revenue_discount) ? reg.revenue_discount.percentage ?? 0 : null;
  const percentValue = Number(discountPercent) || 0;
  const editedCredit = discountKind === 'percent'
    ? Math.round(discountBase * percentValue / 10000) * 100
    : cents(studioDiscount);
  const editedReason = discountReason.trim();
  const discountChanged = canEditDiscount && (discountKind === 'percent'
    ? percentValue !== (savedPercent ?? (reg.revenue_discount ? -1 : 0))
    : savedPercent !== null ? editedCredit > 0 || savedCredit > 0 : editedCredit !== savedCredit)
    || (canEditDiscount && editedCredit > 0 && editedReason !== (reg.revenue_discount?.reason ?? ''));
  const priceChanged = itemsChanged || discountChanged;
  // A discount follows a change of items as on the server (refitDiscount): a rate is worked out
  // again on the new Studio charges, a fixed amount is lowered to them when they are now less.
  const refitCredit = !itemsChanged || discountChanged || !reg.revenue_discount
    ? savedCredit : refitDiscount(reg.revenue_discount, charges, retakeFeeCents(reg));
  const percentProblem = discountKind === 'percent' && (!/^\d+$/.test(discountPercent.trim() || '0') || percentValue > 100)
    ? 'A whole percentage from 0 to 100.'
    : discountKind === 'percent' && percentValue > 0 && charges.unallocated > 0 ? 'This order has charges with no revenue type: give a fixed amount instead.' : '';
  const amountProblem = discountKind === 'amount' && editedCredit > discountBase
    ? `At most the Studio charges (${formatCurrency(discountBase / 100, { exact: true })}).` : '';
  const totalCents = subtotal - (discountChanged ? editedCredit : refitCredit);
  const currentTotal = totalCents / 100;
  const paid = reg.paid_amount || 0;
  const currentBalance = !priceChanged ? reg.balance : isCancelled ? 0 : Math.max(0, currentTotal - paid);
  // A lower price can leave the client paid beyond the new total: that money is owed back.
  const refundDue = priceChanged && !isCancelled ? Math.max(0, paid - currentTotal) : 0;
  const beforePhotography = ['pending_payment', 'paid'].includes(reg.status);
  const canCorrectMua = beforePhotography && !reg.makeup_state;
  const assignedCourses = academics?.schoolCourses.filter((assignment) => assignment.school_id === organizationId && assignment.level === levelId);
  const schoolChoices = cashierCatalog ? organizations.filter((org) => org.is_active || org.id === reg.organization) : organizations;
  const levelChoices = academics?.levels.filter((level) => level.organization === organizationId) ?? [];
  const courseChoices = assignedCourses ? courses.filter((course) => assignedCourses.some((assignment) => assignment.course_id === course.id)
    || (organizationId === reg.organization && levelId === reg.level && course.id === reg.course)) : courses;
  const academicChanged = organizationId !== (reg.organization || '') || levelId !== (reg.level || '') || courseId !== (reg.course || '');
  // A level with no courses (Elementary…): no course field, and the sections are the level's.
  const freeLevel = academics?.levels.find((level) => level.id === levelId && level.no_course);
  const sectionChoices = freeLevel ? (freeLevel.sections ?? []).map(cleanSection)
    : sectionsFor(academics?.schoolCourses, organizationId, levelId, courseId);
  // A new level: add-ons (and an open order's package) made for the old level must be swapped, as the
  // server refuses the change otherwise. The automatic add-on follows the level by itself.
  const schoolChanged = !walkIn && organizationId !== (reg.organization || '');
  const levelChanged = !walkIn && !!levelId && (levelId !== (reg.level || '') || schoolChanged);
  const genderChanged = gender !== (reg.gender || '');
  // A released or cancelled order keeps what it was sold with: nothing to swap.
  const closed = ['released', 'cancelled'].includes(reg.status);
  const offLevel = !closed && (levelChanged || genderChanged) ? addOns.filter((item) => !isAuto(item) && !isLocked(item)).flatMap((item) => {
    const entry = addOnCatalog.find((catalogItem) => catalogItem.id === item.id);
    return entry && (!addOnOfferedTo(entry, walkIn ? 'walkin' : 'school', clientLevelName, gender)
      || (schoolChanged && !forSchool(entry, false))) ? [item.name] : [];
  }) : [];
  if (levelChanged && selectedPkg && (!forLevel(selectedPkg) || (schoolChanged && !forSchool(selectedPkg, true))) && !closed) {
    offLevel.unshift(`Package: ${selectedPkg.name}`);
  }
  const session = sessionTypes.find((type) => type.id === sessionTypeId);
  const requireEvent = !!session?.on_location
    && (sessionTypeId !== (reg.session_type || '') || eventDate !== (reg.event_date?.slice(0, 10) || '') || eventVenue !== (reg.event_venue || ''));

  function requestClose() {
    if (isSubmitting) return;
    if (cashierCatalog && dirty) setConfirmDiscard(true);
    else onClose();
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (optionsProblem) return;
    setSaveError('');
    if (discountChanged && (percentProblem || amountProblem)) {
      setSaveError(`Discount: ${percentProblem || amountProblem}`);
      return;
    }
    if (discountChanged && editedCredit > 0 && editedReason.length < 3) {
      setSaveError('Give the discount a reason (at least 3 characters).');
      return;
    }
    if (fixing && muaFixReason.trim().length < 3) {
      setSaveError('Say why the MUA services are being fixed (for example: the cashier charged the wrong service).');
      return;
    }
    if (fixing && !addOnsChanged) {
      setSaveError('Change the MUA add-ons to fix (add, remove or swap one), or turn the MUA billing fix off.');
      return;
    }
    if (cashierCatalog) {
      const names = [familyName.trim(), givenName.trim(), middleName.trim()];
      // A name saved before the limit was lowered may stay as it is: only a name that was changed is held to it.
      const was = [reg.family_name, reg.given_name, reg.middle_name].map((name) => (name || '').trim());
      if (!names[0] || !names[1] || names.some((name, index) => name !== was[index] && Array.from(name).length > registrationNameLimit)) {
        setSaveError(`Enter the client's given and family names. Names can be up to ${registrationNameLimit} characters each.`);
        return;
      }
      if (mobileNumber.trim() !== (reg.mobile_number || '') && !mobilePattern.test(mobileNumber.trim().replace(/[ -]/g, ''))) {
        setSaveError('Enter a valid Philippine mobile number, such as 0917-000-0000.');
        return;
      }
      if (!packageId) {
        setSaveError('Choose a package for the job order.');
        return;
      }
    }
    setIsSubmitting(true);
    try {
      await onSave(reg.id, {
        given_name: givenName.trim(),
        family_name: familyName.trim(),
        middle_name: middleName.trim(),
        gender: gender || undefined,
        mobile_number: mobileNumber.trim(),
        email: email.trim(),
        ...(walkIn ? {
          session_type: sessionTypeId,
          client_org: clientOrg.trim(),
          event_date: eventDate ? `${eventDate} 00:00:00.000Z` : '',
          event_venue: eventVenue.trim(),
        } : {
          student_id: studentId.trim(),
          section: cleanSection(section),
          organization: organizationId,
          ...(academics ? { level: levelId } : {}),
          course: courseId,
        }),
        package: packageId,
        ...(sendOptions ? { package_options: picksPayload(validPicks) } : {}),
        ...(!itemsChanged && reviewAmount !== '' ? { review_mua_amount: Number(reviewAmount), review_revenue_reason: reviewReason.trim() } : {}),
        ...(discountChanged ? { order_discount: discountKind === 'percent'
          ? { percentage: percentValue, reason: editedReason }
          : { studio: studioDiscount, mua: 0, reason: editedReason } } : {}),
        ...(addOnsChanged ? { add_ons: addOns.map((item) => (item.id ? { id: item.id } : { code: item.code, name: item.name })) } : {}),
        ...(fixing ? { mua_billing_fix: true, mua_billing_reason: muaFixReason.trim() } : {}),
        ...(!cashierCatalog ? {
          pictorial_date: pictorialDate ? `${pictorialDate} 00:00:00.000Z` : '',
          status, framing_status: framingStatus, photo_status: photoStatus,
          mua_correction: canCorrectMua && muaCorrection ? muaCorrection : undefined,
        } : {}),
        notes: notes.trim(),
        makeup_look: makeupLook,
        makeup_look_note: makeupLookNote.trim(),
      });
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save this registration.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <Modal title={cashierCatalog ? 'Edit Client' : `Edit ${walkIn ? 'Walk-in Client' : 'Student'} Record`}
        subtitle={reg.job_order_no ? `JO № ${reg.job_order_no}` : `Registration ${reg.id}`}
        onClose={requestClose} busy={isSubmitting} size="xl" fixedHeight={!!cashierCatalog} animate={!cashierCatalog}>
        {!cashierCatalog && <PhotographyProgress registration={reg} audit />}
        <form onSubmit={handleSubmit} onChange={() => setDirty(true)} className="space-y-4">
          {(!cashierCatalog || canEditDiscount || revenueTerms(reg).unallocated > 0 || !!reg.revenue_review) && <fieldset className="border border-line p-3 space-y-2">
            <legend className="px-1 font-black uppercase">Revenue review and discounts</legend>
            {reg.revenue_review && <p>Verified by {reg.revenue_review.by} · {reg.revenue_review.reason}</p>}
            {(revenueTerms(reg).unallocated > 0 || reg.revenue_review) && !itemsChanged && <>
              <p>Check the original paperwork. Enter the verified MUA subtotal before discounts. Enter zero only if the paperwork confirms all charges were Studio.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label>Verified MUA subtotal (₱)<input className="block w-full border border-line p-2" type="number" min="0" step="0.01"
                  value={reviewAmount} onChange={(event) => setReviewAmount(event.target.value)} /></label>
                <label>Evidence or reason<input className="block w-full border border-line p-2" required={reviewAmount !== ''} minLength={3} maxLength={500}
                  value={reviewReason} onChange={(event) => setReviewReason(event.target.value)} /></label>
              </div>
            </>}
            {canEditDiscount && <>
              <div role="radiogroup" aria-label="Discount kind" className="flex gap-2">
                {([['percent', 'Percent (%)'], ['amount', 'Fixed amount (₱)']] as const).map(([kind, label]) => (
                  <button key={kind} type="button" role="radio" aria-checked={discountKind === kind}
                    onClick={() => { setDiscountKind(kind); setDirty(true); }}
                    className={`min-h-9 border px-3 text-[11px] font-black uppercase cursor-pointer ${discountKind === kind ? 'border-gold bg-gold-wash text-ink' : 'border-line bg-canvas text-neutral-600'}`}>
                    {label}
                  </button>
                ))}
              </div>
              {discountKind === 'percent' ? (
                <label className="block">Discount (% of the Studio charges; MUA services and retake fees are never discounted)
                  {/* Empty when there is none (a "0" in the box turned a typed 10 into 100); no leading zeros. */}
                  <input className="block w-full border border-line p-2" inputMode="numeric" placeholder="e.g. 10"
                    value={discountPercent} onFocus={(event) => event.target.select()}
                    onChange={(event) => setDiscountPercent(event.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, ''))} />
                  <span className="text-[11px] text-neutral-600">
                    = {formatCurrency(editedCredit / 100, { exact: true })} off {formatCurrency(discountBase / 100, { exact: true })} (rounded to the peso). Kept as a percentage: it follows later price changes.
                  </span>
                  {percentProblem && <span className="block text-[11px] font-bold text-red-600">{percentProblem}</span>}
                </label>
              ) : (
                <label className="block">Discount (₱, off the Studio charges; MUA services and retake fees are never discounted)
                  <input className="block w-full border border-line p-2" type="number" min="0" step="1" placeholder="e.g. 500"
                    value={studioDiscount || ''} onFocus={(event) => event.target.select()}
                    onChange={(event) => setStudioDiscount(Number(event.target.value) || 0)} />
                  {amountProblem && <span className="block text-[11px] font-bold text-red-600">{amountProblem}</span>}
                </label>
              )}
              {discountChanged && discountBase > 0 && editedCredit * 2 >= discountBase && !percentProblem && !amountProblem && (
                <p role="alert" className="m-0 border border-amber-500 bg-amber-50 p-2 text-[11px] font-bold text-amber-900">
                  Check this: {formatCurrency(editedCredit / 100, { exact: true })} is {Math.round(editedCredit * 100 / discountBase)}% off the Studio charges.
                </p>
              )}
              {editedCredit > 0 && <label className="block">Discount reason
                <input className="block w-full border border-line p-2" required minLength={3} maxLength={500}
                  value={discountReason} onChange={(event) => setDiscountReason(event.target.value)} />
              </label>}
              {paidSoFar && <p className="text-[11px] text-neutral-600">
                The client has paid {formatCurrency(reg.paid_amount, { exact: true })}. A bigger discount leaves a refund due; a smaller one, a balance to collect.
              </p>}
              {priceChanged && <p>New total {formatCurrency(currentTotal, { exact: true })} · {currentTotal < (reg.paid_amount || 0)
                ? <b className="text-amber-700">Refund due {formatCurrency((reg.paid_amount || 0) - currentTotal, { exact: true })}</b>
                : <>Balance {formatCurrency(currentBalance, { exact: true })}</>}</p>}
            </>}
          </fieldset>}
          {/* Row 1: Name Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="edit-student-family" className="block font-black uppercase text-ink mb-1">
                Family Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                id="edit-student-family" value={familyName}
                onChange={(e) => setFamilyName(e.target.value)}
                className="w-full p-2 bg-panel border border-line uppercase"
              />
            </div>
            <div>
              <label htmlFor="edit-student-given" className="block font-black uppercase text-ink mb-1">
                Given Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                required
                id="edit-student-given" value={givenName}
                onChange={(e) => setGivenName(e.target.value)}
                className="w-full p-2 bg-panel border border-line uppercase"
              />
            </div>
            <div>
              <label htmlFor="edit-student-middle" className="block font-black uppercase text-ink mb-1">
                Middle Name
              </label>
              <input
                type="text"
                id="edit-student-middle" value={middleName}
                onChange={(e) => setMiddleName(e.target.value)}
                className="w-full p-2 bg-panel border border-line uppercase"
              />
            </div>
            <div>
              <label htmlFor="edit-student-gender" className="block font-black uppercase text-ink mb-1">Gender</label>
              <select id="edit-student-gender" value={gender} onChange={(e) => { const value = e.target.value as Gender | ''; followFree({ gender: value }); setGender(value); }}
                className="w-full p-2 bg-panel border border-line">
                <option value="" disabled={!!cashierCatalog && !!reg.gender}>Unset (legacy record)</option>
                <option value="male">Male</option>
                <option value="female">Female</option>
              </select>
            </div>
          </div>

          {/* Row 2: Identifiers & Contact */}
          <div className={`grid grid-cols-1 gap-3 ${walkIn ? 'sm:grid-cols-2' : 'sm:grid-cols-4'}`}>
            {!walkIn && <>
            <div>
              <label htmlFor="edit-student-id" className="block font-black uppercase text-ink mb-1">
                Student ID
              </label>
              <input
                type="text"
                id="edit-student-id" value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                className="w-full p-2 bg-panel border border-line"
              />
            </div>
            <div>
              <label htmlFor="edit-student-section" className="block font-black uppercase text-ink mb-1">
                Section {academics && (academicChanged || section !== (reg.section || '')) && <span aria-hidden="true" className="text-red-600">*</span>}
              </label>
              {/* The course's sections when set (Schools & Courses); the server checks it on any change. */}
              {sectionChoices.length > 0 ? (
                <select id="edit-student-section" value={sectionChoices.includes(cleanSection(section)) ? cleanSection(section) : ''}
                  required={academicChanged || section !== (reg.section || '')} disabled={fixing}
                  onChange={(e) => setSection(e.target.value)}
                  className="w-full p-2 bg-panel border border-line">
                  <option value="">{section && !sectionChoices.includes(cleanSection(section)) ? `${section} (not in the list)` : 'Choose a section'}</option>
                  {sectionChoices.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              ) : (
                <input
                  type="text"
                  id="edit-student-section" value={section} maxLength={SECTION_MAX} disabled={fixing}
                  required={academicChanged || section !== (reg.section || '')}
                  onChange={(e) => setSection(e.target.value.toUpperCase())}
                  className="w-full p-2 bg-panel border border-line uppercase"
                />
              )}
            </div>
            </>}
            <div>
              <label htmlFor="edit-student-mobile" className="block font-black uppercase text-ink mb-1">
                Mobile Number <span className="text-red-600">*</span>
              </label>
              <input
                id="edit-student-mobile"
                type="tel"
                required={!!cashierCatalog && mobileNumber !== (reg.mobile_number || '')}
                value={mobileNumber}
                onChange={(e) => setMobileNumber(e.target.value)}
                className="w-full p-2 bg-panel border border-line"
              />
            </div>
            <div>
              <label htmlFor="edit-student-email" className="block font-black uppercase text-ink mb-1">
                Email Address <span className="font-normal text-neutral-500">(Optional)</span>
              </label>
              <input
                type="email"
                id="edit-student-email" value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full p-2 bg-panel border border-line"
              />
            </div>
          </div>

          {/* Row 3 (walk-in): Session, Organization, Event Date & Venue */}
          {walkIn && (
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor="edit-walkin-session" className="block font-black uppercase text-ink mb-1">Session</label>
                <select id="edit-walkin-session" value={sessionTypeId} onChange={(e) => setSessionTypeId(e.target.value)}
                  className="w-full p-2 bg-panel border border-line">
                  {!reg.session_type && <option value="">—</option>}
                  {sessionTypes.filter((type) => type.is_active || type.id === sessionTypeId).map((type) => (
                    <option key={type.id} value={type.id}>{type.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="edit-walkin-org" className="block font-black uppercase text-ink mb-1">Organization / Company</label>
                <input id="edit-walkin-org" value={clientOrg} maxLength={120} onChange={(e) => setClientOrg(e.target.value)}
                  className="w-full p-2 bg-panel border border-line" />
              </div>
              <div>
                <label htmlFor="edit-walkin-date" className="block font-black uppercase text-ink mb-1">
                  Event Date {requireEvent && <span aria-hidden="true" className="text-red-600">*</span>}
                </label>
                <input id="edit-walkin-date" type="date" required={requireEvent} value={eventDate} onChange={(e) => setEventDate(e.target.value)}
                  className="w-full p-2 bg-panel border border-line" />
              </div>
              <div>
                <label htmlFor="edit-walkin-venue" className="block font-black uppercase text-ink mb-1">
                  Venue {requireEvent && <span aria-hidden="true" className="text-red-600">*</span>}
                </label>
                <input id="edit-walkin-venue" value={eventVenue} required={requireEvent} maxLength={200} onChange={(e) => setEventVenue(e.target.value)}
                  className="w-full p-2 bg-panel border border-line" />
              </div>
            </div>
          )}

          {/* Row 3: School, Course & Schedule */}
          <div className={`grid grid-cols-1 gap-3 ${walkIn ? '' : 'sm:grid-cols-3'}`}>
            {!walkIn && <>
            <div>
              <label htmlFor="edit-student-school" className="block font-black uppercase text-ink mb-1">
                School / Organization {academics && academicChanged && <span aria-hidden="true" className="text-red-600">*</span>}
              </label>
              <select
                value={organizationId}
                id="edit-student-school"
                required={!!academics && academicChanged}
                disabled={fixing}
                onChange={(e) => {
                  followFree({ organizationId: e.target.value, ...(academics ? { levelId: '' } : {}) });
                  setOrganizationId(e.target.value);
                  if (academics) { setLevelId(''); setCourseId(''); }
                }}
                className="w-full p-2 bg-panel border border-line"
              >
                {cashierCatalog && <option value="">Choose a school</option>}
                {schoolChoices.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.code ? `${org.code} - ${org.name}` : org.name}
                  </option>
                ))}
              </select>
            </div>
            {academics && (
              <div>
                <label htmlFor="edit-student-level" className="block font-black uppercase text-ink mb-1">
                  Academic Level {academicChanged && <span aria-hidden="true" className="text-red-600">*</span>}
                </label>
                <select id="edit-student-level" className="w-full p-2 bg-panel border border-line"
                  value={levelId} required={academicChanged} disabled={fixing}
                  onChange={(event) => { followFree({ levelId: event.target.value }); setLevelId(event.target.value); setCourseId(''); }}>
                  <option value="">Choose a level</option>
                  {levelChoices.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}
                </select>
              </div>
            )}
            {!freeLevel && <div>
              <label htmlFor="edit-student-course" className="block font-black uppercase text-ink mb-1">
                {levelLabel(clientLevelName)} {academics && academicChanged && <span aria-hidden="true" className="text-red-600">*</span>}
              </label>
              <select
                value={courseId}
                id="edit-student-course"
                required={!!academics && academicChanged}
                disabled={fixing}
                onChange={(e) => setCourseId(e.target.value)}
                className="w-full p-2 bg-panel border border-line"
              >
                {academics && <option value="">Choose one</option>}
                {courseChoices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code ? `${c.code} - ${c.name}` : c.name}
                  </option>
                ))}
              </select>
            </div>}
            </>}
            {!cashierCatalog && <div>
              <label htmlFor="edit-student-pictorial-date" className="block font-black uppercase text-ink mb-1">
                Scheduled Pictorial Date
              </label>
              <input
                id="edit-student-pictorial-date"
                type="date"
                value={pictorialDate}
                onChange={(e) => setPictorialDate(e.target.value)}
                className="w-full p-2 bg-panel border border-line"
              />
            </div>}
          </div>

          {/* Row 4: Package Selection & Amounts */}
          <div className="p-3 bg-panel border border-line space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
              <div>
                <label htmlFor="edit-student-package" className="block font-black uppercase text-ink mb-1">
                  Assigned Package {cashierCatalog && <span aria-hidden="true" className="text-red-600">*</span>}
                </label>
                <div title={!canEditAddOns ? (isCancelled ? 'Restore the job order to change its package.' : "Released orders can't change package.") : undefined}>
                  <SearchableSelect
                    id="edit-student-package"
                    value={packageId}
                    onChange={(value) => { followFree({ packageId: value }); setPackageId(value); setDirty(true); }}
                    disabled={!canEditAddOns || fixing}
                    options={packageChoices.map((pkg) => ({
                      value: pkg.id,
                      label: `${pkg.code} - ${pkg.name} (${formatCurrency(pkg.amount)})`,
                      keywords: `${pkg.code} ${pkg.name}`,
                    }))}
                    placeholder={cashierCatalog ? 'Choose a package' : 'Type a package name or code'}
                    emptyText="No package matches. Try the package code."
                    className="w-full min-h-10 bg-canvas border border-line py-2 font-bold disabled:opacity-60"
                  />
                </div>
              </div>
              <div className="text-right sm:text-center">
                <span className="text-[10px] text-neutral-500 uppercase block">Total Billed</span>
                <span className="text-base font-black text-ink">{formatCurrency(currentTotal)}</span>
              </div>
              <div className="text-right">
                <span className="text-[10px] text-neutral-500 uppercase block">Remaining Balance</span>
                <span className={`text-base font-black ${currentBalance > 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                  {formatCurrency(currentBalance)}
                </span>
              </div>
            </div>
            {(groups.length > 0 || savedOptionLines.length > 0) && (
              <div className="space-y-2 border-t border-neutral-200 pt-2">
                <h4 className="font-black uppercase">Package options</h4>
                {!packageChanged && savedOptionLines.length > 0 && (
                  <p className="text-neutral-600">Chosen: {savedOptionLines.join(' · ')}</p>
                )}
                {packageChanged && groups.length > 0 && (
                  <p className="text-amber-800 font-bold">New package: choose its options for the client.</p>
                )}
                {!gender ? (
                  <p className="text-neutral-600">Set the client's gender to choose options.</p>
                ) : (
                  <PackageOptionsPicker groups={groups} gender={gender} picks={validPicks} disabled={!canEditAddOns || fixing}
                    onChange={(picks) => { setOptionPicks(picks); setOptionsTouched(true); setDirty(true); }}
                    error={optionsProblem ?? undefined} />
                )}
              </div>
            )}
            {reg.revenue_discount && refitCredit !== savedCredit && (
              <p role="status" className="p-2 border border-amber-600 bg-amber-50 text-amber-900">
                {isRateDiscount(reg.revenue_discount)
                  ? <>The {discountRate(reg.revenue_discount)} discount is worked out again on the new Studio charges: </>
                  : <>The fixed discount is more than the new Studio charges, so it is lowered to them: </>}
                <strong>{formatCurrency(savedCredit / 100, { exact: true })} → {formatCurrency(refitCredit / 100, { exact: true })}</strong>.
              </p>
            )}
            {refundDue > 0 && (
              <div role="alert" className="p-3 border-2 border-red-600 bg-red-50 text-red-900 leading-relaxed">
                <strong>The client already paid {formatCurrency(reg.paid_amount, { exact: true })}</strong>, more than the new total of {formatCurrency(currentTotal, { exact: true })}.
                After saving, {formatCurrency(refundDue, { exact: true })} is owed back to the client: record it with <strong>Refund</strong> in
                Analytics &amp; Overview → ledger (filter “Refund Due”).
              </div>
            )}
            <div className="space-y-2 border-t border-neutral-200 pt-2">
              <h4 className="font-black uppercase">Add-ons</h4>
              {canFixMua && (
                <div className={`p-2 border ${fixing ? 'border-gold bg-gold-wash' : 'border-line'} space-y-2`}>
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input type="checkbox" className="mt-0.5" checked={muaFix}
                      onChange={(event) => {
                        const on = event.target.checked;
                        setMuaFix(on);
                        setDirty(true);
                        // Turning it on starts from the order as saved (only MUA add-ons change in a fix).
                        if (on) {
                          setAddOns(savedAddOns); setPackageId(reg.package || '');
                          setOrganizationId(reg.organization || ''); setLevelId(reg.level || ''); setCourseId(reg.course || '');
                        }
                      }} />
                    <span>
                      <strong>MUA billing fix (admin override)</strong>
                      <span className="block text-[10px] text-neutral-600">
                        Fix the makeup / MUA add-ons that were charged (wrong service, swapped service), even after payment,
                        the shoot, makeup or release. Only MUA add-ons change, and the client stays where they are.
                      </span>
                    </span>
                  </label>
                  {fixing && (
                    <>
                      <label className="block">Reason (kept in the order&apos;s history)
                        <input className="block w-full border border-line p-2" value={muaFixReason} maxLength={300} minLength={3} required
                          placeholder="e.g. Cashier charged Full Glam; the client had Light Makeup"
                          onChange={(event) => { setMuaFixReason(event.target.value); setDirty(true); }} />
                      </label>
                      <p className="text-[10px] text-neutral-600 leading-relaxed">
                        After saving: if the client paid more than the new total, record the difference with <strong>Refund</strong> in
                        Analytics &amp; Overview → ledger; if the total went up, the cashier collects the balance. If makeup was already
                        done and the artist did a different service, adjust the artist&apos;s pay in MUA Performance.
                      </p>
                    </>
                  )}
                </div>
              )}
              {addOns.length === 0 && <p className="text-neutral-500">No add-ons on this job order.</p>}
              {addOns.length > 0 && (
                <ul className="space-y-1">
                  {addOns.map((item, index) => {
                    const isNew = !item.id || !savedIds.has(item.id);
                    const catalogItem = addOnCatalog.find((entry) => entry.id === item.id);
                    return (
                      <li key={item.id ?? index} className="flex items-center justify-between gap-3">
                        <span className="min-w-0">
                          {item.name}
                          {isNew && <span className="ml-2 px-1 border border-gold text-[9px] font-black uppercase text-gold-soft">New</span>}
                          {isNew && catalogItem?.requires_mua && (
                            <span className="ml-1 text-[10px] text-neutral-500">adds makeup / grooming</span>
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span title={isNew ? 'Today\'s catalog price' : 'Price it was sold at'}>{isListed(item) ? 'Free · in package' : formatCurrency(item.amount, { exact: true })}</span>
                          {canEditAddOns && !isLocked(item) && (!fixing || isMuaItem(item)) && (
                            <RecordActionButton variant="delete" recordName={item.name}
                              onClick={() => { setDirty(true); setAddOns((current) => current.filter((_, i) => i !== index)); }} />
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {addOns.some(isLocked) && (
                <p className="text-[10px] text-neutral-600">
                  The package&apos;s free add-ons can&apos;t be removed. Change them in the Package Builder (for new orders).
                </p>
              )}
              {canEditAddOns ? (
                addableAddOns.length > 0 && (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="flex-1 min-w-0">
                      <SearchableSelect
                        id="edit-student-add-on"
                        aria-label="Add-on or item to add"
                        value=""
                        onChange={(value) => { addAddOn(value); setDirty(true); }}
                        options={addableAddOns
                          .filter((item) => fixing ? isMuaItem(item) : !(photosDone && item.requires_mua))
                          .map((item) => ({
                            value: item.id,
                            label: `${item.code ? `${item.code} - ` : ''}${item.name} (${formatCurrency(item.amount, { exact: true })})${item.requires_mua ? ' · makeup / grooming' : ''}${levelNote(item)}`,
                            keywords: `${item.code ?? ''} ${item.name}`,
                          }))}
                        placeholder="Type to find an add-on or item to add…"
                        emptyText="No add-on or item matches."
                        className="w-full min-h-10 bg-canvas border border-line py-2"
                      />
                    </div>
                  </div>
                )
              ) : (
                <p className="text-[10px] text-neutral-600">
                  {isCancelled ? 'Restore the job order to change its add-ons.'
                    : 'Released orders can\'t change add-ons. To correct the MUA services charged, turn on the MUA billing fix above.'}
                </p>
              )}
              {offLevel.length > 0 && (
                <p role="alert" className="p-2 border border-gold bg-gold-wash text-[11px] leading-relaxed">
                  {levelChanged ? `${clientLevelName} is a new level or school for this client.` : 'The gender changed.'} Swap what was made
                  for the old one before saving (remove it, then add the right one): {offLevel.join(' · ')}.
                </p>
              )}
              {addOnsChanged && (
                <p className="text-[10px] text-neutral-600">
                  Total and balance update when you save. New add-ons are charged at today&apos;s catalog price; the cashier collects any new balance.
                </p>
              )}
              {!fixing && canEditAddOns && photosDone && addableAddOns.some((item) => item.requires_mua) && (
                <p className="text-[10px] text-neutral-600">Photos are already done, so makeup or grooming add-ons can&apos;t be added.</p>
              )}
              {!fixing && addsMakeup && (inShoot || reg.makeup_state === 'completed') && (
                <p role="alert" className="p-2 border border-gold bg-gold-wash text-[11px] leading-relaxed">
                  {inShoot
                    ? 'Saving pauses the shoot: the client goes back to the MUA queue for the new makeup, keeps their photo queue number, and the camera is unlinked. Call them again on the Photo Floor once makeup is done.'
                    : 'Saving sends the client back to the MUA queue for the new makeup. The artist is credited only for the new service.'}
                </p>
              )}
              {defaultAddOn && (packageChanged || addOnsChanged)
                && autoAddOn?.id !== addOns.find(isAuto)?.id && (
                <p className="text-[10px] text-neutral-600">
                  {autoAddOn
                    ? `${defaultAddOn.name} (${formatCurrency(autoAddOn.amount, { exact: true })}) is added automatically: this order no longer includes makeup or grooming.`
                    : `${defaultAddOn.name} is removed automatically: this order now includes makeup or grooming.`}
                </p>
              )}
            </div>
            {!cashierCatalog && beforePhotography && (
              <div className="space-y-1 border-t border-neutral-200 pt-2">
                <p>Saved MUA requirement: {reg.makeup_service || 'No MUA required'}</p>
                {canCorrectMua ? (
                  <label className="block">
                    <span className="font-black uppercase">Correct MUA requirement</span>
                    <select
                      value={muaCorrection}
                      onChange={(e) => setMuaCorrection(e.target.value as typeof muaCorrection)}
                      className="mt-1 w-full p-2 bg-canvas border border-line"
                    >
                      <option value="">No manual correction</option>
                      <option value="required">Require makeup / grooming</option>
                      <option value="waived">Waive makeup / grooming</option>
                    </select>
                  </label>
                ) : reg.makeup_state !== 'completed' && (
                  <p className="text-neutral-600">Release the active MUA assignment to correct its requirement.</p>
                )}
              </div>
            )}
            {(reg.makeup_service || reg.makeup_look || muaCorrection === 'required' || (!!cashierCatalog && bringsMakeup)) && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 border-t border-neutral-200 pt-2">
                <label className="block">
                  <span className="font-black uppercase">Preferred look</span>
                  <select value={makeupLook} onChange={(e) => setMakeupLook(e.target.value)}
                    className="mt-1 w-full p-2 bg-canvas border border-line">
                    <option value="">Not chosen</option>
                    {MAKEUP_LOOKS.map((look) => <option key={look.value} value={look.value}>{look.label}</option>)}
                  </select>
                </label>
                <label className="block sm:col-span-2">
                  <span className="font-black uppercase">Note for the makeup artist</span>
                  <input value={makeupLookNote} maxLength={MAKEUP_LOOK_NOTE_MAX} onChange={(e) => setMakeupLookNote(e.target.value)}
                    placeholder="e.g. no lipstick" className="mt-1 w-full p-2 bg-canvas border border-line" />
                </label>
              </div>
            )}
          </div>

          {/* Row 5: Operational & Floor Statuses */}
          {!cashierCatalog && <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label className="block font-black uppercase text-ink mb-1">
                Queue Status
              </label>
              <select
                value={status}
                disabled={isCancelled || reg.status === 'released'}
                title={isCancelled ? 'Cancelled: use the Restore button in the Clients Directory'
                  : reg.status === 'released' ? 'Released: use Undo release in Production & Pickup' : undefined}
                onChange={(e) => setStatus(e.target.value as RegistrationStatus)}
                className="w-full p-2 bg-panel border border-line uppercase text-[11px] disabled:opacity-60"
              >
                <option value="pending_payment">Pending Payment</option>
                <option value="paid">Paid (In Queue)</option>
                <option value="shooting">Shooting (On Set)</option>
                <option value="done_shooting">Done Shooting</option>
                <option value="completed">Completed</option>
                <option value="ready_for_pickup">Ready for Pickup</option>
                {/* Release happens at the cashier (it records who claimed the order). */}
                {reg.status === 'released' && <option value="released">Released</option>}
                {/* Cancelling and restoring use their own buttons (they record the reason and who). */}
                {isCancelled && <option value="cancelled">Cancelled</option>}
              </select>
              {isCancelled && <p className="mt-1 text-[10px] text-neutral-600">Use Restore in the Clients Directory.</p>}
            </div>
            <div>
              <label className="block font-black uppercase text-ink mb-1">
                Payment Status
              </label>
              {/* Worked out from the receipts and refunds; it can't be set by hand. */}
              <div className="w-full p-2 bg-canvas border border-neutral-300 uppercase text-[11px] font-bold" title="Set automatically from payments and refunds">
                {reg.payment_status === 'fully_paid' ? 'Fully Paid' : reg.payment_status === 'downpayment' ? 'Downpayment' : 'Unpaid'}
              </div>
            </div>
            <div>
              <label className="block font-black uppercase text-ink mb-1">
                Production Status
              </label>
              <select
                value={framingStatus}
                disabled={reg.status === 'released'}
                onChange={(e) => setFramingStatus(e.target.value as FramingStatus)}
                className="w-full p-2 bg-panel border border-line uppercase text-[11px]"
              >
                <option value="none">Not Started</option>
                <option value="pending_framing">Pending</option>
                <option value="in_production">In Production</option>
                <option value="framed">Framed</option>
                <option value="ready_for_pickup">Ready for Pickup</option>
                {reg.framing_status === 'released' && <option value="released">Released</option>}
              </select>
            </div>
            <div>
              <label className="block font-black uppercase text-ink mb-1">
                Photo Status
              </label>
              <select
                value={photoStatus}
                onChange={(e) => setPhotoStatus(e.target.value as PhotoStatus)}
                className="w-full p-2 bg-panel border border-line uppercase text-[11px]"
              >
                <option value="pending_shoot">Pending Shoot</option>
                <option value="shot_raw">Raw Stored</option>
                <option value="client_selected">Selected</option>
                <option value="ready_to_print">Ready to Print</option>
              </select>
            </div>
          </div>}

          {/* Notes */}
          <div>
            <label htmlFor="edit-student-notes" className="block font-black uppercase text-ink mb-1">
              {cashierCatalog ? 'Notes / Special Instructions' : 'Admin Notes / Special Instructions'}
            </label>
            <input
              type="text"
              id="edit-student-notes" value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. VIP express shoot, custom frame sizing requested"
              className="w-full p-2 bg-panel border border-line"
            />
          </div>

          {/* Something new to make on an order already marked ready: the server moves it back to In production. */}
          {(packageChanged || addOns.some((item) => !savedAddOns.some((saved) => (saved.id ?? saved.name) === (item.id ?? item.name))))
            && (['completed', 'ready_for_pickup'].includes(reg.status) || ['framed', 'ready_for_pickup'].includes(reg.framing_status ?? '')) && (
            <p role="status" className="p-2.5 border-2 border-amber-500 bg-amber-50 text-amber-900 font-sans text-[11px]">
              <b>This order is marked ready for pickup.</b> Saving moves it back to <b>In production</b> so the new item gets made:
              it leaves the cashier&apos;s Ready for Pickup list (and the pickup notice resets) until you mark it ready again in Production &amp; Pickup.
            </p>
          )}

          {!cashierCatalog && <CashierEditHistory registrationId={reg.id} />}
          {optionsProblem && <p role="alert" className="font-bold text-red-600">{optionsProblem}</p>}
          {saveError && <p role="alert" className="font-bold text-red-600">{saveError}</p>}
          <div className="flex gap-3 pt-3 border-t-2 border-line">
            <button
              type="button"
              onClick={requestClose}
              disabled={isSubmitting}
              className="flex-1 py-2.5 font-bold uppercase tracking-wider bg-panel text-ink border-2 border-line shadow-lux hover:bg-neutral-100 transition-colors btn-tactile cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !!optionsProblem}
              className="flex-1 py-2.5 font-bold uppercase tracking-wider bg-obsidian text-gold border-2 border-line shadow-lux hover:bg-neutral-800 disabled:opacity-50 transition-all btn-tactile cursor-pointer"
            >
              {isSubmitting ? 'Saving Changes...' : cashierCatalog ? 'Save Changes' : 'Save Student Record'}
            </button>
          </div>
        </form>
      </Modal>
      <ConfirmModal isOpen={confirmDiscard} title="Discard unsaved changes?"
        message="Your changes to this registration will be lost." confirmText="Discard Changes"
        cancelText="Keep Editing" onClose={() => setConfirmDiscard(false)} onConfirm={onClose} />
    </>
  );
};
