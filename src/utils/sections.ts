import type { SchoolCourse } from '../types';

// Mirrors pb_hooks/studio_sections.js: a school client's section is one of the course's sections
// (set in Schools & Courses) or, while none are set, typed. Saved in CAPITALS.
export const SECTION_MAX = 40;

/** "  4-a " → "4-A". */
export const cleanSection = (value: string) => value.replace(/\s+/g, ' ').trim().toUpperCase();

/** The sections of a course at this school and level ([] = none set). */
export function sectionsFor(schoolCourses: readonly SchoolCourse[] | undefined, school: string, level: string, course: string): string[] {
  if (!school || !level || !course) return [];
  const assignment = schoolCourses?.find((item) => item.school_id === school && item.level === level && item.course_id === course);
  return (assignment?.sections ?? []).map(cleanSection).filter(Boolean);
}

/** Why this section can't be saved ('' = fine). */
export function sectionProblem(section: string, choices: readonly string[]): string {
  const value = cleanSection(section);
  if (!value) return choices.length ? 'Choose your section.' : 'Enter your section.';
  if (value.length > SECTION_MAX) return `Keep the section under ${SECTION_MAX} characters.`;
  if (/[<>:"/\\|?*]/.test(value)) return 'Leave out < > : " / \\ | ? * in the section.';
  if (choices.length && !choices.includes(value)) return 'Choose your section from the list.';
  return '';
}

/** Sections typed as "4A, 4B, 4C" or one per line, cleaned and without repeats. */
export function parseSectionList(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,\n;]+/)) {
    const value = cleanSection(part);
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}
