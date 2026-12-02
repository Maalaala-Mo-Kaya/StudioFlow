import { useId, useMemo } from 'react';
import { Search, X } from 'lucide-react';
import type { Registration } from '../../../types';
import { ClientGroupFilter } from '../../../components/common/ClientGroupFilter';
import { matchesClientGroup } from '../../../utils/clientGroup';
import { emptyQueueFilters, levelKey, queueFiltersActive, type QueueFilterValue } from '../queueFilters';

const control = 'min-h-11 border border-neutral-400 bg-panel px-2 text-sm font-bold';

/**
 * Search (name, job order, priority #, student ID, school, course, section…) plus school / walk-in,
 * level and course pickers for the Photo Floor lists. Options come from the clients listed.
 */
export function QueueFilters({ registrations, value, onChange, shown, total }: {
  registrations: Registration[];
  value: QueueFilterValue;
  onChange: (value: QueueFilterValue) => void;
  /** Clients matching, of `total`: shown while a filter is on. */
  shown: number;
  total: number;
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
    <div className="mb-4 space-y-2 border-2 border-line bg-panel p-3">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-search`} className="relative min-w-0 flex-[1_1_16rem]">
          <span className="sr-only">Find a client</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-500" aria-hidden="true" />
          <input id={`${id}-search`} type="search" value={value.search} autoComplete="off"
            onChange={(event) => set({ search: event.target.value })}
            placeholder="Find: name, job order, priority #, course, section…"
            className="min-h-11 w-full border border-neutral-400 bg-canvas pl-9 pr-3 text-sm font-bold focus:bg-panel" />
        </label>
        <div className="w-full sm:w-64">
          <ClientGroupFilter id={`${id}-group`} value={value.group} registrations={registrations}
            onChange={(group) => set({ group, level: '', course: '' })} />
        </div>
        <label htmlFor={`${id}-level`} className="sr-only">Level</label>
        <select id={`${id}-level`} value={value.level} onChange={(event) => set({ level: event.target.value, course: '' })}
          disabled={!levels.length} className={`${control} disabled:opacity-50`}>
          <option value="">All levels</option>
          {levels.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
        <label htmlFor={`${id}-course`} className="sr-only">Course or strand</label>
        <select id={`${id}-course`} value={value.course} onChange={(event) => set({ course: event.target.value })}
          disabled={!courses.length} className={`${control} max-w-[16rem] disabled:opacity-50`}>
          <option value="">All courses / strands</option>
          {courses.map(([courseId, label]) => <option key={courseId} value={courseId}>{label}</option>)}
        </select>
        {active && (
          <button type="button" onClick={() => onChange(emptyQueueFilters)}
            className="btn-tactile inline-flex min-h-11 items-center gap-1 border border-line px-3 text-[11px] font-black uppercase tracking-wider cursor-pointer">
            <X className="size-3.5" aria-hidden="true" /> Clear
          </button>
        )}
      </div>
      {active && (
        <p role="status" className="m-0 font-mono text-[11px] text-neutral-600">
          {shown} of {total} client{total === 1 ? '' : 's'} match
        </p>
      )}
    </div>
  );
}
