// Form controls shared by the package builder and the add-on forms.
import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../../../components/common/Modal';
import type { RevenueCategory } from '../../../types';
import { formatCurrency } from '../../../utils/formatters';
import { revenueLabels } from '../packageLabels';
import type { PackageKind } from '../useAdminData';
import { levelLabel, type LevelKind } from '../../../utils/levelKinds';
import { hasSomeLevel, levelKeysOf, levelMismatch, mismatchText } from '../../../utils/schoolOffer';
import type { Level, Organization } from '../../../types';

/**
 * A form field shown as one line (label, what is chosen, a Change button); the choices open in a popup, so a
 * long list (many levels or schools) never makes the form taller. Choices apply at once; Done closes.
 */
export function PopupField({ label, title, summary, invalid = false, required = false, warning, children }: {
  label: string; title: string; summary: React.ReactNode; invalid?: boolean; required?: boolean;
  /** A problem with the choice: marks the field and is shown at the top of the popup too. */
  warning?: React.ReactNode; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <span className="block text-[11px] font-black uppercase mb-1">{label}{required && <span className="text-red-600"> *</span>}</span>
      <div className={`flex min-h-[38px] items-center gap-2 border bg-canvas p-1 ${invalid ? 'border-red-500' : warning ? 'border-amber-500' : 'border-neutral-300'}`}>
        {warning && <AlertTriangle aria-label="Needs a look" className="ml-1 size-4 shrink-0 text-amber-600" />}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1 pl-1 text-[11px] font-bold text-ink">{summary}</span>
        <button type="button" onClick={() => setOpen(true)}
          className="btn-tactile min-h-[30px] shrink-0 cursor-pointer border border-line px-3 text-[10px] font-black uppercase">Change</button>
      </div>
      {open && (
        <Modal title={title} size="md" onClose={() => setOpen(false)}
          footer={<button type="button" onClick={() => setOpen(false)}
            className="btn-tactile min-h-11 cursor-pointer bg-gold px-5 text-xs font-black uppercase text-on-gold">Done</button>}>
          <div className="space-y-3 font-sans text-ink">{warning}{children}</div>
        </Modal>
      )}
    </div>
  );
}

const chip = 'border border-gold bg-gold-wash px-1.5 py-0.5 text-[10px] font-black uppercase text-gold-soft';

/**
 * Plain-words alert for a level / school choice that can't work (see utils/schoolOffer.ts `levelMismatch`):
 * red when nobody would ever see the item, amber when only some schools' students miss out.
 */
export function OfferWarning({ nobody, text, what }: { nobody: boolean; text: string; what: 'package' | 'add-on' }) {
  return (
    <div role="alert" className={`flex items-start gap-2 border-2 px-3 py-2 font-sans ${nobody ? 'border-red-500 bg-red-50 text-red-900' : 'border-amber-500 bg-amber-50 text-amber-900'}`}>
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 text-[11px] leading-snug">
        <b className="block text-xs">{nobody ? `No one will see this ${what}` : `Some students won’t see this ${what}`}</b>
        {text}
      </div>
    </div>
  );
}

/**
 * Everything the School levels and Which schools fields need to agree with each other: levels the chosen
 * schools lack are greyed out, schools lacking the chosen level are greyed out, and a plain-words warning
 * when a chosen school can never match. One call per form (package builder, add-on edit).
 */
export function offerCheck(a: {
  what: 'package' | 'add-on'; levelKinds: readonly LevelKind[]; levels: readonly string[]; schoolIds: readonly string[];
  organizations: readonly Organization[]; schoolLevels: readonly Level[];
}) {
  const label = levelLabel(a.levels, a.levelKinds);
  const found = levelMismatch(a.schoolIds, a.levels, a.organizations, a.schoolLevels);
  const chosen = a.organizations.filter((school) => a.schoolIds.includes(school.id));
  return {
    available: levelKeysOf(a.schoolIds, a.schoolLevels),
    schoolNames: chosen.map((school) => school.code || school.name).join(', '),
    noteFor: (id: string) => (hasSomeLevel(id, a.levels, a.schoolLevels) ? '' : `Has no ${label} level`),
    warning: found ? <OfferWarning nobody={found.nobody} what={a.what} text={mismatchText(found, label, a.what)} /> : null,
    nobody: !!found?.nobody,
  };
}

/** School levels as a one-line field; the level buttons are in its popup. */
export function PackageLevelsField({ kinds, value, onChange, addOn = false, available = null, schoolNames = '', warning }: {
  kinds: readonly LevelKind[]; value: readonly string[]; onChange: (value: string[]) => void;
  addOn?: boolean; available?: ReadonlySet<string> | null; schoolNames?: string; warning?: React.ReactNode;
}) {
  const label = (key: string) => kinds.find((kind) => kind.key === key)?.label ?? key;
  return (
    <PopupField label="School levels" title="School levels" warning={warning}
      summary={value.length ? value.map((key) => <span key={key} className={chip}>{label(key)} only</span>) : 'Every level'}>
      <PackageLevelsInput addOn={addOn} kinds={kinds} value={value} onChange={onChange} available={available} schoolNames={schoolNames} />
    </PopupField>
  );
}

/** Where the money goes as a one-line field (required); the Studio / MUA choice is in its popup. */
export function RevenueField({ value, onChange, children }: {
  value: RevenueCategory | ''; onChange: (value: RevenueCategory | '') => void; children?: React.ReactNode;
}) {
  return (
    <PopupField label="Money goes to" title="Where the money goes" required invalid={!value}
      summary={value ? <span className={chip}>{revenueLabels[value]}</span> : <span className="text-red-600">Choose Studio or MUA</span>}>
      <RevenueInput bare value={value} onChange={onChange} />
      {children}
    </PopupField>
  );
}

/** Where a package's or add-on's money goes: two clear buttons (Studio / MUA), like "Offered To". */
export function RevenueInput({ value, onChange, addOn = false, bare = false }: {
  value: RevenueCategory | ''; onChange: (value: RevenueCategory | '') => void; addOn?: boolean;
  /** Label only for screen readers, when a card title already says it. */
  bare?: boolean;
}) {
  const choices = [
    { id: 'studio' as const, title: `${revenueLabels.studio}${addOn ? ' · Studio Add-ons' : ''}`, hint: 'Prints, frames, shoot: the studio keeps it' },
    { id: 'mua' as const, title: `${revenueLabels.mua}${addOn ? ' · MUA Services' : ''}`, hint: 'Makeup / grooming: paid out to the MUA' },
  ];
  return (
    <fieldset>
      <legend className={bare ? 'sr-only' : 'block text-[11px] font-black uppercase mb-1'}>Money goes to <span className="text-red-600">*</span></legend>
      <div role="radiogroup" aria-label="Money goes to" className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        {choices.map((choice) => (
          <button key={choice.id} type="button" role="radio" aria-checked={value === choice.id} onClick={() => onChange(choice.id)}
            className={`btn-tactile min-h-[46px] px-3 py-1.5 border text-left cursor-pointer ${
              value === choice.id ? 'bg-gold text-on-gold border-gold' : `bg-canvas text-ink ${value ? 'border-neutral-300' : 'border-red-500'} hover:border-gold`
            }`}>
            <span className="block text-[11px] font-black uppercase">{choice.title}</span>
            <span className={`block text-[10px] font-sans ${value === choice.id ? 'opacity-80' : 'text-neutral-500'}`}>{choice.hint}</span>
          </button>
        ))}
      </div>
      {!value && <p className="mt-1 text-[10px] font-bold text-red-600">Choose Studio or MUA.</p>}
    </fieldset>
  );
}

/** A catalog record's revenue type; a missing one is a red warning (its sales stay unallocated). */
export function RevenueBadge({ value }: { value?: RevenueCategory | '' }) {
  if (value) return <span className="text-[10px] font-bold uppercase">{revenueLabels[value]}</span>;
  return (
    <span title="Its sales can't be counted as Studio or MUA revenue. Edit it and choose one."
      className="px-2 py-0.5 text-[10px] font-black uppercase border border-red-500 bg-red-50 text-red-700">
      {revenueLabels['']}: edit to choose
    </span>
  );
}

export function MuaRequirementInput({ checked, onChange, revenue, amount }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  revenue: RevenueCategory | '';
  amount: number;
}) {
  if (revenue !== 'mua' && !checked) return null;
  return (
    <fieldset className="border border-neutral-400 bg-panel px-3 py-2">
      <legend className="px-1 text-[10px] font-black uppercase">MUA service</legend>
      <label className="flex items-center gap-2 text-[11px] font-bold uppercase">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)}
          className="size-4 accent-gold" />
        {revenue === 'mua' ? 'This is an MUA Service' : 'Keep existing Makeup / Grooming queue requirement'}
      </label>
      {revenue === 'mua' ? (
        <div className="mt-1 space-y-1 text-xs text-neutral-600">
          {checked && <p className="font-bold text-gold-soft">{formatCurrency(amount, { exact: true })} per completion before discounts</p>}
          <p>Use this for standalone MUA charges. For portrait bundles, price the MUA service as a separate add-on.</p>
        </div>
      ) : <p className="mt-1 text-xs text-neutral-600">This item keeps its queue requirement. Artist earnings need a verified MUA allocation.</p>}
    </fieldset>
  );
}

export function MuaRequirementBadge({ required, revenue }: { required?: boolean; revenue?: RevenueCategory | '' }) {
  return (
    <span className={`inline-block px-2 py-0.5 text-[10px] font-bold uppercase border ${
      required ? 'bg-gold-wash border-gold text-gold-soft' : 'bg-panel border-neutral-300 text-neutral-700'
    }`}>
      {required ? (revenue === 'mua' ? 'MUA Service' : 'MUA Queue Only') : 'No MUA Required'}
    </span>
  );
}

export function DefaultAddOnInput({ checked, onChange, disabled }: {
  checked: boolean; onChange: (checked: boolean) => void; disabled: boolean;
}) {
  return (
    <fieldset className="mt-2 border border-neutral-400 bg-panel px-3 py-2" disabled={disabled}>
      <legend className="px-1 text-[10px] font-black uppercase">Default addon rule</legend>
      <label className="flex items-center gap-2 text-[11px] font-bold">
        <input type="checkbox" className="size-4 shrink-0 accent-gold" checked={checked}
          onChange={(event) => onChange(event.target.checked)} />
        Automatically apply if the client has no Makeup / Grooming service
      </label>
      {disabled ? <p className="mt-1 text-[10px] text-neutral-600">Choose the revenue type first.</p>
        : <p className="mt-1 text-[10px] text-neutral-600">Automatically adds this item when no Makeup / Grooming is selected (for example Wardrobe). Its revenue type decides where the money goes: Studio, or the MUA team.</p>}
    </fieldset>
  );
}

/**
 * An MUA add-on's studio share: pesos of its price the studio keeps (Hair only ₱100, share ₱20 → MUA
 * team ₱80). Shown only for MUA add-ons. Artists are paid the price minus this share.
 */
export function StudioShareInput({ value, onChange, revenue, amount }: {
  value: number; onChange: (value: number) => void; revenue: RevenueCategory | ''; amount: number;
}) {
  if (revenue !== 'mua') return null;
  const tooMuch = value > amount;
  const team = Math.max(0, amount - value);
  return (
    <fieldset className="mt-2 border border-neutral-400 bg-panel px-3 py-2">
      <legend className="px-1 text-[10px] font-black uppercase">Shares</legend>
      <label className="block text-[11px] font-bold uppercase">
        Studio share (₱)
        <input type="number" min="0" max={amount} step="1" value={value}
          onChange={(event) => onChange(Math.max(0, Number(event.target.value) || 0))}
          className={`mt-1 block w-full max-w-40 p-1.5 border bg-canvas font-black ${tooMuch ? 'border-red-500' : 'border-neutral-400'}`} />
      </label>
      {tooMuch ? <p className="mt-1 text-[10px] font-bold text-red-600">The studio share can't be more than the price ({formatCurrency(amount, { exact: true })}).</p>
        : <p className="mt-1 text-[10px] text-neutral-600">
          Of each {formatCurrency(amount, { exact: true })} sold: studio {formatCurrency(value, { exact: true })} · MUA team {formatCurrency(team, { exact: true })}. The artist is paid the price minus the share. Use 0 for no share. Orders keep the share they were sold with.
        </p>}
    </fieldset>
  );
}

/**
 * An add-on the cashier prices for each client (big frames of different kinds): no catalog price; the
 * kiosk shows "Price at the cashier" and no payment is taken until the cashier types it. Studio only.
 */
export function CounterPricedInput({ checked, onChange, revenue }: {
  checked: boolean; onChange: (checked: boolean) => void; revenue: RevenueCategory | '';
}) {
  if (revenue !== 'studio') return null;
  return (
    <label className={`mt-2 flex items-start gap-2 border px-3 py-2 cursor-pointer ${checked ? 'border-gold bg-gold-wash' : 'border-neutral-400 bg-panel'}`}>
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 size-4 accent-[var(--color-gold)]" />
      <span>
        <span className="block text-[11px] font-black uppercase">Price set by the cashier</span>
        <span className="block text-[10px] text-neutral-600">
          For items whose price differs per client (big frames). No catalog price: the kiosk shows &quot;Price at the cashier&quot;,
          the cashier types the price and a note (which frame), and no payment is taken until it is priced.
        </span>
      </span>
    </label>
  );
}

/** Which kiosk form offers the package. */
/**
 * School levels the package is for (none ticked = every level). The kiosk asks a school client's
 * level first when the levels have different packages, and shows only theirs.
 */
export const PackageLevelsInput: React.FC<{
  kinds: readonly LevelKind[]; value: readonly string[]; onChange: (value: string[]) => void;
  /** An add-on: its price is for those levels, and it is never offered to walk-in clients then. */
  addOn?: boolean;
  /** Level kinds the chosen schools have (null = no school chosen, all open). Others are greyed out. */
  available?: ReadonlySet<string> | null;
  /** Names of the chosen schools, to say why a level is greyed out. */
  schoolNames?: string;
}> = ({ kinds, value, onChange, addOn = false, available = null, schoolNames = '' }) => {
  // Levels saved on the package that no school has any more stay visible, so they can be unticked.
  const shown = [...kinds, ...value.filter((key) => !kinds.some((kind) => kind.key === key)).map((key) => ({ key, label: key }))];
  const toggle = (key: string) => onChange(value.includes(key) ? value.filter((item) => item !== key) : [...value, key]);
  const greyed = (key: string) => !!available && !available.has(key);
  const anyGreyed = shown.some((kind) => greyed(kind.key));
  return (
    <fieldset>
      <legend className="block text-[11px] font-black uppercase mb-1">School levels</legend>
      {shown.length === 0 ? (
        <p className="m-0 text-[11px] text-neutral-500">No school levels yet (Schools &amp; Courses). {addOn ? 'The add-on' : 'The package'} is offered to every level.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={value.length === 0} onClick={() => onChange([])}
              className={`btn-tactile min-h-[38px] px-3 border text-[10px] font-black uppercase cursor-pointer ${value.length === 0 ? 'bg-obsidian text-gold border-line' : 'bg-canvas text-neutral-600 border-neutral-300'}`}>
              Every level
            </button>
            {shown.map((kind) => {
              const on = value.includes(kind.key);
              const off = greyed(kind.key);
              // A greyed level can still be unticked, but not newly ticked.
              return (
                <button key={kind.key} type="button" aria-pressed={on} disabled={off && !on} onClick={() => toggle(kind.key)}
                  title={off ? `${schoolNames || 'The chosen schools'} ${schoolNames.includes(',') ? 'have' : 'has'} no ${kind.label} level` : undefined}
                  className={`btn-tactile min-h-[38px] px-3 border text-[10px] font-black uppercase ${
                    off ? (on ? 'border-amber-500 bg-amber-50 text-amber-900 cursor-pointer' : 'border-dashed border-neutral-300 bg-canvas text-neutral-400 opacity-60 cursor-not-allowed')
                      : `cursor-pointer ${on ? 'bg-obsidian text-gold border-line' : 'bg-canvas text-neutral-600 border-neutral-300'}`}`}>
                  {on ? '✓ ' : ''}{kind.label} only
                </button>
              );
            })}
          </div>
          {anyGreyed && (
            <p className="m-0 mt-1 text-[11px] leading-snug text-neutral-500">
              Greyed levels: {schoolNames || 'the chosen schools'} {schoolNames.includes(',') ? 'don’t' : 'doesn’t'} have them. Untick a school to open them up.
            </p>
          )}
          <p className="m-0 mt-1 text-[11px] leading-snug text-neutral-500">
            {value.length === 0
              ? 'Shown to every school client. Pick a level to offer it to those students only.'
              : addOn
                ? `Shown only to ${levelLabel(value, shown)} students, at this price (add one per level when the price differs). Not offered to walk-in clients.`
                : `Shown only to ${levelLabel(value, shown)} students. When the levels have different packages, the kiosk first asks the client their level.`}
          </p>
        </>
      )}
    </fieldset>
  );
};

/** Which clients an MUA add-on, or the automatic no-makeup add-on, is for. Other Studio add-ons are always for both. */
export const AddOnGenderInput: React.FC<{ value: 'male' | 'female' | 'both'; onChange: (value: 'male' | 'female' | 'both') => void; revenue: RevenueCategory | ''; automatic?: boolean }> = ({ value, onChange, revenue, automatic }) => {
  if (revenue !== 'mua' && !automatic) return null;
  return (
    <fieldset>
      <legend className="block text-[11px] font-black uppercase mb-1">Gender</legend>
      <div className="grid grid-cols-3 gap-1.5">
        {(['male', 'female', 'both'] as const).map((option) => (
          <button key={option} type="button" aria-pressed={value === option} onClick={() => onChange(option)}
            className={`btn-tactile min-h-[38px] px-2 border text-[10px] font-black uppercase cursor-pointer ${
              value === option ? 'bg-obsidian text-gold border-line' : 'bg-canvas text-neutral-600 border-neutral-300'
            }`}>
            {option === 'male' ? 'Male' : option === 'female' ? 'Female' : 'Both'}
          </button>
        ))}
      </div>
    </fieldset>
  );
};

export const PackageKindInput: React.FC<{ value: PackageKind; onChange: (value: PackageKind) => void }> = ({ value, onChange }) => (
  <fieldset>
    <legend className="block text-[11px] font-black uppercase mb-1">Offered to</legend>
    <div className="grid grid-cols-3 gap-1.5">
      {(['school', 'walkin', 'both'] as const).map((kind) => (
        <button key={kind} type="button" aria-pressed={value === kind} onClick={() => onChange(kind)}
          className={`btn-tactile min-h-[38px] px-2 border text-[10px] font-black uppercase cursor-pointer ${
            value === kind ? 'bg-obsidian text-gold border-line' : 'bg-canvas text-neutral-600 border-neutral-300'
          }`}>
          {kind === 'school' ? 'School' : kind === 'walkin' ? 'Walk-in' : 'Both'}
        </button>
      ))}
    </div>
  </fieldset>
);
