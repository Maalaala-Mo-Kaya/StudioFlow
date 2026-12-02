import { CalendarDays } from 'lucide-react';
import { studioDate } from '../../utils/studioDay';
import type { DayChoice } from '../../utils/dayChoice';

const segment = 'btn-tactile min-h-10 px-3 text-[11px] font-black uppercase tracking-wider border cursor-pointer';

/** Today / All days / a chosen day, for station lists (clients registered that studio day). */
export function DayFilter({ id, value, onChange, label = 'Registered' }: {
  id: string;
  value: DayChoice;
  onChange: (value: DayChoice) => void;
  label?: string;
}) {
  const picked = value !== 'today' && value !== 'all' && value !== studioDate();
  return (
    <div role="group" aria-label={`${label}: day`} className="flex flex-wrap items-center gap-1.5">
      <span className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wider text-neutral-600">
        <CalendarDays className="size-3.5" aria-hidden="true" /> {label}
      </span>
      {(['today', 'all'] as const).map((choice) => {
        const on = choice === 'today' ? value === 'today' || value === studioDate() : value === 'all';
        return (
          <button key={choice} type="button" aria-pressed={on} onClick={() => onChange(choice)}
            className={`${segment} ${on ? 'bg-obsidian text-gold border-line' : 'bg-canvas text-neutral-700 border-neutral-300 hover:border-line'}`}>
            {choice === 'today' ? 'Today' : 'All days'}
          </button>
        );
      })}
      <label htmlFor={id} className="sr-only">Pick a day</label>
      <input id={id} type="date" max={studioDate()} value={picked ? value : ''}
        onChange={(event) => onChange(event.target.value || 'today')}
        className={`min-h-10 border px-2 font-mono text-xs ${picked ? 'border-gold bg-gold-wash text-ink' : 'border-neutral-300 bg-canvas text-neutral-600'}`} />
    </div>
  );
}
