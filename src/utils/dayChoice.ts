import { studioDate } from './studioDay';

/** 'today' (the studio day, Manila), 'all', or one day as YYYY-MM-DD. */
export type DayChoice = 'today' | 'all' | string;

/** The day a choice stands for ('' = every day). */
export function dayOf(choice: DayChoice): string {
  return choice === 'all' ? '' : choice === 'today' ? studioDate() : choice;
}

/** "Today", "All days" or "Dec 1, 2026". */
export function dayLabel(choice: DayChoice): string {
  if (choice === 'all') return 'All days';
  if (choice === 'today' || choice === studioDate()) return 'Today';
  const date = new Date(`${choice}T00:00:00`);
  return Number.isNaN(date.getTime()) ? choice : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
