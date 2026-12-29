import React, { useState } from 'react';
import { AlertTriangle, Building, GraduationCap, LayoutGrid, List, Package as PackageIcon, Search } from 'lucide-react';
import { RecordActionButton, recordActionGroup } from '../../../components/common/RecordActionButton';
import { Modal } from '../../../components/common/Modal';
import { ListPager } from '../../../components/common/ListPager';
import { useSavedLayout } from '../../../hooks/useSavedLayout';
import { NewButton, ViewButton } from './CatalogToolbar';
import { usePagedList } from '../../../hooks/usePagedList';
import type { Organization, Level, Course, SchoolCourse, AssignSchoolCourse, Package } from '../../../types';
import { schoolsOf } from '../../../utils/schoolOffer';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { useToast } from '../../../context/ToastContext';
import { SchoolCoursesModal } from './SchoolCoursesModal';
import { NEW_PACKAGE_FOR, SchoolOfferModal } from './SchoolOfferModal';
import { levelKindsOf } from '../../../utils/levelKinds';
import { levelNoun } from '../../../utils/levelNoun';
import { useStudioSettings } from '../../../hooks/useStudioSettings';

interface AdminOrgsTabProps {
  organizations: Organization[];
  /** To warn about a school that offers only its own packages and has none. */
  packages: Package[];
  levels: Level[];
  courses: Course[];
  onAddLevel: (schoolId: string, name: string) => Promise<string>;
  onSetLevel: (levelId: string, changes: { name?: string; noCourse?: boolean; sections?: string[] }) => Promise<void>;
  schoolCourses: SchoolCourse[];
  courseCatalogStatus: 'loading' | 'ready' | 'error';
  newOrgName: string;
  onNewOrgNameChange: (val: string) => void;
  newOrgCode: string;
  onNewOrgCodeChange: (val: string) => void;
  /** Registers the school; resolves to its id (undefined when it failed). */
  onAddOrg: (e: React.FormEvent) => Promise<string | undefined>;
  onUpdateOrg: (id: string, name: string, code: string, askLook: boolean, ownOnly: boolean) => Promise<void>;
  onToggleOrgActive: (id: string, current: boolean) => Promise<void>;
  onDeleteOrg: (id: string) => Promise<void>;
  onAddCourse: (assignment: AssignSchoolCourse) => Promise<void>;
  onUpdateCourse: (id: string, name: string, code: string) => Promise<void>;
  onRemoveCourse: (assignmentId: string) => Promise<void>;
  onRemoveLevel: (levelId: string) => Promise<void>;
  onSetSections: (assignmentId: string, sections: string[]) => Promise<void>;
  /** Switches to Packages & Add-ons. */
  onOpenCatalog: () => void;
}

/**
 * Admin → Schools & Courses: the schools the studio shoots for, as a list or cards. Each shows its levels
 * and how many courses / grades each has; "Levels & courses" opens one school's setup in a popup.
 */
export const AdminOrgsTab: React.FC<AdminOrgsTabProps> = ({
  organizations, packages, levels, courses, schoolCourses, courseCatalogStatus,
  newOrgName, onNewOrgNameChange, newOrgCode, onNewOrgCodeChange,
  onAddOrg, onUpdateOrg, onToggleOrgActive, onDeleteOrg, onAddCourse, onUpdateCourse, onRemoveCourse, onRemoveLevel, onSetSections, onAddLevel, onSetLevel, onOpenCatalog,
}) => {
  const { toast } = useToast();
  const schoolPager = usePagedList(organizations, {
    search: (school, query) => `${school.name} ${school.code ?? ''}`.toLowerCase().includes(query),
  });
  const [openSchoolId, setOpenSchoolId] = useState<string | null>(null);
  const [offerSchoolId, setOfferSchoolId] = useState<string | null>(null);
  const openSchool = organizations.find((school) => school.id === openSchoolId);
  const offerSchool = organizations.find((school) => school.id === offerSchoolId);
  const todayIds = useStudioSettings().settings?.kiosk_schools?.ids ?? [];

  const [editingOrgId, setEditingOrgId] = useState<string | null>(null);
  const [editOrgName, setEditOrgName] = useState('');
  const [editOrgCode, setEditOrgCode] = useState('');
  const [editOrgAskLook, setEditOrgAskLook] = useState(true);
  const [editOrgOwnOnly, setEditOrgOwnOnly] = useState(false);
  const editingOrg = organizations.find((school) => school.id === editingOrgId);
  const [deleting, setDeleting] = useState<Organization | null>(null);
  const [layout, toggleLayout] = useSavedLayout('studioflow-schools-layout');
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);

  /** A school's levels with their course counts, in the school's level order. */
  const levelsOf = (schoolId: string) => levels
    .filter((level) => level.organization === schoolId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name))
    .map((level) => ({ level, count: schoolCourses.filter((item) => item.school_id === schoolId && item.level === level.id).length }));

  const startEditOrg = (org: Organization) => {
    setEditingOrgId(org.id);
    setEditOrgName(org.name);
    setEditOrgCode(org.code || '');
    setEditOrgAskLook(!org.makeup_look_off);
    setEditOrgOwnOnly(!!org.own_packages_only);
  };

  const handleSaveOrgEdit = async () => {
    if (!editingOrgId) return;
    try {
      await onUpdateOrg(editingOrgId, editOrgName, editOrgCode, editOrgAskLook, editOrgOwnOnly);
      toast.success(`School "${editOrgName}" saved.`);
      setEditingOrgId(null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not save the school.');
    }
  };

  // A new school opens its levels & courses right away: it can't be picked at the kiosk without them.
  const handleRegisterSchool = async (e: React.FormEvent) => {
    setSaving(true);
    try {
      const id = await onAddOrg(e);
      if (id) {
        setAdding(false);
        setOpenSchoolId(id);
      }
    } finally {
      setSaving(false);
    }
  };

  const field = 'w-full min-h-10 px-3 bg-panel border border-neutral-400 font-sans text-sm text-ink';

  // The parts of a school, laid out as a list row or a card.
  const nameOf = (school: Organization) => (
    <div className="min-w-0">
      <h4 className="m-0 font-sans text-sm font-black uppercase text-ink wrap-break-word">{school.name}</h4>
      <span className="mt-1 inline-flex flex-wrap gap-1.5">
        <span className="bg-obsidian px-1.5 py-0.5 font-mono text-[10px] uppercase text-gold">{school.code || 'No code'}</span>
        {school.makeup_look_off && (
          <span className="border border-neutral-400 px-1.5 py-0.5 text-[9px] uppercase text-neutral-500"
            title="The kiosk does not ask this school's students for a preferred makeup look">No look question</span>
        )}
        {school.own_packages_only && (
          <span className="border border-gold px-1.5 py-0.5 text-[9px] uppercase text-gold-soft"
            title="Its students see only packages made for this school">Own packages only</span>
        )}
        {school.own_packages_only && !packages.some((pkg) => pkg.is_active !== false && schoolsOf(pkg).includes(school.id)) && (
          <span role="alert" className="flex basis-full items-center gap-1.5 border border-amber-400 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" /> No package of its own yet, so its students see none.
          </span>
        )}
      </span>
    </div>
  );
  const levelChips = (school: Organization) => {
    const schoolLevels = levelsOf(school.id);
    const ready = schoolLevels.some(({ level, count }) => count > 0 || level.no_course);
    return (
      <div className="flex min-w-0 flex-wrap gap-1.5 font-sans">
        {schoolLevels.map(({ level, count }) => (
          <span key={level.id} className={`border px-2 py-1 text-[11px] ${count || level.no_course ? 'border-line bg-panel text-ink' : 'border-red-300 bg-red-50 text-red-800'}`}>
            <b>{level.name}</b> · {level.no_course ? 'section only'
              : `${count} ${levelNoun(level.name)}${count === 1 ? '' : 's'}`}
          </span>
        ))}
        {!ready && (
          <span className="flex items-center gap-1.5 border border-amber-400 bg-amber-50 px-2 py-1 text-[11px] text-amber-900">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            {schoolLevels.length ? 'Add a course so students can pick this school.' : 'No levels yet: students can’t pick this school.'}
          </span>
        )}
      </div>
    );
  };
  const statusButton = (school: Organization) => {
    const active = school.is_active !== false;
    return (
      <button type="button" onClick={() => void onToggleOrgActive(school.id, active)}
        title={active ? 'Shown at the kiosk. Click to archive (hide it from the kiosk).' : 'Hidden from the kiosk. Click to make it active again.'}
        className={`px-2 py-0.5 text-[10px] font-bold uppercase border cursor-pointer ${active ? 'bg-emerald-100 text-emerald-800 border-emerald-400' : 'bg-neutral-200 text-neutral-600 border-neutral-400'}`}>
        {active ? 'Active' : 'Archived'}
      </button>
    );
  };
  const recordButtons = (school: Organization) => (
    <span className={recordActionGroup}>
      <button type="button" onClick={() => setOfferSchoolId(school.id)} title={`Packages & add-ons for ${school.name}`}
        className="btn-tactile inline-flex min-h-10 cursor-pointer items-center gap-1.5 border border-line px-3 text-[11px] font-black uppercase">
        <PackageIcon className="size-4" aria-hidden="true" /> Packages
      </button>
      <RecordActionButton variant="edit" recordName={school.name} onClick={() => startEditOrg(school)} />
      <RecordActionButton variant="delete" recordName={school.name} onClick={() => setDeleting(school)} />
    </span>
  );
  const setupButton = (school: Organization, extra: string) => (
    <button type="button" onClick={() => setOpenSchoolId(school.id)}
      className={`btn-tactile inline-flex min-h-10 items-center justify-center gap-2 whitespace-nowrap bg-gold px-4 text-[11px] font-black uppercase tracking-wider text-on-gold cursor-pointer ${extra}`}>
      <GraduationCap className="size-4" aria-hidden="true" /> Levels &amp; courses
    </button>
  );
  const tone = (school: Organization) => (school.is_active !== false ? 'bg-canvas' : 'bg-neutral-100 opacity-70');
  // The list on a wide screen is one grid its rows share: School and Levels each sit between two equal
  // spacers, so each is a centred block with one left edge under its centred header.
  const listGrid = 'xl:grid xl:grid-cols-[1fr_minmax(0,max-content)_1fr_1fr_minmax(0,max-content)_1fr_5.5rem_17.5rem] xl:gap-x-3';
  const listRow = 'xl:col-span-full xl:grid-cols-subgrid xl:items-center';

  return (
    <div className="space-y-6 animate-enter font-mono text-xs">
      {/* How it works, for anyone setting up a school for the first time. */}
      <section className="border-2 border-line bg-panel p-5 shadow-lux font-sans" aria-label="How schools work">
        <h3 className="m-0 mb-3 flex items-center gap-2 font-mono text-xs font-black uppercase tracking-wider text-ink">
          <Building className="size-4 text-gold" aria-hidden="true" /> Schools &amp; courses: how it works
        </h3>
        <ol className="m-0 grid list-none gap-3 p-0 text-xs text-neutral-700 md:grid-cols-3">
          {[
            ['Add the school', 'Press New school: its name and short code, e.g. University of San Carlos · USC.'],
            ['Add its levels', 'Open “Levels & courses” on the school and add College, Senior High School, or any other level it has.'],
            ['Add the courses / strands', 'For each level, tap + on the courses it offers (BSIT, BSN…) or the strands for Senior High (STEM, ABM…). Elementary and Junior High have grades (Grade 1…).'],
          ].map(([title, text], index) => (
            <li key={title} className="flex gap-2.5">
              <span className="flex size-7 shrink-0 items-center justify-center bg-gold font-mono text-xs font-black text-on-gold">{index + 1}</span>
              <span><b className="block text-ink">{title}</b>{text}</span>
            </li>
          ))}
        </ol>
        <p className="m-0 mt-3 text-[11px] text-neutral-600">
          Students then pick their school, level and course (where the level has one) at the kiosk. A school needs at least one level with a course, or one that needs none, before students can pick it.
        </p>
      </section>

      <section className="bg-panel border-2 border-line shadow-lux p-5 space-y-4" aria-labelledby="schools-title">
        <h3 id="schools-title" className="m-0 pb-3 border-b-2 border-line flex items-center justify-between text-xs sm:text-sm font-black uppercase tracking-wider text-ink">
          <span className="flex items-center gap-2"><Building className="w-4 h-4 text-gold" /> Schools</span>
          <span className="font-mono text-[10px] bg-obsidian text-gold px-2 py-0.5 font-bold">
            {organizations.filter((school) => school.is_active !== false).length} active · {organizations.length} total
          </span>
        </h3>

        {todayIds.length > 0 && (
          <p role="status" className="m-0 border border-gold bg-gold-wash px-3 py-2 font-sans text-xs text-ink">
            The kiosk is set to <b>{organizations.filter((school) => todayIds.includes(school.id)).map((school) => school.code || school.name).join(', ') || 'a school that no longer exists'}</b> only.
            Change it in Client Types &amp; Sessions.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 flex-1">
            <span className="sr-only">Search schools by name or code</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
            <input type="search" value={schoolPager.query} onChange={(event) => schoolPager.setQuery(event.target.value)}
              placeholder="Search name or code" className={`${field} pl-9`} />
          </label>
          <ViewButton label={layout === 'list' ? 'Card view' : 'List view'} icon={layout === 'list' ? LayoutGrid : List} onClick={toggleLayout} />
          <NewButton label="New school" onClick={() => setAdding(true)} />
        </div>

        {organizations.length === 0 && (
          <p className="m-0 border border-dashed border-line p-6 text-center font-sans text-neutral-600">No schools yet. Press New school.</p>
        )}
        {layout === 'list' && schoolPager.items.length > 0 && (
          <div className={`border-2 border-line ${listGrid}`}>
            <div aria-hidden="true" className={`hidden xl:grid ${listRow} border-b-2 border-line px-3 py-2 text-center text-[10px] font-black uppercase tracking-wider text-neutral-600`}>
              <span className="col-span-3">School</span><span className="col-span-3">Levels</span><span>Status</span><span>Actions</span>
            </div>
            <ul className={`m-0 list-none divide-y divide-line p-0 xl:grid ${listRow}`}>
              {schoolPager.items.map((school) => (
                <li key={school.id} className={`flex flex-col gap-2 p-3 xl:grid ${listRow} ${tone(school)}`}>
                  <div className="min-w-0 xl:col-start-2">{nameOf(school)}</div>
                  <div className="min-w-0 xl:col-start-5">{levelChips(school)}</div>
                  <span className="xl:col-start-7 xl:text-center">{statusButton(school)}</span>
                  <span className="flex flex-wrap items-center gap-2 xl:justify-end">
                    {setupButton(school, '')}
                    {recordButtons(school)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {layout === 'cards' && (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {schoolPager.items.map((school) => (
              <article key={school.id} className={`flex flex-col gap-3 border-2 border-line p-4 ${tone(school)}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  {nameOf(school)}
                  <div className="flex flex-wrap items-center gap-2">
                    {statusButton(school)}
                    {recordButtons(school)}
                  </div>
                </div>
                {levelChips(school)}
                {setupButton(school, 'mt-auto')}
              </article>
            ))}
          </div>
        )}
        <ListPager pager={schoolPager} noun="schools" />
      </section>

      {openSchool && (
        <SchoolCoursesModal key={openSchool.id} school={openSchool} levels={levels} courses={courses} schoolCourses={schoolCourses}
          courseCatalogStatus={courseCatalogStatus} onAddCourse={onAddCourse} onUpdateCourse={onUpdateCourse}
          onRemoveCourse={onRemoveCourse} onRemoveLevel={onRemoveLevel}
          onAddLevel={onAddLevel} onSetLevel={onSetLevel} onSetSections={onSetSections} onClose={() => setOpenSchoolId(null)} />
      )}

      {offerSchool && (
        <SchoolOfferModal school={offerSchool} levels={levels} onClose={() => setOfferSchoolId(null)}
          onNewPackage={() => {
            // Packages & Add-ons opens its builder with this school filled in (and the level, when it has only one).
            const kinds = levelKindsOf(levels.filter((level) => level.organization === offerSchool.id));
            try { sessionStorage.setItem(NEW_PACKAGE_FOR, JSON.stringify({ school: offerSchool.id, levels: kinds.length === 1 ? [kinds[0].key] : [] })); } catch { /* the builder just opens empty */ }
            setOfferSchoolId(null);
            onOpenCatalog();
          }} />
      )}

      {adding && (
        <Modal title="New school" subtitle="Its levels and courses open next." icon={Building} size="md" busy={saving} onClose={() => setAdding(false)}
          footer={<>
            <button type="button" onClick={() => setAdding(false)} disabled={saving} className="btn-tactile min-h-10 border border-line px-4 text-xs font-black uppercase cursor-pointer">Cancel</button>
            <button type="submit" form="new-school-form" disabled={saving || !newOrgName.trim()}
              className="btn-tactile min-h-10 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-40">{saving ? 'Adding…' : 'Add school'}</button>
          </>}>
          <form id="new-school-form" onSubmit={(event) => void handleRegisterSchool(event)} className="space-y-3 text-ink">
            <label className="block text-[10px] font-black uppercase">
              School name<span className="text-red-600"> *</span>
              <input type="text" required autoFocus placeholder="e.g. University of San Carlos" value={newOrgName}
                onChange={(e) => onNewOrgNameChange(e.target.value)} className={`${field} mt-1 font-semibold`} />
            </label>
            <label className="block text-[10px] font-black uppercase">
              Short code <span className="font-normal normal-case text-neutral-500">(optional)</span>
              <input type="text" placeholder="e.g. USC" value={newOrgCode}
                onChange={(e) => onNewOrgCodeChange(e.target.value)} className={`${field} mt-1 font-mono font-bold uppercase`} />
            </label>
          </form>
        </Modal>
      )}

      {editingOrg && (
        <Modal title="Edit school" subtitle={editingOrg.name} icon={Building} size="md" onClose={() => setEditingOrgId(null)}
          footer={<>
            <button type="button" onClick={() => setEditingOrgId(null)} className="btn-tactile min-h-10 border border-line px-4 text-xs font-black uppercase cursor-pointer">Cancel</button>
            <button type="button" onClick={() => void handleSaveOrgEdit()} disabled={!editOrgName.trim()}
              className="btn-tactile min-h-10 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-40">Save</button>
          </>}>
          <div className="space-y-3 text-ink">
            <label className="block text-[10px] font-black uppercase">
              School name<span className="text-red-600"> *</span>
              <input type="text" value={editOrgName} onChange={(e) => setEditOrgName(e.target.value)} className={`${field} mt-1 font-bold`} />
            </label>
            <label className="block text-[10px] font-black uppercase">
              Short code
              <input type="text" value={editOrgCode} onChange={(e) => setEditOrgCode(e.target.value)} className={`${field} mt-1 font-mono font-bold uppercase`} />
            </label>
            <label className="flex items-start gap-2 text-[11px] font-bold text-ink cursor-pointer font-sans">
              <input type="checkbox" checked={editOrgOwnOnly} onChange={(e) => setEditOrgOwnOnly(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[var(--color-gold)]" />
              <span>
                This school offers only its own packages
                <span className="block font-normal text-neutral-500">General packages are hidden from its students. Make its packages first, with “Which schools get this package?”. Add-ons are not affected.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-[11px] font-bold text-ink cursor-pointer font-sans">
              <input type="checkbox" checked={editOrgAskLook} onChange={(e) => setEditOrgAskLook(e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-[var(--color-gold)]" />
              <span>
                Ask this school’s students their preferred makeup look at the kiosk
                <span className="block font-normal text-neutral-500">Only when the package includes makeup / grooming, and the question is on in Client Types &amp; Sessions.</span>
              </span>
            </label>
          </div>
        </Modal>
      )}

      <ConfirmModal
        isOpen={deleting !== null}
        title={`Delete ${deleting?.name ?? 'school'}`}
        message={`Delete "${deleting?.name}" (${deleting?.code || 'no code'})? It is removed from the system. A school with job orders or roster entries can’t be deleted. To only hide it from the kiosk, click Active to archive it instead.`}
        confirmText="Delete school"
        isDestructive
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await onDeleteOrg(deleting.id);
            toast.success(`School "${deleting.name}" deleted.`);
          } catch (err: unknown) {
            toast.error(err instanceof Error ? err.message : 'Could not delete the school.');
          }
        }}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
};
