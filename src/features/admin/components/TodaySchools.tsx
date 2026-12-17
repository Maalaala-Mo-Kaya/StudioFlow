import { useState } from 'react';
import { AlertTriangle, School } from 'lucide-react';
import { SchoolPickerModal } from './SchoolPicker';
import type { Organization, StudioSettings } from '../../../types';
import { studioDate, studioDayOf } from '../../../utils/studioDay';

interface Props {
  value: StudioSettings['kiosk_schools'];
  /** Active schools. */
  schools: Organization[];
  /** The schools the kiosk offers now (those with something to pick); null while it is loading. */
  openSchoolIds: string[] | null;
  saving: boolean;
  onSave: (ids: string[], message: string) => Promise<void>;
}

const nameOf = (school: Organization) => school.code || school.name;

/**
 * Admin: the school(s) being photographed now. The kiosk offers only them until this is changed.
 * One line on the page; the choosing is in a popup, so nothing on the page moves.
 */
export function TodaySchools({ value, schools, openSchoolIds, saving, onSave }: Readonly<Props>) {
  const ids = value?.ids ?? [];
  const chosen = schools.filter((school) => ids.includes(school.id));
  const day = studioDayOf(value?.at);
  const unready = openSchoolIds ? chosen.filter((school) => !openSchoolIds.includes(school.id)) : [];
  // The first thing to look at, if any.
  const warning = !ids.length ? ''
    : !chosen.length ? 'The school set here is archived or deleted, so the kiosk takes no school.'
      : unready.length ? `${unready.map(nameOf).join(', ')} can’t be picked yet: add a level with courses, and check that its level is on.`
        : day && day < studioDate() ? `Set on ${day}. Is this still the school you are photographing?`
          : '';

  const [open, setOpen] = useState(false);
  const save = async (picked: string[]) => {
    const names = schools.filter((school) => picked.includes(school.id)).map(nameOf).join(', ');
    await onSave(picked, picked.length ? `Kiosk set to ${names}.` : 'The kiosk takes every school.');
    setOpen(false);
  };

  return (
    <section aria-labelledby="today-schools" className="flex flex-wrap items-center gap-3 border-2 border-line bg-canvas p-3">
      <span className="flex size-9 shrink-0 items-center justify-center bg-obsidian text-gold">
        <School className="size-5" aria-hidden="true" />
      </span>
      <div className="min-w-40 flex-1">
        <h4 id="today-schools" className="m-0 text-sm font-black uppercase text-ink">Today’s school</h4>
        {warning ? (
          <p role="alert" title={warning} className="m-0 flex items-center gap-1 text-[11px] font-bold text-red-600">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" /> <span className="truncate">{warning}</span>
          </p>
        ) : (
          <p className="m-0 truncate text-[11px] text-neutral-600">
            {ids.length ? <b className="text-ink">{chosen.map((school) => school.name).join(', ')}</b> : 'All schools'}
          </p>
        )}
      </div>
      <button type="button" onClick={() => setOpen(true)} disabled={saving}
        className="btn-tactile min-h-10 cursor-pointer bg-gold px-4 text-[11px] font-black uppercase tracking-wider text-on-gold disabled:opacity-40">
        Choose school
      </button>

      {open && (
        <SchoolPickerModal title="Today’s school" subtitle="The kiosk offers only what you tick, until you change it." schools={schools}
          value={ids} warning={warning} saving={saving} allHint="Students choose their school themselves."
          hint="Or tick the school you are photographing. With more than one, students are asked their school first."
          onSave={save} onClose={() => setOpen(false)} />
      )}
    </section>
  );
}
