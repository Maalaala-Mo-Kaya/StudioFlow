// The date filter of the client exports (Overall Excel, balance sheet), with no export library, so a
// light export can use it without loading exceljs.

/** Inclusive Philippine dates, YYYY-MM-DD. Either end may be left open. */
export interface DateRange { from?: string; to?: string }

const studioDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
});
const longDate = new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });

/** The day an order belongs to: its pictorial / event date, or the day it was registered. */
export function orderDay(row: { date: string; created?: string }): string {
  const value = row.date || row.created || '';
  const date = new Date(value.replace(' ', 'T'));
  return Number.isFinite(date.getTime()) ? studioDate.format(date) : '';
}

export function inRange(row: { date: string; created?: string }, range: DateRange = {}): boolean {
  if (!range.from && !range.to) return true;
  const day = orderDay(row);
  return Boolean(day) && (!range.from || day >= range.from) && (!range.to || day <= range.to);
}

export function rangeLabel(range: DateRange = {}): string {
  const show = (day: string) => longDate.format(new Date(`${day}T00:00:00Z`));
  if (range.from && range.to) return range.from === range.to ? show(range.from) : `${show(range.from)} to ${show(range.to)}`;
  if (range.from) return `from ${show(range.from)}`;
  if (range.to) return `up to ${show(range.to)}`;
  return 'All dates';
}
