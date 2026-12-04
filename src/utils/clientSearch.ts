import type { Registration } from '../types';
import { formatJobOrderNo } from './formatters';
import { priorityWord } from './priority';

/**
 * Type-to-find for station lists (Cashier, Photo Floor): every word typed must appear somewhere in
 * the client's name, job order (00123 or 123), priority number (#45 or 45), student ID, school,
 * level, course, section, session or registration ID. Case and extra spaces don't matter.
 */
export function clientSearchText(reg: Registration): string {
  const job = reg.job_order_no || '';
  const priority = reg.queue_number ? String(reg.queue_number) : '';
  return [
    reg.family_name, reg.given_name, reg.middle_name, `${reg.given_name ?? ''} ${reg.family_name ?? ''}`,
    job, job && formatJobOrderNo(job), job.replace(/^0+/, ''),
    priority && `#${priority}`, priority,
    reg.student_id, reg.section, reg.id,
    reg.expand?.organization?.name, reg.expand?.organization?.code,
    reg.expand?.level?.name,
    reg.expand?.course?.name, reg.expand?.course?.code,
    reg.expand?.session_type?.name, reg.client_org,
  ].filter(Boolean).join(' ').toLowerCase();
}

/** "#45" finds priority number 45 exactly (not #145 or #450); a plain 45 also finds job orders and IDs. */
export function matchesClientSearch(reg: Registration, query: string): boolean {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = clientSearchText(reg);
  return words.every((word) => {
    const priority = priorityWord(word);
    return priority !== null ? reg.queue_number === priority : text.includes(word);
  });
}
