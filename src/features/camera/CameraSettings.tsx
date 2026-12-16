import { DataFeedback } from '../../components/common/DataFeedback';
import React, { useState } from 'react';
import { Aperture, FolderSearch, HelpCircle, Inbox, LayoutGrid, List, Pencil, Plus, Save, Tags } from 'lucide-react';
import { Modal } from '../../components/common/Modal';
import { RecordActionButton, recordActionGroup } from '../../components/common/RecordActionButton';
import { pb } from '../../db/pocketbase';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { useWorkflowData, workflowError } from '../../hooks/useWorkflowData';
import { ConfirmModal } from '../../components/common/ConfirmModal';
import { formatJobOrderNo } from '../../utils/formatters';
import { Block } from '../../components/common/Block';
import { useAlignedBlocks } from '../../hooks/useAlignedBlocks';
import { NewButton, ViewButton } from '../admin/components/CatalogToolbar';
import { useSavedLayout } from '../../hooks/useSavedLayout';
import { FolderPickerModal } from './FolderPickerModal';
import { ParkedShots } from './ParkedShots';
import { ShotTypesSettings } from './ShotTypesSettings';
import { sinceLabel, type CameraConfig, type CameraStatus } from './cameraApi';

const blank: CameraConfig ={ name: '', watch_folder: '', enabled: true, include_subfolders: false, import_raw: false };
const label = 'block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5';
const input = 'w-full min-h-[44px] text-xs sm:text-sm px-3.5 py-2 border border-neutral-400 bg-canvas focus:bg-panel';

type Tab = 'cameras' | 'types' | 'late';
const TAB_KEY = 'studioflow-camera-tab';

/** Admin → Camera Import: cameras, shot types and late shots, one tab at a time. */
export const CameraSettings: React.FC = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const { data: stations, loading, refreshing, error, refresh } = useWorkflowData<CameraStatus[]>('/camera', undefined, false, undefined, undefined, true);
  const [form, setForm] = useState<CameraConfig>(blank);
  // Adding and editing each have their own copy, both in a popup.
  const [editForm, setEditForm] = useState<CameraConfig>(blank);
  const [editingId, setEditingId] = useState('');
  const [saving, setSaving] = useState(false);
  // Which form the folder picker fills.
  const [picking, setPicking] = useState<'add' | 'edit' | null>(null);
  const [deleting, setDeleting] = useState<CameraStatus | null>(null);
  const isAdmin = user?.role === 'admin';
  const [adding, setAdding] = useState(false);
  const [tab, setTabState] = useState<Tab>(() => {
    const saved = localStorage.getItem(TAB_KEY);
    return saved === 'types' || saved === 'late' ? saved : 'cameras';
  });
  const setTab = (next: Tab) => { localStorage.setItem(TAB_KEY, next); setTabState(next); };
  const [typeCount, setTypeCount] = useState<number>();
  const [lateCount, setLateCount] = useState<number>();
  // "How it works" opens by itself until the first camera is added.
  const [help, setHelp] = useState<boolean>();
  const showHelp = help ?? stations?.length === 0;
  const tableRef = useAlignedBlocks();
  const [layout, toggleLayout] = useSavedLayout('studioflow-camera-layout');
  const tabs: { id: Tab; label: string; count?: number; icon: typeof Aperture; hint: string }[] = [
    { id: 'cameras', label: 'Cameras', count: stations?.length, icon: Aperture, hint: 'The folders StudioFlow watches for new photos.' },
    ...(isAdmin ? [
      { id: 'types' as const, label: 'Shot types', count: typeCount, icon: Tags, hint: 'The labels photographers put on photos (Toga with cap, Family…).' },
      { id: 'late' as const, label: 'Late shots', count: lateCount, icon: Inbox, hint: 'Photos that arrived after their client was closed, or after choosing or production started. They were given to no one.' },
    ] : []),
  ];

  const set = <K extends keyof CameraConfig>(key: K, value: CameraConfig[K]) => setForm((current) => ({ ...current, [key]: value }));
  const setEdit = <K extends keyof CameraConfig>(key: K, value: CameraConfig[K]) => setEditForm((current) => ({ ...current, [key]: value }));

  const edit = (station: CameraStatus) => {
    setEditingId(station.id);
    setEditForm({
      name: station.name, watch_folder: station.watchFolder, enabled: station.enabled,
      include_subfolders: station.includeSubfolders, import_raw: station.importRaw,
    });
  };
  const closeEdit = () => setEditingId('');

  const save = async (event: React.FormEvent, id = '') => {
    event.preventDefault();
    setSaving(true);
    try {
      const cameras = pb.collection('camera_stations');
      if (id) await cameras.update(id, editForm);
      else await cameras.create(form);
      toast.success(id ? 'Camera settings saved.' : `Camera "${form.name.trim()}" added.`);
      if (id) closeEdit(); else { setForm(blank); setAdding(false); }
      refresh();
    } catch (err) {
      toast.error(workflowError(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      await pb.collection('camera_stations').delete(deleting.id);
      toast.success(`Camera "${deleting.name}" removed.`);
      if (editingId === deleting.id) closeEdit();
      refresh();
    } catch (err) {
      toast.error(workflowError(err));
      throw err;
    }
  };

  /** The camera fields, shared by the Add form and the Edit popup. */
  const fields = (values: CameraConfig, update: typeof set, prefix: string) => (
    <>
            <div>
              <label htmlFor={`${prefix}-name`} className={label}>Camera Name <span className="text-red-600">*</span></label>
              <input id={`${prefix}-name`} required maxLength={60} placeholder="Booth 1 — Canon R6" value={values.name}
                onChange={(event) => update('name', event.target.value)} className={`${input} font-semibold`} />
            </div>

            <div>
              <label htmlFor={`${prefix}-folder`} className={label}>Camera Output Folder (on the server PC) <span className="text-red-600">*</span></label>
              <div className="flex gap-2">
                <input id={`${prefix}-folder`} required placeholder="C:\StudioFlow_Incoming\Camera1" value={values.watch_folder}
                  onChange={(event) => update('watch_folder', event.target.value)} className={`${input} font-mono`} />
                <button type="button" onClick={() => setPicking(prefix === 'camera' ? 'add' : 'edit')}
                  className="btn-tactile shrink-0 inline-flex items-center gap-1.5 px-3.5 bg-obsidian text-gold text-[11px] font-black uppercase tracking-wider cursor-pointer">
                  <FolderSearch className="w-4 h-4" /> Browse
                </button>
              </div>
              <p className="mt-1.5 text-[11px] text-neutral-500">
                Set this same folder as the save/output folder in the camera's tethering or transfer software.
              </p>
            </div>

            <fieldset className="space-y-2.5">
              <legend className={label}>Options</legend>
              <Toggle checked={values.enabled} onChange={(value) => update('enabled', value)}
                title="Camera is on" hint="Turn off to pause importing from this folder." />
              <Toggle checked={values.include_subfolders} onChange={(value) => update('include_subfolders', value)}
                title="Look inside subfolders" hint="For software that saves into dated folders (e.g. EOS Utility, card readers)." />
              <Toggle checked={values.import_raw} onChange={(value) => update('import_raw', value)}
                title="Also import RAW files" hint="CR2, CR3, NEF, ARW, RAF, DNG… go to the client's RAW folder. The chooser only shows JPEG/PNG." />
            </fieldset>
    </>
  );
  const editing = editingId ? stations?.find((station) => station.id === editingId) : undefined;

  const status = (station: CameraStatus) => (
    <Badge tone={!station.enabled ? 'grey' : station.folderOk ? 'green' : 'red'}>
      {!station.enabled ? 'Off' : station.folderOk ? 'Watching' : 'Folder missing'}
    </Badge>
  );
  const actions = (station: CameraStatus) => (
    <span className={recordActionGroup}>
      <RecordActionButton variant="edit" recordName={station.name} onClick={() => edit(station)} />
      {isAdmin && <RecordActionButton variant="delete" recordName={station.name} onClick={() => setDeleting(station)} />}
    </span>
  );

  return (
    <div className="space-y-4 animate-enter">
      <div role="tablist" aria-label="Camera import" className={`grid gap-1.5 p-1.5 bg-panel border-2 border-line ${isAdmin ? 'grid-cols-3' : 'grid-cols-1'}`}>
        {tabs.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}
            className={`btn-tactile min-h-[46px] flex flex-wrap items-center justify-center gap-2 border text-xs font-black uppercase tracking-wider cursor-pointer ${
              tab === item.id ? 'bg-obsidian text-gold border-gold' : 'bg-canvas text-neutral-600 border-neutral-300 hover:border-line'
            }`}>
            <item.icon className="w-4 h-4" aria-hidden="true" /> {item.label}
            {item.count !== undefined && (
              <span className={`min-w-6 px-1.5 py-0.5 font-mono text-[11px] ${
                item.id === 'late' && item.count > 0 ? 'bg-gold text-on-gold' : 'border border-line'
              }`}>{item.count}</span>
            )}
          </button>
        ))}
      </div>
      <p className="m-0 text-xs text-neutral-600">{tabs.find((item) => item.id === tab)?.hint}</p>

      <div role="tabpanel" hidden={tab !== 'cameras'} className="space-y-3">
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" aria-expanded={showHelp} onClick={() => setHelp(!showHelp)}
            className="btn-tactile min-h-[42px] px-3 inline-flex items-center gap-2 border border-line bg-panel text-[11px] font-black uppercase text-ink cursor-pointer hover:bg-gold-wash">
            <HelpCircle className="w-4 h-4 text-gold" aria-hidden="true" /> {showHelp ? 'Hide help' : 'How it works'}
          </button>
          <ViewButton label={layout === 'list' ? 'Card view' : 'List view'} icon={layout === 'list' ? LayoutGrid : List} onClick={toggleLayout} />
          <NewButton label="New camera" onClick={() => setAdding(true)} />
        </div>

        {showHelp && (
          <div className="bg-panel border-2 border-line p-5 text-xs text-neutral-700 space-y-2">
            <ol className="m-0 list-decimal pl-4 space-y-1.5">
              <li>Press <strong>New camera</strong> and choose the folder the camera software saves into (EOS Utility, Lightroom, Capture One, Nikon tether, Wi-Fi/FTP transfer…).</li>
              <li>On the Photo Floor, the photographer picks this camera under <strong>Camera Auto-Import</strong>.</li>
              <li>Pressing <strong>Select</strong> links the camera to that client. Every finished shot moves into the client's folder within a few seconds.</li>
              <li>For the next client, just select them: the camera moves over, and the last shots still go to the client they were taken of.</li>
            </ol>
            <p className="m-0 text-neutral-500">
              Camera plugged into a laptop (EOS Utility can't save to the server)? Open the Photo Floor in Chrome or Edge on that laptop and
              turn on <strong>Auto-send from folder</strong> with the EOS folder. Nothing to install. The camera folder must be separate
              from the client photo folders.
            </p>
          </div>
        )}

        <DataFeedback loading={loading} refreshing={refreshing} error={error} onRetry={refresh}
          loadingMessage="Loading cameras…" className="min-h-16 p-4 text-center"
          emptyMessage={stations?.length === 0 ? 'No camera yet. Press New camera to add one.' : undefined} />
        {layout === 'cards' && !!stations?.length && (
          <ul className="m-0 grid list-none gap-3 p-0 md:grid-cols-2 xl:grid-cols-3">
            {stations.map((station) => (
              <li key={station.id} className={`flex flex-col gap-3 border-2 border-line bg-panel p-4 text-xs ${editingId === station.id ? 'bg-gold-wash' : ''}`}>
                <div className="flex items-start justify-between gap-2">
                  <span className="min-w-0 break-words text-sm font-black uppercase text-ink">{station.name}</span>
                  {status(station)}
                </div>
                <div>
                  <span className="block truncate font-mono text-[11px] text-neutral-500" title={station.watchFolder}>{station.watchFolder}</span>
                  {(station.includeSubfolders || station.importRaw) && (
                    <span className="mt-1 flex gap-1">
                      {station.includeSubfolders && <Badge tone="grey">Subfolders</Badge>}
                      {station.importRaw && <Badge tone="grey">RAW</Badge>}
                    </span>
                  )}
                  {station.lastError && <span className="mt-1 block text-[11px] text-red-700">{station.lastError}</span>}
                </div>
                <dl className="m-0 space-y-1 border-t border-line pt-3 text-neutral-600">
                  <div className="flex justify-between gap-2">
                    <dt>Client now</dt>
                    <dd className="m-0 text-right font-bold text-ink">
                      {station.client ? `${station.client.name} ${formatJobOrderNo(station.client.jobOrder)}` : 'No client'}
                    </dd>
                  </div>
                  {station.client && <div className="flex justify-between gap-2"><dt>Shots this session</dt><dd className="m-0 font-bold text-ink">{station.sessionImported}</dd></div>}
                  <div className="flex justify-between gap-2"><dt>Waiting in folder</dt><dd className={`m-0 font-bold ${station.waiting ? 'text-amber-700' : 'text-ink'}`}>{station.waiting}</dd></div>
                  <div className="flex justify-between gap-2"><dt>Last checked</dt><dd className="m-0 font-bold text-ink">{sinceLabel(station.lastScan)}</dd></div>
                </dl>
                <div className="mt-auto flex justify-end border-t border-line pt-3">{actions(station)}</div>
              </li>
            ))}
          </ul>
        )}
        {layout === 'list' && !!stations?.length && (
          <div className="overflow-x-auto border-2 border-line bg-panel">
            <table ref={tableRef} className="w-full min-w-[720px] border-collapse text-xs [&_th]:text-center [&_td]:text-center">
              <thead>
                <tr className="bg-obsidian text-gold text-[10px] uppercase tracking-wider">
                  <th className="p-2.5">Camera</th><th className="p-2.5">Status</th><th className="p-2.5">Client now</th>
                  <th className="p-2.5">Waiting in folder</th><th className="p-2.5">Last checked</th><th className="p-2.5">Actions</th>
                </tr>
              </thead>
              <tbody>
                {stations.map((station) => (
                  <tr key={station.id} className={`border-t border-line hover:bg-gold-wash [&>td]:p-2.5 ${editingId === station.id ? 'bg-gold-wash' : ''}`}>
                    <td className="text-left!">
                      <Block column="camera">
                        <span className="block font-black uppercase text-sm text-ink">{station.name}</span>
                        <span className="block max-w-72 truncate font-mono text-[11px] text-neutral-500" title={station.watchFolder}>{station.watchFolder}</span>
                        {(station.includeSubfolders || station.importRaw) && (
                          <span className="mt-1 flex gap-1">
                            {station.includeSubfolders && <Badge tone="grey">Subfolders</Badge>}
                            {station.importRaw && <Badge tone="grey">RAW</Badge>}
                          </span>
                        )}
                        {station.lastError && <span className="mt-1 block max-w-72 text-[11px] text-red-700">{station.lastError}</span>}
                      </Block>
                    </td>
                    <td>{status(station)}</td>
                    <td className="text-left!">
                      <Block column="client">
                        {station.client ? (
                          <>
                            <span className="block font-bold text-ink">{station.client.name} {formatJobOrderNo(station.client.jobOrder)}</span>
                            <span className="block text-[11px] text-neutral-500">{station.sessionImported} shots this session</span>
                          </>
                        ) : <span className="text-neutral-500">No client</span>}
                      </Block>
                    </td>
                    <td className={station.waiting ? 'font-black text-amber-700' : 'text-neutral-500'}>{station.waiting}</td>
                    <td className="whitespace-nowrap">{sinceLabel(station.lastScan)}</td>
                    <td>{actions(station)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Both stay loaded while hidden, so their tab shows its count. */}
      {isAdmin && <div role="tabpanel" hidden={tab !== 'types'}><ShotTypesSettings onCount={setTypeCount} /></div>}
      {isAdmin && <div role="tabpanel" hidden={tab !== 'late'}><ParkedShots onCount={setLateCount} /></div>}

      {adding && (
        <Modal title="New camera" icon={Plus} size="md" busy={saving} onClose={() => setAdding(false)}>
          <form onSubmit={(event) => void save(event)} className="space-y-4">
            {fields(form, set, 'camera')}
            <div className="flex justify-end gap-2 pt-3 border-t border-line">
              <button type="button" disabled={saving} onClick={() => setAdding(false)}
                className="btn-tactile min-h-[46px] px-4 border border-neutral-400 text-ink text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
                Cancel
              </button>
              <button type="submit" disabled={saving}
                className="btn-tactile min-h-[46px] px-5 inline-flex items-center justify-center gap-2 bg-gold text-on-gold text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
                <Plus className="w-4 h-4" /> {saving ? 'Saving…' : 'Add camera'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {editingId && (
        <Modal title="Edit camera" subtitle={editing?.name ?? editForm.name} icon={Pencil} size="md" busy={saving} onClose={closeEdit}>
          <form onSubmit={(event) => void save(event, editingId)} className="space-y-4">
            {fields(editForm, setEdit, 'edit-camera')}
            <div className="flex justify-end gap-2 pt-3 border-t border-line">
              <button type="button" disabled={saving} onClick={closeEdit}
                className="btn-tactile min-h-[46px] px-4 border border-neutral-400 text-ink text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
                Cancel
              </button>
              <button type="submit" disabled={saving}
                className="btn-tactile min-h-[46px] px-5 inline-flex items-center justify-center gap-2 bg-gold text-on-gold text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
                <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {picking && (
        <FolderPickerModal
          initialPath={picking === 'edit' ? editForm.watch_folder : form.watch_folder}
          onClose={() => setPicking(null)}
          onPick={(path) => { (picking === 'edit' ? setEdit : set)('watch_folder', path); setPicking(null); }}
        />
      )}
      <ConfirmModal
        isOpen={!!deleting}
        title="Remove Camera"
        message={<>Remove <strong>{deleting?.name}</strong>? Photos already imported stay in the client folders; files still in the camera folder are not touched.</>}
        confirmText="Remove Camera"
        isDestructive
        onConfirm={remove}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
};

const Toggle: React.FC<{ checked: boolean; onChange: (value: boolean) => void; title: string; hint: string }> = ({ checked, onChange, title, hint }) => (
  <label className="flex items-start gap-3 cursor-pointer">
    <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 w-4 h-4 accent-[var(--color-gold)] shrink-0" />
    <span>
      <span className="block text-xs font-bold text-ink">{title}</span>
      <span className="block text-[11px] text-neutral-500">{hint}</span>
    </span>
  </label>
);

const Badge: React.FC<{ tone: 'green' | 'red' | 'grey'; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={`font-mono text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 border ${
    tone === 'green' ? 'border-emerald-400 text-emerald-700 bg-emerald-50'
      : tone === 'red' ? 'border-red-300 text-red-700 bg-red-50'
        : 'border-neutral-300 text-neutral-600 bg-neutral-100'
  }`}>
    {children}
  </span>
);
