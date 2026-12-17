import type { Registration } from '../../../types';
import { isWalkIn } from '../../../utils/clientInfo';
import { levelLabel, readsByName } from '../../../utils/levelNoun';

/**
 * The client's course or strand, large and boxed, for the Photo Floor. Each course / strand wears a
 * different band colour with the toga, so the photographer must see it at a glance: the code (BSCS,
 * STEM) big, with the level and full name under it. Walk-ins show their session type.
 */
export function CourseBadge({ registration: reg, dark = false, compact = false }: {
  registration: Registration;
  /** On a dark (obsidian) card. */
  dark?: boolean;
  /** Smaller, for the queue list. */
  compact?: boolean;
}) {
  const walkIn = isWalkIn(reg);
  const course = reg.expand?.course;
  const level = reg.expand?.level?.name ?? '';
  // A level with no courses shows the level itself.
  const free = !walkIn && !!reg.expand?.level?.no_course;
  const code = walkIn || readsByName(level) ? '' : course?.code || '';
  const name = walkIn ? reg.expand?.session_type?.name || 'Session' : free ? level : course?.name || reg.course || '';
  const what = walkIn ? 'Session' : free ? 'Level' : levelLabel(level);
  const main = code || name;
  if (!main) {
    return (
      <p className={`border border-dashed px-2 py-1 font-mono text-[10px] font-black uppercase ${dark ? 'border-neutral-600 text-neutral-400' : 'border-neutral-400 text-neutral-600'}`}>
        {what}: not set — check with the client
      </p>
    );
  }
  return (
    <div aria-label={`${what}: ${[code, name].filter(Boolean).join(', ')}${level && !free ? `, ${level}` : ''}`}
      className={`border-l-4 border-gold px-2.5 py-1.5 ${dark ? 'bg-obsidian-2' : 'bg-gold-wash'}`}>
      <p className={`font-mono text-[9px] font-black uppercase tracking-widest ${dark ? 'text-gold' : 'text-gold-soft'}`}>
        {what}{level && !walkIn && !free ? ` · ${level}` : ''}
      </p>
      <p className={`font-black uppercase leading-tight wrap-break-word ${compact ? 'text-base' : 'text-2xl'} ${dark ? 'text-white' : 'text-ink'}`}>
        {main}
      </p>
      {code && name && name !== code && (
        <p className={`text-[11px] font-bold leading-snug wrap-break-word ${dark ? 'text-neutral-300' : 'text-neutral-700'}`}>{name}</p>
      )}
    </div>
  );
}
