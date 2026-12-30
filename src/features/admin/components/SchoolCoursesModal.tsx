import React, { useState } from 'react';
import { BookOpen, GraduationCap, Plus, X } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { RecordActionButton, recordActionGroup } from '../../../components/common/RecordActionButton';
import { useToast } from '../../../context/ToastContext';
import type { AssignSchoolCourse, Course, Level, Organization, SchoolCourse } from '../../../types';
import { ALL_COURSES, catalogForLevel, STANDARD_LEVELS } from '../../../constants/courseCatalog';
import { CourseAutocomplete } from './CourseAutocomplete';
import { CourseQuickAdd, type QuickAddChoice } from './CourseQuickAdd';
import { parseSectionList, SECTION_MAX, sectionProblem } from '../../../utils/sections';
import { levelNoun } from '../../../utils/levelNoun';
import { levelKey, sameLevel } from '../../../utils/levelKinds';
import { LevelSections } from './LevelSections';

const catalogKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
const tidy = (value: string) => value.trim().replace(/\s+/g, ' ');
/** "grades" for Elementary, "strands" for Senior High, "courses" for College… */
const courseWord = (levelName: string, count = 2) => levelNoun(levelName) + (count === 1 ? '' : 's');

interface SchoolCoursesModalProps {
  school: Organization;
  levels: Level[];
  courses: Course[];
  schoolCourses: SchoolCourse[];
  courseCatalogStatus: 'loading' | 'ready' | 'error';
  onAddCourse: (assignment: AssignSchoolCourse) => Promise<void>;
  onUpdateCourse: (id: string, name: string, code: string) => Promise<void>;
  onRemoveCourse: (assignmentId: string) => Promise<void>;
  onRemoveLevel: (levelId: string) => Promise<void>;
  /** The sections of a course here (the kiosk lists them; FOR EDITS files clients by them). */
  onSetSections: (assignmentId: string, sections: string[]) => Promise<void>;
  /** Adds a level with no courses, and returns its id. */
  onAddLevel: (schoolId: string, name: string) => Promise<string>;
  onSetLevel: (levelId: string, changes: { name?: string; noCourse?: boolean; sections?: string[] }) => Promise<void>;
  onClose: () => void;
}

/**
 * One school's levels and courses, in plain steps: pick (or add) a level on the left, then add the
 * courses / strands students of that level can choose at the kiosk. A new level is saved with its
 * first course (a level with nothing to pick would only confuse students at the kiosk).
 */
export const SchoolCoursesModal: React.FC<SchoolCoursesModalProps> = ({
  school, levels, courses, schoolCourses, courseCatalogStatus, onAddCourse, onUpdateCourse, onRemoveCourse, onRemoveLevel, onSetSections, onAddLevel, onSetLevel, onClose,
}) => {
  const { toast } = useToast();
  const schoolLevels = levels.filter((level) => level.organization === school.id)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
  const coursesById = new Map(courses.map((course) => [course.id, course]));
  const assigned = schoolCourses.flatMap((assignment) => {
    const course = coursesById.get(assignment.course_id);
    return assignment.school_id === school.id && course ? [{ assignment, course }] : [];
  });
  const countFor = (levelId: string) => assigned.filter(({ assignment }) => assignment.level === levelId).length;

  // The level being worked on: one of the school's levels (by id), or a new one by name (saved with its first course).
  const [active, setActive] = useState<{ id?: string; name: string } | null>(() =>
    schoolLevels[0] ? { id: schoolLevels[0].id, name: schoolLevels[0].name } : null);
  const [picking, setPicking] = useState(schoolLevels.length === 0);
  const [otherName, setOtherName] = useState('');
  // A new level becomes a real one once its first course is saved: follow it by name.
  const activeLevel = active
    ? schoolLevels.find((level) => level.id === active.id) ?? schoolLevels.find((level) => catalogKey(level.name) === catalogKey(active.name))
    : undefined;
  const activeName = activeLevel?.name ?? active?.name ?? '';
  const isNewLevel = Boolean(active) && !activeLevel;

  // Level names to offer: the usual ones, plus names other schools use, minus this school's.
  const taken = new Set(schoolLevels.map((level) => catalogKey(level.name)));
  const suggestions: string[] = [];
  for (const name of [...STANDARD_LEVELS, ...levels.map((level) => level.name)]) {
    const key = catalogKey(name);
    if (!taken.has(key) && !schoolLevels.some((level) => sameLevel(level.name, name)) && !suggestions.some((item) => catalogKey(item) === key)) suggestions.push(tidy(name));
  }
  const chooseNewLevel = (name: string) => {
    const clean = tidy(name);
    if (!clean) return;
    const existing = schoolLevels.find((level) => catalogKey(level.name) === catalogKey(clean))
      ?? schoolLevels.find((level) => sameLevel(level.name, clean));
    if (existing && catalogKey(existing.name) !== catalogKey(clean)) toast.info(`${clean} is this school’s ${existing.name} level.`);
    setPicking(false);
    setOtherName('');
    if (existing) setActive({ id: existing.id, name: existing.name });
    else setActive({ name: clean });
  };
  // A level whose students pick only a section is saved at once: there is no first course to save it with.
  const addFreeLevel = async (name: string) => {
    try {
      const id = await onAddLevel(school.id, name);
      setActive({ id, name });
      toast.success(`${name} added to ${school.code || school.name}. Its students pick only a section.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not add the level.');
    }
  };
  const free = !!activeLevel?.no_course;
  const [newName, setNewName] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const renameLevel = async () => {
    const next = tidy(newName ?? '');
    if (!activeLevel || !next) return;
    setRenaming(true);
    try {
      await onSetLevel(activeLevel.id, { name: next });
      setActive({ id: activeLevel.id, name: next });
      setNewName(null);
      toast.success(`${activeLevel.name} is now ${next}.`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not rename the level.');
    } finally {
      setRenaming(false);
    }
  };
  const [switching, setSwitching] = useState(false);
  // "Students pick a course / strand / grade": off for a new level saves it at once, with none.
  const setPicksCourse = async (picks: boolean) => {
    setSwitching(true);
    try {
      if (activeLevel) await onSetLevel(activeLevel.id, { noCourse: !picks });
      else if (!picks) await addFreeLevel(activeName);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not change the level.');
    } finally {
      setSwitching(false);
    }
  };

  // Which courses may be added to this level (a course already used at another level of any school
  // of another kind stays with that kind; College / Tertiary or SHS / Grade 12 are one, as on the server).
  const levelKindById = new Map(levels.map((level) => [level.id, levelKey(level.name)]));
  const activeKey = catalogKey(activeName);
  const usedIds = new Set<string>();
  const eligible = new Set<string>();
  for (const assignment of schoolCourses) {
    usedIds.add(assignment.course_id);
    if (levelKindById.get(assignment.level) === levelKey(activeName)) eligible.add(assignment.course_id);
  }
  // A course no school uses that belongs to another level's list (a "Grade 6" left from Elementary)
  // is not offered here: students of this level would see it at the kiosk.
  const ownNames = new Set(catalogForLevel(activeName).map((item) => catalogKey(item.name)));
  const listedNames = new Set(ALL_COURSES.map((item) => catalogKey(item.name)));
  const searchable = courses.filter((course) => eligible.has(course.id)
    || (!usedIds.has(course.id) && (ownNames.has(catalogKey(course.name)) || !listedNames.has(catalogKey(course.name)))));
  const levelCourses = activeLevel ? assigned.filter(({ assignment }) => assignment.level === activeLevel.id) : [];
  const target = activeLevel ? { levelId: activeLevel.id } : { levelName: activeName };

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [chosenId, setChosenId] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  // Which side of step 2 shows, chosen afresh for each level: what it offers, or the list to add from
  // (a level with nothing yet starts there). It then stays put while courses are added.
  const [view, setView] = useState<{ level: string; tab: 'offered' | 'add' }>({ level: '', tab: 'add' });
  if (view.level !== activeKey) setView({ level: activeKey, tab: levelCourses.length ? 'offered' : 'add' });
  const [editing, setEditing] = useState<Course | null>(null);
  const [editName, setEditName] = useState('');
  const [editCode, setEditCode] = useState('');
  const [removingLevel, setRemovingLevel] = useState(false);
  const [removing, setRemoving] = useState<{ course: Course; assignmentId: string } | null>(null);
  // Sections of one course: typed as "4A, 4B, 4C" or one per line.
  const [sectionsOf, setSectionsOf] = useState<{ course: Course; assignment: SchoolCourse } | null>(null);
  const [sectionsText, setSectionsText] = useState('');
  const [savingSections, setSavingSections] = useState(false);
  const sectionList = parseSectionList(sectionsText);
  const tooLong = sectionList.find((section) => sectionProblem(section, []) !== '');
  const saveSections = async () => {
    if (!sectionsOf || tooLong) return;
    setSavingSections(true);
    try {
      await onSetSections(sectionsOf.assignment.id, sectionList);
      toast.success(sectionList.length
        ? `${sectionsOf.course.code || sectionsOf.course.name}: ${sectionList.length} section${sectionList.length === 1 ? '' : 's'} saved.`
        : `${sectionsOf.course.code || sectionsOf.course.name}: sections cleared. Clients type their section.`);
      setSectionsOf(null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not save the sections.');
    } finally {
      setSavingSections(false);
    }
  };

  const added = (label: string) => {
    toast.success(isNewLevel
      ? `${label} added. ${activeName} is now a level at ${school.code || school.name}, and students can pick it at the kiosk.`
      : `${label} added to ${activeName}.`);
  };

  const quickAdd = async ({ courseId, name: courseName, code: courseCode }: QuickAddChoice) => {
    if (!activeName) return;
    try {
      await onAddCourse({ schoolId: school.id, ...target, name: courseName, code: courseCode, courseId });
      added(courseCode || courseName);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not add the course.');
    }
  };

  // Grades and kinder levels are a short fixed set: added in one tap, with one message.
  const addAll = async (choices: QuickAddChoice[]) => {
    let done = 0;
    try {
      for (const choice of choices) {
        await onAddCourse({ schoolId: school.id, ...target, name: choice.name, code: choice.code, courseId: choice.courseId });
        done += 1;
      }
      added(`${done} ${courseWord(activeName, done)}`);
    } catch (err: unknown) {
      toast.error(`${done} added. ${err instanceof Error ? err.message : 'Could not add the rest.'}`);
    }
  };

  const openCreate = (search: string) => {
    // One short word reads as a code ("BSHRM"); anything else as the name.
    const isCode = /^[a-z0-9-]{2,12}$/i.test(search) && (search === search.toUpperCase() || search.length <= 6);
    setName(isCode ? '' : search);
    setCode(isCode ? search.toUpperCase() : '');
    setChosenId(undefined);
    setCreating(true);
    // Start in the field still to be typed.
    requestAnimationFrame(() => document.getElementById(isCode || !search ? 'new-course-name' : 'new-course-code')?.focus());
  };

  const createCourse = async (another: boolean) => {
    if (adding || !activeName) return;
    const cleanName = name.trim();
    const cleanCode = code.trim();
    if (!cleanName || (!cleanCode && !chosenId)) {
      toast.error('Type the full name and its short code (acronym), or pick one from the suggestions.');
      return;
    }
    setAdding(true);
    try {
      await onAddCourse({ schoolId: school.id, ...target, name: cleanName, code: cleanCode, courseId: chosenId });
      added(cleanCode || cleanName);
      setName(''); setCode(''); setChosenId(undefined);
      if (another) document.getElementById('new-course-name')?.focus();
      else setCreating(false);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not add the course.');
    } finally {
      setAdding(false);
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    try {
      await onUpdateCourse(editing.id, editName, editCode);
      toast.success(`"${editName}" saved.`);
      setEditing(null);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not save the course.');
    }
  };

  const word = courseWord(activeName);
  const wordLabel = word[0].toUpperCase() + word.slice(1);
  const fixedSet = ['grade', 'kinder level'].includes(levelNoun(activeName));
  const step = 'flex size-6 shrink-0 items-center justify-center bg-gold font-mono text-[11px] font-black text-on-gold';

  return (
    <Modal title={`${school.name} · Levels & ${courseWord('', 2)}`} subtitle={school.code ? `School code ${school.code}` : undefined}
      icon={GraduationCap} size="xl" fixedHeight onClose={onClose}
      footer={<button type="button" onClick={onClose} className="btn-tactile min-h-11 bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold cursor-pointer">Done</button>}>
      <div className="grid gap-5 font-sans text-xs lg:h-full lg:grid-cols-[16rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        {/* Step 1: the level */}
        <section aria-labelledby="levels-title" className="space-y-2 lg:min-h-0 lg:overflow-y-auto">
          <h4 id="levels-title" className="m-0 flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-ink">
            <span className={step}>1</span> Choose a level
          </h4>
          <p className="m-0 text-[11px] text-neutral-600">The groups of students at this school, e.g. College or Senior High School.</p>
          <div role="tablist" aria-label="Levels" className="flex flex-col gap-1.5">
            {schoolLevels.map((level) => {
              const count = countFor(level.id);
              const selected = activeLevel?.id === level.id;
              return (
                <button key={level.id} type="button" role="tab" aria-selected={selected}
                  onClick={() => { setActive({ id: level.id, name: level.name }); setPicking(false); }}
                  className={`btn-tactile flex min-h-11 items-center justify-between gap-2 border-2 px-3 text-left cursor-pointer ${selected ? 'border-gold bg-gold-wash' : 'border-line bg-canvas hover:border-gold'}`}>
                  <span className="font-black uppercase text-ink">{level.name}</span>
                  <span className={`font-mono text-[10px] ${count || level.no_course ? 'text-gold-soft' : 'font-bold text-red-700'}`}>
                    {level.no_course ? 'section only' : count ? `${count} ${courseWord(level.name, count)}` : `no ${courseWord(level.name)}`}
                  </span>
                </button>
              );
            })}
            {isNewLevel && (
              <button type="button" role="tab" aria-selected="true"
                className="flex min-h-11 items-center justify-between gap-2 border-2 border-dashed border-gold bg-gold-wash px-3 text-left">
                <span className="font-black uppercase text-ink">{activeName}</span>
                <span className="font-mono text-[10px] font-bold text-amber-800">new · not saved yet</span>
              </button>
            )}
          </div>
          {!picking ? (
            <button type="button" onClick={() => setPicking(true)}
              className="btn-tactile inline-flex min-h-10 w-full items-center justify-center gap-1.5 border border-dashed border-gold px-3 text-[11px] font-black uppercase text-gold-soft cursor-pointer">
              <Plus className="size-4" aria-hidden="true" /> Add a level
            </button>
          ) : (
            <div className="space-y-2 border border-gold bg-canvas p-2.5">
              <p className="m-0 flex items-center justify-between text-[11px] font-black uppercase">
                Which level?
                {schoolLevels.length > 0 && (
                  <button type="button" onClick={() => setPicking(false)} aria-label="Close" className="cursor-pointer text-neutral-500"><X className="size-4" /></button>
                )}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((suggestion) => (
                  <button key={suggestion} type="button" onClick={() => chooseNewLevel(suggestion)}
                    className="btn-tactile min-h-9 border border-line bg-panel px-2.5 text-[11px] font-bold cursor-pointer hover:border-gold">
                    {suggestion}
                  </button>
                ))}
              </div>
              <form className="flex gap-1.5" onSubmit={(event) => { event.preventDefault(); chooseNewLevel(otherName); }}>
                <input value={otherName} onChange={(event) => setOtherName(event.target.value)} maxLength={60}
                  placeholder="Another level, e.g. Masteral" aria-label="Name of another level"
                  className="min-h-9 min-w-0 flex-1 border border-neutral-400 bg-panel px-2 text-xs" />
                <button type="submit" disabled={!otherName.trim()} className="btn-tactile min-h-9 bg-obsidian px-3 text-[10px] font-black uppercase text-gold cursor-pointer disabled:opacity-40">Use</button>
              </form>
            </div>
          )}
          <p className="m-0 text-[10px] leading-snug text-neutral-500">
            A level shows at the kiosk once it has something to pick (a course, strand or grade), or asks only the section. To take only College or only Senior High at the kiosk,
            use Client Types &amp; Sessions → School levels at the kiosk.
          </p>
        </section>

        {/* Step 2: its courses */}
        <section aria-labelledby="courses-title" className="flex min-w-0 flex-col gap-3 lg:min-h-0">
          {!active ? (
            <p className="m-0 border border-dashed border-line p-6 text-center text-neutral-600">Add this school’s first level on the left (e.g. College).</p>
          ) : (<>
            <div>
              <h4 id="courses-title" className="m-0 flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-ink">
                <span className={step}>2</span> {free ? 'Sections of' : `${wordLabel} for`} {activeName}
                {activeLevel && (<>
                  <button type="button" onClick={() => setNewName(activeLevel.name)}
                    className="btn-tactile ml-auto min-h-8 border border-line px-2.5 text-[10px] font-black uppercase cursor-pointer">
                    Rename level
                  </button>
                  <button type="button" onClick={() => setRemovingLevel(true)}
                    className="btn-tactile min-h-8 border border-red-600 px-2.5 text-[10px] font-black uppercase text-red-700 cursor-pointer">
                    Remove level
                  </button>
                </>)}
              </h4>
              <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11px] font-bold text-ink">
                <input type="checkbox" className="size-4 accent-gold" checked={!free}
                  disabled={switching || (!free && levelCourses.length > 0)}
                  onChange={(event) => void setPicksCourse(event.target.checked)} />
                Students pick a {courseWord(activeName, 1)}
                {!free && levelCourses.length > 0 && (
                  <span className="font-normal text-neutral-600">(remove its {word} to turn this off)</span>
                )}
              </label>
              {isNewLevel && (
                <p className="m-0 mt-1.5 border border-amber-400 bg-amber-50 p-2 text-[11px] text-amber-900">
                  <b>{activeName}</b> is saved as a level of this school when you add its first {courseWord(activeName, 1)} below.
                </p>
              )}
            </div>
            {free && activeLevel ? (
              <LevelSections key={activeLevel.id} name={activeName} sections={activeLevel.sections ?? []}
                onSave={(sections) => onSetLevel(activeLevel.id, { sections })} />
            ) : (<>
            <div role="group" aria-label={`${word} of ${activeName}`} className="flex flex-wrap gap-2">
              {([['offered', `Offered here (${levelCourses.length})`], ['add', `Add ${word}`]] as const).map(([tab, label]) => (
                <button key={tab} type="button" aria-pressed={view.tab === tab} onClick={() => setView({ level: activeKey, tab })}
                  className={`btn-tactile min-h-10 cursor-pointer border px-3 text-[11px] font-black uppercase tracking-wide ${
                    view.tab === tab ? 'border-gold bg-gold-wash text-ink' : 'border-line bg-panel text-neutral-600 hover:border-gold'}`}>
                  {label}
                </button>
              ))}
            </div>
            {view.tab === 'offered' && (levelCourses.length > 0 ? (
              <ul className="m-0 grid list-none content-start gap-1.5 p-0 sm:grid-cols-2 lg:min-h-0 lg:overflow-y-auto">
                {levelCourses.map(({ assignment, course }) => (
                  <li key={assignment.id} className="flex items-start justify-between gap-2 border border-line bg-canvas p-2">
                    <span className="min-w-0 wrap-anywhere">
                      {course.code && <b className="mr-1.5 font-mono text-gold-soft">{course.code}</b>}
                      <span className="font-semibold text-ink">{course.name}</span>
                      <button type="button"
                        onClick={() => { setSectionsOf({ course, assignment }); setSectionsText((assignment.sections ?? []).join(', ')); }}
                        className={`mt-1 block text-left text-[10px] font-bold underline cursor-pointer ${assignment.sections?.length ? 'text-neutral-600' : 'text-red-600'}`}>
                        {assignment.sections?.length
                          ? `Sections: ${assignment.sections.join(', ')}`
                          : 'No sections yet · add them'}
                      </button>
                    </span>
                    <span className={recordActionGroup}>
                      <RecordActionButton variant="edit" recordName={course.name}
                        onClick={() => { setEditing(course); setEditName(course.name); setEditCode(course.code ?? ''); }} />
                      <RecordActionButton variant="delete" recordName={`${course.name} from ${activeName}`}
                        onClick={() => setRemoving({ course, assignmentId: assignment.id })} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="m-0 border border-dashed border-line p-6 text-center text-neutral-600">
                {activeName} has no {courseWord(activeName)} yet. Add them under “Add {courseWord(activeName)}”.
              </p>
            ))}

            {view.tab === 'add' && (
              <CourseQuickAdd
                key={activeKey}
                catalog={catalogForLevel(activeName)}
                courses={courses}
                availableIds={new Set(searchable.map((course) => course.id))}
                addedIds={new Set(levelCourses.map(({ course }) => course.id))}
                disabled={courseCatalogStatus !== 'ready'}
                onAdd={quickAdd}
                onAddAll={fixedSet ? addAll : undefined}
                onCreate={openCreate}
                word={courseWord(activeName, 1)}
              />
            )}
            </>)}
          </>)}
        </section>
      </div>

      {newName !== null && activeLevel && (
        <Modal title={`Rename ${activeLevel.name}`} subtitle={school.code || school.name} icon={GraduationCap} size="md"
          busy={renaming} onClose={() => setNewName(null)}
          footer={<>
            <button type="button" onClick={() => setNewName(null)} className="btn-tactile min-h-10 border border-line px-4 text-xs font-black uppercase cursor-pointer">Cancel</button>
            <button type="submit" form="rename-level-form" disabled={renaming || !newName.trim()}
              className="btn-tactile min-h-10 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-40">
              {renaming ? 'Saving…' : 'Rename'}
            </button>
          </>}>
          <form id="rename-level-form" onSubmit={(event) => { event.preventDefault(); void renameLevel(); }} className="space-y-3 font-sans text-xs">
            <label className="block text-[11px] font-black uppercase">Level name
              <input value={newName} onChange={(event) => setNewName(event.target.value)} maxLength={60} autoFocus
                className="mt-1 block min-h-10 w-full border border-neutral-400 bg-panel px-2 text-sm normal-case" />
            </label>
            <p className="m-0 text-[11px] text-neutral-600">Its {courseWord(activeName)} and job orders stay with it.</p>
            {newName.trim() && levelKey(newName) !== levelKey(activeLevel.name) && (
              <p role="alert" className="m-0 border border-amber-400 bg-amber-50 p-2 text-[11px] text-amber-900">
                StudioFlow treats “{tidy(newName)}” as a different level from “{activeLevel.name}”. Packages and add-ons limited to
                {' '}{activeLevel.name} will no longer reach these students: check them in Packages &amp; Add-ons.
              </p>
            )}
          </form>
        </Modal>
      )}
      {creating && (
        <Modal title={`New ${courseWord(activeName, 1)}`} subtitle={`${activeName} · ${school.code || school.name}`} icon={BookOpen} size="md"
          busy={adding} onClose={() => setCreating(false)}
          footer={<>
            <button type="button" onClick={() => void createCourse(true)} disabled={adding || !name.trim()}
              className="btn-tactile min-h-11 border border-line px-4 text-xs font-black uppercase cursor-pointer disabled:opacity-40">Save and add another</button>
            <button type="submit" form="new-course-form" disabled={adding || !name.trim()}
              className="btn-tactile min-h-11 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-40">
              {adding ? 'Adding…' : `Add to ${activeName}`}
            </button>
          </>}>
          {/* Tall enough for the suggestions that drop under a field. */}
          <form id="new-course-form" onSubmit={(event) => { event.preventDefault(); void createCourse(false); }} className="min-h-72 space-y-3 font-sans text-xs">
            <p className="m-0 text-[11px] text-neutral-600">
              The full name and its short code, e.g. {fixedSet ? '“Grade 1” and “G1”' : '“Bachelor of Science in Hotel and Restaurant Management” and “BSHRM”'}.
            </p>
            <CourseAutocomplete field="name" value={name} courses={searchable} status={courseCatalogStatus}
              onChange={(value) => { setChosenId(undefined); setName(value); }}
              onSelect={(course) => { setName(course.name); setCode(course.code ?? ''); setChosenId(course.id); }} />
            <CourseAutocomplete field="code" value={code} courses={searchable} status={courseCatalogStatus}
              onChange={(value) => { setChosenId(undefined); setCode(value); }}
              onSelect={(course) => { setName(course.name); setCode(course.code ?? ''); setChosenId(course.id); }} />
          </form>
        </Modal>
      )}
      {editing && (
        <Modal title={`Edit ${courseWord(activeName, 1)}`} subtitle={editing.name} icon={BookOpen} size="md" onClose={() => setEditing(null)}
          footer={<>
            <button type="button" onClick={() => setEditing(null)} className="btn-tactile min-h-10 border border-line px-4 text-xs font-black uppercase cursor-pointer">Cancel</button>
            <button type="button" onClick={() => void saveEdit()} disabled={!editName.trim()} className="btn-tactile min-h-10 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-40">Save</button>
          </>}>
          <div className="space-y-3 font-sans text-xs">
            <p className="m-0 text-[11px] text-neutral-600">This changes the name everywhere it is used, at every school.</p>
            <label className="block text-[11px] font-black uppercase">Full name<span className="text-red-600"> *</span>
              <input value={editName} onChange={(event) => setEditName(event.target.value)} className="mt-1 block min-h-10 w-full border border-neutral-400 bg-panel px-2 text-sm normal-case" />
            </label>
            <label className="block text-[11px] font-black uppercase">Short code (acronym)
              <input value={editCode} onChange={(event) => setEditCode(event.target.value)} className="mt-1 block min-h-10 w-full border border-neutral-400 bg-panel px-2 font-mono text-sm uppercase" />
            </label>
          </div>
        </Modal>
      )}
      {sectionsOf && (
        <Modal title={`Sections of ${sectionsOf.course.code || sectionsOf.course.name}`} subtitle={`${activeName} · ${school.code || school.name}`}
          icon={BookOpen} size="md" busy={savingSections} onClose={() => setSectionsOf(null)}
          footer={<>
            <button type="button" onClick={() => setSectionsOf(null)} className="btn-tactile min-h-10 border border-line px-4 text-xs font-black uppercase cursor-pointer">Cancel</button>
            <button type="button" onClick={() => void saveSections()} disabled={savingSections || !!tooLong}
              className="btn-tactile min-h-10 bg-gold px-4 text-xs font-black uppercase text-on-gold cursor-pointer disabled:opacity-40">
              {savingSections ? 'Saving…' : 'Save sections'}
            </button>
          </>}>
          <div className="space-y-3 font-sans text-xs">
            <p className="m-0 text-[11px] text-neutral-600 leading-relaxed">
              Students of this {courseWord(activeName, 1)} pick their section from this list at the kiosk, so the photos sent
              to FOR EDITS are filed the same way: date › school › level › {courseWord(activeName, 1)} › section. With no sections, students type their own.
            </p>
            <label className="block text-[11px] font-black uppercase">Sections (separate with commas or new lines)
              <textarea value={sectionsText} rows={4} onChange={(event) => setSectionsText(event.target.value)}
                placeholder="4A, 4B, 4C" className="mt-1 block w-full border border-neutral-400 bg-panel p-2 font-mono text-sm uppercase" />
            </label>
            {sectionList.length > 0 && (
              <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Sections to save">
                {sectionList.map((section) => (
                  <li key={section} className="border border-gold px-2 py-0.5 font-mono text-[11px] font-bold text-ink">{section}</li>
                ))}
              </ul>
            )}
            {tooLong && (
              <p role="alert" className="m-0 text-[11px] font-bold text-red-600">
                "{tooLong}" can't be a section: keep it under {SECTION_MAX} characters, without {'< > : " / \\ | ? *'}
              </p>
            )}
          </div>
        </Modal>
      )}
      <ConfirmModal
        isOpen={removingLevel}
        title={`Remove ${activeName}`}
        message={`Remove the level "${activeName}" from ${school.name}? This also takes its ${levelCourses.length} ${courseWord(activeName, levelCourses.length)} off this school, and students can no longer pick them. The ${courseWord(activeName, 2)} stay in the catalog for other schools, and job orders that already have them keep them. It is refused if a job order or roster entry uses this level.`}
        confirmText="Remove level"
        isDestructive
        onConfirm={async () => {
          if (!activeLevel) return;
          try {
            await onRemoveLevel(activeLevel.id);
            toast.success(`${activeName} removed from ${school.code || school.name}.`);
            const next = schoolLevels.find((level) => level.id !== activeLevel.id);
            setActive(next ? { id: next.id, name: next.name } : null);
            setPicking(!next);
          } catch (err: unknown) {
            toast.error(err instanceof Error ? err.message : 'Could not remove the level.');
          }
        }}
        onClose={() => setRemovingLevel(false)}
      />
      <ConfirmModal
        isOpen={removing !== null}
        title={`Remove ${removing?.course.code || removing?.course.name || ''}`}
        message={`Remove "${removing?.course.name}" from ${activeName} at ${school.name}? Students of ${school.code || school.name} can no longer pick it. Job orders that already have it keep it.`}
        confirmText="Remove"
        isDestructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await onRemoveCourse(removing.assignmentId);
            toast.success(`${removing.course.code || removing.course.name} removed from ${activeName}.`);
          } catch (err: unknown) {
            toast.error(err instanceof Error ? err.message : 'Could not remove it.');
          }
        }}
        onClose={() => setRemoving(null)}
      />
    </Modal>
  );
};
