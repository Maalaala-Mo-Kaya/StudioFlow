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

/**
 * A number typed on its own (up to 5 digits): the whole number, not any client whose text holds those
 * digits. "1" finds priority #1 and job order 00001 (not #10, job order 00010 or section 41A); a student
 * ID starting with it counts too. Longer numbers (student IDs, phones) and words search as text.
 */
function matchesNumber(reg: Registration, digits: string): boolean {
  const value = Number(digits);
  if (reg.queue_number === value) return true;
  if (reg.job_order_no && Number(reg.job_order_no) === value) return true;
  return !!reg.student_id && reg.student_id.toLowerCase().startsWith(digits);
}

/** "#45" finds priority number 45 exactly; a plain 45 finds priority 45 or job order 00045 (see matchesNumber). */
export function matchesClientSearch(reg: Registration, query: string): boolean {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const text = clientSearchText(reg);
  return words.every((word) => {
    const priority = priorityWord(word);
    if (priority !== null) return reg.queue_number === priority;
    if (/^\d{1,5}$/.test(word)) return matchesNumber(reg, word);
    return text.includes(word);
  });
}
