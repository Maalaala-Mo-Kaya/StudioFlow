import type { Registration } from '../../types';
import { ALL_CLIENTS, matchesClientGroup } from '../../utils/clientGroup';
import { matchesClientSearch } from '../../utils/clientSearch';
import { isWalkIn } from '../../utils/clientInfo';
import { dayOf, type DayChoice } from '../../utils/dayChoice';
import { studioDayOf } from '../../utils/studioDay';

/** What the photographer typed and picked to find a client fast. */
export interface QueueFilterValue {
  search: string;
  group: string;
  /** Level name, compared in lower case ('' = any). */
  level: string;
  /** Course id ('' = any). */
  course: string;
  /** Which studio day's clients are listed (default today). */
  day: DayChoice;
}

export const emptyQueueFilters: QueueFilterValue = { search: '', group: ALL_CLIENTS, level: '', course: '', day: 'today' };

/**
 * The studio day a listed client belongs to: the Queue by the day their priority number is for (so
 * #77 of yesterday is not today's #77), or the day of their latest re-shoot, so a client brought back
 * stays listed; Completed Today by the day photography was closed (Mark done or the Chooser's Done with
 * photos), so a later payment or production change doesn't move them to another day (older orders
 * without that record: the day they were last updated).
 */
export function queueDayOf(reg: Registration, tab: 'queue' | 'history') {
  if (tab === 'history') return studioDayOf(reg.photography?.closed?.at || reg.updated);
  const reshot = reg.photo_reshoots?.at(-1)?.at;
  return reshot ? studioDayOf(reshot) : reg.queue_day || studioDayOf(reg.created);
}

/**
 * The Waiting Queue order: priority-number order by studio day, but a client brought back by a
 * re-shoot on a later day than their number is for goes behind everyone else of that day, so they
 * never jump ahead of the clients waiting today.
 */
export function queueOrder(list: Registration[]): Registration[] {
  const key = (reg: Registration) => {
    const day = queueDayOf(reg, 'queue');
    return { day, back: day > (reg.queue_day || studioDayOf(reg.created)) ? 1 : 0 };
  };
  return list.map((reg, index) => ({ reg, index, ...key(reg) }))
    .sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1
      : a.back - b.back || a.index - b.index)
    .map((entry) => entry.reg);
}

/** True when the client is on the chosen day ('all' = every day). */
export function matchesQueueDay(reg: Registration, day: DayChoice, tab: 'queue' | 'history') {
  const wanted = dayOf(day);
  return !wanted || queueDayOf(reg, tab) === wanted;
}

export const levelKey = (name = '') => name.trim().replace(/\s+/g, ' ').toLowerCase();

export function queueFiltersActive(value: QueueFilterValue) {
  return !!(value.search.trim() || value.group !== ALL_CLIENTS || value.level || value.course);
}

export function matchesQueueFilters(reg: Registration, value: QueueFilterValue) {
  return matchesClientGroup(reg, value.group)
    && (!value.level || (!isWalkIn(reg) && levelKey(reg.expand?.level?.name) === value.level))
    && (!value.course || reg.course === value.course)
    && matchesClientSearch(reg, value.search);
}
