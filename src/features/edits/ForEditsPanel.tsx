import { useMemo, useRef, useState } from 'react';
import { Camera, FolderOutput, ImageOff, Images, Send } from 'lucide-react';
import { DataTable, tableActions, tableFilterControl, type DataTableColumn } from '../../components/common/DataTable';
import { Modal } from '../../components/common/Modal';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import { pb } from '../../db/pocketbase';
import { useToast } from '../../context/ToastContext';
import { useAuthedImage } from '../../hooks/useAuthedImage';
import { useWorkflowData, workflowApi, workflowError } from '../../hooks/useWorkflowData';
import { formatJobOrderNo, formatQueueNumber } from '../../utils/formatters';
import { priorityKey, priorityWord } from '../../utils/priority';
import { untagged } from '../camera/shotTypes';
import { ChooserGroupViewer, type ViewerPhoto } from '../workflow/ChooserGroupViewer';
import { useClosePhotography } from '../workflow/useClosePhotography';
import { DayFilter } from '../../components/common/DayFilter';
import { dayLabel, dayOf, type DayChoice } from '../../utils/dayChoice';

/** A client whose chosen photos can go (or went) to the editor (pb_hooks/studio_edits.js). */
interface ForEditsItem {
  id: string;
  name: string;
  jobOrderNo: string;
  /** The priority number (stub) and the studio day it belongs to. */
  queueNumber?: number | null;
  queueDay?: string;
  school: string;
  course: string;
  packageName: string;
  selectedCount: number;
  /** ready: chosen, not sent yet · sent: sent as chosen · changed: chosen again since it was sent. */
  state: 'ready' | 'sent' | 'changed';
  /** The studio day (Manila) the job order was made, YYYY-MM-DD. */
  day?: string;

  /** Why it can't be sent now ('' = it can). */
  block: string;
  /** moved: the photos were cut there (older sends were copies, read from the client's folder). */
  sent: { at: string; byName: string; count: number; path: string; moved?: boolean } | null;
  /** Still on the Photo Floor (photography not closed): after a send, "Is the client done?". */
  onFloor?: boolean;
}

interface Listing { items: ForEditsItem[]; root: string }
interface GalleryPhoto extends ViewerPhoto { selected: boolean; note?: string }
type View = 'todo' | 'sent' | 'all';

const stateLabel: Record<ForEditsItem['state'], string> = {
  ready: 'Ready to send', sent: 'Sent to edits', changed: 'Chosen again since sent',
};
const stateTone: Record<ForEditsItem['state'], string> = {
  ready: 'border-amber-600 text-amber-700', sent: 'border-emerald-700 text-emerald-700', changed: 'border-red-600 text-red-700',
};
const button = 'btn-tactile min-h-10 px-3 inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider cursor-pointer disabled:cursor-default disabled:opacity-50';

/**
 * FOR EDITS: after a client has chosen their photos, the chooser or an admin presses SEND TO EDITS and
 * the chosen photos are cut (moved) to the central FOR EDITS folder for the editor. Lists the clients
 * to send, the ones sent, and the ones who chose again since; View photos shows the chosen photos.
 * Used in Admin → For Edits and on the Photo Chooser.
 */
export function ForEditsPanel() {
  const { toast } = useToast();
  const { data, loading, refreshing, error, refresh } = useWorkflowData<Listing>('/for-edits', 15_000, true);
  const [view, setView] = useState<View>('todo');
  const [search, setSearch] = useState('');
  // Which clients to show and to send: the day their job order was made, or every day.
  const [dayChoice, setDayChoice] = useState<DayChoice>('all');
  const [sendingAll, setSendingAll] = useState<{ done: number; total: number } | null>(null);
  const [askAll, setAskAll] = useState(false);
  const [sending, setSending] = useState('');
  const [asking, setAsking] = useState<ForEditsItem | null>(null);
  const [viewing, setViewing] = useState<ForEditsItem | null>(null);
  // After a send: is the client done with photos? Yes closes their photography (they leave the Photo Floor).
  const [doneAsk, setDoneAsk] = useState<ForEditsItem | null>(null);
  // Refused while a laptop still has shots of them; an offline laptop may be passed over on purpose.
  const { close, closing, dialog: closeDialog } = useClosePhotography(() => { setDoneAsk(null); refresh(); });
  const closePhotography = async (item: ForEditsItem) => {
    // The offline question takes over from this popup (the client is closed from there, or not).
    if (!await close(item.id, item.name)) setDoneAsk(null);
  };

  const dayItems = useMemo(() => {
    const wanted = dayOf(dayChoice);
    return (data?.items ?? []).filter((item) => !wanted || item.day === wanted);
  }, [data, dayChoice]);
  const items = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return dayItems.filter((item) => (view === 'all' || (view === 'sent' ? item.state === 'sent' : item.state !== 'sent'))
      // "#45" = priority number 45 exactly; a plain number also finds it (and job orders).
      && (!needle || (priorityWord(needle) !== null ? item.queueNumber === priorityWord(needle)
        : [item.name, item.jobOrderNo, String(item.queueNumber ?? ''), item.school, item.course].some((text) => text.toLowerCase().includes(needle)))));
  }, [dayItems, view, search]);
  const counts = useMemo(() => {
    const all = dayItems;
    return { todo: all.filter((item) => item.state !== 'sent').length, sent: all.filter((item) => item.state === 'sent').length, all: all.length };
  }, [dayItems]);
  // Every client of the chosen day (or of every day) whose photos can go now.
  const sendable = useMemo(() => dayItems.filter((item) => item.state !== 'sent' && !item.block), [dayItems]);

  const sendAll = async () => {
    const queue = [...sendable];
    const failed: string[] = [];
    let moved = 0;
    for (const [index, item] of queue.entries()) {
      setSendingAll({ done: index, total: queue.length });
      try {
        const result = await pb.send<{ moved: number }>(`${workflowApi}/for-edits/${item.id}/send`, { method: 'POST', requestKey: null });
        moved += result.moved;
      } catch (err) {
        failed.push(`${item.name}: ${workflowError(err)}`);
      }
    }
    setSendingAll(null);
    refresh();
    const sent = queue.length - failed.length;
    if (sent) toast.success(`${sent} client${sent === 1 ? '' : 's'} sent to edits (${moved} photo${moved === 1 ? '' : 's'} moved).`);
    if (failed.length) toast.error(`${failed.length} could not be sent. ${failed.slice(0, 3).join(' · ')}${failed.length > 3 ? ' …' : ''}`);
  };

  const send = async (item: ForEditsItem) => {
    setSending(item.id);
    try {
      const result = await pb.send<{ moved: number; kept: number; path: string }>(`${workflowApi}/for-edits/${item.id}/send`, { method: 'POST', requestKey: null });
      toast.success(`${item.name}: ${result.moved} photo${result.moved === 1 ? '' : 's'} moved to FOR EDITS`
        + `${result.kept ? ` (${result.kept} already there)` : ''}.`);
      refresh();
      if (item.onFloor) setDoneAsk(item);
    } catch (err) {
      toast.error(workflowError(err));
      refresh();
    } finally {
      setSending('');
    }
  };

  const columns: DataTableColumn<ForEditsItem>[] = [
    { id: 'priority', width: 80, header: 'Priority', accessor: (item) => priorityKey({ queue_number: item.queueNumber ?? null, queue_day: item.queueDay }),
      cell: (item) => <span className="whitespace-nowrap font-mono font-black">{formatQueueNumber(item.queueNumber)}</span> },
    { id: 'job', width: 110, header: 'Job Order №', accessor: (item) => formatJobOrderNo(item.jobOrderNo), cellClassName: 'whitespace-nowrap font-mono font-bold' },
    { id: 'name', header: 'Client', minWidth: 140, cell: (item) => <>
      <span className="font-bold">{item.name}</span>
      <span className="block text-[11px] text-neutral-500">{[item.school, item.course].filter(Boolean).join(' · ')}</span>
    </> },
    { id: 'count', width: 90, header: 'Photos', accessor: (item) => `${item.selectedCount}` },
    { id: 'state', minWidth: 170, header: 'Status', cell: (item) => <>
      <span className={`inline-block border px-1.5 py-0.5 text-[10px] font-black uppercase ${stateTone[item.state]}`}>{stateLabel[item.state]}</span>
      {item.sent && (
        <span className="block mt-0.5 text-[11px] text-neutral-500">
          Sent {new Date(item.sent.at).toLocaleString()}{item.sent.byName ? ` by ${item.sent.byName}` : ''}
        </span>
      )}
    </> },
    { id: 'actions', width: 300, header: 'Actions', cell: (item) => (
      <div className={tableActions + ' gap-2'}>
        <button type="button" className={`${button} border border-line text-ink`} onClick={() => setViewing(item)}>
          <Images className="size-3.5" aria-hidden="true" /> View photos
        </button>
        {item.onFloor && item.state === 'sent' && (
          <button type="button" className={`${button} border border-gold text-gold`} onClick={() => setDoneAsk(item)}
            title="The client is still on the Photo Floor. Mark them done with photos.">
            <Camera className="size-3.5" aria-hidden="true" /> Done with photos?
          </button>
        )}
        {item.state !== 'sent' && (
          <button type="button" className={`${button} bg-gold text-on-gold`} disabled={!!item.block || sending === item.id}
            title={item.block || 'Copy the chosen photos to the FOR EDITS folder'} onClick={() => setAsking(item)}>
            <Send className="size-3.5" aria-hidden="true" /> {sending === item.id ? 'Sending…' : item.state === 'changed' ? 'Send again' : 'Send to edits'}
          </button>
        )}
      </div>
    ) },
  ];

  return (
    <section aria-label="For edits" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 border-2 border-line bg-panel p-3">
        <FolderOutput className="size-5 text-gold shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-xs font-black uppercase tracking-wider text-ink">For Edits</p>
          <p className="m-0 text-[11px] text-neutral-600">
            After a client has chosen, <strong>Send to edits</strong> moves their chosen photos (and the notes for the editor) into
            {' '}<span className="font-mono break-all">{data?.root ?? 'the FOR EDITS folder'}</span>. The client can still choose again:
            new picks go into the same folder, and a photo they un-pick comes back to their folder.
          </p>
        </div>
      </div>
      <DataTable label="Clients for edits" rows={items} columns={columns} getRowId={(item) => item.id}
        loading={loading} refreshing={refreshing} error={error} onRetry={refresh} loadingMessage="Looking up chosen photos…"
        searching={Boolean(search.trim())}
        emptyMessage={view === 'todo' ? 'No chosen photos are waiting to be sent to edits.' : view === 'sent' ? 'Nothing has been sent to edits yet.' : 'No client has chosen photos yet.'}
        headerClassName="uppercase tracking-wide" tableClassName="min-w-[760px]" viewportClassName="min-h-44"
        toolbar={
          <div className="flex flex-wrap items-end gap-2 p-2">
            <div role="tablist" aria-label="For edits views" className="flex gap-1">
              {([['todo', 'To send', counts.todo], ['sent', 'Sent', counts.sent], ['all', 'All', counts.all]] as const).map(([id, label, count]) => (
                <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}
                  className={`${button} border ${view === id ? 'border-gold bg-gold-wash text-ink' : 'border-line text-neutral-600'}`}>
                  {label} <span className="font-mono">{count}</span>
                </button>
              ))}
            </div>
            <DayFilter id="for-edits-day" value={dayChoice} onChange={setDayChoice} label="Job order made" />
            <button type="button" className={`${button} bg-gold text-on-gold`} disabled={!sendable.length || !!sendingAll || !!sending}
              title={sendable.length ? `Send every client below that is ready (${dayLabel(dayChoice)})` : 'Nobody is ready to send for this day'}
              onClick={() => setAskAll(true)}>
              <Send className="size-3.5" aria-hidden="true" />
              {sendingAll ? `Sending ${sendingAll.done + 1} of ${sendingAll.total}…` : `Send all (${sendable.length})`}
            </button>
            <label className="block min-w-48 flex-1">
              <span className="mb-1 block text-[11px] font-bold uppercase">Search</span>
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
                placeholder="Name, job order, school or course" className={`${tableFilterControl} w-full`} />
            </label>
          </div>
        } />
      <ConfirmModal
        isOpen={!!asking}
        title={asking?.state === 'changed' ? 'Send again to edits' : 'Send to edits'}
        message={asking ? <>
          Move the {asking.selectedCount} chosen photo{asking.selectedCount === 1 ? '' : 's'} of <strong>{asking.name}</strong> out of the client&apos;s folder into FOR EDITS?
          {' '}They are cut, not copied. The client can still choose again later: new picks go into the same folder.
          {asking.state === 'changed' && ' Photos already there stay there.'}
        </> : ''}
        confirmText={asking?.state === 'changed' ? 'Send again' : 'Send to edits'}
        onConfirm={async () => { const item = asking; setAsking(null); if (item) await send(item); }}
        onClose={() => setAsking(null)}
      />
      <ConfirmModal
        isOpen={askAll}
        title="Send all to edits"
        message={<>
          Send the chosen photos of <strong>{sendable.length} client{sendable.length === 1 ? '' : 's'}</strong> to FOR EDITS
          {' '}({dayChoice === 'all' ? 'every day' : <>job orders made <strong>{dayLabel(dayChoice)}</strong></>})?
          {' '}The photos are cut, not copied. A client who can&apos;t be sent (still choosing, for example) is skipped and listed afterwards.
        </>}
        confirmText={`Send ${sendable.length}`}
        onConfirm={async () => { setAskAll(false); await sendAll(); }}
        onClose={() => setAskAll(false)}
      />
      {viewing && <ChosenPhotos item={viewing} onClose={() => setViewing(null)} />}
      {doneAsk && (
        <Modal title={`Is ${doneAsk.name} done?`} icon={Camera} size="md" busy={closing} onClose={() => setDoneAsk(null)}
          footer={<div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" disabled={closing} onClick={() => setDoneAsk(null)}
              className="btn-tactile min-h-[46px] border border-line px-4 text-xs font-black uppercase tracking-wider text-ink disabled:opacity-50">
              No, more photos
            </button>
            <button type="button" disabled={closing} onClick={() => void closePhotography(doneAsk)}
              className="btn-tactile min-h-[46px] bg-gold px-5 text-xs font-black uppercase tracking-wider text-on-gold disabled:opacity-50">
              {closing ? 'Saving…' : 'Yes, done'}
            </button>
          </div>}>
          <div className="space-y-2 text-sm text-ink">
            <p className="m-0">Is <strong>{doneAsk.name}</strong> done with all their photos?</p>
            <p className="m-0"><strong>Yes, done:</strong> photography is closed. The client leaves the Photo Floor and goes on to production and pickup.</p>
            <p className="m-0 text-neutral-600"><strong>No, more photos:</strong> the client stays on the Photo Floor and can be shot again, then choose again.</p>
          </div>
        </Modal>
      )}
      {closeDialog}
    </section>
  );
}

/**
 * The client's chosen photos: from FOR EDITS once they were cut there, otherwise from the client's
 * selected folder (through the Chooser's image route).
 */
function ChosenPhotos({ item, onClose }: { item: ForEditsItem; onClose: () => void }) {
  const path = item.sent?.moved ? `/for-edits/${item.id}` : `/chooser/${item.id}`;
  const gallery = useWorkflowData<{ photos: GalleryPhoto[] }>(path, 60_000, true);
  const photos = (gallery.data?.photos ?? []).filter((photo) => photo.selected);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <Modal title="Chosen photos" subtitle={`${item.name} · ${formatJobOrderNo(item.jobOrderNo)} · ${item.selectedCount} chosen`} icon={Images} size="xl" onClose={onClose}>
      {item.sent && <p className="mb-3 text-[11px] text-neutral-600">In FOR EDITS: <span className="font-mono break-all">{item.sent.path}</span></p>}
      {gallery.loading && !gallery.data && <p className="text-sm text-neutral-600">Loading photos…</p>}
      {gallery.error && <p role="alert" className="text-sm text-red-700">{gallery.error}</p>}
      {gallery.data && !photos.length && <p className="text-sm text-neutral-600">No chosen photos found {item.sent?.moved ? 'in FOR EDITS' : "in the client's folder"}.</p>}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
        {photos.map((photo, index) => <Tile key={photo.id} path={path} photo={photo} onOpen={() => setOpen(index)} />)}
      </div>
      {open !== null && (
        <ChooserGroupViewer title={item.name} photos={photos} path={path} selected={new Set(photos.map((photo) => photo.id))}
          disabled summary={`${photos.length} chosen`} startIndex={open} onToggle={() => {}} onClose={() => setOpen(null)} />
      )}
    </Modal>
  );
}

function Tile({ path, photo, onOpen }: { path: string; photo: GalleryPhoto; onOpen: () => void }) {
  const tile = useRef<HTMLButtonElement>(null);
  const image = useAuthedImage(`${workflowApi}${path}/image/${photo.id}?${new URLSearchParams({ group: photo.group, name: photo.name })}`, tile);
  return (
    <button ref={tile} type="button" onClick={onOpen} title={photo.note ? `Note: ${photo.note}` : 'Full screen'}
      className="block border-2 border-line bg-panel text-left cursor-pointer hover:border-gold">
      {image.src && !image.failed
        ? <img src={image.src} alt="" className="aspect-square w-full object-cover bg-neutral-100" />
        : <span className="aspect-square flex flex-col items-center justify-center gap-1 bg-neutral-100 text-xs text-neutral-600">
          {image.failed ? <><ImageOff size={20} /> Image unavailable</> : 'Loading photo…'}
        </span>}
      <span className="block truncate px-1.5 py-1 font-mono text-[11px]">{untagged(photo.name)}</span>
      {photo.note && <span className="block px-1.5 pb-1 text-[10px] text-neutral-600 line-clamp-2">Note: {photo.note}</span>}
    </button>
  );
}
