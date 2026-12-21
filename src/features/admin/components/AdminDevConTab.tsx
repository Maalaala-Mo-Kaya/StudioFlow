import React, { useCallback, useEffect, useState } from 'react';
import { Modal } from '../../../components/common/Modal';
import { AlertTriangle, Database, Hash, Images, Lock, Palette, RefreshCw, Search, ShieldCheck, Trash2, UserX } from 'lucide-react';
import { pb } from '../../../db/pocketbase';
import { useToast } from '../../../context/ToastContext';
import { DataFeedback } from '../../../components/common/DataFeedback';

interface DevConSummary {
  clients: Record<string, number>;
  kept: Record<string, number>;
  photoRoot: string;
  photoFolders: number;
  confirmPhrase: string;
  chooserUnlimited: boolean;
  muaStationOff: boolean;
}

interface WipeResult {
  deleted: Record<string, number>;
  backup: string;
  photos: { movedTo: string; moved: number; failed: string[] } | null;
  fileErrors: string[];
}

interface DevConClient {
  id: string;
  jobOrder: string;
  name: string;
  status: string;
  paymentStatus: string;
  total: number;
  paid: number;
  created: string;
}

interface DeletedJobNumber {
  number: string;
  name: string;
  deletedAt: string;
  deletedBy: string;
  reuse: boolean;
}

interface DeleteClientResult {
  name: string;
  jobOrder: string;
  deleted: Record<string, number>;
  backup: string;
  photos: { movedTo: string; failed?: string } | null;
  fileErrors: string[];
}

const CLIENT_PHRASE = 'DELETE THIS CLIENT';
const api = '/api/studioflow/devcon';
const label = 'block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5';
const input = 'w-full min-h-[42px] text-xs sm:text-sm px-3 py-2 border border-neutral-400 bg-canvas focus:bg-panel font-semibold';
const errorText = (err: unknown) =>
  (err as { response?: { message?: string } })?.response?.message || (err instanceof Error ? err.message : 'Something went wrong.');

const clientLabels: Record<string, string> = {
  registrations: 'Job orders / registrations',
  payments: 'Payments (OR receipts)',
  refunds: 'Refunds (RF slips)',
  cashier_confirmations: 'Cashier confirmations',
  mua_completions: 'Makeup completion logs',
  mua_assignment_events: 'MUA assignments',
  mua_payouts: 'MUA payouts',
  shot_origins: 'Which camera took each photo',
};
const keptLabels: Record<string, string> = {
  packages: 'Packages',
  add_ons: 'Add-ons',
  catalog_items: 'Single items',
  item_packages: 'Saved poses',
  organizations: 'Schools',
  courses: 'Courses',
  master_lists: 'Roster rows',
  session_types: 'Session types',
  users: 'Staff accounts',
  camera_stations: 'Cameras',
};

interface DevCardProps {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  detail: string;
  danger?: boolean;
  on?: boolean; // a switch that is currently in its warning state
  onOpen?: () => void;
  toggle?: { checked: boolean; busy: boolean; disabled: boolean; onChange: () => void; label: string };
}

/** One DEV CON function: same-size card, a popup button or a switch at the bottom right. */
const DevCard: React.FC<DevCardProps> = ({ icon: Icon, title, detail, danger, on, onOpen, toggle }) => (
  <div className={`bg-panel border-2 shadow-lux p-5 min-h-[190px] flex flex-col ${danger ? 'border-red-600' : on ? 'border-amber-500' : 'border-line'}`}>
    <div className="flex items-start gap-3 flex-1 min-w-0">
      <Icon className={`w-5 h-5 shrink-0 mt-0.5 ${danger ? 'text-red-600' : 'text-gold'}`} />
      <div className="min-w-0">
        <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-ink m-0">{title}</h3>
        <p className="text-[11px] text-neutral-600 mt-1 mb-0">{detail}</p>
      </div>
    </div>
    <div className="flex items-center justify-end gap-3 pt-3">
      {toggle ? (
        <>
          <span className="text-[10px] font-black uppercase tracking-wider text-neutral-600">{toggle.busy ? 'Saving…' : toggle.label}</span>
          <button type="button" role="switch" aria-checked={toggle.checked} aria-label={title} disabled={toggle.disabled || toggle.busy}
            onClick={toggle.onChange}
            className={`relative w-12 h-7 rounded-full border-2 cursor-pointer transition-colors disabled:opacity-40 ${toggle.checked ? 'bg-gold border-gold' : 'bg-canvas border-neutral-500'}`}>
            <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform ${toggle.checked ? 'translate-x-5 bg-canvas' : 'bg-neutral-500'}`} />
          </button>
        </>
      ) : (
        <button type="button" onClick={onOpen}
          className={`btn-tactile min-h-[40px] px-4 text-[10px] font-black uppercase tracking-wider cursor-pointer ${danger ? 'bg-red-600 text-white' : 'bg-gold text-on-gold'}`}>
          Open
        </button>
      )}
    </div>
  </div>
);

/** Admin → DEV CON: delete every client record (test data) while keeping the studio's setup. */
export const AdminDevConTab: React.FC = () => {
  const { toast } = useToast();
  const [summary, setSummary] = useState<DevConSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [photos, setPhotos] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<WipeResult | null>(null);
  const [open, setOpen] = useState<'one' | 'numbers' | 'all' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setSummary(await pb.send<DevConSummary>(api + '/summary', { method: 'GET' }));
    } catch (err) {
      console.error('Failed to load the system summary:', err);
      setLoadError('Could not load the system summary.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const phrase = summary?.confirmPhrase || 'DELETE ALL CLIENTS';
  const ready = !!password && confirm.trim() === phrase && !busy;

  const wipe = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    try {
      const done = await pb.send<WipeResult>(api + '/wipe-clients', { method: 'POST', body: { password, confirm: confirm.trim(), photos } });
      setResult(done);
      setOpen(null);
      setPassword('');
      setConfirm('');
      toast.success(`Deleted ${done.deleted.registrations ?? 0} client records. Backup: ${done.backup}`);
      await load();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const clientTotal = summary ? Object.values(summary.clients).reduce((sum, n) => sum + n, 0) : 0;

  // --- Delete one client (even a released one) ---
  const [clientQuery, setClientQuery] = useState('');
  const [clients, setClients] = useState<DevConClient[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<DevConClient | null>(null);
  const [onePassword, setOnePassword] = useState('');
  const [oneConfirm, setOneConfirm] = useState('');
  const [onePhotos, setOnePhotos] = useState(true);
  const [oneBusy, setOneBusy] = useState(false);
  const [oneResult, setOneResult] = useState<DeleteClientResult | null>(null);

  const searchClients = async (event?: React.FormEvent) => {
    event?.preventDefault();
    setSearching(true);
    try {
      const found = await pb.send<{ items: DevConClient[] }>(api + '/clients', { method: 'GET', query: { q: clientQuery.trim() } });
      setClients(found.items);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSearching(false);
    }
  };

  const oneReady = !!picked && !!onePassword && oneConfirm.trim() === CLIENT_PHRASE && !oneBusy;
  const deleteOne = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!picked || !oneReady) return;
    setOneBusy(true);
    try {
      const done = await pb.send<DeleteClientResult>(api + '/delete-client', {
        method: 'POST', body: { id: picked.id, password: onePassword, confirm: oneConfirm.trim(), photos: onePhotos },
      });
      setOneResult(done);
      setPicked(null);
      setOnePassword('');
      setOneConfirm('');
      setClients((current) => current && current.filter((item) => item.id !== picked.id));
      toast.success(`Deleted ${done.name}. Backup: ${done.backup}`);
      setNumbersVersion((version) => version + 1);
      await load();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setOneBusy(false);
    }
  };

  // --- Job order numbers of deleted clients, to be used again ---
  const [numbers, setNumbers] = useState<DeletedJobNumber[] | null>(null);
  const [numberBusy, setNumberBusy] = useState('');
  const [numbersVersion, setNumbersVersion] = useState(0);
  useEffect(() => {
    let stale = false;
    pb.send<{ items: DeletedJobNumber[] }>(api + '/job-numbers', { method: 'GET' })
      .then((found) => { if (!stale) setNumbers(found.items); })
      .catch((err: unknown) => {
        console.error('Failed to load the deleted job order numbers:', err);
        if (!stale) setNumbers([]);
      });
    return () => { stale = true; };
  }, [numbersVersion]);
  const setReuse = async (item: DeletedJobNumber, reuse: boolean) => {
    setNumberBusy(item.number);
    try {
      const done = await pb.send<{ items: DeletedJobNumber[] }>(api + '/job-numbers', { method: 'POST', body: { number: item.number, reuse } });
      setNumbers(done.items);
      toast.success(reuse ? `The next new job order gets ${item.number}.` : `${item.number} will stay unused.`);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setNumberBusy('');
    }
  };

  const [switching, setSwitching] = useState(false);
  const setOverride = async (on: boolean) => {
    setSwitching(true);
    try {
      await pb.send(api + '/chooser-override', { method: 'POST', body: { on } });
      setSummary((current) => current && { ...current, chooserUnlimited: on });
      toast.success(on ? 'Chooser photo limit override is ON: no selection limit.' : 'Chooser photo limit override is OFF: package limits apply again.');
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSwitching(false);
    }
  };
  const overrideOn = !!summary?.chooserUnlimited;

  const [muaSwitching, setMuaSwitching] = useState(false);
  const setMuaStation = async (off: boolean) => {
    setMuaSwitching(true);
    try {
      const result = await pb.send<{ muaStationOff: boolean; released: number }>(api + '/mua-station', { method: 'POST', body: { off } });
      setSummary((current) => current && { ...current, muaStationOff: off });
      toast.success(off
        ? `MUA station is OFF: clients with makeup go straight to the photographers.${result.released ? ` ${result.released} waiting client${result.released === 1 ? '' : 's'} sent to the Photo Floor.` : ''}`
        : 'MUA station is ON: clients with makeup wait for an artist again.');
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setMuaSwitching(false);
    }
  };
  const muaOff = !!summary?.muaStationOff;

  return (
    <div className="space-y-6 animate-enter">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <DevCard icon={Images} title="Chooser Photo Limit Override" on={overrideOn}
          detail="While ON, the Photo Chooser can select as many photos as the client wants, for every client, ignoring the package's limit."
          toggle={{ checked: overrideOn, busy: switching, disabled: !summary, onChange: () => void setOverride(!overrideOn), label: overrideOn ? 'ON' : 'OFF' }} />
        <DevCard icon={Palette} title="MUA Station" on={muaOff}
          detail="While OFF, clients with makeup skip the MUA queue and go straight to the photographers. MUA money is unchanged; no artist is credited."
          toggle={{ checked: !muaOff, busy: muaSwitching, disabled: !summary, onChange: () => void setMuaStation(!muaOff), label: muaOff ? 'OFF' : 'ON' }} />
        <DevCard icon={UserX} title="Delete One Client" danger onOpen={() => setOpen('one')}
          detail="Remove one job order (any status) with its payments, refunds and shot records. A backup is made first." />
        <DevCard icon={Hash} title="Reuse Job Order Numbers" onOpen={() => setOpen('numbers')}
          detail="Job order numbers of clients you deleted. Mark one to be taken by the next new job order." />
        <DevCard icon={AlertTriangle} title="Delete All Client Records" danger onOpen={() => setOpen('all')}
          detail="Clear every test client before going live. Setup is kept; numbering starts again." />
      </div>

      {open === 'one' && (
      <Modal title="Delete One Client" icon={UserX} size="lg" onClose={() => setOpen(null)} busy={oneBusy}>
      <div className="space-y-5 pt-2">
        <p className="text-[11px] text-neutral-600 m-0 leading-relaxed">
          Removes a single client's job order (any status, released too) with their payments, refunds, signatures, makeup logs and shot records.
          Use it for a test client or one made by mistake. A database backup is made first, the photo folder is moved aside, and
          the job order number is kept out of use unless you choose to reuse it. Not allowed while an MUA payout that still counts includes their makeup: void it first.
        </p>
        <form onSubmit={(event) => void searchClients(event)} className="flex gap-2">
          <input value={clientQuery} onChange={(event) => setClientQuery(event.target.value)} placeholder="Name or job order number"
            aria-label="Find a client" className={input} />
          <button type="submit" disabled={searching}
            className="btn-tactile shrink-0 min-h-[42px] px-4 flex items-center gap-1.5 bg-gold text-on-gold text-[10px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-40">
            <Search className="w-4 h-4" /> {searching ? 'Searching…' : 'Find'}
          </button>
        </form>
        {clients && (clients.length === 0
          ? <p className="m-0 text-xs text-neutral-600">No client matches.</p>
          : (
            <ul className="m-0 p-0 list-none grid gap-1.5">
              {clients.map((item) => (
                <li key={item.id}>
                  <button type="button" onClick={() => { setPicked(item); setOneResult(null); }}
                    className={`btn-tactile w-full text-left min-h-11 border-2 px-3 py-1.5 text-xs cursor-pointer flex flex-wrap items-center justify-between gap-2 ${picked?.id === item.id ? 'border-red-600 bg-red-50' : 'border-line bg-canvas hover:border-gold'}`}>
                    <span className="font-black uppercase text-ink">{item.name || '(no name)'}</span>
                    <span className="font-mono text-[10px] text-neutral-600">
                      {item.jobOrder ? `JO ${item.jobOrder}` : 'no job order'} · {item.status} · paid {item.paid} of {item.total}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ))}
        {picked && (
          <form onSubmit={(event) => void deleteOne(event)} className="space-y-3 border-t-2 border-line pt-4">
            <p className="m-0 text-xs font-black uppercase text-red-700">Delete {picked.name} ({picked.jobOrder ? `JO ${picked.jobOrder}` : 'no job order'}, {picked.status})</p>
            <label className="flex items-start gap-3 text-xs cursor-pointer">
              <input type="checkbox" checked={onePhotos} onChange={(event) => setOnePhotos(event.target.checked)} className="mt-0.5 w-4 h-4 accent-red-600" />
              <span>Also move this client's photo folder aside (next to the photo root, not deleted)</span>
            </label>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="devcon-one-password" className={label}><Lock className="inline w-3.5 h-3.5 mr-1" />Your admin password</label>
                <input id="devcon-one-password" type="password" autoComplete="current-password" value={onePassword}
                  onChange={(event) => setOnePassword(event.target.value)} className={input} />
              </div>
              <div>
                <label htmlFor="devcon-one-confirm" className={label}>Type <span className="font-mono text-red-700">{CLIENT_PHRASE}</span></label>
                <input id="devcon-one-confirm" autoComplete="off" value={oneConfirm} onChange={(event) => setOneConfirm(event.target.value)}
                  placeholder={CLIENT_PHRASE} className={`${input} font-mono`} />
              </div>
            </div>
            <button type="submit" disabled={!oneReady}
              className="btn-tactile w-full sm:w-auto min-h-[44px] px-5 flex items-center justify-center gap-2 bg-red-600 text-white text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
              <Trash2 className="w-4 h-4" /> {oneBusy ? 'Backing up and deleting…' : 'Delete this client'}
            </button>
          </form>
        )}
        {oneResult && (
          <div className="border-2 border-emerald-600 p-4 text-xs space-y-1">
            <p className="m-0 font-black uppercase text-emerald-700">Deleted {oneResult.name}{oneResult.jobOrder ? ` · JO ${oneResult.jobOrder}` : ''}</p>
            <p className="m-0">Backup: <span className="font-mono">{oneResult.backup}</span></p>
            {oneResult.photos?.movedTo && <p className="m-0">Photo folder moved to <span className="font-mono">{oneResult.photos.movedTo}</span>.</p>}
            {oneResult.photos?.failed && <p className="m-0 text-red-700">The photo folder could not be moved (close anything using it and move it by hand): {oneResult.photos.failed}</p>}
            {!!oneResult.fileErrors.length && <p className="m-0 text-red-700">Some signature files could not be removed: {oneResult.fileErrors.join('; ')}</p>}
          </div>
        )}
      </div>
      </Modal>
      )}

      {open === 'numbers' && (
      <Modal title="Reuse Deleted Job Order Numbers" icon={Hash} size="lg" onClose={() => setOpen(null)}>
      <div className="space-y-5 pt-2">
        <div className="min-w-0">
          <p className="text-[11px] text-neutral-600 m-0 leading-relaxed">
            Job order numbers of clients removed with Delete One Client. Mark one <b>Use again</b> and the next new job order takes it
            (the lowest marked number first), then numbering goes on as before. Paper that still carries the number, such as a job order or
            receipt printed for the deleted client, is theirs: only reuse a number whose paper is destroyed. The deletion stays in the Activity log.
          </p>
        </div>
        {numbers === null ? <p className="m-0 text-xs text-neutral-600">Loading…</p> : numbers.length === 0
          ? <p className="m-0 text-xs text-neutral-600">No deleted job order number is free to use again.</p>
          : (
            <ul className="m-0 p-0 list-none grid gap-1.5">
              {numbers.map((item) => (
                <li key={item.number} className={`border-2 px-3 py-1.5 text-xs flex flex-wrap items-center justify-between gap-2 ${item.reuse ? 'border-gold bg-gold-wash' : 'border-line bg-canvas'}`}>
                  <span className="font-mono font-black text-ink">JO {item.number}</span>
                  <span className="min-w-0 flex-1 text-neutral-600 truncate">
                    {item.name || 'deleted client'} · deleted {item.deletedAt.slice(0, 10)}{item.deletedBy ? ` by ${item.deletedBy}` : ''}
                  </span>
                  <button type="button" disabled={numberBusy === item.number} onClick={() => void setReuse(item, !item.reuse)}
                    className={`btn-tactile shrink-0 min-h-[36px] px-4 text-[10px] font-black uppercase tracking-wider cursor-pointer disabled:opacity-40 ${item.reuse ? 'border-2 border-gold text-gold' : 'bg-gold text-on-gold'}`}>
                    {item.reuse ? 'Waiting · take back' : 'Use again'}
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>
      </Modal>
      )}

      {open === 'all' && (
      <Modal title="Delete All Client Records" icon={AlertTriangle} size="xl" onClose={() => setOpen(null)} busy={busy}>
      <div className="space-y-4 pt-2">
      <div>
        <div className="flex items-start gap-3 pb-3 border-b-2 border-line mb-4">
          <div className="min-w-0">
            <p className="text-[11px] text-neutral-600 mt-1 mb-0">
              For clearing test registrations before the studio goes live. Deletes every client and what was recorded for them.
              The studio's setup is kept. Numbering starts again at Job Order 00001, receipt OR-000001 and queue #001.
            </p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading}
            className="btn-tactile ml-auto shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-obsidian text-gold text-[10px] font-black uppercase tracking-wider cursor-pointer">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        <DataFeedback loading={loading && !summary} refreshing={loading && !!summary} error={loadError} onRetry={load}
          loadingMessage="Loading system summary…" className="mb-4" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <section className="border border-red-300 bg-red-50 p-4">
            <h4 className="flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-red-700 m-0 mb-2">
              <Trash2 className="w-4 h-4" /> Will be deleted
            </h4>
            <ul className="text-xs space-y-1 m-0 p-0 list-none">
              {Object.entries(clientLabels).map(([key, text]) => (
                <li key={key} className="flex justify-between gap-2"><span>{text}</span><span className="font-mono font-black">{summary?.clients[key] ?? '–'}</span></li>
              ))}
              <li className="flex justify-between gap-2"><span>Client signatures (uploaded files)</span><span className="font-mono">all</span></li>
            </ul>
          </section>
          <section className="border border-emerald-300 bg-emerald-50 p-4">
            <h4 className="flex items-center gap-2 text-[11px] font-black uppercase tracking-wider text-emerald-700 m-0 mb-2">
              <ShieldCheck className="w-4 h-4" /> Kept, not touched
            </h4>
            <ul className="text-xs space-y-1 m-0 p-0 list-none">
              {Object.entries(keptLabels).map(([key, text]) => (
                <li key={key} className="flex justify-between gap-2"><span>{text}</span><span className="font-mono font-black">{summary?.kept[key] ?? '–'}</span></li>
              ))}
              <li className="flex justify-between gap-2"><span>Studio settings, MUA services & team</span><span className="font-mono">kept</span></li>
            </ul>
          </section>
        </div>

        <p className="flex items-start gap-2 text-[11px] text-neutral-600 mt-4 mb-0">
          <Database className="w-4 h-4 shrink-0" />
          A full backup of the database is made first (dashboard → Settings → Backups, file <span className="font-mono">devcon_before_reset_….zip</span>).
          If the backup fails, nothing is deleted.
        </p>
      </div>

      <form onSubmit={wipe} className="space-y-4">
        <label className="flex items-start gap-3 text-xs cursor-pointer">
          <input type="checkbox" checked={photos} onChange={(event) => setPhotos(event.target.checked)} className="mt-0.5 w-4 h-4 accent-red-600" />
          <span>
            <span className="font-black uppercase tracking-wider text-ink">Also clear the client photo folders</span>
            <span className="block text-neutral-600 mt-0.5">
              Moves the {summary?.photoFolders ?? '—'} folder(s) in <span className="font-mono">{summary?.photoRoot || '…'}</span> into
              a <span className="font-mono">…_DEVCON_&lt;date&gt;</span> folder beside it (not deleted, so new job orders don't meet old folders).
              Delete that folder yourself when you no longer need it.
            </span>
          </span>
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label htmlFor="devcon-password" className={label}><Lock className="inline w-3.5 h-3.5 mr-1" />Your admin password</label>
            <input id="devcon-password" type="password" autoComplete="current-password" value={password}
              onChange={(event) => setPassword(event.target.value)} className={input} />
          </div>
          <div>
            <label htmlFor="devcon-confirm" className={label}>Type <span className="font-mono text-red-700">{phrase}</span></label>
            <input id="devcon-confirm" autoComplete="off" value={confirm} onChange={(event) => setConfirm(event.target.value)}
              placeholder={phrase} className={`${input} font-mono`} />
          </div>
        </div>

        <button type="submit" disabled={!ready}
          className="btn-tactile w-full sm:w-auto min-h-[44px] px-5 flex items-center justify-center gap-2 bg-red-600 text-white text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed">
          <Trash2 className="w-4 h-4" />
          {busy ? 'Backing up and deleting…' : `Delete all client records${summary ? ` (${clientTotal})` : ''}`}
        </button>
      </form>
      </div>
      </Modal>
      )}

      {result && (
        <div className="bg-panel border-2 border-emerald-600 shadow-lux p-6 text-xs space-y-2">
          <h4 className="text-[11px] font-black uppercase tracking-wider text-emerald-700 m-0">Done</h4>
          <p className="m-0">Deleted {result.deleted.registrations ?? 0} job orders, {result.deleted.payments ?? 0} payments and {result.deleted.refunds ?? 0} refunds.</p>
          <p className="m-0">Backup: <span className="font-mono">{result.backup}</span></p>
          {result.photos && (
            <p className="m-0">
              {result.photos.moved
                ? <>Moved {result.photos.moved} photo folder(s) to <span className="font-mono">{result.photos.movedTo}</span>.</>
                : 'There were no photo folders to move.'}
            </p>
          )}
          {!!result.photos?.failed.length && (
            <p className="m-0 text-red-700">Could not move (close File Explorer or the photo viewer and move them by hand): {result.photos.failed.join('; ')}</p>
          )}
          {!!result.fileErrors.length && <p className="m-0 text-red-700">Some signature files could not be removed: {result.fileErrors.join('; ')}</p>}
          <button type="button" onClick={() => window.location.reload()}
            className="btn-tactile mt-2 px-4 py-2 bg-obsidian text-gold text-[10px] font-black uppercase tracking-wider cursor-pointer">
            Reload StudioFlow
          </button>
        </div>
      )}
    </div>
  );
};
