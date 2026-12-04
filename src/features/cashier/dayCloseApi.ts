import { pb } from '../../db/pocketbase';
import type { DayCloseRecord, DayCloseReport, MethodAmounts, MyDayClose } from './dayClose';

// The day-close routes (pb_hooks/studio_day_close.pb.js). Kept apart from dayClose.ts, which the
// owner's website and the owner sync use without a StudioFlow server client.

export function loadMyDay(day?: string) {
  return pb.send<MyDayClose>('/api/studioflow/day-close', { query: day ? { day } : {}, requestKey: null, cache: 'no-store' });
}

export function saveDayClose(body: { day: string; float: number; counted: MethodAmounts; note: string }) {
  return pb.send<DayCloseRecord>('/api/studioflow/day-close', { method: 'POST', body, requestKey: null });
}

/** The note of a count saved without one (a blind count that came out off). */
export function addDayCloseNote(id: string, note: string) {
  return pb.send<DayCloseRecord>(`/api/studioflow/day-close/${id}/note`, { method: 'POST', body: { note }, requestKey: null });
}

/** The blind count switch (admin). */
export function setBlindCount(on: boolean) {
  return pb.send<{ blind: boolean }>('/api/studioflow/day-close/blind', { method: 'POST', body: { on }, requestKey: null });
}

export function loadDayCloseReport(from: string, to: string) {
  return pb.send<DayCloseReport>('/api/studioflow/day-close/report', { query: { from, to }, requestKey: null, cache: 'no-store' });
}
