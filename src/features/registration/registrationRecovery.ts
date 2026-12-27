import { MUA_ADDON_CLAUSE, REGISTRATION_TERMS_CLAUSES } from '../../constants/studio';
import type { ClientKind } from '../../types';
import { formatCurrency } from '../../utils/formatters';
import { addOnOfferedTo, levelKey, packageLevels } from '../../utils/levelKinds';
import { keepValidPicks, optionGroups } from '../../utils/packageOptions';
import { offeredToSchool } from '../../utils/schoolOffer';
import { isFreeAddOn, isMakeupArtistService, registrationAddOns } from './registrationAddOns';
import { activeKind, availableKinds, registrationSteps, type RegistrationConfiguration, type RegistrationDraft, type RegistrationQuote, type RegistrationStepId } from './registrationDraft';

export const recaptureSignature = 'Sign again on the Review & sign step. Signatures are cleared when the form reloads.';

export function registrationTerms(config: RegistrationConfiguration | null, kind: ClientKind | '') {
  if (kind !== 'walkin' || !config?.walkinTerms?.length) return REGISTRATION_TERMS_CLAUSES;
  // The walk-in terms are the admin's own list; the MUA clause is always shown.
  return config.walkinTerms.includes(MUA_ADDON_CLAUSE) ? config.walkinTerms : [...config.walkinTerms, MUA_ADDON_CLAUSE];
}

export const termsKey = (config: RegistrationConfiguration | null, kind: ClientKind | '') => JSON.stringify([kind, registrationTerms(config, kind)]);

const quoted = ({ id, name, amount }: { id: string; name: string; amount: number }) => ({ id, name, amount });

export function makeRegistrationQuote(
  pkg: Parameters<typeof registrationAddOns>[0],
  { selected, defaultAddOn }: Pick<ReturnType<typeof registrationAddOns>, 'selected' | 'defaultAddOn'>,
  terms: string,
): RegistrationQuote {
  return {
    package: pkg ? quoted(pkg) : undefined,
    addOns: selected.map(quoted),
    automatic: defaultAddOn ? quoted(defaultAddOn) : undefined,
    options: JSON.stringify(optionGroups(pkg)),
    terms,
  };
}

export function reconcileRegistration(draft: RegistrationDraft, config: RegistrationConfiguration) {
  const kind = activeKind(availableKinds(config), draft.chosenKind);
  const old = draft.quote;
  const next = { ...draft, hadSignature: false, notices: [...draft.notices] };
  const addNotice = (message: string) => { if (!next.notices.includes(message)) next.notices.push(message); };
  const review = (message: string, step: RegistrationStepId) => {
    addNotice(message);
    next.reviewNeeded = true;
    if (registrationSteps.indexOf(step) < registrationSteps.indexOf(next.step)) {
      next.step = step;
    }
    if (registrationSteps.indexOf(step) < registrationSteps.indexOf(next.reached)) next.reached = step;
  };
  // Offered by the same rules as the form (school, level, gender), so a restored bill is compared like with like.
  const onlySchool = config.kioskSchools && config.organizations.length === 1 ? config.organizations[0] : undefined;
  const school = onlySchool ?? config.organizations.find((item) => item.id === draft.selectedOrgId);
  const kinds = (config.levelKinds ?? []).filter((item) => !config.kioskSchools || !school
    || config.levels.some((level) => level.organization === school.id && levelKey(level.name) === item.key));
  const chosenLevel = config.levels.find((item) => item.id === draft.preferredLevelId && item.organization === school?.id);
  const clientLevel = kind !== 'school' ? '' : chosenLevel ? levelKey(chosenLevel.name)
    : kinds.some((item) => item.key === draft.levelKind) ? draft.levelKind : kinds.length === 1 ? kinds[0].key : '';
  const gender = draft.gender === 'female' || draft.gender === 'male' ? draft.gender : '';
  if (draft.chosenKind && draft.chosenKind !== kind) {
    review(`${draft.chosenKind === 'walkin' ? 'Walk-in' : 'School'} registration is closed right now. Choose again, or ask the staff.`, 'start');
  }
  // School mode turned on with several schools, after the client passed the step that now asks which one.
  if (kind === 'school' && config.kioskSchools && !onlySchool && !draft.selectedOrgId && draft.reached !== 'start') {
    review('Choose your school to continue.', 'start');
  }
  if (kind === 'school' && draft.levelKind && !kinds.some((item) => item.key === draft.levelKind)) {
    next.levelKind = '';
    review('Your level is not offered right now. Choose again, or ask the staff.', 'start');
  }
  const pkg = config.packages.find((item) => item.id === draft.selectedPackageId
    && !!kind && [kind, 'both'].includes(item.client_kind || 'school') && offeredToSchool(item, kind, school, true)
    && (!clientLevel || !packageLevels(item).length || packageLevels(item).includes(clientLevel)));
  if (draft.selectedPackageId && !pkg) {
    review(`${old?.package?.name ?? 'Your selected package'} is no longer available. Choose a package to continue.`, 'package');
    next.selectedPackageId = null;
  }
  const offeredAddOns = config.addOns.filter((item) => !!kind && addOnOfferedTo(item, kind, clientLevel, gender)
    && offeredToSchool(item, kind, school, false));
  const services = new Set(offeredAddOns.filter((item) => !item.default_when_no_mua && isMakeupArtistService(item))
    .map((item) => item.id));
  const multipleServices = draft.selectedAddOns.filter((id) => services.has(id)).length > 1;
  const selectedIds = multipleServices ? draft.selectedAddOns.filter((id) => !services.has(id)) : draft.selectedAddOns;
  if (multipleServices && !offeredAddOns.some((item) => isFreeAddOn(pkg, item))) review('Choose one Makeup Artist Service or select No additional service.', 'extras');
  const extras = registrationAddOns(pkg, offeredAddOns, selectedIds);
  // The client's own picks only: a free service is not one of them (registrationAddOns).
  next.selectedAddOns = selectedIds.filter((id) => extras.manualAddOns.some((item) => item.id === id));
  const terms = termsKey(config, kind);
  const quote = makeRegistrationQuote(pkg, extras, terms);
  const changedPrice = (before: { name: string; amount: number }, after: { amount: number }, step: RegistrationStepId) => {
    if (before.amount !== after.amount) {
      review(`${before.name} changed from ${formatCurrency(before.amount, { exact: true })} to ${formatCurrency(after.amount, { exact: true })}.`, step);
    }
  };
  for (const id of selectedIds) {
    const before = old?.addOns.find((item) => item.id === id);
    const after = quote.addOns.find((item) => item.id === id);
    // One that was never on the bill (ticked, then hidden by a level or gender change) needs no notice.
    if (!after) {
      if (before || !old) review(`${before?.name ?? 'A selected add-on'} is no longer available. Its charge was removed.`, 'extras');
    } else if (before) changedPrice(before, after, 'extras');
  }
  if (pkg && old?.package?.id === pkg.id) {
    changedPrice(old.package, pkg, 'extras');
    // On the old bill but never picked by the client: the package's free service, now gone.
    for (const item of old.addOns) {
      if (!draft.selectedAddOns.includes(item.id) && !quote.addOns.some((add) => add.id === item.id)) {
        review(`${item.name} no longer comes free with your package.`, 'extras');
      }
    }
    if (old.options !== quote.options) review('The package options changed. Review your choices.', optionGroups(pkg).length ? 'options' : 'about');
    if (old.automatic?.id === quote.automatic?.id) {
      if (old.automatic && quote.automatic) changedPrice(old.automatic, quote.automatic, 'extras');
    } else {
      review('The automatically applied service changed. Review the updated bill.', 'extras');
    }
  }
  const groups = optionGroups(pkg);
  next.optionPicks = keepValidPicks(groups, gender, draft.optionPicks);
  for (const group of groups) {
    const priorPicks = draft.optionPicks[group.id] ?? [];
    if (priorPicks.length && !next.optionPicks[group.id]?.length) next.optionPicks[group.id] = [];
  }

  if (kind === 'school') {
    if (draft.selectedOrgId && !config.organizations.some((school) => school.id === draft.selectedOrgId)) {
      next.selectedOrgId = '';
      // With several schools on, the school is picked on the first step; with one, it is filled in.
      review(onlySchool ? `The studio is now taking ${onlySchool.name}. Check your school details.`
        : 'Your selected school is no longer available. Choose a school to continue.',
      config.kioskSchools && !onlySchool ? 'start' : 'school');
    }
    if (draft.preferredLevelId && !config.levels.some((level) => level.id === draft.preferredLevelId && level.organization === next.selectedOrgId)) {
      next.preferredLevelId = '';
      if (next.selectedOrgId) review('Your academic level changed. Choose a level and course.', 'school');
    }
    if (draft.preferredCourseId && !config.levels.some((level) => level.id === next.preferredLevelId && level.no_course)
      && !config.schoolCourses.some((row) => row.course_id === draft.preferredCourseId
      && row.level === next.preferredLevelId && row.school_id === next.selectedOrgId && row.expand?.course_id)) {
      next.preferredCourseId = '';
      if (next.preferredLevelId) review('Your selected course is no longer offered for this school and level.', 'school');
    }
  } else if (kind === 'walkin' && draft.sessionTypeId) {
    const session = config.sessionTypes.find((item) => item.id === draft.sessionTypeId);
    if (!session) {
      next.sessionTypeId = '';
      review('Your selected session is no longer available. Choose a session to continue.', 'school');
    } else if (session.on_location && (!draft.eventDate || !draft.eventVenue.trim())) {
      review('This session requires an event date and venue.', 'school');
    }
  }
  if (draft.termsAccepted && old?.terms !== terms) {
    next.termsAccepted = false;
    review('The Studio Terms & Conditions changed. Read and accept them again on the Review & sign step.', 'sign');
  }
  if (draft.hadSignature) addNotice(recaptureSignature);
  next.quote = quote;
  return next;
}
