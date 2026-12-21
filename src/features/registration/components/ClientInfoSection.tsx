import React from 'react';
import type { Organization, Level, Course } from '../../../types';
import { genderOptions, registrationNameLimit, studentIdMax, validationProps, type RegistrationErrors } from '../registrationValidation';
import { RegistrationFieldError } from './RegistrationFieldError';
import { SearchableSelect } from '../../../components/common/SearchableSelect';
import { SECTION_MAX } from '../../../utils/sections';
import { levelLabel, levelNoun, readsByName } from '../../../utils/levelNoun';

/**
 * Names are saved in CAPITALS (the server does it too): they turn to capitals as they are typed,
 * keeping the caret where it was, so the review and every print show them the same way.
 */
function upperCase(event: React.ChangeEvent<HTMLInputElement>, onChange: (value: string) => void) {
  const input = event.target;
  const { selectionStart, selectionEnd } = input;
  onChange(input.value.toUpperCase());
  requestAnimationFrame(() => {
    if (document.activeElement !== input) return;
    try { input.setSelectionRange(selectionStart, selectionEnd); } catch { /* not a text field any more */ }
  });
}

const invalidBorder = 'aria-invalid:border-red-600 aria-invalid:focus:border-red-600';

interface ClientInfoSectionProps {
  familyName: string;
  onFamilyNameChange: (value: string) => void;
  givenName: string;
  onGivenNameChange: (value: string) => void;
  middleName: string;
  onMiddleNameChange: (value: string) => void;
  gender: string;
  onGenderChange: (value: string) => void;
  studentId: string;
  onStudentIdChange: (value: string) => void;
  organizations: Organization[];
  selectedOrgId: string;
  onOrgChange: (value: string) => void;
  levels: Level[];
  selectedLevelId: string;
  onLevelChange: (value: string) => void;
  courses: Course[];
  schoolCatalogLoading: boolean;
  schoolCatalogFailed: boolean;
  selectedCourseId: string;
  /** False for a level with no courses: only the section is asked. */
  courseNeeded?: boolean;
  /** The chosen level's name: the field is called Grade, Strand or Course after it. */
  levelName?: string;
  onCourseChange: (value: string) => void;
  section: string;
  onSectionChange: (value: string) => void;
  /** The course's sections (Admin → Schools & Courses): picked from when set, typed otherwise. */
  sectionChoices?: string[];
  errors: RegistrationErrors;
  /** False for walk-in clients: only the name fields are shown. */
  showSchool?: boolean;
  /** Kiosk steps: "person" = names (and gender), "school" = student ID, school, level, course, section. */
  part?: 'person' | 'school' | 'all';
  /** False when the gender is asked with the package options (an earlier kiosk step). */
  showGender?: boolean;
  /** School mode (Admin → Client Types & Sessions): the studio chose the school (and its level, when it has one), so they are shown, not asked. */
  lockedSchool?: boolean;
}

export const ClientInfoSection: React.FC<ClientInfoSectionProps> = ({
  familyName,
  onFamilyNameChange,
  givenName,
  onGivenNameChange,
  middleName,
  onMiddleNameChange,
  gender,
  onGenderChange,
  studentId,
  onStudentIdChange,
  organizations,
  selectedOrgId,
  onOrgChange,
  levels,
  selectedLevelId,
  onLevelChange,
  courses,
  schoolCatalogLoading,
  schoolCatalogFailed,
  selectedCourseId,
  courseNeeded = true,
  levelName,
  onCourseChange,
  section,
  onSectionChange,
  sectionChoices = [],
  errors,
  showSchool = true,
  part = 'all',
  showGender = true,
  lockedSchool = false,
}) => {
  const schoolLocked = lockedSchool && !!selectedOrgId && organizations.length === 1;
  const levelLocked = schoolLocked && levels.length === 1 && !!selectedLevelId;
  const noun = levelName ? levelNoun(levelName) : 'course';
  return (
    <section aria-labelledby="sec-client-info">
      <div className="flex items-center justify-between pb-2.5 border-b-2 border-line mb-5">
        <h2
          id="sec-client-info"
          className="text-xs sm:text-sm font-black uppercase tracking-[0.15em] text-ink m-0"
        >
          {part === 'school' ? 'School details' : part === 'person' ? 'About you' : 'Client Information'}
        </h2>
        {part !== 'school' && <span id="registration-name-limit" className="max-sm:sr-only font-mono text-[10px] text-neutral-500">
          Letters only, up to {registrationNameLimit} each · suffix after the given name: JR., SR., III, IV
        </span>}
      </div>

      {part !== 'school' && (<>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div>
          <label htmlFor="registration-family_name" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            Family Name <span className="text-red-600">*</span>
          </label>
          <input
            {...validationProps('family_name', errors.family_name)}
            aria-describedby={errors.family_name ? 'registration-family_name-error registration-name-limit' : 'registration-name-limit'}
            type="text"
            required
            maxLength={registrationNameLimit}
            placeholder="e.g. OTADOY"
            value={familyName}
            onChange={(e) => upperCase(e, onFamilyNameChange)}
            className={`w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-canvas focus:bg-panel uppercase font-bold transition ${invalidBorder}`}
          />
          <RegistrationFieldError field="family_name" errors={errors} />
        </div>
        <div>
          <label htmlFor="registration-given_name" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            Given Name <span className="text-red-600">*</span>
          </label>
          <input
            {...validationProps('given_name', errors.given_name)}
            aria-describedby={errors.given_name ? 'registration-given_name-error registration-name-limit' : 'registration-name-limit'}
            type="text"
            required
            maxLength={registrationNameLimit}
            placeholder="e.g. KENT JAY"
            value={givenName}
            onChange={(e) => upperCase(e, onGivenNameChange)}
            className={`w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-canvas focus:bg-panel uppercase font-bold transition ${invalidBorder}`}
          />
          <RegistrationFieldError field="given_name" errors={errors} />
        </div>
        <div>
          <label htmlFor="registration-middle_name" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            Middle Name
          </label>
          <input
            {...validationProps('middle_name', errors.middle_name)}
            aria-describedby={errors.middle_name ? 'registration-middle_name-error registration-name-limit' : 'registration-name-limit'}
            type="text"
            maxLength={registrationNameLimit}
            placeholder="e.g. DORIA"
            value={middleName}
            onChange={(e) => upperCase(e, onMiddleNameChange)}
            className={`w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-canvas focus:bg-panel uppercase font-bold transition ${invalidBorder}`}
          />
          <RegistrationFieldError field="middle_name" errors={errors} />
        </div>
      </div>

      {showGender && <div className="mt-4 max-w-sm">
        <label htmlFor="registration-gender" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
          Gender <span className="text-red-600">*</span>
        </label>
        <select
          {...validationProps('gender', errors.gender)}
          required
          value={gender}
          onChange={(event) => onGenderChange(event.target.value)}
          className={`w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-panel font-bold ${invalidBorder}`}
        >
          <option value="">Select gender</option>
          {genderOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <RegistrationFieldError field="gender" errors={errors} />
      </div>}
      </>)}

      {part !== 'person' && showSchool && (<>
      <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${part === 'school' ? '' : 'mt-4'}`}>
        <label className="block text-[11px] font-black text-ink uppercase tracking-wider">
          Student ID <span className="font-normal normal-case">(optional)</span>
          <input value={studentId} onChange={(event) => onStudentIdChange(event.target.value)} maxLength={studentIdMax}
            className="block w-full mt-1.5 min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 bg-canvas focus:bg-panel font-bold" />
        </label>
        {schoolLocked && (
          <div className="order-first sm:col-span-2 flex items-center gap-3 border-2 border-gold bg-gold-wash px-4 py-3" data-testid="locked-school">
            <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center bg-gold text-on-gold font-black">✓</span>
            <div className="min-w-0">
              <span className="block text-[10px] font-black uppercase tracking-wider text-neutral-600">Your school · set by the studio</span>
              <span className="block text-base font-black text-ink wrap-anywhere">{organizations[0].name}</span>
              {levelLocked && <span className="mt-1 inline-block border border-gold bg-panel px-2 py-0.5 text-[11px] font-black uppercase text-gold-soft">{levels[0].name}</span>}
            </div>
          </div>
        )}
        {!schoolLocked && (
        <div>
          <label htmlFor="registration-organization" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            School / Campus / Organization <span className="text-red-600">*</span>
          </label>
          {/* Type to filter by school name or code (e.g. "san carlos" or "USC"). */}
          <SearchableSelect
            {...validationProps('organization', errors.organization)}
            value={selectedOrgId}
            onChange={onOrgChange}
            disabled={!organizations.length}
            options={organizations.map((org) => ({ value: org.id, label: org.name, keywords: org.code }))}
            placeholder={organizations.length ? 'Type to search your school' : 'No schools available'}
            emptyText="No school matches. Check the spelling or try the school code."
            className={`w-full min-h-[48px] text-sm py-2.5 border border-neutral-400 focus:border-line bg-panel font-bold disabled:opacity-60 ${invalidBorder}`}
          />
          <RegistrationFieldError field="organization" errors={errors} />
        </div>
        )}
        {!levelLocked && (
        <div>
          <label htmlFor="registration-level" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            Department / Academic Level <span className="text-red-600">*</span>
          </label>
          <select
            {...validationProps('level', errors.level)}
            required
            value={selectedLevelId}
            onChange={(e) => onLevelChange(e.target.value)}
            disabled={!levels.length}
            className={`w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-panel font-bold ${invalidBorder}`}
          >
            <option value="">
              {!selectedOrgId ? 'Select a school first'
                : schoolCatalogLoading ? 'Loading academic levels…'
                : schoolCatalogFailed ? 'Could not load academic levels. Refresh to retry.'
                : levels.length ? 'Select an academic level' : 'No academic levels available'}
            </option>
            {levels.map((lvl) => (
              <option key={lvl.id} value={lvl.id}>
                {lvl.name}
              </option>
            ))}
          </select>
          <RegistrationFieldError field="level" errors={errors} />
        </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-4">
        {courseNeeded && <div className="sm:col-span-2">
          <label htmlFor="registration-course" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            {levelName ? levelLabel(levelName) : 'Course / Strand / Grade'} <span className="text-red-600">*</span>
          </label>
          {/* Type to filter by course name or code (e.g. "acc" or "BSA"); only listed courses can be chosen. */}
          <SearchableSelect
            {...validationProps('course', errors.course)}
            value={selectedCourseId}
            onChange={onCourseChange}
            disabled={!courses.length}
            options={courses.map((c) => ({ value: c.id, label: c.code && !readsByName(levelName) ? `${c.code} — ${c.name}` : c.name, keywords: c.code }))}
            placeholder={schoolCatalogLoading ? `Loading ${noun}s…`
              : schoolCatalogFailed ? `Could not load ${noun}s. Refresh to retry.`
              : !selectedLevelId ? 'Select an academic level first'
              : courses.length ? (readsByName(levelName) ? `Choose your ${noun}` : 'Type to search, e.g. "accountancy" or "BSA"')
              : `No ${noun}s for this school and level yet`}
            emptyText={`No ${noun} matches. Check the spelling or try the code.`}
            className={`w-full min-h-[48px] text-sm py-2.5 border border-neutral-400 focus:border-line bg-panel font-bold disabled:opacity-60 ${invalidBorder}`}
          />
          <RegistrationFieldError field="course" errors={errors} />
        </div>}

        <div>
          <label htmlFor="registration-section" className="block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5">
            Section <span className="text-red-600">*</span>
          </label>
          {sectionChoices.length > 0 ? (
            <select
              {...validationProps('section', errors.section)}
              required
              value={sectionChoices.includes(section) ? section : ''}
              onChange={(e) => onSectionChange(e.target.value)}
              className={`w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-panel font-bold ${invalidBorder}`}
            >
              <option value="">Select your section</option>
              {sectionChoices.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          ) : (
            <input
              {...validationProps('section', errors.section)}
              type="text"
              required
              maxLength={SECTION_MAX}
              placeholder={!courseNeeded ? 'Your section' : selectedCourseId ? '4-A' : `Select a ${noun} first`}
              disabled={courseNeeded && !selectedCourseId}
              value={section}
              onChange={(e) => upperCase(e, onSectionChange)}
              className={`w-full min-h-[48px] text-sm px-3.5 py-2.5 border border-neutral-400 focus:border-line bg-canvas focus:bg-panel font-bold disabled:opacity-60 ${invalidBorder}`}
            />
          )}
          <RegistrationFieldError field="section" errors={errors} />
        </div>
      </div>
      </>)}
    </section>
  );
};
