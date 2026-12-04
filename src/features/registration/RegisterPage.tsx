import { DataFeedback } from '../../components/common/DataFeedback';
import React, { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Pencil } from 'lucide-react';
import { useRegistrationForm } from './useRegistrationForm';
import { RegistrationConfirmation } from './components/RegistrationConfirmation';
import { MasterListLookup } from './components/MasterListLookup';
import { ClientInfoSection } from './components/ClientInfoSection';
import { ContactDetailsSection } from './components/ContactDetailsSection';
import { PackageSelectionSection } from './components/PackageSelectionSection';
import { SignatureSection, TermsSection } from './components/TermsAndSignatureSection';
import { RegistrationSummarySidebar } from './components/RegistrationSummarySidebar';
import { RegistrationStepBar } from './components/RegistrationSteps';
import { ClientKindPicker, LevelPicker } from './components/ClientKindPicker';
import { WalkInDetailsSection } from './components/WalkInDetailsSection';
import { MakeupLookSection } from './components/MakeupLookSection';
import { PackageOptionsSection } from './components/PackageOptionsSection';
import { RegistrationFieldError } from './components/RegistrationFieldError';
import { genderOptions, validationProps, type RegistrationErrors } from './registrationValidation';
import { availableChoices, chosenOptionLines, requiredPicks, type OptionPicks } from '../../utils/packageOptions';
import { formatCurrency } from '../../utils/formatters';
import { isMakeupArtistService } from './registrationAddOns';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import type { RegistrationStepId as StepId } from './registrationDraft';

type Field = keyof RegistrationErrors;

/**
 * On a phone or tablet (no sidebar, one column), bring the next part of the step into view after a
 * choice, so the client sees what to fill next. The first selector that exists wins; desktop shows
 * every part at once and is left alone.
 */
function guideTo(...selectors: string[]) {
  if (typeof window === 'undefined' || !window.matchMedia('(max-width: 1023px)').matches) return;
  // Two frames: React has rendered the part the choice revealed (the level picker, the packages).
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const target = selectors.map((selector) => document.querySelector(selector)).find(Boolean);
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
  }));
}

/**
 * The kiosk, one step at a time: ① package (and school / walk-in), ② package options (with the
 * gender, since some choices are for girls or boys only; skipped when the package has none),
 * ③ about you, ④ school or session, ⑤ add-ons and payment, ⑥ review and sign. Next checks only
 * that step's fields; Submit checks all of them and opens the step with the first problem.
 */
export const RegisterPage: React.FC = () => {
  const form = useRegistrationForm();
  const closed = form.studioLoaded && form.availableKinds.length === 0;
  const showSchool = form.clientKind === 'school';
  const gender = form.gender === 'male' || form.gender === 'female' ? form.gender : '';
  const hasOptions = form.packageOptionGroups.length > 0;
  const stepIds: StepId[] = ['terms', 'package', ...(hasOptions ? ['options' as const] : []), 'about', 'school', 'extras', 'sign'];
  const labels: Record<StepId, string> = {
    terms: 'Terms', package: 'Package', options: 'Options', about: 'About you',
    school: form.isWalkIn ? 'Session' : 'School', extras: 'Add-ons', sign: 'Review & sign',
  };
  // The fields each step asks for (an error on one of them opens that step).
  const fieldsOf = (id: StepId): Field[] => ({
    terms: ['client_kind', 'terms_accepted'] as Field[],
    package: ['package'] as Field[],
    options: ['gender', 'package_options'] as Field[],
    about: ['family_name', 'given_name', 'email', 'mobile_number', ...(hasOptions ? [] : ['gender', 'package_options'])] as Field[],
    school: ['organization', 'level', 'course', 'section', 'session_type', 'event_date', 'event_venue'] as Field[],
    extras: ['makeup_look', 'makeup_look_note', 'downpayment'] as Field[],
    sign: ['signature'] as Field[],
  })[id];

  const { stepId, setStepId, reachedId, setReachedId } = form;
  const [confirmReset, setConfirmReset] = useState(false);
  // A step that no longer exists (the options step after choosing a package without options) falls back.
  const index = Math.max(0, stepIds.indexOf(stepId) >= 0 ? stepIds.indexOf(stepId)
    : stepIds.indexOf(stepId === 'options' ? 'about' : 'package'));
  const reached = Math.max(index, stepIds.indexOf(reachedId));
  const current = stepIds[index];
  const top = useRef<HTMLDivElement>(null);

  const goTo = (next: number) => {
    const id = stepIds[Math.max(0, Math.min(stepIds.length - 1, next))];
    setStepId(id);
    if (stepIds.indexOf(id) > reached) setReachedId(id);
    requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };

  // Errors that belong to an earlier step (from Submit, or the server) open that step.
  const [seenErrors, setSeenErrors] = useState(form.errors);
  if (seenErrors !== form.errors) {
    setSeenErrors(form.errors);
    const withError = stepIds.findIndex((id) => fieldsOf(id).some((field) => form.errors[field]));
    if (withError >= 0 && withError !== index) setStepId(stepIds[withError]);
  }

  /** Next: only this step's fields must be right. */
  const next = () => {
    const all = form.collectErrors();
    setGuided(false);
    const mine: RegistrationErrors = {};
    for (const field of fieldsOf(current)) if (all[field]) mine[field] = all[field];
    if (Object.keys(mine).length) { form.showErrors(mine); return; }
    form.showErrors({});
    goTo(index + 1);
  };

  // This step is done: the Next button lights up (with a short glow once) so the client knows where to go.
  const allErrors = form.collectErrors();
  const stepReady = fieldsOf(current).every((field) => !allErrors[field]) && (current !== 'sign' || form.hasSignature);
  const [guided, setGuided] = useState(false);
  const [readyStep, setReadyStep] = useState<StepId | null>(null);
  if (stepReady && readyStep !== current) { setReadyStep(current); setGuided(true); }
  if (!stepReady && readyStep === current) setReadyStep(null);

  /** After an option group is complete, show the next one still to choose (or the Next button). */
  const changeOptions = (picks: OptionPicks) => {
    const before = form.optionPicks;
    form.setOptionPicks(picks);
    const groups = form.packageOptionGroups;
    const changed = groups.findIndex((group) => (picks[group.id] || []).join() !== (before[group.id] || []).join());
    if (changed < 0 || (picks[groups[changed].id] || []).length < requiredPicks(groups[changed], gender)) return;
    const open = groups.slice(changed + 1).concat(groups.slice(0, changed))
      .find((group) => (picks[group.id] || []).length < requiredPicks(group, gender));
    if (open) guideTo(`[data-option-group="${CSS.escape(open.id)}"]`);
  };

  if (form.submittedRecord) {
    // The next client starts over at step 1 with no steps done.
    return <RegistrationConfirmation record={form.submittedRecord} onReset={form.resetForm} />;
  }

  const selectedPackage = form.packages.find((pkg) => pkg.id === form.selectedPackageId);
  // Downpayment: what the client typed (any amount less than the total); 0 until they type one.
  const typedDownpayment = Number(form.downpayment.trim()) || 0;
  const amountDueNow = selectedPackage && form.paymentType === 'downpayment'
    ? Math.min(form.totalAmount, typedDownpayment)
    : form.totalAmount;
  const optionLines = chosenOptionLines(form.packageOptionGroups.map((group) => ({
    group_id: group.id, group: group.name, replaces: group.replaces,
    choices: availableChoices(group, gender).filter((choice) => (form.optionPicks[group.id] || []).includes(choice.id)),
  })));
  const school = form.organizations.find((org) => org.id === form.selectedOrgId);
  const level = form.levels.find((item) => item.id === form.selectedLevelId);
  const course = form.courses.find((item) => item.id === form.selectedCourseId);
  const addOns = form.addOnsList.filter((addon) => form.selectedAddOns.includes(addon.id));
  // Studio and MUA add-ons are listed apart: MUA ones are charged on top of the package price.
  const chosenAddOns = [...addOns, ...(form.defaultAddOn ? [form.defaultAddOn] : [])];
  const muaAddOns = chosenAddOns.filter(isMakeupArtistService);
  const studioAddOns = chosenAddOns.filter((addon) => !isMakeupArtistService(addon));
  const addOnLine = (list: typeof chosenAddOns) => list.map((addon) => `${addon.name} (+${formatCurrency(addon.amount)})`).join(' · ');
  const isLast = index === stepIds.length - 1;

  const genderPicker = (
    <section aria-labelledby="sec-gender">
      <h2 id="sec-gender" className="pb-2.5 mb-4 border-b-2 border-line text-xs sm:text-sm font-black uppercase tracking-[0.15em] text-ink">
        Who is this for? <span className="text-red-600">*</span>
      </h2>
      <div {...validationProps('gender', form.errors.gender)} tabIndex={-1} role="radiogroup" aria-label="Gender"
        className="grid grid-cols-2 gap-3 max-w-md outline-none">
        {genderOptions.map((option) => (
          <button key={option.value} type="button" role="radio" aria-checked={form.gender === option.value}
            onClick={() => {
              form.setGender(option.value);
              if (current === 'options') guideTo('[data-option-group]');
            }}
            className={`btn-tactile min-h-[52px] border-2 text-sm font-black uppercase tracking-wider cursor-pointer ${
              form.gender === option.value ? 'border-gold bg-gold text-on-gold' : 'border-line bg-canvas text-ink hover:border-gold'
            }`}>
            {option.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[11px] font-sans text-neutral-500">Some options are for girls or boys only.</p>
      <RegistrationFieldError field="gender" errors={form.errors} />
    </section>
  );

  return (
    <div className="w-full max-w-[1680px] mx-auto px-4 sm:px-6 lg:px-8 xl:px-12 py-6 sm:py-8">
      {/* Architectural Masthead Banner */}
      <div ref={top} className="scroll-mt-24 animate-enter bg-obsidian text-white p-6 sm:p-8 border-2 border-b-0 border-line shadow-lux-gold">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-neutral-800">
          <div>
            <span className="font-mono text-[10px] font-bold uppercase tracking-[0.25em] text-gold block mb-1.5">
              FORM // {form.isWalkIn ? 'PORTRAIT & EVENT JOB ORDER' : form.clientKind === 'school' ? 'GRADUATION PICTORIAL JOB ORDER' : 'GRADUATION, PORTRAIT & EVENT JOB ORDER'}
            </span>
            <h1 className="text-2xl sm:text-4xl font-black tracking-tight uppercase text-white leading-none">
              Client <span className="text-gold">Registration</span>
            </h1>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-mono text-[11px] text-neutral-400 uppercase tracking-widest">
              Step {index + 1} of {stepIds.length} · {labels[current]}
            </span>
            {form.hasProgress && <button type="button" disabled={form.isSubmitting} onClick={() => setConfirmReset(true)}
              className="min-h-9 border border-line px-3 text-xs font-bold text-gold hover:bg-gold-wash disabled:opacity-40">Start Over</button>}
            {form.deferredUpdate && !form.showUpdate && <button type="button" disabled={form.isSubmitting} onClick={form.refreshAndContinue}
              className="min-h-9 border border-gold px-3 text-xs font-bold text-gold hover:bg-gold-wash disabled:opacity-40">Load Form Update</button>}
          </div>
        </div>
        <p className="text-xs sm:text-sm text-neutral-300 mt-4 max-w-3xl leading-relaxed">
          Read and agree to the Studio Terms &amp; Conditions, choose your package, tell us about you, then review and sign. One step at a time.
        </p>
      </div>
      <RegistrationStepBar steps={stepIds.map((id) => ({ id, label: labels[id] }))} current={index} reached={reached} onSelect={goTo} />

      {form.showUpdate && (
        <section aria-labelledby="registration-update-heading" className="mb-5 border-2 border-gold bg-obsidian p-4 shadow-lux sm:p-5">
          <h2 id="registration-update-heading" className="text-sm font-black uppercase tracking-wide text-gold">Registration Form Updated</h2>
          <p role="status" className="mt-1 text-sm text-ink">A newer version of this form is available. {form.draftStored
            ? 'Your answers have been saved in this tab. Refresh to load the latest changes.'
            : 'Browser storage is unavailable. Use Refresh & Continue to apply the changes in this tab.'}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={form.isSubmitting} onClick={form.refreshAndContinue}
              className="btn-tactile min-h-10 border border-line bg-gold px-3 text-xs font-black uppercase text-on-gold disabled:opacity-40">Refresh &amp; Continue</button>
            <button type="button" onClick={form.dismissUpdate}
              className="btn-tactile min-h-10 border border-line bg-canvas px-3 text-xs font-black uppercase text-ink">Continue Editing</button>
          </div>
        </section>
      )}
      {form.notices.length > 0 && (
        <section aria-labelledby="registration-notices-heading" className="mb-5 border border-gold bg-panel p-4 text-sm">
          <h2 id="registration-notices-heading" className="font-black text-ink">{form.reviewNeeded ? 'Review changes to your registration' : 'Registration draft restored'}</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-neutral-700">
            {form.notices.map((message) => <li key={message}>{message}</li>)}
          </ul>
          {form.reviewNeeded && <button id="registration-review-changes" type="button" onClick={form.confirmReview}
            className="mt-3 min-h-10 border border-line bg-gold px-3 text-xs font-black uppercase text-on-gold">I’ve reviewed the changes</button>}
        </section>
      )}
      <ConfirmModal isOpen={confirmReset} title="Start a new registration?"
        message="This clears the current answers and selections from this tab." confirmText="Start Over"
        cancelText="Keep Editing" onClose={() => setConfirmReset(false)} onConfirm={form.resetForm} />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="min-w-0 lg:col-span-8 space-y-6">
          {closed && (
            <div role="alert" className="bg-panel border-2 border-line p-6 text-center text-sm font-bold text-ink shadow-lux">
              Registration is closed right now. Please ask the studio staff.
            </div>
          )}

          {(!form.studioLoaded || form.catalogError) && <DataFeedback
            loading={!form.studioLoaded && !form.catalogError}
            error={form.catalogError ? 'Could not load the latest registration catalog.' : undefined}
            onRetry={form.refreshCatalog} loadingMessage="Loading the registration form…"
            className="min-h-20 border border-line bg-panel p-5 text-center" />}
          {!closed && form.studioLoaded && <form
            id="client-registration-form"
            noValidate
            onSubmit={(event) => { if (isLast) void form.handleSubmit(event); else { event.preventDefault(); next(); } }}
            className="animate-enter-delay-1 bg-panel border-2 border-line shadow-lux"
          >
            <div className="p-5 sm:p-8 space-y-8">
              {/* ① The Studio Terms & Conditions come first, before any package is chosen. Their wording
                  depends on the type of client, so that is asked here too. */}
              {current === 'terms' && (<>
                {form.availableKinds.length > 1 && (
                  <ClientKindPicker kinds={form.availableKinds} value={form.clientKind}
                    onChange={(kind) => { form.setClientKind(kind); guideTo('[data-guide="terms"]'); }}
                    errors={form.errors} />
                )}
                <div data-guide="terms" className="scroll-mt-4">
                  {form.clientKind ? (
                    <TermsSection termsAccepted={form.termsAccepted} onTermsAcceptedChange={form.setTermsAccepted}
                      errors={form.errors} walkIn={form.isWalkIn}
                      clauses={form.isWalkIn ? form.walkinTerms : undefined} />
                  ) : (
                    <p className="border border-dashed border-neutral-400 p-4 text-sm text-neutral-600">
                      Choose the type of client above to read the Studio Terms &amp; Conditions.
                    </p>
                  )}
                </div>
              </>)}

              {current === 'package' && (<>
                {form.asksLevel && <div data-guide="level" className="scroll-mt-4">
                  <LevelPicker kinds={form.levelKinds} value={form.levelKind}
                    onChange={(kind) => { form.setLevelKind(kind); guideTo('[data-guide="packages"]'); }} />
                </div>}
                <div data-guide="packages" className="scroll-mt-4">
                <PackageSelectionSection
                  part="cards"
                  packages={form.packages}
                  selectedPackageId={form.selectedPackageId}
                  onSelectPackage={form.setSelectedPackageId}
                  addOnsList={form.addOnsList}
                  defaultAddOn={form.defaultAddOn}
                  selectedAddOns={form.selectedAddOns}
                  onToggleAddOn={form.toggleAddOn}
                  onSelectMakeupService={form.selectMakeupService}
                  paymentType={form.paymentType}
                  onPaymentTypeChange={form.setPaymentType}
                  totalAmount={form.totalAmount}
                  amountDueNow={amountDueNow}
                  errors={form.errors}
                  gender={gender}
                  emptyMessage={!form.clientKind ? 'Choose the type of client in step 1 to see the packages.'
                    : form.asksLevel && !form.levelKind ? 'Choose your level above to see its packages.' : undefined}
                />
                </div>
              </>)}

              {current === 'options' && (<>
                {genderPicker}
                <PackageOptionsSection
                  packageName={selectedPackage?.name ?? 'the package'}
                  groups={form.packageOptionGroups}
                  gender={gender}
                  picks={form.optionPicks}
                  onChange={changeOptions}
                  errors={form.errors}
                />
              </>)}

              {current === 'about' && (<>
                {showSchool && <MasterListLookup
                  masterList={form.masterList}
                  isSearching={form.isSearching}
                  onToggleSearch={() => form.setIsSearching(!form.isSearching)}
                  searchName={form.searchName}
                  onSearchNameChange={form.setSearchName}
                  onSelectItem={form.selectFromMasterList}
                />}
                <ClientInfoSection
                  part="person"
                  showGender={!hasOptions}
                  showSchool={showSchool}
                  familyName={form.familyName}
                  onFamilyNameChange={form.setFamilyName}
                  givenName={form.givenName}
                  onGivenNameChange={form.setGivenName}
                  middleName={form.middleName}
                  onMiddleNameChange={form.setMiddleName}
                  gender={form.gender}
                  onGenderChange={form.setGender}
                  studentId={form.studentId}
                  onStudentIdChange={form.setStudentId}
                  organizations={form.organizations}
                  selectedOrgId={form.selectedOrgId}
                  onOrgChange={form.setSelectedOrgId}
                  levels={form.levels}
                  selectedLevelId={form.selectedLevelId}
                  onLevelChange={form.setSelectedLevelId}
                  courses={form.courses}
                  schoolCatalogLoading={form.schoolCatalogLoading}
                  schoolCatalogFailed={form.schoolCatalogFailed}
                  selectedCourseId={form.selectedCourseId}
                  onCourseChange={form.setSelectedCourseId}
                  section={form.section}
                  onSectionChange={form.setSection}
                  sectionChoices={form.sectionChoices}
                  errors={form.errors}
                />
                <ContactDetailsSection
                  mobileNumber={form.mobileNumber}
                  onMobileNumberChange={form.setMobileNumber}
                  email={form.email}
                  onEmailChange={form.setEmail}
                  errors={form.errors}
                />
              </>)}

              {current === 'school' && (form.isWalkIn ? (
                <WalkInDetailsSection
                  sessionTypes={form.sessionTypes}
                  sessionTypeId={form.sessionTypeId}
                  onSessionTypeChange={form.setSessionTypeId}
                  selectedSession={form.selectedSession}
                  eventDate={form.eventDate}
                  onEventDateChange={form.setEventDate}
                  eventVenue={form.eventVenue}
                  onEventVenueChange={form.setEventVenue}
                  clientOrg={form.clientOrg}
                  onClientOrgChange={form.setClientOrg}
                  notes={form.notes}
                  onNotesChange={form.setNotes}
                  errors={form.errors}
                />
              ) : (
                <ClientInfoSection
                  part="school"
                  showSchool
                  familyName={form.familyName}
                  onFamilyNameChange={form.setFamilyName}
                  givenName={form.givenName}
                  onGivenNameChange={form.setGivenName}
                  middleName={form.middleName}
                  onMiddleNameChange={form.setMiddleName}
                  gender={form.gender}
                  onGenderChange={form.setGender}
                  studentId={form.studentId}
                  onStudentIdChange={form.setStudentId}
                  organizations={form.organizations}
                  selectedOrgId={form.selectedOrgId}
                  onOrgChange={form.setSelectedOrgId}
                  levels={form.levels}
                  selectedLevelId={form.selectedLevelId}
                  onLevelChange={form.setSelectedLevelId}
                  courses={form.courses}
                  schoolCatalogLoading={form.schoolCatalogLoading}
                  schoolCatalogFailed={form.schoolCatalogFailed}
                  selectedCourseId={form.selectedCourseId}
                  onCourseChange={form.setSelectedCourseId}
                  section={form.section}
                  onSectionChange={form.setSection}
                  sectionChoices={form.sectionChoices}
                  errors={form.errors}
                />
              ))}

              {current === 'extras' && (<>
                <h2 className="pb-2.5 border-b-2 border-line text-xs sm:text-sm font-black uppercase tracking-[0.15em] text-ink">Add-ons &amp; payment</h2>
                <PackageSelectionSection
                  part="extras"
                  downpayment={form.downpayment}
                  onDownpaymentChange={form.setDownpayment}
                  packages={form.packages}
                  selectedPackageId={form.selectedPackageId}
                  onSelectPackage={form.setSelectedPackageId}
                  addOnsList={form.addOnsList}
                  defaultAddOn={form.defaultAddOn}
                  selectedAddOns={form.selectedAddOns}
                  onToggleAddOn={form.toggleAddOn}
                  onSelectMakeupService={form.selectMakeupService}
                  paymentType={form.paymentType}
                  onPaymentTypeChange={form.setPaymentType}
                  totalAmount={form.totalAmount}
                  amountDueNow={amountDueNow}
                  errors={form.errors}
                  gender={gender}
                />
                {form.asksLook && (
                  <MakeupLookSection note={form.makeupLookNote} onNoteChange={form.setMakeupLookNote} errors={form.errors} />
                )}
              </>)}

              {current === 'sign' && (<>
                <section aria-labelledby="sec-review">
                  <h2 id="sec-review" className="pb-2.5 mb-4 border-b-2 border-line text-xs sm:text-sm font-black uppercase tracking-[0.15em] text-ink">
                    Review your job order
                  </h2>
                  <dl className="divide-y divide-neutral-200 border border-line">
                    {([
                      ['package', 'Package', selectedPackage ? `${selectedPackage.name} · ${formatCurrency(selectedPackage.amount, { exact: true })}` : '—'],
                      ...(hasOptions ? [['options', 'Your options', [genderOptions.find((g) => g.value === form.gender)?.label, ...optionLines].filter(Boolean).join(' · ') || '—']] : []),
                      ['about', 'About you', [`${form.familyName}, ${form.givenName} ${form.middleName}`.trim(),
                        hasOptions ? '' : genderOptions.find((g) => g.value === form.gender)?.label, form.mobileNumber, form.email].filter(Boolean).join(' · ')],
                      ['school', labels.school, form.isWalkIn
                        ? [form.selectedSession?.name, form.eventDate, form.eventVenue, form.clientOrg].filter(Boolean).join(' · ') || '—'
                        : [school?.name, level?.name, course?.code || course?.name, form.section, form.studentId && `ID ${form.studentId}`].filter(Boolean).join(' · ') || '—'],
                      ['extras', 'Add-ons · Studio', addOnLine(studioAddOns) || 'None'],
                      ['extras', 'Add-ons · MUA (on top of the package price)', addOnLine(muaAddOns) || 'None'],
                      ['extras', 'Payment', form.paymentType === 'downpayment'
                        ? `Downpayment ${formatCurrency(typedDownpayment, { exact: true })} now · ${formatCurrency(Math.max(0, form.totalAmount - typedDownpayment), { exact: true })} later`
                        : 'Full payment'],
                    ] as [StepId, string, string][]).map(([id, title, value]) => (
                      <div key={title} className="flex items-start justify-between gap-3 p-3">
                        <div className="min-w-0">
                          <dt className="text-[10px] font-black uppercase tracking-wider text-gold-soft">{title}</dt>
                          <dd className="mt-0.5 text-sm font-semibold text-ink break-words">{value}</dd>
                        </div>
                        <button type="button" onClick={() => goTo(stepIds.indexOf(id))}
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 border border-line text-[10px] font-black uppercase cursor-pointer hover:border-gold">
                          <Pencil className="w-3 h-3" /> Edit
                        </button>
                      </div>
                    ))}
                    <div className="flex items-center justify-between gap-3 p-3 bg-obsidian">
                      <span className="text-[11px] font-black uppercase tracking-wider text-gold">Total job order</span>
                      <span className="font-mono text-xl font-black text-gold">{formatCurrency(form.totalAmount, { exact: true })}</span>
                    </div>
                  </dl>
                </section>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border border-line bg-canvas p-3 text-xs text-neutral-700">
                  <span>{form.termsAccepted ? 'You agreed to the Studio Terms & Conditions in step 1.' : 'Agree to the Studio Terms & Conditions in step 1 before submitting.'}</span>
                  <button type="button" onClick={() => goTo(0)}
                    className="font-black uppercase text-gold-soft underline underline-offset-2 hover:text-gold cursor-pointer">Read them again</button>
                </p>
                <SignatureSection onSignatureChange={form.handleSignatureChange} errors={form.errors} />
              </>)}
            </div>

            {/* Back / Next, pinned to the bottom of the screen on phones, with the running total. */}
            {/* Three fixed columns (Back · total · Next) so the total is never covered on a narrow phone:
                the buttons say just "Back" / "Next" there, and "Next: <step>" from sm up. */}
            <div className="sticky bottom-0 z-20 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 sm:gap-3 border-t-2 border-line bg-panel/95 backdrop-blur-xs p-2.5 sm:p-3 sm:px-8">
              <button type="button" disabled={index === 0} onClick={() => goTo(index - 1)} aria-label="Back"
                className="btn-tactile min-h-[48px] px-3 sm:px-4 inline-flex items-center gap-1.5 border-2 border-line bg-canvas text-ink text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-30 disabled:cursor-default">
                <ArrowLeft className="w-4 h-4 shrink-0" /> <span className="hidden min-[380px]:inline">Back</span>
              </button>
              <div className="min-w-0 text-center">
                <div aria-live="polite" className={`font-mono text-[9px] font-bold uppercase tracking-widest ${stepReady ? 'text-gold-soft' : 'text-neutral-500'}`}>
                  {stepReady ? (isLast ? 'Ready to submit' : 'Done · tap Next') : 'Total'}
                </div>
                <div className="truncate font-mono text-sm min-[380px]:text-base sm:text-lg font-black text-gold-soft">
                  {selectedPackage ? formatCurrency(form.totalAmount, { exact: true }) : '—'}
                </div>
              </div>
              <button type="submit" disabled={form.isSubmitting}
                aria-label={isLast ? 'Submit registration' : `Next: ${labels[stepIds[index + 1]]}`}
                className={`btn-tactile min-h-[48px] px-3.5 sm:px-5 inline-flex items-center justify-center gap-1.5 border-2 text-xs font-black uppercase tracking-[0.12em] sm:tracking-[0.15em] shadow-lux-gold cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                  stepReady ? `bg-gold text-on-gold border-gold ${guided ? 'animate-ready-glow' : ''}` : 'bg-obsidian text-gold border-line'}`}
                onAnimationEnd={() => setGuided(false)}>
                {isLast ? (form.isSubmitting ? 'Submitting…' : 'Submit') : (
                  <>Next<span className="hidden sm:inline">: {labels[stepIds[index + 1]]}</span></>
                )}
                <ArrowRight className="w-4 h-4 shrink-0" />
              </button>
            </div>
          </form>}
        </div>

        {/* Live job order summary (desktop); phones see the total in the bottom bar and the review step. */}
        <aside className="hidden lg:block lg:col-span-4 lg:sticky lg:top-24 space-y-6">
          <RegistrationSummarySidebar
            familyName={form.familyName}
            givenName={form.givenName}
            middleName={form.middleName}
            organizations={form.organizations}
            selectedOrgId={form.selectedOrgId}
            courses={form.courses}
            selectedCourseId={form.selectedCourseId}
            packages={form.packages}
            selectedPackageId={form.selectedPackageId}
            addOnsList={form.addOnsList}
            defaultAddOn={form.defaultAddOn}
            selectedAddOns={form.selectedAddOns}
            totalAmount={form.totalAmount}
            amountDueNow={amountDueNow}
            paymentType={form.paymentType}
            onPaymentTypeChange={form.setPaymentType}
            termsAccepted={form.termsAccepted}
            hasSignature={form.hasSignature}
            isSubmitting={form.isSubmitting}
            optionLines={optionLines}
            profileLine={form.isWalkIn
              ? [form.clientOrg.trim() || 'Walk-in', form.selectedSession?.name || 'Session not selected'].join(' • ')
              : form.clientKind ? undefined : 'Choose the type of client'}
          />
        </aside>
      </div>
    </div>
  );
};
