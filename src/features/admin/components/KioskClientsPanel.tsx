import { useEffect, useState } from 'react';
import { Camera, GraduationCap, Monitor } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { useWorkflowData } from '../../../hooks/useWorkflowData';
import type { Level, Organization, StudioSettings } from '../../../types';
import { levelKey, levelKindsOf, packageLevels } from '../../../utils/levelKinds';
import { availableKinds, type RegistrationConfiguration } from '../../registration/registrationDraft';
import { levelsOnStart, packagesOfSchool, startChoices } from '../../registration/startChoices';
import { SchoolMode } from './SchoolMode';
import { modeLevels, offeredToSchool } from '../../../utils/schoolOffer';

interface Props {
  settings: StudioSettings;
  schoolEnabled: boolean;
  walkinEnabled: boolean;
  saving: boolean;
  /** False when the save failed (already reported). */
  onSave: (changes: Record<string, unknown>, message: string) => Promise<boolean>;
}

/**
 * Who the kiosk takes: school clients (with their levels) and walk-ins. What it says is shown comes
 * from the catalog the kiosk itself loads and the kiosk's own first-step rules, so the two agree.
 */
export function KioskClientsPanel({ settings, schoolEnabled, walkinEnabled, saving, onSave }: Readonly<Props>) {
  const { data: catalog, error, refresh } =
    useWorkflowData<RegistrationConfiguration>('/registration-catalog', 8_000, false, 'studioflow-registration-catalog');
  // Every active school's levels, those off or without courses included (the catalog leaves them out).
  const [schoolData, setSchoolData] = useState<{ levels: Level[]; schools: Organization[] } | null>(null);
  const version = catalog?.version;
  useEffect(() => {
    let live = true;
    void Promise.all([
      pb.collection('levels').getFullList<Level>({ sort: 'order,name', requestKey: null }),
      pb.collection('organizations').getFullList<Organization>({ filter: 'is_active = true', sort: 'name', requestKey: null }),
    ]).then(([levels, schools]) => { if (live) setSchoolData({ levels, schools }); })
      .catch((err: unknown) => console.error('Failed to load the school levels:', err));
    return () => { live = false; };
  }, [version]);

  const save = async (changes: Record<string, unknown>, message: string) => {
    const saved = await onSave(changes, message);
    await refresh();
    return saved;
  };

  // With School mode on, the levels below are those of its schools only.
  const todayIds = settings.kiosk_schools?.ids ?? [];
  const shownSchools = (schoolData?.schools ?? []).filter((school) => !todayIds.length || todayIds.includes(school.id));
  const activeLevels = schoolData ? schoolData.levels.filter((level) => shownSchools.some((school) => school.id === level.organization)) : [];
  const kinds = levelKindsOf(activeLevels);
  const levelsOff = Array.isArray(settings.kiosk_levels_off) ? settings.kiosk_levels_off : [];
  const onCount = kinds.filter((kind) => !levelsOff.includes(kind.key)).length;

  // The kiosk's own first-step rules (RegisterPage): a school's level kinds and packages once it is known.
  const todayOpen = catalog?.kioskSchools ? catalog.organizations : [];
  const cardsOf = (school: Organization | undefined, types = availableKinds(catalog)) => {
    if (!catalog) return [];
    const levelKinds = (catalog.levelKinds ?? []).filter((kind) => !school
      || catalog.levels.some((level) => level.organization === school.id && levelKey(level.name) === kind.key));
    const packages = packagesOfSchool(catalog.packages, school);
    return startChoices(types, levelKinds, levelsOnStart(levelKinds, packages), { packages, sessionTypes: catalog.sessionTypes.length });
  };
  // Several schools: the first screen asks which, and a school with nothing to buy has no card.
  const schoolCards = todayOpen.length > 1 && availableKinds(catalog).includes('school')
    ? todayOpen.filter((school) => cardsOf(school, ['school']).length > 0) : [];
  const choices = todayOpen.length > 1
    ? [...(schoolCards.length ? [{ kind: 'school' as const, title: schoolCards.map((school) => school.code || school.name).join(' · ') }] : []),
      ...cardsOf(undefined).filter((choice) => choice.kind === 'walkin')]
    : cardsOf(todayOpen[0]);
  const schoolPackages = (catalog?.packages ?? []).filter((pkg) => ['school', 'both'].includes(pkg.client_kind || 'school'));
  const openLevels = new Set((catalog?.levels ?? []).map((level) => level.id));

  const summary = !catalog ? (error || 'Checking the kiosk…')
    : schoolCards.length ? `First screen asks which school: ${choices.map((choice) => choice.title).join(' · ')}`
    : !choices.length ? 'Nothing to choose: clients cannot register. Check the packages, courses and session types.'
      : choices.length === 1 && todayOpen.length <= 1 ? `Skips the first screen and goes straight to ${choices[0].title}.`
        : `First screen shows: ${choices.map((choice) => choice.title).join(' · ')}`;

  const modeHidesWalkin = !!catalog?.kioskSchools && !settings.kiosk_schools?.walkin;
  const typeState = (on: boolean, kind: 'school' | 'walkin', reason: string) =>
    !on ? 'Hidden' : kind === 'walkin' && modeHidesWalkin ? 'Hidden by School mode' : !catalog || choices.some((choice) => choice.kind === kind) ? 'Shown' : `Hidden: ${reason}`;

  const typeRow = (kind: 'school' | 'walkin', on: boolean, other: boolean) => {
    const school = kind === 'school';
    const Icon = school ? GraduationCap : Camera;
    const title = school ? 'School / Graduation' : 'Walk-in clients';
    const state = typeState(on, kind, school ? 'no package or course yet' : 'needs a session type and a package');
    const last = on && !other;
    return (
      <div className="flex flex-wrap items-center gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center ${on ? 'bg-gold text-on-gold' : 'bg-obsidian text-gold'}`}>
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-40 flex-1">
          <div className="text-sm font-black uppercase text-ink">{title}</div>
          <p className="m-0 text-[11px] text-neutral-600">
            {last ? 'The only type on, so it stays on.'
              : school ? 'Students register through their school, level and course, grade or strand.' : 'Portraits and events, no school.'}
          </p>
        </div>
        <span className={`text-[11px] font-black uppercase ${state === 'Shown' ? 'text-emerald-700' : on ? 'text-red-600' : 'text-neutral-600'}`}>{state}</span>
        <Toggle label={title} on={on} disabled={saving || last}
          onChange={(value) => void save({ [school ? 'school_enabled' : 'walkin_enabled']: value },
            `${title} ${value ? 'switched ON' : 'switched OFF'}.`)} />
      </div>
    );
  };

  const cols = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_6rem_6rem_minmax(0,13rem)_auto]';

  return (
    <div className="bg-panel border-2 border-line shadow-lux flex flex-col gap-3 p-4 sm:p-6">
      <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-ink m-0">Who Can Register at the Kiosk</h3>
      <p role="status" className="m-0 flex items-center gap-2 border border-gold bg-gold-wash px-3 py-2 text-xs font-bold text-ink">
        <Monitor className="size-4 shrink-0 text-gold" aria-hidden="true" /> {summary}
      </p>

      {schoolEnabled && schoolData && (
        <SchoolMode value={settings.kiosk_schools} schools={schoolData.schools} levels={schoolData.levels} walkinEnabled={walkinEnabled}
          openSchoolIds={catalog ? (todayOpen.length > 1 ? schoolCards : catalog.organizations).map((school) => school.id) : null}
          levelsOff={levelsOff} packages={catalog?.packages}
          saving={saving} onSave={(next, message) => save({ kiosk_schools: next }, message)} />
      )}

      <div className="space-y-3 border-2 border-line bg-canvas p-3">
        {typeRow('school', schoolEnabled, walkinEnabled)}
        {schoolEnabled && (
          <div className="border-t border-line pt-2 sm:pl-12">
            {!schoolData && <p role="status" className="m-0 text-xs text-neutral-600">Loading the schools’ levels…</p>}
            {schoolData && !kinds.length && (
              <p className="m-0 text-xs text-neutral-600">No active school has levels yet. Add them in Schools &amp; Courses.</p>
            )}
            {kinds.length > 0 && (
              <>
                {Object.keys(settings.kiosk_schools?.levels ?? {}).length > 0 && (
                  <p className="m-0 mb-2 text-[11px] text-neutral-600">
                    School mode chooses the levels for some schools, so these switches don’t change those schools. They still apply to the others.
                  </p>
                )}
                <div aria-hidden="true" className={`${cols} hidden! sm:grid! pb-1 text-[10px] font-black uppercase tracking-wider text-neutral-600`}>
                  <span>Level</span><span>Schools</span><span>Packages</span><span>Kiosk</span><span className="w-11" />
                </div>
                <ul className="m-0 list-none divide-y divide-line p-0">
                  {kinds.map((kind) => {
                    const levels = activeLevels.filter((level) => levelKey(level.name) === kind.key);
                    const schools = shownSchools.filter((school) => levels.some((level) => level.organization === school.id));
                    // The schools that take this level: School mode's own list for a school wins over the switch.
                    const taking = schools.filter((school) => modeLevels([kind.key], settings.kiosk_schools?.levels?.[school.id], levelsOff).length > 0);
                    const packages = schoolPackages.filter((pkg) => (!packageLevels(pkg).length || packageLevels(pkg).includes(kind.key))
                      && taking.some((school) => offeredToSchool(pkg, 'school', school, true))).length;
                    const on = !levelsOff.includes(kind.key);
                    const listed = (catalog?.levelKinds ?? []).some((item) => item.key === kind.key);
                    const state = !taking.length ? (on ? 'Off in School mode' : 'Off') : !catalog ? '…'
                      : !listed ? 'Hidden: nothing added yet' : !packages ? 'No package for it' : 'Shown';
                    const last = on && onCount === 1;
                    // Each school with this level, by code; its own wording only when it differs from the row's.
                    const where = schools.map((school) => {
                      const own = levels.filter((level) => level.organization === school.id);
                      const other = own.map((level) => level.name.trim()).filter((name) => name.toLowerCase() !== kind.label.toLowerCase());
                      return {
                        id: school.id,
                        code: school.code || school.name,
                        other: other.join(', '),
                        empty: taking.includes(school) && !!catalog && !own.some((level) => openLevels.has(level.id)),
                      };
                      // With many schools the line stays short: the ones to look at come first.
                    }).sort((a, b) => Number(b.empty) - Number(a.empty) || Number(!!b.other) - Number(!!a.other));
                    return (
                      <li key={kind.key} className="py-1.5">
                        <div className={cols}>
                          <div className="min-w-0">
                            <span className="block text-xs font-black uppercase text-ink wrap-anywhere">{kind.label}</span>
                            <span className="block text-[11px] text-neutral-600 wrap-anywhere">
                              {where.slice(0, 6).map((school, index) => (
                                <span key={school.id}>
                                  {index > 0 && ', '}{school.code}{school.other && ` (as “${school.other}”)`}
                                  {school.empty && <span className="text-red-600"> · nothing added yet</span>}
                                </span>
                              ))}
                              {where.length > 6 && ` and ${where.length - 6} more`}
                            </span>
                          </div>
                          <span className="order-3 text-[11px] text-neutral-600 sm:order-none">
                            {schools.length} <span className="sm:sr-only">school{schools.length === 1 ? '' : 's'}</span>
                          </span>
                          <span className="order-3 text-[11px] text-neutral-600 sm:order-none">
                            {catalog && taking.length && listed ? packages : '–'} <span className="sm:sr-only">packages</span>
                          </span>
                          <span className={`order-4 text-[11px] font-bold sm:order-none ${
                            state === 'Shown' ? 'text-emerald-700' : taking.length ? 'text-red-600' : 'text-neutral-600'}`}>{state}</span>
                          <span className="order-2 flex sm:order-none">
                            <Toggle label={kind.label} on={on} disabled={saving || last}
                              title={last ? 'The only level on. To stop school registrations, switch School / Graduation off.' : undefined}
                              onChange={(value) => void save(
                                { kiosk_levels_off: value ? levelsOff.filter((item) => item !== kind.key) : [...new Set([...levelsOff, kind.key])] },
                                `${kind.label} ${value ? 'switched ON' : 'switched OFF'} at the kiosk.`)} />
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      <div className="border-2 border-line bg-canvas p-3">{typeRow('walkin', walkinEnabled, schoolEnabled)}</div>

      <p className="m-0 text-[11px] text-neutral-600">
        Changes apply right away, on every device that opens the registration page, including the counter.
      </p>
    </div>
  );
}

export function Toggle({ label, on, disabled, title, onChange }: Readonly<{
  label: string; on: boolean; disabled: boolean; title?: string; onChange: (value: boolean) => void;
}>) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={title} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 cursor-pointer rounded-full border transition disabled:cursor-not-allowed disabled:opacity-50 ${
        on ? 'border-emerald-700 bg-emerald-600' : 'border-neutral-400 bg-neutral-200'}`}>
      <span aria-hidden="true" className={`absolute top-0.5 size-4.5 rounded-full bg-white shadow transition-all ${on ? 'left-5.5' : 'left-0.5'}`} />
    </button>
  );
}
