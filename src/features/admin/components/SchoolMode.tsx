import { useEffect, useState } from 'react';
import { AlertTriangle, Check, School, X } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { Modal } from '../../../components/common/Modal';
import type { AddOn, Level, Organization, Package, StudioSettings } from '../../../types';
import { levelKindsOf, type LevelKind } from '../../../utils/levelKinds';
import { addOnsOfSchoolLevel, modeLevelList, modeLevels, packagesOfSchoolLevel } from '../../../utils/schoolOffer';
import { studioDate, studioDayOf } from '../../../utils/studioDay';
import { Toggle } from './KioskClientsPanel';

type Mode = NonNullable<StudioSettings['kiosk_schools']> & { ids: string[] };

interface Props {
  value: StudioSettings['kiosk_schools'];
  /** Active schools. */
  schools: Organization[];
  levels: Level[];
  /** The schools the kiosk offers now (those with something to pick); null while it is loading. */
  openSchoolIds: string[] | null;
  /** Whether Walk-in is on at all (its own switch); School mode only chooses to show it or not. */
  walkinEnabled: boolean;
  /** Level kinds switched off below (kiosk_levels_off): they still hide a school's level that has no list of its own. */
  levelsOff: string[];
  /** The packages the kiosk has now; undefined while loading. */
  packages: Package[] | undefined;
  saving: boolean;
  onSave: (next: Mode, message: string) => Promise<boolean>;
}

const nameOf = (school: Organization) => school.code || school.name;

/** The level kinds a school has, as that school names them. */
const kindsOfSchool = (school: Organization, levels: readonly Level[]): LevelKind[] =>
  levelKindsOf(levels.filter((level) => level.organization === school.id));

/** The kinds the kiosk shows for a school in School mode. */
const shownKinds = (mode: Mode, school: Organization, levels: readonly Level[], off: readonly string[]) => {
  const all = kindsOfSchool(school, levels);
  const keys = modeLevels(all.map((kind) => kind.key), mode.levels?.[school.id], off);
  return all.filter((kind) => keys.includes(kind.key));
};

/**
 * Admin: School mode. The kiosk offers only the schools chosen here, each with the levels chosen for it
 * (a school with one level is filled in for the client), and hides Walk-in unless it is kept on. One
 * block on the page; the choosing is in a popup, and a school can be added or removed at any time.
 */
export function SchoolMode({ value, schools, levels, openSchoolIds, walkinEnabled, levelsOff, packages, saving, onSave }: Readonly<Props>) {
  const mode: Mode = { ids: value?.ids ?? [], at: value?.at ?? '', levels: value?.levels ?? {}, walkin: !!value?.walkin };
  const on = mode.ids.length > 0;
  const chosen = schools.filter((school) => mode.ids.includes(school.id));
  const day = studioDayOf(mode.at);
  const unready = openSchoolIds ? chosen.filter((school) => !openSchoolIds.includes(school.id)) : [];
  // Shown levels with nothing to buy: those students can't register.
  const bare = packages ? chosen.flatMap((school) => shownKinds(mode, school, levels, levelsOff)
    .filter((kind) => !packagesOfSchoolLevel(packages, school, kind.key).length)
    .map((kind) => `${nameOf(school)} ${kind.label}`)) : [];
  // The first thing to look at, if any.
  let warning = '';
  if (on && !chosen.length) warning = 'The school set here is archived or deleted, so the kiosk takes no school.';
  else if (bare.length) warning = `No package for ${bare.join(', ')}: those students can’t register. Add one in Packages & Add-ons.`;
  else if (unready.length) warning = `${unready.map(nameOf).join(', ')} can’t be picked yet: add a level with courses and a package, and check that its level is on.`;
  else if (on && day && day < studioDate()) warning = `Set on ${day}. Is this still the school you are photographing?`;

  const [open, setOpen] = useState(false);
  const save = async (next: Mode, message: string) => {
    if (await onSave(next, message)) setOpen(false);
  };
  const remove = (school: Organization) => {
    const ids = mode.ids.filter((id) => id !== school.id);
    const rest = Object.fromEntries(Object.entries(mode.levels ?? {}).filter(([id]) => id !== school.id));
    void onSave({ ...mode, ids, levels: rest }, ids.length ? `${nameOf(school)} removed from School mode.` : 'School mode is off: the kiosk takes every school.');
  };

  return (
    <section aria-labelledby="school-mode" className="flex flex-col gap-3 border-2 border-line bg-canvas p-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className={`flex size-9 shrink-0 items-center justify-center ${on ? 'bg-gold text-on-gold' : 'bg-obsidian text-gold'}`}>
          <School className="size-5" aria-hidden="true" />
        </span>
        <div className="min-w-40 flex-1">
          <h4 id="school-mode" className="m-0 text-sm font-black uppercase text-ink">
            School mode <span className={`ml-1 text-[11px] ${on ? 'text-emerald-700' : 'text-neutral-600'}`}>{on ? 'ON' : 'OFF'}</span>
          </h4>
          <p className="m-0 text-[11px] text-neutral-600">
            {on ? 'The kiosk shows only these schools, school first. A school with one level is filled in for the client.'
              : 'Every school at the kiosk. Turn it on for a pictorial that is for some schools only.'}
          </p>
        </div>
        <button type="button" onClick={() => setOpen(true)} disabled={saving}
          className="btn-tactile min-h-10 cursor-pointer bg-gold px-4 text-[11px] font-black uppercase tracking-wider text-on-gold disabled:opacity-40">
          {on ? 'Add / change schools' : 'Choose schools'}
        </button>
      </div>

      {warning && (
        <p role="alert" className="m-0 flex items-start gap-2 border-2 border-amber-500 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-900">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {warning}
        </p>
      )}

      {on && (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Schools in School mode">
          {chosen.map((school) => {
            const kinds = shownKinds(mode, school, levels, levelsOff);
            const none = kindsOfSchool(school, levels).length ? 'Level switched off: open Add / change schools to show it' : 'No levels yet';
            return (
              <li key={school.id} className="flex items-center gap-2 border border-gold bg-gold-wash py-1 pl-3 pr-1 text-[11px]">
                <span className="min-w-0">
                  <b className="block text-ink wrap-anywhere">{school.name}</b>
                  <span className="text-neutral-600">{kinds.length ? kinds.map((kind) => kind.label).join(' · ') : none}</span>
                </span>
                <button type="button" onClick={() => remove(school)} disabled={saving} aria-label={`Remove ${school.name}`}
                  className="flex size-9 shrink-0 cursor-pointer items-center justify-center border border-line text-ink disabled:opacity-40">
                  <X className="size-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {on && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-2">
          <div className="min-w-40 flex-1">
            <div className="text-xs font-black uppercase text-ink">Also show Walk-in at the kiosk</div>
            <p className="m-0 text-[11px] text-neutral-600">
              {walkinEnabled ? (mode.walkin ? 'On: the Walk-in card shows next to the schools.' : 'Off: the kiosk is for these schools only. The staff Registration page follows this too.')
                : 'Walk-in clients are switched off below, so there is nothing to show.'}
            </p>
          </div>
          <Toggle label="Also show Walk-in" on={!!mode.walkin && walkinEnabled} disabled={saving || !walkinEnabled}
            onChange={(next) => void onSave({ ...mode, walkin: next }, `Walk-in ${next ? 'shown' : 'hidden'} while School mode is on.`)} />
          <button type="button" onClick={() => void onSave({ ids: [], at: '' }, 'School mode is off: the kiosk takes every school.')} disabled={saving}
            className="btn-tactile min-h-10 cursor-pointer border border-line px-3 text-[11px] font-black uppercase disabled:opacity-40">Turn off</button>
        </div>
      )}

      {open && <SchoolModeModal mode={mode} schools={schools} levels={levels} levelsOff={levelsOff} saving={saving} onSave={save} onClose={() => setOpen(false)} />}
    </section>
  );
}

function SchoolModeModal({ mode, schools, levels, levelsOff, saving, onSave, onClose }: Readonly<{
  mode: Mode; schools: Organization[]; levels: Level[]; levelsOff: string[]; saving: boolean;
  onSave: (next: Mode, message: string) => Promise<unknown>; onClose: () => void;
}>) {
  // What each level of each school gets: the active packages and add-ons (their own and the general ones).
  const [offer, setOffer] = useState<{ packages: Package[]; addOns: AddOn[] } | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([
      pb.collection('packages').getFullList<Package>({ filter: 'is_active = true', requestKey: null }),
      pb.collection('add_ons').getFullList<AddOn>({ filter: 'is_active = true', requestKey: null }),
    ]).then(([packages, addOns]) => { if (live) setOffer({ packages, addOns }); })
      .catch((err: unknown) => console.error('Failed to load the packages:', err));
    return () => { live = false; };
  }, []);

  // picked: school id → ticked level keys (always for a ticked school; a school with one level has it ticked).
  const [picked, setPicked] = useState<Record<string, string[]>>(() => Object.fromEntries(
    schools.filter((school) => mode.ids.includes(school.id)).map((school) => {
      // A one-level school's button is disabled in the popup, so its level is always ticked.
      const all = kindsOfSchool(school, levels);
      return [school.id, (all.length === 1 ? all : shownKinds(mode, school, levels, levelsOff)).map((kind) => kind.key)];
    })));
  const [walkin, setWalkin] = useState(!!mode.walkin);
  const ids = schools.filter((school) => picked[school.id]).map((school) => school.id);
  const emptySchools = schools.filter((school) => picked[school.id] && !picked[school.id].length);

  // The school whose levels are being chosen in the popup; ticking a school opens it.
  const [editing, setEditing] = useState<Organization | null>(null);
  const toggleSchool = (school: Organization) => {
    const ticked = !!picked[school.id];
    setPicked((current) => {
      const { [school.id]: _gone, ...rest } = current;
      return ticked ? rest : { ...rest, [school.id]: kindsOfSchool(school, levels).map((kind) => kind.key) };
    });
    // One level is filled in for the client, so its popup opens only to warn that the level has no package yet.
    const kinds = kindsOfSchool(school, levels);
    const noPackage = !!offer && kinds.length === 1 && packagesOfSchoolLevel(offer.packages, school, kinds[0].key).length === 0;
    if (!ticked && (kinds.length > 1 || noPackage)) setEditing(school);
  };
  const toggleLevel = (school: Organization, key: string) => setPicked((current) => {
    const list = current[school.id] ?? [];
    return { ...current, [school.id]: list.includes(key) ? list.filter((item) => item !== key) : [...list, key] };
  });

  const save = () => {
    // A school with every one of its levels ticked keeps no list, so a level added later is included.
    const limits: Record<string, string[]> = {};
    for (const school of schools) {
      const keys = picked[school.id];
      const own = keys && modeLevelList(keys, kindsOfSchool(school, levels).map((kind) => kind.key), levelsOff);
      if (own) limits[school.id] = own;
    }
    const names = schools.filter((school) => picked[school.id]).map(nameOf).join(', ');
    void onSave({ ids, at: mode.at, levels: limits, walkin }, ids.length ? `School mode: ${names}.` : 'School mode is off: the kiosk takes every school.');
  };

  const count = ids.length;
  return (
    <Modal title="School mode" subtitle="The kiosk offers only what you tick. Add or remove a school any time." icon={School} size="lg" busy={saving} onClose={onClose}
      footer={<>
        <button type="button" onClick={onClose} disabled={saving} className="btn-tactile min-h-11 cursor-pointer border border-line px-4 text-xs font-black uppercase">Cancel</button>
        <button type="button" onClick={save} disabled={saving || emptySchools.length > 0}
          className="btn-tactile min-h-11 cursor-pointer bg-gold px-5 text-xs font-black uppercase text-on-gold disabled:opacity-40">
          {saving ? 'Saving…' : count ? `Use: ${count} school${count === 1 ? '' : 's'}` : 'Turn School mode off'}
        </button>
      </>}>
      <div className="flex flex-col gap-3 font-sans text-ink">
        <p className="m-0 text-[11px] text-neutral-600">
          Tick each school being photographed, then the levels it shows. A school with one level is filled in for the client; with several, the client picks the level.
        </p>
        {emptySchools.length > 0 && (
          <p role="alert" className="m-0 flex items-start gap-2 border-2 border-red-500 bg-red-50 px-3 py-2 text-[11px] font-bold text-red-900">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> Tick at least one level for {emptySchools.map(nameOf).join(', ')}, or untick the school.
          </p>
        )}
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {schools.map((school) => {
            const ticked = !!picked[school.id];
            const kinds = kindsOfSchool(school, levels);
            return (
              <li key={school.id} className={`border-2 ${ticked ? 'border-gold bg-gold-wash' : 'border-line bg-canvas'}`}>
                <button type="button" aria-pressed={ticked} onClick={() => toggleSchool(school)}
                  className="flex min-h-12 w-full cursor-pointer items-center gap-3 px-3 text-left text-xs">
                  <span aria-hidden="true" className={`flex size-5 shrink-0 items-center justify-center border-2 ${ticked ? 'border-gold bg-gold text-on-gold' : 'border-neutral-400'}`}>
                    {ticked && <Check className="size-4" />}
                  </span>
                  <span className="min-w-0 wrap-anywhere"><b className="block">{school.name}</b>
                    <span className="font-mono text-[10px] uppercase text-neutral-600">{school.code}{!kinds.length && ' · no levels yet: add them in Schools & Courses'}</span>
                  </span>
                </button>
                {ticked && kinds.length > 0 && (
                  <div className="flex items-center gap-2 border-t border-line px-3 py-2 text-[11px]">
                    <span className="min-w-0 flex-1 text-neutral-600">
                      Levels: <b className="text-ink">{kinds.filter((kind) => picked[school.id].includes(kind.key)).map((kind) => kind.label).join(' · ') || 'none'}</b>
                    </span>
                    <button type="button" onClick={() => setEditing(school)}
                      className="btn-tactile min-h-9 cursor-pointer border border-line px-3 text-[10px] font-black uppercase">Change levels</button>
                  </div>
                )}
              </li>
            );
          })}
          {!schools.length && <li className="text-center text-xs text-neutral-600">No active schools yet.</li>}
        </ul>
        <div className="flex items-center gap-3 border-2 border-line bg-canvas px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-black uppercase">Also show Walk-in</div>
            <p className="m-0 text-[11px] text-neutral-600">Off by default: School mode is for the schools above only.</p>
          </div>
          <Toggle label="Also show Walk-in" on={walkin} disabled={saving} onChange={setWalkin} />
        </div>
      </div>
      {editing && picked[editing.id] && (() => {
        const kinds = kindsOfSchool(editing, levels);
        const keys = picked[editing.id];
        const lone = kinds.length === 1;
        const count = (kind: LevelKind) => offer ? packagesOfSchoolLevel(offer.packages, editing, kind.key).length : null;
        const noPackage = kinds.filter((kind) => keys.includes(kind.key) && count(kind) === 0);
        return (
          <Modal title={`Levels for ${editing.name}`} subtitle="Which levels the kiosk shows for this school." icon={School} size="md" onClose={() => setEditing(null)}
            footer={<>
              <button type="button" onClick={() => { toggleSchool(editing); setEditing(null); }}
                className="btn-tactile min-h-11 cursor-pointer border border-line px-4 text-xs font-black uppercase">Remove school</button>
              <button type="button" onClick={() => setEditing(null)} disabled={!keys.length}
                className="btn-tactile min-h-11 cursor-pointer bg-gold px-5 text-xs font-black uppercase text-on-gold disabled:opacity-40">Done</button>
            </>}>
            <div className="flex flex-col gap-2 font-sans text-ink">
              <p className="m-0 text-[11px] text-neutral-600">
                {lone ? 'This school has one level: it is filled in for the client.' : 'Tick the levels to show. With several, the client picks the level.'}
              </p>
              {noPackage.length > 0 && (
                <p role="alert" className="m-0 flex items-start gap-2 border-2 border-amber-500 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-900">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  {noPackage.map((kind) => kind.label).join(', ')} {noPackage.length === 1 ? 'has' : 'have'} no package: clients of {noPackage.length === 1 ? 'that level' : 'those levels'} can’t register. Add one in Packages &amp; Add-ons.
                </p>
              )}
              {!keys.length && <p role="alert" className="m-0 text-[11px] font-bold text-red-700">Tick at least one level.</p>}
              {kinds.map((kind) => {
                const on = keys.includes(kind.key);
                const pkgs = count(kind);
                const adds = offer ? addOnsOfSchoolLevel(offer.addOns, editing, kind.key).length : null;
                return (
                  <button key={kind.key} type="button" aria-pressed={on} disabled={lone} onClick={() => toggleLevel(editing, kind.key)}
                    className={`btn-tactile flex min-h-14 items-center gap-3 border-2 px-3 text-left text-xs ${lone ? 'cursor-default' : 'cursor-pointer'} ${
                      pkgs === 0 ? 'border-amber-500' : on ? 'border-gold bg-gold-wash' : 'border-line bg-canvas'}`}>
                    <span aria-hidden="true" className={`flex size-5 shrink-0 items-center justify-center border-2 ${on ? 'border-gold bg-gold text-on-gold' : 'border-neutral-400'}`}>
                      {on && <Check className="size-4" />}
                    </span>
                    <span className="min-w-0"><b className="block uppercase">{kind.label}</b>
                      <span className={`text-[11px] ${pkgs === 0 ? 'font-bold text-amber-700' : 'text-neutral-600'}`}>
                        {pkgs === null ? '…' : pkgs === 0 ? '⚠ No package yet' : `${pkgs} package${pkgs === 1 ? '' : 's'} · ${adds} add-on${adds === 1 ? '' : 's'}`}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Modal>
        );
      })()}
    </Modal>
  );
}
