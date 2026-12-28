import { DataFeedback } from '../../../components/common/DataFeedback';
import React, { useEffect, useState } from 'react';
import { Camera, MapPin, Save, ScrollText, Sparkles, Users } from 'lucide-react';
import { RecordActionButton, recordActionGroup } from '../../../components/common/RecordActionButton';
import { pb } from '../../../db/pocketbase';
import { useToast } from '../../../context/ToastContext';
import { useStudioSettings } from '../../../hooks/useStudioSettings';
import { ConfirmModal } from '../../../components/common/ConfirmModal';
import { Modal } from '../../../components/common/Modal';
import { ListPager, ListSearch } from '../../../components/common/ListPager';
import { usePagedList } from '../../../hooks/usePagedList';
import type { SessionType } from '../../../types';
import { KioskClientsPanel, Toggle } from './KioskClientsPanel';
import { NewButton } from './CatalogToolbar';

const label = 'block text-[11px] font-black text-ink uppercase tracking-wider mb-1.5';
const input = 'w-full min-h-[42px] text-xs sm:text-sm px-3 py-2 border border-neutral-400 bg-canvas focus:bg-panel font-semibold';
const errorText = (err: unknown) =>
  (err as { response?: { message?: string } })?.response?.message || (err instanceof Error ? err.message : 'Something went wrong.');

const blankSession = { name: '', code: '', on_location: false, is_active: true };

const tabs = [
  { id: 'who', label: 'Who can register', icon: Users },
  { id: 'look', label: 'Makeup look', icon: Sparkles },
  { id: 'walkin', label: 'Walk-in sessions', icon: Camera },
] as const;

/** Admin: who the kiosk accepts (school / walk-in), the preferred makeup look question, walk-in session types and terms. */
export const AdminClientTypesTab: React.FC = () => {
  const { toast } = useToast();
  const studio = useStudioSettings();
  const { settings, sessionTypes } = studio;
  const sessionPager = usePagedList(sessionTypes, { search: (type, query) => `${type.name} ${type.code ?? ""}`.toLowerCase().includes(query) });
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<(typeof tabs)[number]['id']>('who');
  // The session popup: a session's id, 'new', or closed ('').
  const [editingId, setEditingId] = useState('');
  const [editForm, setEditForm] = useState(blankSession);
  const [deleting, setDeleting] = useState<SessionType | null>(null);
  const [terms, setTerms] = useState('');
  const [termsDirty, setTermsDirty] = useState(false);

  useEffect(() => {
    if (!termsDirty) setTerms(studio.walkinTerms.join('\n'));
  }, [studio.walkinTerms, termsDirty]);

  const saveSettings = async (changes: Record<string, unknown>, message: string) => {
    if (!settings) return false;
    setSaving(true);
    try {
      await pb.collection('studio_settings').update(settings.id, changes);
      await studio.refresh();
      toast.success(message);
      return true;
    } catch (err) {
      toast.error(errorText(err));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveTerms = async () => {
    const clauses = terms.split('\n').map((line) => line.trim()).filter(Boolean);
    if (!clauses.length) {
      toast.error('Enter at least one clause.');
      return;
    }
    if (await saveSettings({ walkin_terms: clauses }, 'Walk-in terms saved.')) setTermsDirty(false);
  };

  const saveSession = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editForm.name.trim()) return;
    const id = editingId === 'new' ? '' : editingId;
    setSaving(true);
    try {
      const data = { ...editForm, name: editForm.name.trim(), code: editForm.code.trim().toUpperCase() };
      if (id) await pb.collection('session_types').update(id, data);
      else await pb.collection('session_types').create({ ...data, order: sessionTypes.length + 1 });
      toast.success(id ? 'Session type saved.' : `Session type "${data.name}" added.`);
      setEditingId('');
      await studio.refresh();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const removeSession = async () => {
    if (!deleting) return;
    try {
      await pb.collection('session_types').delete(deleting.id);
      toast.success(`Session type "${deleting.name}" removed.`);
      await studio.refresh();
    } catch (err) {
      // Session types that clients already booked can't be deleted; switch them off instead.
      toast.error('This session type is used by existing job orders. Switch it off instead.');
      throw err;
    }
  };

  return (
    <div className="space-y-4 animate-enter">
      <div role="group" aria-label="Client types sections" className="flex flex-wrap gap-2">
        {tabs.map(({ id, label: name, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
            className={`btn-tactile inline-flex min-h-10 cursor-pointer items-center gap-2 border px-3 text-xs font-black uppercase tracking-wide ${
              tab === id ? 'border-gold bg-gold text-on-gold' : 'border-line bg-panel text-ink hover:bg-gold-wash'}`}>
            <Icon className="size-4" aria-hidden="true" /> {name}
          </button>
        ))}
      </div>

      {!settings && (
        <DataFeedback loading={studio.loading} refreshing={studio.refreshing} error={studio.error}
          onRetry={studio.refresh} loadingMessage="Loading studio settings…" className="min-h-12 p-2" />
      )}
      {tab === 'who' && settings && (
        <KioskClientsPanel settings={settings} schoolEnabled={studio.schoolEnabled} walkinEnabled={studio.walkinEnabled}
          saving={saving} onSave={saveSettings} />
      )}

      {/* Preferred makeup look */}
      {tab === 'look' && settings && (
        <div className="bg-panel border-2 border-line shadow-lux flex flex-col gap-3 p-4 sm:p-6">
          <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-ink m-0">Preferred Makeup Look at the Kiosk</h3>
          {([
            ['makeup_look_school', 'Ask school clients', 'school clients', 'To skip one school, edit it in Schools & Courses.'],
            ['makeup_look_walkin', 'Ask walk-in clients', 'walk-in clients', 'To skip one session type (e.g. ID / Passport Photo), use its Look button under Walk-in sessions.'],
          ] as const).map(([field, title, who, hint]) => (
            <div key={field} className="flex items-center gap-3 border-2 border-line bg-canvas p-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-black uppercase text-ink">{title}</div>
                <p className="m-0 text-[11px] text-neutral-600">{hint}</p>
              </div>
              <span className={`text-[11px] font-black uppercase ${settings[field] ? 'text-emerald-700' : 'text-neutral-600'}`}>{settings[field] ? 'Asked' : 'Not asked'}</span>
              <Toggle label={title} on={!!settings[field]} disabled={saving}
                onChange={(value) => void saveSettings({ [field]: value }, `Preferred look for ${who} ${value ? 'switched ON' : 'switched OFF'}.`)} />
            </div>
          ))}
          <p className="m-0 text-[11px] text-neutral-600">
            Students choose Full makeup, Light / natural or Grooming only, and only when the package or an add-on includes makeup.
            The choice shows on the MUA station.
          </p>
        </div>
      )}

      {tab === 'walkin' && (
        <>
          {settings && !studio.walkinEnabled && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-gold bg-gold-wash px-3 py-2">
              <p className="m-0 text-xs font-bold text-ink">Walk-in is off, so the kiosk shows none of this. You can still set it up.</p>
              <button type="button" onClick={() => setTab('who')}
                className="btn-tactile min-h-9 cursor-pointer border border-line bg-panel px-3 text-[11px] font-black uppercase text-ink hover:bg-gold-wash">
                Go to Who can register
              </button>
            </div>
          )}
      <div className="grid grid-cols-1 xl:grid-cols-2 items-start gap-6">
        {/* Session types */}
        <div className="bg-panel border-2 border-line shadow-lux p-6">
          <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-ink m-0 pb-3 border-b-2 border-line mb-4">
            Walk-in Session Types{studio.loaded ? ` (${sessionTypes.length})` : ''}
          </h3>
          <div className="mb-3 flex justify-end">
            <NewButton label="Add session" onClick={() => { setEditForm(blankSession); setEditingId('new'); }} />
          </div>
          <ListSearch pager={sessionPager} label="Search session types" className="mb-2" />
          <ul className="space-y-2">
            {sessionPager.items.map((type) => (
              <li key={type.id} className={`@container border p-3 ${editingId === type.id ? 'border-gold bg-gold-wash' : 'border-neutral-300 bg-canvas'}`}>
                <div className="flex flex-wrap items-center gap-3 @min-[360px]:flex-nowrap">
                <div className="min-w-0 flex-1 basis-full wrap-anywhere @min-[360px]:basis-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-black text-sm uppercase text-ink">{type.name}</span>
                    {type.code && <span className="font-mono text-[10px] text-neutral-500">{type.code}</span>}
                    {type.on_location && (
                      <span className="inline-flex items-center gap-1 text-[9px] font-black uppercase px-1.5 py-0.5 border border-neutral-400 text-neutral-600">
                        <MapPin className="w-3 h-3" /> On location
                      </span>
                    )}
                  </div>
                </div>
                <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2">
                  <button type="button" disabled={saving}
                    onClick={async () => {
                      try {
                        await pb.collection('session_types').update(type.id, { is_active: !type.is_active });
                        await studio.refresh();
                      } catch (err) { toast.error(errorText(err)); }
                    }}
                    className={`btn-tactile px-2 py-1 text-[10px] font-black uppercase border cursor-pointer ${
                      type.is_active ? 'border-emerald-400 text-emerald-700 bg-emerald-50' : 'border-neutral-300 text-neutral-500 bg-neutral-100'
                    }`}>
                    {type.is_active ? 'Offered' : 'Off'}
                  </button>
                  <button type="button" disabled={saving}
                    title={type.makeup_look_off ? 'The kiosk does not ask these clients for a preferred look' : 'The kiosk asks these clients for a preferred look'}
                    aria-pressed={!type.makeup_look_off}
                    onClick={async () => {
                      try {
                        await pb.collection('session_types').update(type.id, { makeup_look_off: !type.makeup_look_off });
                        await studio.refresh();
                      } catch (err) { toast.error(errorText(err)); }
                    }}
                    className={`btn-tactile px-2 py-1 text-[10px] font-black uppercase border cursor-pointer ${
                      type.makeup_look_off ? 'border-neutral-300 text-neutral-500 bg-neutral-100' : 'border-gold text-gold-soft bg-gold-wash'
                    }`}>
                    {type.makeup_look_off ? 'No look' : 'Look'}
                  </button>
                  <span className={recordActionGroup}>
                    <RecordActionButton variant="edit" recordName={type.name} onClick={() => {
                      setEditingId(type.id);
                      setEditForm({ name: type.name, code: type.code || '', on_location: !!type.on_location, is_active: !!type.is_active });
                    }} />
                    <RecordActionButton variant="delete" recordName={type.name} onClick={() => setDeleting(type)} />
                  </span>
                </div>
                </div>
              </li>
            ))}</ul>
          <ListPager pager={sessionPager} noun="session types" />
          {editingId && (
            <Modal title={editingId === 'new' ? 'New session type' : 'Edit session type'} subtitle={sessionTypes.find((t) => t.id === editingId)?.name} icon={Camera} size="md"
              busy={saving} onClose={() => setEditingId('')}>
              <form onSubmit={(event) => void saveSession(event)} className="space-y-3">
                <div>
                  <label htmlFor="edit-session-name" className={label}>Session name <span className="text-red-600">*</span></label>
                  <input id="edit-session-name" required maxLength={80} autoFocus placeholder="e.g. Family Portrait" value={editForm.name}
                    onChange={(event) => setEditForm({ ...editForm, name: event.target.value })} className={input} />
                </div>
                <div>
                  <label htmlFor="edit-session-code" className={label}>Code</label>
                  <input id="edit-session-code" maxLength={20} value={editForm.code}
                    onChange={(event) => setEditForm({ ...editForm, code: event.target.value })} className={`${input} uppercase`} />
                </div>
                <label className="flex items-center gap-2 min-h-[42px] text-[11px] font-bold text-ink cursor-pointer">
                  <input type="checkbox" checked={editForm.on_location} onChange={(event) => setEditForm({ ...editForm, on_location: event.target.checked })}
                    className="w-4 h-4 accent-[var(--color-gold)]" />
                  Outside the studio (asks date &amp; venue)
                </label>
                <div className="flex justify-end gap-2 pt-2 border-t border-line">
                  <button type="button" disabled={saving} onClick={() => setEditingId('')}
                    className="btn-tactile min-h-[42px] px-4 border border-neutral-400 text-ink text-xs font-black uppercase cursor-pointer disabled:opacity-50">Cancel</button>
                  <button type="submit" disabled={saving || !editForm.name.trim()}
                    className="btn-tactile min-h-[42px] px-5 inline-flex items-center gap-2 bg-gold text-on-gold text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
                    <Save className="w-4 h-4" /> {editingId === 'new' ? 'Add Session' : 'Save Session'}
                  </button>
                </div>
              </form>
            </Modal>
          )}
        </div>

        {/* Walk-in terms */}
        <div className="bg-panel border-2 border-line shadow-lux p-6 flex flex-col">
          <h3 className="flex items-center gap-2 text-xs sm:text-sm font-black uppercase tracking-wider text-ink m-0 pb-3 border-b-2 border-line mb-4">
            <ScrollText className="w-4 h-4 text-gold-soft" /> Walk-in Terms &amp; Conditions
          </h3>
          <p className="text-[11px] text-neutral-500 mb-2">
            One clause per line. Shown at the kiosk for walk-in clients and printed on their claim stub. School clients keep the graduation terms.
          </p>
          <textarea value={terms} rows={12} onChange={(event) => { setTerms(event.target.value); setTermsDirty(true); }}
            className="w-full text-xs leading-relaxed px-3 py-2 border border-neutral-400 bg-canvas focus:bg-panel" />
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={() => void saveTerms()} disabled={saving || !termsDirty || !settings}
              className="btn-tactile flex-1 min-h-[42px] inline-flex items-center justify-center gap-2 bg-gold text-on-gold text-xs font-black uppercase tracking-wider cursor-pointer disabled:opacity-50">
              <Save className="w-4 h-4" /> Save Terms
            </button>
            {termsDirty && (
              <button type="button" onClick={() => setTermsDirty(false)}
                className="btn-tactile min-h-[42px] px-4 border border-neutral-400 text-ink text-xs font-black uppercase cursor-pointer">Undo</button>
            )}
          </div>
        </div>
      </div>
        </>
      )}

      <ConfirmModal
        isOpen={!!deleting}
        title="Remove Session Type"
        message={<>Remove <strong>{deleting?.name}</strong>? A session type already used by job orders can only be switched off.</>}
        confirmText="Remove"
        isDestructive
        onConfirm={removeSession}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
};
