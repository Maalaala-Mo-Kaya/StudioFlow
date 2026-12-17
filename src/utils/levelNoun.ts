// What the students of a level pick, named after the level: a course (College and most others), a
// strand (Senior High), a grade (Elementary, Junior High) or a kinder level (Nursery, Kinder, Prep).
// All four are the same records (courses / school_courses); only the word differs.
export type LevelNoun = 'course' | 'strand' | 'grade' | 'kinder level';

export function levelNoun(levelName: string | undefined): LevelNoun {
  const name = (levelName ?? '').trim();
  if (/kinder|pre-?school|nursery|day ?care/i.test(name)) return 'kinder level';
  if (/senior high|\bshs\b|^grade\s*1[12]$/i.test(name)) return 'strand';
  if (/elementary|grade school|primary|junior high|\bjhs\b|^grade\s*(?:[1-9]|10)$/i.test(name)) return 'grade';
  return 'course';
}

/** The noun as a label: "Grade", "Kinder level". */
export const levelLabel = (levelName: string | undefined) => {
  const noun = levelNoun(levelName);
  return noun[0].toUpperCase() + noun.slice(1);
};

/** Grades and kinder levels read by name ("Grade 6"), courses and strands by code (BSCS, STEM). */
export const readsByName = (levelName: string | undefined) => ['grade', 'kinder level'].includes(levelNoun(levelName));
