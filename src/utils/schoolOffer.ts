// Packages and add-ons for some schools only. Mirrors pb_hooks/studio_school_offer.js: keep in step.
// A school-only item is for school clients of those schools, never walk-in clients; a school with
// own_packages_only gets no general package.

import { levelKey, packageLevels } from './levelKinds';
import type { Level } from '../types';

interface Offerable { schools?: unknown }
interface OfferingSchool { id: string; own_packages_only?: boolean }

/** The schools a package or add-on is made for ([] = every school). */
export const schoolsOf = (item: Offerable | null | undefined): string[] =>
  Array.isArray(item?.schools) ? item.schools.filter((id): id is string => typeof id === 'string' && !!id) : [];

/** Whether a client of this type and school may get `item`. `isPackage` applies own_packages_only. */
export function offeredToSchool(
  item: Offerable, clientKind: 'school' | 'walkin', school: OfferingSchool | null | undefined, isPackage: boolean,
) {
  const ids = schoolsOf(item);
  if (clientKind !== 'school') return !ids.length;
  if (ids.length) return !!school && ids.includes(school.id);
  return !(isPackage && school?.own_packages_only);
}

/** "USC only", "USC, CIT only"; '' for an item every school gets. */
export function schoolNote(item: Offerable, schools: readonly { id: string; name: string; code?: string }[]) {
  const ids = schoolsOf(item);
  if (!ids.length) return '';
  const names = schools.filter((school) => ids.includes(school.id)).map((school) => school.code || school.name);
  return names.length ? `${names.join(', ')} only` : 'Removed school only';
}

/** The level kinds School mode shows for a school: its own list, else every one not switched off (`off` = kiosk_levels_off). */
export const modeLevels = (all: readonly string[], own: readonly string[] | undefined, off: readonly string[]) =>
  all.filter((key) => (own?.length ? own.includes(key) : !off.includes(key)));

/**
 * What School mode saves for a school's ticked levels: null = no list (every level, one added later too).
 * A list is kept when a ticked level is switched off globally, or the switch would still hide it.
 */
export const modeLevelList = (picked: readonly string[], all: readonly string[], off: readonly string[]) =>
  (picked.length < all.length || picked.some((key) => off.includes(key)) ? [...picked] : null);

/** Whether a school has at least one of these level kinds ([] = every level). */
export const hasSomeLevel = (school: string, keys: readonly string[], levels: readonly Level[]) =>
  !keys.length || levels.some((level) => level.organization === school && keys.includes(levelKey(level.name)));

/** The level kinds the chosen schools have between them; null when no school is chosen (every level is open). */
export function levelKeysOf(schoolIds: readonly string[], levels: readonly Level[]) {
  if (!schoolIds.length) return null;
  return new Set(levels.filter((level) => schoolIds.includes(level.organization)).map((level) => levelKey(level.name)));
}

/**
 * The chosen schools whose students could never get an item because they have none of its levels.
 * `nobody` when that is every chosen school. null when all of them have one.
 */
export function levelMismatch(
  schoolIds: readonly string[], keys: readonly string[],
  schools: readonly { id: string; name: string; code?: string }[], levels: readonly Level[],
) {
  const chosen = schools.filter((school) => schoolIds.includes(school.id));
  const lacking = chosen.filter((school) => !hasSomeLevel(school.id, keys, levels));
  if (!lacking.length) return null;
  return { names: lacking.map((school) => school.code || school.name).join(', '), count: lacking.length, nobody: lacking.length === chosen.length };
}

/** The mismatch in words. `label` is the levels by name, `what` 'package' or 'add-on'. */
export const mismatchText = (found: NonNullable<ReturnType<typeof levelMismatch>>, label: string, what: string) => (found.nobody
  ? `${found.names} ${found.count > 1 ? 'have' : 'has'} no ${label}, so no one would ever see this ${what}. Change the level or the schools, or add ${label} in Schools & Courses.`
  : `${found.names} ${found.count > 1 ? 'have' : 'has'} no ${label}: ${found.count > 1 ? 'their' : 'its'} students won’t see this ${what}.`);

interface Sellable extends Offerable { client_kind?: string; levels?: unknown }

const forLevel = (item: Sellable, key: string) => !packageLevels(item).length || packageLevels(item).includes(key);

/** The active packages a school's students of this level kind can get (its own and, unless it takes only its own, the general ones). */
export const packagesOfSchoolLevel = <T extends Sellable>(packages: readonly T[], school: OfferingSchool, key: string): T[] =>
  packages.filter((pkg) => ['school', 'both'].includes(pkg.client_kind || 'school') && forLevel(pkg, key) && offeredToSchool(pkg, 'school', school, true));

/** The same for add-ons (an add-on with no client type is for both). */
export const addOnsOfSchoolLevel = <T extends Sellable>(addOns: readonly T[], school: OfferingSchool, key: string): T[] =>
  addOns.filter((add) => ['school', 'both', ''].includes(add.client_kind || '') && forLevel(add, key) && offeredToSchool(add, 'school', school, false));
