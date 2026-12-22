import { CopyPathButton } from '../../components/common/CopyPathButton';
import { DataFeedback } from '../../components/common/DataFeedback';
import { useRef, useState } from 'react';
import { Check, Columns2, FolderOutput, ImageOff, Images, Maximize2, StickyNote, Tags } from 'lucide-react';
import { ForEditsPanel } from '../edits/ForEditsPanel';
import { ChooserDayRecord } from './ChooserDayRecord';
import { ChooserGroupViewer } from './ChooserGroupViewer';
import { untagged, type ShotType } from '../camera/shotTypes';
import { ClientResponseError } from 'pocketbase';
import { pb } from '../../db/pocketbase';
import { useToast } from '../../context/ToastContext';
import { useWorkflowData, workflowApi, workflowError } from '../../hooks/useWorkflowData';
import { useAuthedImage } from '../../hooks/useAuthedImage';
import { studioDate } from '../../utils/studioDay';
import { formatQueueNumber } from '../../utils/formatters';
import { priorityDayLabel } from '../../utils/priority';
import { clampDay, useStudioCalendar } from '../../hooks/useStudioCalendar';
import { DataTable, tableActions, tableFilterControl, type DataTableColumn } from '../../components/common/DataTable';
import { TablePagination } from '../../components/common/TablePagination';
import { Modal } from '../../components/common/Modal';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import { SearchableSelect } from '../../components/common/SearchableSelect';
import { StationTabs } from './StationTabs';
import { PickByHandModal } from './PickByHandModal';
import { useClosePhotography } from './useClosePhotography';
import { stationButton, stationCard, StationLayout, StationStudentDetails, type StationStudent } from './StationLayout';

const availability = {
  available: 'Photos available',
  pending_shoot: 'Photography pending',
  empty: 'Waiting for supported photos',
  missing: 'Waiting for photo folder',
  unavailable: 'Photo folder unavailable',
  recovering: 'Photo transfer needs recovery',
};
const selectionStates = {
  awaiting: 'Awaiting selection',
  in_progress: 'Selection in progress',
  completed: 'Selection completed',
  needs_review: 'Selection needs review',
  recovering: 'Transfer paused',
  // Done with photos while the folder held none: they chose by hand, so they count as already picked.
  done_no_photos: 'Picked by hand · no photos',
};
interface ChooserStudent extends StationStudent {
  availability: keyof typeof availability;
  selectionState: keyof typeof selectionStates;
  selectedCount: number;
  unselectedCount: number;
  /** Still on the Photo Floor: new photos keep arriving (the Chooser marks the client done after Send to edits). */
  onFloor?: boolean;
  /** Recorded as picked by hand (no photos in the folder): why, who and when. */
  handPick?: { reason: string; byName: string; at: string };
}
interface Photo {
  id: string;
  name: string;
  group: string;
  selected: boolean;
  /** The chooser's note for the editor (selected photos only). */
  note?: string;
  /** Shot type code from the file name ('' = none). */
  type?: string;
  /** Its shape as shown (portrait shots are laid out side by side in View all). */
  w?: number;
  h?: number;
}
/** A photo already in FOR EDITS (sent before): picked; un-picking it brings it back to the client's folder. */
const isSent = (photo: Photo) => photo.group === 'sent';
interface Gallery {
  student: StationStudent;
  photos: Photo[];
  version: string;
  /** 0 = no limit (none set, or the DEV CON override is on). */
  limit: number;
  packageLimit?: number;
  limitOverride?: boolean;
  /** The shot type list, and the codes of the types the client's package includes. */
  types?: ShotType[];
  packageTypes?: string[];
  /** Still on the Photo Floor: new shots appear while the client chooses. */
  onFloor?: boolean;
}

interface PhotoGroup { code: string; name: string; inPackage: boolean; photos: Photo[] }

/** Photos by shot type: the package's types first (in list order), then the others, then untyped. */
function groupPhotos(gallery: Gallery): PhotoGroup[] {
  const list = gallery.types ?? [];
  const inPackage = new Set(gallery.packageTypes ?? []);
  const order = (code: string) => {
    const at = list.findIndex((type) => type.code === code);
    return (inPackage.has(code) ? 0 : 1_000_000) + (at < 0 ? 500_000 : at);
  };
  const byCode = new Map<string, Photo[]>();
  for (const photo of gallery.photos) {
    const code = photo.type ?? '';
    if (!byCode.has(code)) byCode.set(code, []);
    byCode.get(code)!.push(photo);
  }
  return [...byCode].map(([code, photos]) => ({
    code, photos, inPackage: inPackage.has(code), name: code ? list.find((type) => type.code === code)?.name ?? code : 'Other photos',
  })).sort((a, b) => (a.code ? 0 : 1) - (b.code ? 0 : 1) || order(a.code) - order(b.code));
}

/**
 * The same rules as checkTypes in pb_hooks/studio_photo_selection.js: with a limit, one photo per
 * type; each package type that has photos needs its pick until the limit is used up.
 */
function missingTypes(groups: PhotoGroup[], selected: Set<string>, limit: number) {
  if (!groups.some((group) => group.code)) return [];
  if (limit && selected.size >= limit) return [];
  return groups.filter((group) => group.inPackage && !group.photos.some((photo) => selected.has(photo.id)));
}

const NOTE_MAX = 500;
const notesOf = (gallery: Gallery) =>
  Object.fromEntries(gallery.photos.filter((photo) => photo.note).map((photo) => [photo.id, photo.note as string]));

type Done = 'not_selected' | 'selected' | '';
interface FilterSchool {
  id: string;
  name: string;
  walkin: boolean;
  clients: number;
  courses: { id: string; name: string; clients: number }[];
}
interface ChooserList {
  items: ChooserStudent[];
  hasMore: boolean;
  counts?: { all: number; selected: number; notSelected: number };
}

export function ChooserPage({ embedded = false }: { embedded?: boolean }) {
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [pages, setPages] = useState<Partial<Record<Done, number>>>({});
  const [filter, setFilter] = useState('');
  // Opens on the clients still to choose: the ones the chooser works through.
  const [done, setDone] = useState<Done>('not_selected');
  const [section, setSection] = useState<'clients' | 'edits'>('clients');
  // The client whose details are open in a popup (by id, so it shows the latest status).
  const [openId, setOpenId] = useState<string | null>(null);
  const page = pages[done] ?? 1;
  const [school, setSchool] = useState('');
  const [course, setCourse] = useState('');
  // Date created (studio day, Manila): all, today, yesterday or a picked date.
  const [dayMode, setDayMode] = useState<'' | 'today' | 'yesterday' | 'pick'>('');
  const [pickedDay, setPickedDay] = useState(() => studioDate());
  const calendar = useStudioCalendar();
  const { start: firstDay } = calendar;
  const day = dayMode === 'today' ? studioDate() : dayMode === 'yesterday' ? studioDate(1) : dayMode === 'pick' ? pickedDay : '';
  const [opening, setOpening] = useState(false);
  const [gallery, setGallery] = useState<Gallery>();
  const query = new URLSearchParams({ q: search.trim(), page: String(page), selection: filter, done, school, course, day });
  const { data, loading, refreshing, error, refresh } = useWorkflowData<ChooserList>(`/chooser?${query}`);
  const filters = useWorkflowData<{ schools: FilterSchool[] }>('/chooser-filters');
  // A client still on the floor who has all their photos: the Chooser closes the photography here too
  // (not only after Send to edits). Refused while a camera or a laptop still has shots of them; an
  // offline laptop may be passed over on purpose (useClosePhotography).
  const { close: closePhotography, closing, dialog: closeDialog } = useClosePhotography(refresh);
  // Done with photos for a client who has no photo in their folder: asked first, since it takes them off the Photo Floor.
  // Return to queue: a client done with photography goes back on the Photo Floor (a re-shoot, their picks stay).
  const [returnAsk, setReturnAsk] = useState<{ id: string; name: string } | null>(null);
  const [noShotsAsk, setNoShotsAsk] = useState<{ id: string; name: string; onFloor: boolean } | null>(null);
  const schools = filters.data?.schools ?? [];
  const chosenSchool = schools.find((item) => item.id === school);
  const filtered = !!(search.trim() || done !== 'not_selected' || school || course || filter || dayMode);
  const change = <T,>(setter: (value: T) => void) => (value: T) => { setter(value); setPages({}); };
  const clearFilters = () => {
    setSearch(''); setDone('not_selected'); setSchool(''); setCourse(''); setFilter(''); setDayMode(''); setPages({});
  };

  async function open(student: ChooserStudent) {
    setOpening(true);
    try {
      setGallery(await pb.send<Gallery>(`${workflowApi}/chooser/${student.id}/open`, { method: 'POST' }));
    } catch (error) {
      toast.error(workflowError(error));
      refresh();
    } finally {
      setOpening(false);
    }
  }

  function chooserActions(student: ChooserStudent) {
    return (
      <div className={tableActions + ' gap-2'}>
        <button className={stationButton + ' whitespace-nowrap'} type="button" disabled={opening || !['available', 'recovering'].includes(student.availability)}
          onClick={() => void open(student)}>
          {student.availability === 'recovering' ? 'Resume transfer' : 'Open photo selection'}
        </button>
        <CopyPathButton registrationId={student.id} className="min-h-10 px-3 text-[11px]" />
      </div>
    );
  }

  const columns: DataTableColumn<ChooserStudent>[] = [
    // The list comes in priority-number order (today first) from the server.
    { id: 'priority', width: 84, header: 'Priority', cell: (student) => <span className="whitespace-nowrap font-mono font-black">
      {formatQueueNumber(student.queueNumber)}
      {priorityDayLabel(student.queueDay) && <span className="block text-[9px] font-bold text-neutral-500">{priorityDayLabel(student.queueDay)}</span>}
    </span> },
    { id: 'job', width: 120, header: 'Job Order №', accessor: (student) => student.jobOrder, cellClassName: 'whitespace-nowrap font-mono font-bold' },
    { id: 'name', header: 'Client name', accessor: (student) => student.name, cellClassName: 'font-bold', minWidth: 120 },
    { id: 'school', minWidth: 150, header: 'School / Client type', cell: (student) => <>
      {student.school || '—'}{student.course && <span className="block text-neutral-600">{student.course}</span>}
    </> },
    { id: 'package', minWidth: 148, header: 'Package', accessor: (student) => student.packageName },
    { id: 'status', width: 166, header: 'Photo selection status', cell: (student) => (<>
      <span className={`inline-block border px-1.5 py-0.5 font-bold ${['completed', 'done_no_photos'].includes(student.selectionState) ? 'border-emerald-600/40 text-emerald-700' : 'border-line text-ink'}`}>
        {selectionStates[student.selectionState]}
      </span>
      {student.onFloor && (
        <span className="mt-1 block w-fit border border-amber-500 px-1.5 py-0.5 text-[10px] font-black uppercase text-amber-700">Still being shot</span>
      )}
    </>) },
    { id: 'actions', width: 324, header: 'Actions', cell: chooserActions },
  ];

  return (
    <StationLayout title="Photo Chooser" badge="Photo Selection" liveLabel="Live Status"
      description="Manage client photo selections and completed selections." refresh={refresh} embedded={embedded}>
      {gallery ? <PhotoGallery key={gallery.student.id} initial={gallery} close={() => {
        const id = gallery.student.id;
        setGallery(undefined); setOpenId(null);
        // Lift the "client is choosing" lock that opening set (a retake waits on it otherwise).
        pb.send(`${workflowApi}/chooser/${id}/close`, { method: 'POST' }).catch(() => undefined).finally(refresh);
      }} /> : <>
        {/* Photo selection, or For Edits: send the chosen photos to the editor (studio_edits.js). */}
        <div className="mb-3 flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Chooser sections" className="flex flex-wrap gap-2">
          {([['clients', 'Photo selection', Images], ['edits', 'For Edits', FolderOutput]] as const).map(([id, label, Icon]) => (
            <button key={id} type="button" role="tab" aria-selected={section === id} onClick={() => setSection(id)}
              className={`btn-tactile min-h-10 px-4 inline-flex items-center gap-2 border-2 text-xs font-black uppercase tracking-wider cursor-pointer ${section === id ? 'border-gold bg-gold-wash text-ink' : 'border-line bg-panel text-neutral-600'}`}>
              <Icon className="size-4" aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
        {/* The day record sits on the same row, at the far right. */}
        {section === 'clients' && <div className="ml-auto"><ChooserDayRecord /></div>}
        </div>
        {section === 'edits' ? <ForEditsPanel /> : (<>
        <StationTabs label="Photo selection views" active={done} onChange={setDone} tabs={[
          { id: 'not_selected', label: 'Not Yet Selected', count: data?.counts?.notSelected },
          { id: 'selected', label: 'Already Selected', count: data?.counts?.selected },
          { id: '', label: 'All Clients', count: data?.counts?.all },
        ]}>
          <DataTable label="Photo Chooser clients" rows={data?.items ?? []} columns={columns}
            getRowId={(student) => student.id} pagination={false} loading={loading} refreshing={refreshing} error={error} onRetry={refresh} loadingMessage="Looking up clients…"
            searching={Boolean(search.trim())}
            filtered={!!(school || course || filter || dayMode)}
            filteredEmptyMessage="No photographed clients match the current filters."
            emptyMessage={done === 'not_selected' ? 'No photographed clients are waiting for photo selection.'
              : done === 'selected' ? 'No completed photo selections.' : 'No photographed clients found.'}
            headerClassName="uppercase tracking-wide" tableClassName="min-w-[720px]" viewportClassName="min-h-44"
            onRowClick={(student) => setOpenId(student.id)}
            toolbar={
              <div className="space-y-2 p-2">
                {opening && <p role="status" className="text-sm text-neutral-600">Opening photo selection…</p>}
                {filters.error && <DataFeedback error="Could not load the school and course filters." onRetry={filters.refresh} />}
                {/* Search + school / course (advanced filter) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-end">
                  <label className="block sm:col-span-2 lg:col-span-4">
                    <span className="mb-1 block text-[11px] font-bold uppercase">Search all clients</span>
                    <input type="search" value={search} onChange={(event) => change(setSearch)(event.target.value)}
                      placeholder="Name, #priority, student ID, job order, school, course, company or session"
                      className={`${tableFilterControl} w-full`} />
                  </label>
                  <div className="block lg:col-span-3">
                    <label htmlFor="chooser-school" className="mb-1 block text-[11px] font-bold uppercase">School / client type</label>
                    <SearchableSelect id="chooser-school" className={`${tableFilterControl} w-full`} value={school} disabled={!filters.data}
                      placeholder={filters.loading ? 'Loading schools…' : 'All schools & clients'}
                      options={[{ value: '', label: 'All schools & clients' }, ...schools.map((item) => ({ value: item.id, label: `${item.name} (${item.clients})` }))]}
                      onChange={(next) => { setSchool(next); setCourse(''); setPages({}); }} />
                  </div>
                  <div className="block lg:col-span-2">
                    <label htmlFor="chooser-course" className="mb-1 block text-[11px] font-bold uppercase">{chosenSchool?.walkin ? 'Session' : 'Course'}</label>
                    <SearchableSelect id="chooser-course" className={`${tableFilterControl} w-full disabled:opacity-50`} value={course}
                      disabled={!chosenSchool} placeholder="Choose a school first"
                      options={chosenSchool ? [{ value: '', label: `All ${chosenSchool.walkin ? 'sessions' : 'courses'}` },
                        ...chosenSchool.courses.map((item) => ({ value: item.id, label: `${item.name} (${item.clients})` }))] : []}
                      onChange={change(setCourse)} />
                  </div>
                  <div className="block sm:col-span-2 lg:col-span-3">
                    <label htmlFor="chooser-day" className="mb-1 block text-[11px] font-bold uppercase">Job order created</label>
                    <div className="flex flex-wrap gap-2">
                      <select id="chooser-day" className={`${tableFilterControl} flex-1`} value={dayMode}
                        onChange={(event) => change(setDayMode)(event.target.value as typeof dayMode)}>
                        <option value="">All dates</option>
                        <option value="today">Today</option>
                        <option value="yesterday">Yesterday</option>
                        <option value="pick">Pick a date…</option>
                      </select>
                      {dayMode === 'pick' && (
                        <input type="date" aria-label="Date created" value={pickedDay} min={firstDay || undefined} max={studioDate()}
                          onChange={(event) => { if (event.target.value) change(setPickedDay)(clampDay(event.target.value, firstDay, studioDate())); }}
                          className={tableFilterControl} />
                      )}
                    </div>
                  </div>
                </div>
                {dayMode === 'pick' && <DataFeedback {...calendar} loadingMessage="Loading available dates…" />}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] text-neutral-600">
                    Showing clients with photos (also those still being shot){search.trim() ? ' that match the search' : ''}.
                    {day && ` Created ${dayMode === 'today' ? 'today' : dayMode === 'yesterday' ? 'yesterday' : 'on ' + day}.`}
                  </p>
                  <button type="button" className={stationButton} disabled={!filtered} onClick={clearFilters}>Clear filters</button>
                </div>

                {embedded && (
                  <label className="block max-w-xs">
                    <span className="mb-1 block text-[11px] font-bold uppercase">Exact selection status</span>
                    <select className={`${tableFilterControl} w-full`} value={filter}
                      onChange={(event) => change(setFilter)(event.target.value)}>
                      <option value="">Any status</option>
                      {Object.entries(selectionStates).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                )}
              </div>
            }
          />
            {(() => {
            const student = openId ? data?.items?.find((item) => item.id === openId) : undefined;
            return student && (
              <Modal title={student.name || 'Client'} subtitle={<>Photo selection · {selectionStates[student.selectionState]}</>}
                icon={Images} onClose={() => setOpenId(null)}>
                <div className="space-y-3 text-sm">
                <StationStudentDetails student={student} />
                <dl className="grid gap-2 sm:grid-cols-2">
                  <div><dt className="font-bold">Photography</dt><dd>{student.photographyComplete ? 'Completed' : student.onFloor ? 'Still being shot (photos keep arriving)' : 'Pending'}</dd></div>
                  <div><dt className="font-bold">Photo selection</dt><dd>{selectionStates[student.selectionState]}</dd></div>
                  <div><dt className="font-bold">Client repository</dt><dd>{availability[student.availability]}</dd></div>
                  {(student.availability === 'available' || student.availability === 'empty') && (
                    <div><dt className="font-bold">Selection progress</dt><dd>{student.selectedCount} selected · {student.unselectedCount} unselected</dd></div>
                  )}
                </dl>
                {chooserActions(student)}
                {student.onFloor && (
                  <button type="button" className={stationButton} disabled={closing} onClick={() => {
                    if (['empty', 'missing'].includes(student.availability)) setNoShotsAsk({ id: student.id, name: student.name, onFloor: true });
                    else void closePhotography(student.id, student.name);
                  }}
                    title="The client has all their photos: close the photography (they leave the Photo Floor)">
                    {closing ? 'Saving…' : 'Done with photos'}
                  </button>
                )}
                {/* Done with photography but nothing in the folder: the client picked by hand. */}
                {!student.onFloor && ['empty', 'missing'].includes(student.availability) && student.selectionState === 'awaiting' && (
                  <button type="button" className={stationButton} onClick={() => setNoShotsAsk({ id: student.id, name: student.name, onFloor: false })}
                    title="No photos in the folder: record that the client picked by hand, with the reason">
                    Picked by hand (no photos)
                  </button>
                )}
                {student.photographyComplete && (
                  <button type="button" className={stationButton} onClick={() => setReturnAsk({ id: student.id, name: student.name })}
                    title="Put the client back in the Photo Floor queue to be shot again (what they picked stays)">
                    Return to queue
                  </button>
                )}
                {student.handPick && (
                  <p className="m-0 border border-emerald-600/40 p-2 text-xs">
                    <strong>Picked by hand.</strong> {student.handPick.reason || 'No reason was saved.'}
                    <span className="block text-neutral-600">{[student.handPick.byName, student.handPick.at && new Date(student.handPick.at).toLocaleString()].filter(Boolean).join(' · ')}</span>
                  </p>
                )}
              </div>
              </Modal>
            );
          })()}
          <TablePagination label="Photo Chooser pagination" page={page} pages={data?.hasMore ? page + 1 : page}
            onPage={(next) => setPages((current) => ({ ...current, [done]: next }))} />
        </StationTabs>
        </>)}
      </>}
      {closeDialog}
      <ConfirmModal isOpen={!!returnAsk} title={returnAsk ? `Return ${returnAsk.name} to the queue?` : ''}
        message="The client goes back on the Photo Floor to be shot again, listed under today's queue. What they picked stays picked, and a picked-by-hand record is cleared. Production goes back to In production if it had finished."
        confirmText="Return to queue" cancelText="Not yet"
        onConfirm={async () => {
          const ask = returnAsk;
          setReturnAsk(null);
          if (!ask) return;
          try {
            await pb.send(`${workflowApi}/photography-done/${ask.id}`, { method: 'POST', body: { done: false, reason: 'Returned to the queue by the Chooser' } });
            toast.success(`${ask.name} is back in the Photo Floor queue.`);
            setOpenId(null);
            refresh();
          } catch (error) {
            toast.error(workflowError(error));
          }
        }}
        onClose={() => setReturnAsk(null)} />
      {noShotsAsk && (
        <PickByHandModal ask={noShotsAsk} onClose={() => setNoShotsAsk(null)}
          onSubmit={async (reason) => {
            if (noShotsAsk.onFloor) { await closePhotography(noShotsAsk.id, noShotsAsk.name, false, undefined, reason); return; }
            try {
              await pb.send(`${workflowApi}/chooser/${noShotsAsk.id}/pick-by-hand`, { method: 'POST', body: { reason } });
              toast.success(`${noShotsAsk.name} is recorded as already picked (by hand).`);
              refresh();
            } catch (error) {
              toast.error(workflowError(error));
              return;
            }
          }} />
      )}
    </StationLayout>
  );
}

function PhotoGallery({ initial, close }: { initial: Gallery; close: () => void }) {
  const [gallery, setGallery] = useState(initial);
  const [selected, setSelected] = useState(() => new Set(initial.photos.filter((item) => item.selected).map((item) => item.id)));
  const [notes, setNotes] = useState<Record<string, string>>(() => notesOf(initial));
  // A group full screen: all side by side (index null) or one photo at a time.
  const [viewer, setViewer] = useState<{ code: string; index: number | null }>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const request = useRef<string | undefined>(undefined);
  // Changing a photo's shot type: one photo (the menu under it) or several (Change shot types: mark photos, pick a type).
  const [marking, setMarking] = useState(false);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [retypeTo, setRetypeTo] = useState('');
  const path = `/chooser/${gallery.student.id}`;
  const live = useWorkflowData<Gallery>(path, 5_000, false, undefined, undefined, true);
  // Only new shots arrived (the client is still being shot): show them at once, keeping the picks and
  // notes being made. Anything else that changed (another chooser saved) asks for a reload.
  const latest = live.data;
  const onlyAdded = !!latest && latest.version !== gallery.version && (() => {
    const before = new Map(gallery.photos.map((photo) => [photo.id, photo.group]));
    const now = new Map(latest.photos.map((photo) => [photo.id, photo.group]));
    return [...before].every(([id, group]) => now.get(id) === group)
      && latest.photos.every((photo) => photo.group === '' || before.has(photo.id));
  })();
  const shown = onlyAdded && latest ? { ...latest, student: gallery.student } : gallery;
  const stale = conflict || (!!latest && latest.version !== gallery.version && !onlyAdded);
  const limit = live.data?.limit ?? gallery.limit;
  const packageLimit = live.data?.packageLimit ?? gallery.packageLimit ?? 0;
  const override = live.data?.limitOverride ?? gallery.limitOverride ?? false;
  const overLimit = !!limit && selected.size > limit;
  const groups = groupPhotos(latest && latest.version === shown.version ? { ...shown, types: latest.types, packageTypes: latest.packageTypes } : shown);
  const typed = groups.some((group) => group.code);
  const typeChoices = (latest?.types ?? shown.types ?? []).filter((type) => type.active);
  const retypable = shown.photos.filter((photo) => !isSent(photo)).map((photo) => photo.id);
  const missing = missingTypes(groups, selected, limit);
  const savedNotes = notesOf(gallery);
  const noteCount = [...selected].filter((id) => notes[id]?.trim()).length;
  const notesChanged = [...selected].some((id) => (notes[id]?.trim() || '') !== (savedNotes[id] || ''));

  /**
   * `keepPicks`: a reload (the gallery changed under the client: a shot deleted or retyped on the
   * Photo Floor) keeps the picks and notes not saved yet, for the photos still there (matched by
   * name, so a retyped shot keeps its pick).
   */
  function setCurrent(next: Gallery, keepPicks = false) {
    setGallery(next);
    const base = (name: string) => untagged(name).toLowerCase();
    if (keepPicks) {
      const byName = new Map(next.photos.map((photo) => [base(photo.name), photo.id]));
      const was = new Map(gallery.photos.map((photo) => [photo.id, base(photo.name)]));
      const carried = [...selected].map((id) => byName.get(was.get(id) ?? '')).filter((id): id is string => !!id);
      setSelected(new Set(carried));
      setNotes(Object.fromEntries(Object.entries(notes)
        .map(([id, text]) => [byName.get(was.get(id) ?? ''), text] as const)
        .filter((entry): entry is readonly [string, string] => !!entry[0])));
    } else {
      setSelected(new Set(next.photos.filter((item) => item.selected).map((item) => item.id)));
      setNotes(notesOf(next));
    }
    setConflict(false);
    request.current = undefined;
    live.refresh();
  }

  async function update(confirm: boolean) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const endpoint = workflowApi + path + (confirm ? '/confirm' : '/open');
      request.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const next = await pb.send<Gallery>(endpoint, {
        method: 'POST',
        body: confirm ? {
          // seen: the photos on screen, so a shot arriving meanwhile doesn't fail the confirm.
          selected: [...selected], version: shown.version, seen: shown.photos.map((photo) => photo.id), requestId: request.current,
          notes: Object.fromEntries([...selected].filter((id) => notes[id]?.trim()).map((id) => [id, notes[id].trim()])),
        } : undefined,
      });
      setCurrent(next, !confirm);
      if (confirm) setStatus('Photo selection saved.');
    } catch (failure) {
      setError(workflowError(failure));
      if (failure instanceof ClientResponseError && failure.status === 409) setConflict(true);
    } finally {
      setBusy(false);
    }
  }

  /** The Chooser's override of the shot type (code '' = no type) of one or several photos. */
  async function retag(ids: string[], code: string) {
    if (!ids.length) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const next = await pb.send<Gallery>(`${workflowApi}${path}/retag`, { method: 'POST', body: { photos: ids, code } });
      setCurrent(next, true); // the picks and notes follow the renamed photos (matched by name)
      setMarked(new Set());
      setStatus(ids.length === 1 ? 'Shot type changed.' : `Shot type changed on ${ids.length} photos.`);
    } catch (failure) {
      setError(workflowError(failure));
      if (failure instanceof ClientResponseError && failure.status === 409) setConflict(true);
    } finally {
      setBusy(false);
    }
  }

  function mark(ids: string[], on: boolean) {
    setMarked((current) => {
      const next = new Set(current);
      for (const id of ids) { if (on) next.add(id); else next.delete(id); }
      return next;
    });
  }

  function toggle(id: string) {
    setStatus('');
    request.current = undefined;
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) { next.delete(id); return next; }
      // One photo per type: picking another of the same type swaps the pick.
      const code = shown.photos.find((photo) => photo.id === id)?.type;
      const sameType = limit && code ? shown.photos.find((photo) => photo.type === code && next.has(photo.id)) : undefined;
      if (sameType) next.delete(sameType.id);
      if (!limit || next.size < limit) next.add(id);
      return next;
    });
  }

  function editNote(id: string, text: string) {
    setStatus('');
    request.current = undefined;
    setNotes((current) => ({ ...current, [id]: text.slice(0, NOTE_MAX) }));
  }

  return (
    <div className="space-y-5">
      <div className={`${stationCard} flex flex-wrap items-start justify-between gap-3`}>
        <StationStudentDetails student={gallery.student} />
        <div className={tableActions + ' gap-2'}>
          <CopyPathButton registrationId={gallery.student.id} className="min-h-10 px-3 text-[11px]" />
          <button type="button" className={stationButton} disabled={busy} onClick={close}>Back to students</button>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p aria-live="polite" className="font-bold m-0">
            {selected.size} selected{limit ? ` · Limit ${limit}` : ''}{noteCount ? ` · ${noteCount} with notes` : ''}
          </p>
          {override && (
            <p className="m-0 mt-1 inline-block border border-amber-500 px-1.5 py-0.5 text-[11px] font-bold text-amber-700">
              Limit override ON{packageLimit ? ` · package allows ${packageLimit}` : ''}: select as many as the client wants
            </p>
          )}
          <p className="m-0 mt-1 text-[11px] text-neutral-600">Add a note under a selected photo to tell the editor what the client wants (e.g. remove pimple, brighten).</p>
          {shown.onFloor && (
            <p className="m-0 mt-1 inline-block border border-amber-500 px-1.5 py-0.5 text-[11px] font-bold text-amber-700">
              Still being shot: new photos show here as they arrive.
            </p>
          )}
          {shown.photos.some(isSent) && (
            <p className="m-0 mt-1 text-[11px] text-neutral-600">
              Photos marked <strong>In edits</strong> were sent to the editor before. Un-pick one to take it back; new picks go to the editor with the next Send to edits.
            </p>
          )}
        </div>
        <div className="flex gap-2 flex-wrap">
          {typeChoices.length > 0 && (
            <button type="button" className={stationButton} aria-pressed={marking} disabled={busy}
              onClick={() => { setMarking(!marking); setMarked(new Set()); }}>
              {marking ? 'Done changing types' : 'Change shot types'}
            </button>
          )}
          <button type="button" className={stationButton} disabled={busy} onClick={() => void update(false)}>Reload gallery</button>
          <button type="button" className={stationButton} disabled={busy || stale || !selected.size || overLimit || missing.length > 0}
            onClick={() => void update(true)}>{busy ? 'Working…' : 'Confirm selection'}</button>
        </div>
      </div>
      {marking && (
        <div className="flex flex-wrap items-center gap-2 border-2 border-gold bg-gold-wash p-3 text-xs" role="region" aria-label="Change shot types">
          <Tags className="size-4 text-gold" aria-hidden="true" />
          <b className="uppercase">{marked.size} marked</b>
          <button type="button" className={stationButton} disabled={busy} onClick={() => mark(retypable, true)}>Mark all</button>
          <button type="button" className={stationButton} disabled={busy || !marked.size} onClick={() => setMarked(new Set())}>Clear</button>
          <label className="flex items-center gap-1 font-bold uppercase">Set type
            <select value={retypeTo} onChange={(event) => setRetypeTo(event.target.value)} disabled={busy}
              className="min-h-10 border border-neutral-400 bg-canvas px-1.5 normal-case">
              <option value="">No type</option>
              {typeChoices.map((type) => <option key={type.id} value={type.code}>{type.name}</option>)}
            </select>
          </label>
          <button type="button" className={stationButton} disabled={busy || stale || !marked.size}
            onClick={() => void retag([...marked], retypeTo)}>Apply to {marked.size || ''} photo{marked.size === 1 ? '' : 's'}</button>
          <span className="text-[11px] text-neutral-600">Tick the boxes on the photos (or Mark group), pick the type, Apply. Picks and notes stay.</span>
        </div>
      )}
      {typed && (
        <p role="status" className={`m-0 font-bold ${missing.length ? 'text-amber-700' : 'text-emerald-800'}`}>
          {missing.length
            ? `Choose one photo of each type in the package. Still to choose: ${missing.map((group) => group.name).join(', ')}.`
            : limit ? 'One photo of each type: picking another photo of a type swaps it.' : 'Every type in the package has a pick.'}
        </p>
      )}
      {/* What the client has chosen (saved before, or ticked now), first: a returning client sees it at once. */}
      {(() => {
        const chosen = shown.photos.filter((photo) => selected.has(photo.id));
        if (!chosen.length) return null;
        const sent = chosen.filter(isSent).length;
        const openIn = (photo: Photo) => {
          const group = groups.find((entry) => entry.photos.some((item) => item.id === photo.id));
          if (group) setViewer({ code: group.code, index: group.photos.findIndex((item) => item.id === photo.id) });
        };
        return (
          <section aria-label="Chosen so far" className="space-y-2 border-2 border-gold bg-gold-wash p-3">
            <h3 className="m-0 flex flex-wrap items-center gap-2 text-xs font-black uppercase tracking-wider text-ink">
              <Check className="size-4 text-gold" aria-hidden="true" /> Chosen so far · {chosen.length}{limit ? ` of ${limit}` : ''}
              {sent > 0 && <span className="font-mono text-[10px] font-bold normal-case text-emerald-700">{sent} already with the editor</span>}
            </h3>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {chosen.map((photo) => (
                <ChosenThumb key={photo.id} photo={photo} path={path} onOpen={() => openIn(photo)} />
              ))}
            </div>
            <p className="m-0 text-[11px] text-neutral-600">Tap one to see it full screen. Untick a photo below to take it out of the selection.</p>
          </section>
        );
      })()}
      {notesChanged && !busy && (
        <p role="status" className="font-bold text-amber-700">Notes changed. Press Confirm selection to save them.</p>
      )}
      {stale && <p role="alert" className="font-bold text-red-700">The gallery changed. Reload it to see the latest photos and saved selection.</p>}
      {error && <p role="alert" className="font-bold text-red-700">{error}</p>}
      {live.error && <DataFeedback error={live.error} onRetry={live.refresh} />}
      {status && <p role="status" className="font-bold text-emerald-800">{status}</p>}
      {groups.map((group) => {
        const picked = group.photos.filter((photo) => selected.has(photo.id)).length;
        return (
          <section key={group.code || 'none'} aria-label={group.name} className="space-y-2">
            <h3 className="m-0 flex flex-wrap items-center gap-2 border-b border-line pb-1 text-xs font-black uppercase tracking-wider text-ink">
              {typed && <><Tags className="size-4 text-gold" aria-hidden="true" /> {group.name}</>}
              <span className="font-mono text-[10px] font-bold normal-case text-neutral-600">
                {group.photos.length} photo{group.photos.length === 1 ? '' : 's'}
                {group.code ? (group.inPackage ? ' · in the package' : ' · not in the package') : ''}
              </span>
              <span className="ml-auto flex items-center gap-2">
                {marking && (
                  <button type="button" disabled={busy} onClick={() => mark(group.photos.filter((photo) => !isSent(photo)).map((photo) => photo.id), true)}
                    className="inline-flex min-h-8 items-center gap-1 border border-gold px-2 text-[10px] text-gold cursor-pointer">
                    Mark group
                  </button>
                )}
                <button type="button" onClick={() => setViewer({ code: group.code, index: null })}
                  title="All the photos of this group full screen, side by side"
                  className="inline-flex min-h-8 items-center gap-1 border border-gold px-2 text-[10px] text-gold cursor-pointer">
                  <Columns2 size={13} /> View all
                </button>
                {group.code && (
                  <span className={`inline-flex items-center gap-1 border px-1.5 py-0.5 text-[10px] ${picked
                    ? 'border-emerald-600/40 text-emerald-700' : group.inPackage ? 'border-amber-500 text-amber-700' : 'border-line text-neutral-600'}`}>
                    {picked ? <><Check size={12} /> Chosen</> : group.inPackage ? 'Choose 1' : 'Optional'}
                  </span>
                )}
              </span>
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
              {group.photos.map((photo, position) => (
                <PhotoTile key={photo.id} photo={photo} path={path} checked={selected.has(photo.id)}
                  onToggle={() => toggle(photo.id)} disabled={busy || stale} onPreview={() => setViewer({ code: group.code, index: position })}
                  note={notes[photo.id] ?? ''} onNote={(text) => editNote(photo.id, text)}
                  types={typeChoices} onRetag={(code) => void retag([photo.id], code)}
                  marking={marking && !isSent(photo)} marked={marked.has(photo.id)} onMark={(on) => mark([photo.id], on)} />
              ))}
            </div>
          </section>
        );
      })}
      {(() => {
        const group = viewer && groups.find((entry) => entry.code === viewer.code);
        if (!viewer || !group?.photos.length) return null;
        const picked = group.photos.filter((photo) => selected.has(photo.id)).length;
        return (
          <ChooserGroupViewer key={viewer.code} title={typed ? group.name : 'All photos'} photos={group.photos} path={path}
            selected={selected} disabled={busy || stale} startIndex={viewer.index} onToggle={toggle} onClose={() => setViewer(undefined)}
            summary={`${picked ? `${picked} chosen here` : group.code && group.inPackage ? 'choose 1' : 'none chosen here'} · ${selected.size}${limit ? ` of ${limit}` : ''} selected in all`} />
        );
      })()}
    </div>
  );
}

/** A chosen photo, small, in the "Chosen so far" row (its small copy). */
function ChosenThumb({ photo, path, onOpen }: { photo: Photo; path: string; onOpen: () => void }) {
  const box = useRef<HTMLButtonElement>(null);
  const image = useAuthedImage(
    `${workflowApi}${path}/image/${photo.id}?${new URLSearchParams({ group: photo.group, name: photo.name, preview: '1' })}`, box,
  );
  return (
    <button ref={box} type="button" onClick={onOpen} title={untagged(photo.name)} aria-label={`See ${untagged(photo.name)}`}
      className="relative block h-28 w-24 shrink-0 cursor-pointer border-2 border-gold bg-neutral-100">
      {image.src
        ? <img src={image.src} alt="" className="size-full object-cover" />
        : <span className="flex size-full items-center justify-center text-[10px] text-neutral-500">{image.failed ? <ImageOff size={16} /> : '…'}</span>}
      {isSent(photo) && <span className="absolute inset-x-0 bottom-0 bg-emerald-700 px-1 text-[9px] font-black uppercase text-white">In edits</span>}
    </button>
  );
}

function PhotoTile({ photo, path, checked, disabled, onToggle, onPreview, note, onNote, types, onRetag, marking, marked, onMark }: {
  photo: Photo; path: string; checked: boolean; disabled: boolean; onToggle: () => void; onPreview: () => void;
  note: string; onNote: (text: string) => void;
  types: ShotType[]; onRetag: (code: string) => void; marking: boolean; marked: boolean; onMark: (on: boolean) => void;
}) {
  const tile = useRef<HTMLElement>(null);
  const image = useAuthedImage(
    // The small copy when there is one: a page of tiles doesn't download every full-size original.
    `${workflowApi}${path}/image/${photo.id}?${new URLSearchParams({ group: photo.group, name: photo.name, preview: '1' })}`, tile,
  );
  const url = image.src;
  const [broken, setFailed] = useState(false);
  const failed = image.failed || broken;

  return (
    <article ref={tile} className={`relative border-2 bg-panel min-w-0 ${checked ? 'border-gold ring-2 ring-gold' : 'border-line'}`}>
      <button type="button" aria-label={`Select ${photo.name}`} aria-pressed={checked}
        disabled={disabled || (!url && !checked) || (failed && !checked)} onClick={onToggle} className="relative block w-full">
        {url && !failed ? <img className="aspect-square w-full object-cover bg-neutral-100" src={url} alt="" onError={() => setFailed(true)} /> :
          <span className="aspect-square flex flex-col justify-center items-center gap-1 bg-neutral-100 px-1 text-xs text-neutral-600">
            {failed && <ImageOff size={20} />}{failed ? 'Image unavailable' : 'Loading photo…'}
          </span>}
        {checked && <span className="absolute top-1 left-1 bg-gold text-black border border-line p-1"><Check size={16} /></span>}
        {isSent(photo) && (
          <span className={`absolute top-1 right-1 border px-1 py-0.5 text-[9px] font-black uppercase ${checked ? 'border-emerald-700 bg-emerald-50 text-emerald-800' : 'border-red-600 bg-red-50 text-red-700'}`}>
            {checked ? 'In edits' : 'Taken back from edits'}
          </span>
        )}
        {photo.group === '' && <span className="absolute bottom-1 right-1 bg-gold px-1 py-0.5 text-[9px] font-black uppercase text-on-gold">New</span>}
      </button>
      {marking && (
        <label className={`absolute top-1 right-1 z-10 flex items-center gap-1 border px-1.5 py-1 text-[10px] font-black uppercase cursor-pointer ${marked ? 'border-gold bg-gold text-on-gold' : 'border-line bg-panel text-ink'}`}>
          <input type="checkbox" className="size-4 accent-gold" checked={marked} disabled={disabled} onChange={(event) => onMark(event.target.checked)} />
          Type
        </label>
      )}
      <div className="flex items-center justify-between gap-1 p-1.5">
        <span className="truncate text-xs font-mono" title={photo.name}>{untagged(photo.name)}</span>
        <button type="button" title="Full screen, one by one" aria-label={`Preview ${photo.name}`} disabled={!url || failed}
          onClick={onPreview} className="shrink-0 p-2 disabled:opacity-30"><Maximize2 size={15} /></button>
      </div>
      {types.length > 0 && !isSent(photo) && (
        <label className="block px-1.5 pb-1.5">
          <span className="sr-only">Shot type of {photo.name}</span>
          <select value={photo.type ?? ''} disabled={disabled} onChange={(event) => onRetag(event.target.value)}
            className="w-full min-h-9 border border-neutral-400 bg-canvas px-1 text-[11px] font-bold uppercase">
            <option value="">No type</option>
            {photo.type && !types.some((type) => type.code === photo.type) && <option value={photo.type}>{photo.type}</option>}
            {types.map((type) => <option key={type.id} value={type.code}>{type.name}</option>)}
          </select>
        </label>
      )}
      {checked && (
        <label className="block px-1.5 pb-1.5">
          <span className="flex items-center gap-1 text-[10px] font-bold uppercase text-neutral-600">
            <StickyNote size={12} /> Note for editor
          </span>
          <textarea value={note} maxLength={NOTE_MAX} rows={2} disabled={disabled}
            onChange={(event) => onNote(event.target.value)} placeholder="e.g. remove blemish, brighten"
            aria-label={`Note for editor about ${photo.name}`}
            className="mt-0.5 w-full resize-y border border-neutral-400 bg-canvas px-1.5 py-1 text-xs" />
        </label>
      )}
    </article>
  );
}
