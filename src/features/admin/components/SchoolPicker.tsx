import { useState, type ReactNode } from 'react';
import { AlertTriangle, Check, School, Search } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import type { Organization } from '../../../types';
import { useStudioSettings } from '../../../hooks/useStudioSettings';
import { hasEveryWord } from '../../../utils/wordSearch';

/** Past this many schools the popup gets a search box. */
const SEARCH_FROM = 9;

interface PickerProps {
  title: string;
  subtitle: string;
  schools: Organization[];
  /** Ticked now; none = every school. */
  value: string[];
  allHint: string;
  hint: string;
  warning?: ReactNode;
  /** A caution shown on a school's row, e.g. "No College". */
  noteFor?: (id: string) => string;
  saving?: boolean;
  saveWord?: string;
  onSave: (ids: string[]) => void | Promise<void>;
  onClose: () => void;
}

/** A popup to tick schools, saved only with its button. None ticked = every school. */
export function SchoolPickerModal({ title, subtitle, schools, value, allHint, hint, warning, noteFor, saving, saveWord = 'Save', onSave, onClose }: Readonly<PickerProps>) {
  // Ids with no row (archived or removed schools) stay until "Every school" is chosen, so Save never widens by itself.
  const [picked, setPicked] = useState(value);
  const [query, setQuery] = useState('');
  const unlisted = picked.filter((id) => !schools.some((school) => school.id === id)).length;
  const shown = schools.filter((school) => hasEveryWord(`${school.name} ${school.code ?? ''}`, query));
  const toggle = (id: string) => setPicked((list) => (list.includes(id) ? list.filter((item) => item !== id) : [...list, id]));

  const option = (ticked: boolean) => `flex min-h-12 w-full cursor-pointer items-center gap-3 border-2 px-3 text-left text-xs ${
    ticked ? 'border-gold bg-gold-wash' : 'border-line bg-canvas hover:border-gold'}`;
  const box = (ticked: boolean) => (
    <span aria-hidden="true" className={`flex size-5 shrink-0 items-center justify-center border-2 ${ticked ? 'border-gold bg-gold text-on-gold' : 'border-neutral-400'}`}>
      {ticked && <Check className="size-4" />}
    </span>
  );
  const count = !picked.length ? 'every school' : picked.length === 1 ? '1 school' : `${picked.length} schools`;

  return (
    <Modal title={title} subtitle={subtitle} icon={School} size="lg" busy={saving} onClose={onClose}
      footer={<>
        <button type="button" onClick={onClose} disabled={saving}
          className="btn-tactile min-h-11 cursor-pointer border border-line px-4 text-xs font-black uppercase">Cancel</button>
        <button type="button" onClick={() => void onSave(picked)} disabled={saving}
          className="btn-tactile min-h-11 cursor-pointer bg-gold px-5 text-xs font-black uppercase text-on-gold disabled:opacity-40">
          {saving ? 'Saving…' : `${saveWord}: ${count}`}
        </button>
      </>}>
      <div className="flex flex-col gap-3 font-sans text-ink">
        {typeof warning === 'string'
          ? <p className="m-0 border border-amber-400 bg-amber-50 p-2 text-[11px] text-amber-900">{warning}</p>
          : warning}
        <button type="button" aria-pressed={!picked.length} onClick={() => setPicked([])} className={option(!picked.length)}>
          {box(!picked.length)}
          <span><b className="block uppercase">Every school</b><span className="text-[11px] text-neutral-600">{allHint}</span></span>
        </button>
        {schools.length >= SEARCH_FROM && (
          <label className="relative block">
            <span className="sr-only">Search schools</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name or code"
              className="min-h-10 w-full border border-neutral-400 bg-panel pl-9 pr-3 text-sm" />
          </label>
        )}
        <p className="m-0 text-[11px] text-neutral-600">{hint}</p>
        {unlisted > 0 && <p className="m-0 text-[11px] font-bold text-amber-700">Also includes {unlisted} archived or removed school{unlisted === 1 ? '' : 's'}. Choose Every school to drop {unlisted === 1 ? 'it' : 'them'}.</p>}
        <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
          {shown.map((school) => {
            const ticked = picked.includes(school.id);
            const note = noteFor?.(school.id) ?? '';
            // A school the chosen level doesn't fit is dimmed and flagged, but can still be ticked.
            const dim = !!note && !ticked;
            return (
              <li key={school.id}>
                <button type="button" aria-pressed={ticked} onClick={() => toggle(school.id)}
                  className={`${option(ticked)} ${dim ? '!border-dashed opacity-70' : ''} ${note && ticked ? '!border-amber-500' : ''}`}>
                  {box(ticked)}
                  <span className="min-w-0 wrap-anywhere"><b className="block">{school.name}</b>
                    {school.code && <span className="font-mono text-[10px] uppercase text-neutral-600">{school.code}</span>}
                    {note && <span className={`block text-[10px] font-bold ${ticked ? 'text-amber-700' : 'text-neutral-600'}`}>{note}</span>}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {!shown.length && <p className="m-0 text-center text-xs text-neutral-600">{schools.length ? 'No school matches.' : 'No active schools yet.'}</p>}
      </div>
    </Modal>
  );
}

/** "Which schools get this?" on a package or add-on: one line, chosen in the popup. */
export function SchoolsField({ what, schools, value, onChange, noteFor, warning }: Readonly<{
  what: 'package' | 'add-on';
  /** Every school; the popup offers the active ones. */
  schools: Organization[];
  value: string[];
  onChange: (ids: string[]) => void;
  noteFor?: (id: string) => string;
  /** A problem with the choice (see OfferWarning): marks the field and shows at the top of the popup. */
  warning?: ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const active = schools.filter((school) => school.is_active !== false);
  const names = schools.filter((school) => value.includes(school.id)).map((school) => school.code || school.name);
  // Whether the kiosk would show a school-only item right now (School mode).
  const { settings } = useStudioSettings(value.length > 0);
  const hidden = !!settings && !value.some((id) => settings.kiosk_schools?.ids?.includes(id));
  return (
    <div>
      <span className="block text-[11px] font-black uppercase mb-1">Which schools get this {what}?</span>
      <div className={`flex min-h-[38px] items-center gap-2 border bg-canvas p-1 ${warning ? 'border-amber-500' : 'border-neutral-300'}`}>
        {warning && <AlertTriangle aria-label="Needs a look" className="ml-1 size-4 shrink-0 text-amber-600" />}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1 pl-1">
          {!value.length ? <span className="text-[11px] font-bold text-ink">Every school</span>
            : names.length ? names.map((name) => <span key={name} className="border border-gold bg-gold-wash px-1.5 py-0.5 text-[10px] font-black uppercase text-gold-soft">{name}</span>)
              : <span className="text-[11px] font-bold text-red-600">A removed school only (nobody sees it)</span>}
        </span>
        <button type="button" onClick={() => setOpen(true)}
          className="btn-tactile min-h-[30px] shrink-0 cursor-pointer border border-line px-3 text-[10px] font-black uppercase">Choose schools</button>
      </div>
      <p className="m-0 mt-1 text-[11px] leading-snug text-neutral-500">
        {!value.length ? `Every school can get this ${what}.`
          : `Never for walk-in clients. Kiosk shows it only while School mode has one of these schools${hidden ? ': it doesn’t now, so it is hidden.' : '.'}`}
      </p>
      {open && (
        <SchoolPickerModal title="Which schools?" subtitle={`Who gets this ${what}.`} schools={active} value={value} saveWord="Use" noteFor={noteFor} warning={warning}
          allHint={`Students of any school get this ${what}.`} hint={`Or tick the schools this ${what} is made for.`}
          onClose={() => setOpen(false)} onSave={(ids) => { onChange(ids); setOpen(false); }} />
      )}
    </div>
  );
}
