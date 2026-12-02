// Level systems: Mandarin Blueprint levels (the sentence CSVs, "Level 13") or HSK levels (2025
// syllabus, "HSK 1" … "HSK 7–9"). One setting (settings.levelSystem) decides which one the Study,
// Games and Progress pages use, and every place that picks sentences or words by level goes through here.
//
// HSK levels are numbered HSK_BASE + n (1001 … 1007), so a level number always says which system it
// belongs to: settings.studyLevels / gameLevels keep the picks of both systems side by side (switching
// back and forth loses nothing), and vs matches carry their levels as before.

import { HSK_BASE, HSK_LEVELS, isHskLevel } from './hsk';
import type { Content } from './content';
import type { Level, Sentence, Settings } from '../types';

export type LevelSystem = 'mb' | 'hsk';

export const levelSystem = (settings: Pick<Settings, 'levelSystem'>): LevelSystem => settings.levelSystem ?? 'mb';

/** The level chips for a system, with how many sentences each has. */
export function levelsFor(content: Content, system: LevelSystem): Level[] {
  if (system === 'mb') return content.levels;
  const counts = new Map<number, number>();
  for (const s of content.sentences) if (s.hsk) counts.set(s.hsk, (counts.get(s.hsk) ?? 0) + 1);
  return HSK_LEVELS.map((n) => ({ level: HSK_BASE + n, name: n >= 7 ? 'HSK 7–9' : `HSK ${n}`, count: counts.get(n) ?? 0 }));
}

/** A sentence's level in the selected set: its Mandarin Blueprint level or its HSK level, if picked. */
export function levelIn(s: Pick<Sentence, 'level' | 'hsk'>, set: Set<number>): number | undefined {
  if (set.has(s.level)) return s.level;
  if (s.hsk && set.has(HSK_BASE + s.hsk)) return HSK_BASE + s.hsk;
  return undefined;
}

/** The selected levels of the current system (study or games). */
export function activeLevels(settings: Settings, which: 'study' | 'game'): number[] {
  const hsk = levelSystem(settings) === 'hsk';
  const picks = which === 'study' ? settings.studyLevels : settings.gameLevels;
  return picks.filter((l) => isHskLevel(l) === hsk);
}

/** Settings patch for new picks in the current system, keeping the other system's picks. */
export function pickLevels(settings: Settings, which: 'study' | 'game', levels: number[]): Partial<Settings> {
  const hsk = levelSystem(settings) === 'hsk';
  const picks = which === 'study' ? settings.studyLevels : settings.gameLevels;
  const next = [...picks.filter((l) => isHskLevel(l) !== hsk), ...levels].sort((a, b) => a - b);
  return which === 'study' ? { studyLevels: next } : { gameLevels: next };
}

/** HSK level (1–7) of an app level number, or 0 for a Mandarin Blueprint level. */
export const hskOf = (level: number) => (isHskLevel(level) ? level - HSK_BASE : 0);

/** The selected levels of the current system that exist in the content (study or games). */
export function selectedLevels(content: Content, settings: Settings, which: 'study' | 'game'): number[] {
  const known = new Set(levelsFor(content, levelSystem(settings)).map((l) => l.level));
  return activeLevels(settings, which).filter((l) => known.has(l));
}
