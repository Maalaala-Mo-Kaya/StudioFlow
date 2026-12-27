import type { ClientKind, Package } from '../../types';
import { packageLevels, type LevelKind } from '../../utils/levelKinds';
import { offeredToSchool } from '../../utils/schoolOffer';

/** One card on the first step: a school level (or school, when levels share packages) or walk-in. */
export interface StartChoice {
  id: string;
  kind: ClientKind;
  /** The school level kind it picks ('' = none asked). */
  level: string;
  /** The school it picks, on the "which school?" cards. */
  school?: string;
  title: string;
  hint: string;
}

const levelHint = (key: string) => key === 'college' ? 'Graduating college students.'
  : key === 'shs' ? 'Graduating Senior High School students.' : 'Graduation pictorial through your school.';

/**
 * The packages that matter once the school is known: its own and (unless it takes only its own) the
 * general ones, plus those walk-in clients may get. Not known yet: all of them.
 */
export function packagesOfSchool(packages: readonly Package[], school: { id: string; own_packages_only?: boolean } | undefined) {
  if (!school) return [...packages];
  return packages.flatMap((pkg) => {
    if (offeredToSchool(pkg, 'school', school, true)) return [pkg];
    // Not for this school, but still a walk-in package.
    return ['walkin', 'both'].includes(pkg.client_kind || 'school') && offeredToSchool(pkg, 'walkin', null, true)
      ? [{ ...pkg, client_kind: 'walkin' as const }] : [];
  });
}

/** The first step offers a card per school level when the levels have their own packages. */
export function levelsOnStart(levelKinds: readonly LevelKind[], packages: readonly Package[]) {
  return levelKinds.length > 1
    && packages.some((pkg) => ['school', 'both'].includes(pkg.client_kind || 'school') && packageLevels(pkg).length > 0);
}

/**
 * The cards of the kiosk's first step: each school level when the levels have their own packages
 * (otherwise one School / Graduation card), then Walk-in, for the client types switched on. A card
 * with nothing behind it is left out: a level (or school) with no active package for it, and Walk-in
 * with no active walk-in package or no active session type to choose.
 */
export function startChoices(
  kinds: readonly ClientKind[], levelKinds: readonly LevelKind[], byLevel: boolean,
  catalog: { packages: readonly Package[]; sessionTypes: number },
): StartChoice[] {
  const choices: StartChoice[] = [];
  const offered = (pkg: Package, kind: ClientKind) => [kind, 'both'].includes(pkg.client_kind || 'school');
  // The packages are those of the school, when it is known (packagesOfSchool).
  const school = catalog.packages.filter((pkg) => offered(pkg, 'school'));
  // A package with no levels is for every level.
  const forLevel = (key: string) => school.some((pkg) => !packageLevels(pkg).length || packageLevels(pkg).includes(key));
  if (kinds.includes('school') && school.length) {
    if (byLevel) {
      for (const level of levelKinds.filter((item) => forLevel(item.key))) {
        choices.push({ id: `school:${level.key}`, kind: 'school', level: level.key, title: level.label, hint: levelHint(level.key) });
      }
    } else if (!levelKinds.length || levelKinds.some((item) => forLevel(item.key))) {
      choices.push({ id: 'school', kind: 'school', level: '', title: 'School / Graduation', hint: 'Graduation pictorial through your school or campus.' });
    }
  }
  if (kinds.includes('walkin') && catalog.sessionTypes > 0 && catalog.packages.some((pkg) => offered(pkg, 'walkin') && offeredToSchool(pkg, 'walkin', null, true))) {
    choices.push({ id: 'walkin', kind: 'walkin', level: '', title: 'Walk-in / Studio', hint: 'Family or personal portraits, and events like weddings or birthdays.' });
  }
  return choices;
}
