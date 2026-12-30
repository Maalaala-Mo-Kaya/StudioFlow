import type { Level } from '../types';

// Packages for some school levels only. Mirrors pb_hooks/studio_levels.js: a level's name made
// comparable across schools ("College" → college, "Senior High School" / "SHS" / "Grade 12" → shs,
// anything else its own name in lower case). Keep them in step.

export interface LevelKind { key: string; label: string }

export function levelKey(name: string | undefined | null): string {
  const key = String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!key) return '';
  if (key === 'college' || key === 'tertiary') return 'college';
  if (/^(?:senior high(?: school)?(?: shs)?|shs)(?: (?:grade )?(?:11|12))?$/.test(key) || /^grade (?:11|12)$/.test(key)) return 'shs';
  return key;
}

/** Mirrors sameLevel in studio_levels.js: one level under two names (different grade numbers never are). */
export function sameLevel(a: string, b: string) {
  const key = levelKey(a);
  if (!key || key !== levelKey(b)) return false;
  const grade = (name: string) => name.match(/\d+/)?.[0];
  return !grade(a) || !grade(b) || grade(a) === grade(b);
}

/** The level kinds of these levels, in their order, each named as most schools name it. */
export function levelKindsOf(levels: readonly Pick<Level, 'name' | 'order'>[]): LevelKind[] {
  const kinds = new Map<string, Map<string, number>>();
  const sorted = [...levels].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  for (const level of sorted) {
    const key = levelKey(level.name);
    if (!key) continue;
    if (!kinds.has(key)) kinds.set(key, new Map());
    const names = kinds.get(key)!;
    const name = level.name.trim();
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return [...kinds].map(([key, names]) => ({
    key, label: [...names].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
  }));
}

/** The level kinds a package is for ([] = every level). */
export const packageLevels = (pkg: { levels?: unknown } | null | undefined): string[] =>
  Array.isArray(pkg?.levels) ? pkg.levels.filter((item): item is string => typeof item === 'string' && !!item) : [];

/** "College", "Senior High or College": a package's levels by name. */
export function levelLabel(keys: readonly string[], kinds: readonly LevelKind[]) {
  return keys.map((key) => kinds.find((kind) => kind.key === key)?.label ?? key).join(' or ');
}

/**
 * Whether an add-on is offered to a client of this type and school level (mirrors offeredTo in
 * pb_hooks/studio_pricing.js): an empty client type means both; an add-on with levels is for school
 * clients of those levels only (its price is set for them), never for walk-in clients; an MUA add-on made
 * for one gender is for that gender (a client with none gets the add-ons for both).
 */
export function addOnOfferedTo(
  item: { client_kind?: string | null; levels?: unknown; gender?: string | null },
  clientKind: 'school' | 'walkin',
  levelName: string | null | undefined,
  /** The client's gender ('' when none: only add-ons for both fit). Undefined skips the check. */
  gender?: string,
) {
  if (![clientKind, 'both'].includes(item.client_kind || 'both')) return false;
  if (gender !== undefined && ![gender, 'both'].includes(item.gender || 'both')) return false;
  const keys = packageLevels(item);
  if (!keys.length) return true;
  return clientKind === 'school' && keys.includes(levelKey(levelName));
}
