import { useId, useMemo } from 'react';
import { Search, X } from 'lucide-react';
import type { Registration } from '../../../types';
import { ClientGroupFilter } from '../../../components/common/ClientGroupFilter';
import { SearchableSelect } from '../../../components/common/SearchableSelect';
import { matchesClientGroup } from '../../../utils/clientGroup';
import { emptyQueueFilters, levelKey, queueFiltersActive, type QueueFilterValue } from '../queueFilters';

// Every control alike: one height, one border, one surface, one type size (inline: the tab bar's row).
const control = 'h-12 border-2 border-line bg-panel px-3 text-sm font-bold text-ink hover:border-gold focus-visible:border-gold focus-visible:outline-2 focus-visible:outline-gold';

/**
 * Search (name, job order, priority #, student ID, school, course, section…) plus school / walk-in,
 * level and course pickers for the Photo Floor lists. Options come from the clients listed.
 */
export function QueueFilters({ registrations, value, onChange, shown, total, inline = false }: {
  registrations: Registration[];
  value: QueueFilterValue;
  onChange: (value: QueueFilterValue) => void;
  /** Clients matching, of `total`: shown while a filter is on. */
  shown: number;
  total: number;
  /** One row without its own box, beside the tabs (the Photo Floor's tab bar). */
  inline?: boolean;
}) {
  const id = useId();
  const levels = useMemo(() => {
    const map = new Map<string, string>();
    for (const reg of registrations) {
      const name = reg.expand?.level?.name?.trim();
      if (name && matchesClientGroup(reg, value.group)) map.set(levelKey(name), name);
    }
    return [...map].sort((a, b) => a[1].localeCompare(b[1]));
  }, [registrations, value.group]);
  const courses = useMemo(() => {
    const map = new Map<string, string>();
    for (const reg of registrations) {
      const course = reg.expand?.course;
      if (!reg.course || !course || !matchesClientGroup(reg, value.group)) continue;
      if (value.level && levelKey(reg.expand?.level?.name) !== value.level) continue;
      map.set(reg.course, course.code ? `${course.code} · ${course.name}` : course.name);
    }
    return [...map].sort((a, b) => a[1].localeCompare(b[1]));
  }, [registrations, value.group, value.level]);
  const active = queueFiltersActive(value);
  const set = (change: Partial<QueueFilterValue>) => onChange({ ...value, ...change });

  return (
    <div className={inline ? 'min-w-0 flex-1' : 'mb-4 space-y-2 border-2 border-line bg-panel p-3'}>
      <div className={`flex flex-wrap items-center gap-2 ${inline ? 'justify-end' : ''}`}>
        <label htmlFor={`${id}-search`} className={`relative min-w-0 ${inline ? 'flex-[1_1_18rem] max-w-2xl' : 'flex-[1_1_16rem]'}`}>
          <span className="sr-only">Find a client</span>
          {/* The search is what photographers reach for first: gold, larger, readable placeholder. */}
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-gold" aria-hidden="true" />
          <input id={`${id}-search`} type="search" value={value.search} autoComplete="off"
            onChange={(event) => set({ search: event.target.value })}
            placeholder="Find: name, job order, priority #, course, section…"
            className="h-12 w-full border-2 border-gold bg-panel pl-11 pr-3 text-base font-semibold text-ink placeholder:font-normal placeholder:text-neutral-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-gold" />
        </label>
        <div className={inline ? 'w-full sm:w-56' : 'w-full sm:w-64'}>
          <ClientGroupFilter id={`${id}-group`} value={value.group} registrations={registrations}
            onChange={(group) => set({ group, level: '', course: '' })} className="h-12 text-sm hover:border-gold" />
        </div>
        <label htmlFor={`${id}-level`} className="sr-only">Level</label>
        <select id={`${id}-level`} value={value.level} onChange={(event) => set({ level: event.target.value, course: '' })}
          disabled={!levels.length} className={`${control} w-40 disabled:opacity-50`}>
          <option value="">All levels</option>
          {levels.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
        <label htmlFor={`${id}-course`} className="sr-only">Course or strand</label>
        <div className="w-52">
          <SearchableSelect id={`${id}-course`} value={value.course} disabled={!courses.length} onChange={(course) => set({ course })}
            placeholder="All courses / strands" emptyText="No course matches."
            options={[{ value: '', label: 'All courses / strands' }, ...courses.map(([courseId, label]) => ({ value: courseId, label }))]}
            className={`${control} w-full disabled:opacity-50`} />
        </div>
        {active && (
          <button type="button" onClick={() => onChange({ ...emptyQueueFilters, day: value.day })}
            className="btn-tactile inline-flex h-12 items-center gap-1.5 border-2 border-gold bg-gold-wash px-4 text-sm font-black text-ink cursor-pointer">
            <X className="size-3.5" aria-hidden="true" /> Clear{inline && ` · ${shown} of ${total}`}
          </button>
        )}
      </div>
      {active && !inline && (
        <p role="status" className="m-0 font-mono text-[11px] text-neutral-600">
          {shown} of {total} client{total === 1 ? '' : 's'} match
        </p>
      )}
    </div>
  );
}
