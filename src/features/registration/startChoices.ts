import type { ClientKind } from '../../types';
import type { LevelKind } from '../../utils/levelKinds';

/** One card on the first step: a school level (or school, when levels share packages) or walk-in. */
export interface StartChoice {
  id: string;
  kind: ClientKind;
  /** The school level kind it picks ('' = none asked). */
  level: string;
  title: string;
  hint: string;
}

const levelHint = (key: string) => key === 'college' ? 'Graduating college students.'
  : key === 'shs' ? 'Graduating Senior High School students.' : 'Graduation pictorial through your school.';

/**
 * The cards of the kiosk's first step: each school level when the levels have their own packages
 * (otherwise one School / Graduation card), then Walk-in, for the client types switched on.
 */
export function startChoices(kinds: readonly ClientKind[], levelKinds: readonly LevelKind[], byLevel: boolean): StartChoice[] {
  const choices: StartChoice[] = [];
  if (kinds.includes('school')) {
    if (byLevel) {
      for (const level of levelKinds) {
        choices.push({ id: `school:${level.key}`, kind: 'school', level: level.key, title: level.label, hint: levelHint(level.key) });
      }
    } else {
      choices.push({ id: 'school', kind: 'school', level: '', title: 'School / Graduation', hint: 'Graduation pictorial through your school or campus.' });
    }
  }
  if (kinds.includes('walkin')) {
    choices.push({ id: 'walkin', kind: 'walkin', level: '', title: 'Walk-in / Studio', hint: 'Family or personal portraits, and events like weddings or birthdays.' });
  }
  return choices;
}
