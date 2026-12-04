import type { Registration } from '../types';

/**
 * The order clients are taken in at the stations: by priority number. Numbered clients first, an
 * earlier studio day first, then the lower number; then the older order. Mirrors `comparePriority`
 * in pb_hooks/studio_numbering.js.
 */
export function byPriority(a: Pick<Registration, 'queue_number' | 'queue_day' | 'created' | 'id'>,
  b: Pick<Registration, 'queue_number' | 'queue_day' | 'created' | 'id'>): number {
  const numberA = a.queue_number || 0;
  const numberB = b.queue_number || 0;
  if (!numberA !== !numberB) return numberA ? -1 : 1;
  const dayA = a.queue_day ?? '';
  const dayB = b.queue_day ?? '';
  if (dayA !== dayB) return dayA < dayB ? -1 : 1;
  if (numberA !== numberB) return numberA - numberB;
  return (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id);
}

/** A sort key for tables: the day, then the number (clients without one last). */
export const priorityKey = (reg: Pick<Registration, 'queue_number' | 'queue_day'>) =>
  reg.queue_number ? `${reg.queue_day ?? ''}#${String(reg.queue_number).padStart(4, '0')}` : '~';

/**
 * A search word that asks for a priority number exactly: "#45" (not #145 or #450). Returns the
 * number, or null when the word is something else.
 */
export function priorityWord(word: string): number | null {
  const match = /^#(\d{1,4})$/.exec(word.trim());
  return match ? Number(match[1]) : null;
}

/** "Dec 3" for a number from another day than today (numbers start again each day), else ''. */
export function priorityDayLabel(day?: string): string {
  if (!day) return '';
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (day === today) return '';
  const date = new Date(`${day}T00:00:00`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
}

