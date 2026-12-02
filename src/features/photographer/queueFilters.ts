import type { Registration } from '../../types';
import { ALL_CLIENTS, matchesClientGroup } from '../../utils/clientGroup';
import { matchesClientSearch } from '../../utils/clientSearch';
import { isWalkIn } from '../../utils/clientInfo';

/** What the photographer typed and picked to find a client fast. */
export interface QueueFilterValue {
  search: string;
  group: string;
  /** Level name, compared in lower case ('' = any). */
  level: string;
  /** Course id ('' = any). */
  course: string;
}

export const emptyQueueFilters: QueueFilterValue = { search: '', group: ALL_CLIENTS, level: '', course: '' };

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
