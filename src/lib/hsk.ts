// HSK word lists (2025 syllabus, data/hsk/words.csv): the level of each word, and the level of any
// word or sentence the segmenter produces. Levels 1–6, and 7 for the combined 7–9 band.

import { parseCsv } from './csv.ts';

/** 1–6, or 7 for the combined HSK 7–9 band. */
export type HskLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export const HSK_LEVELS: HskLevel[] = [1, 2, 3, 4, 5, 6, 7];

export interface HskWord {
  word: string;
  level: HskLevel;
  /** Pinyin as the syllabus gives it (no tone changes). */
  py: string;
  /** Part of speech in Chinese (名, 动, 形 …). */
  pos: string;
}

/**
 * App level numbers for HSK levels: HSK n is level HSK_BASE + n (1001 … 1007), so HSK levels never
 * collide with Mandarin Blueprint levels (the CSV levels) in settings, matches and card decks.
 */
export const HSK_BASE = 1000;
export const isHskLevel = (level: number) => level > HSK_BASE;

const BANDS: Record<string, HskLevel> = { 一级: 1, 二级: 2, 三级: 3, 四级: 4, 五级: 5, 六级: 6, '七-九级': 7 };

/**
 * Parses data/hsk/words.csv. Sense numbers are dropped (本1, 本2 → 本) and each word keeps its lowest
 * level; a level written "四级（五级）" counts as the first one.
 */
export function parseHskWords(text: string): Map<string, HskWord> {
  const out = new Map<string, HskWord>();
  for (const [, band, raw, py, pos] of parseCsv(text).slice(1)) {
    const level = BANDS[band?.split('（')[0] ?? ''];
    const word = raw?.replace(/\d+$/, '');
    if (!level || !word) continue;
    const cur = out.get(word);
    if (!cur || level < cur.level) out.set(word, { word, level, py, pos });
  }
  return out;
}

/** Parses data/hsk/characters.csv: each character's recognition level. */
export function parseHskChars(text: string): Map<string, { level: HskLevel }> {
  const out = new Map<string, { level: HskLevel }>();
  for (const [, band, ch] of parseCsv(text).slice(1)) {
    const level = BANDS[band?.split('（')[0] ?? ''];
    if (level && ch && !out.has(ch)) out.set(ch, { level });
  }
  return out;
}

/** Number of words introduced at each level, counted as the syllabus counts them (rows by first level). */
export function rowsPerLevel(text: string): Record<HskLevel, number> {
  const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0 } as Record<HskLevel, number>;
  for (const [, band] of parseCsv(text).slice(1)) {
    const level = BANDS[band?.split('（')[0] ?? ''];
    if (level) counts[level]++;
  }
  return counts;
}

/**
 * The HSK level of a word as the segmenter splits it. Words not on the list are split into listed
 * words, with the character list for any character left over, choosing the split whose hardest part
 * is easiest (每个人 → 每 + 个 + 人, not 每 + 个人), and graded by that hardest part.
 * Returns null when some part isn't on either list (names, rare words).
 */
export function hskLevelOf(word: string, levels: Map<string, { level: HskLevel }>, chars?: Map<string, { level: HskLevel }>): HskLevel | null {
  const hit = levels.get(word);
  if (hit) return hit.level;
  const letters = [...word];
  // best[i]: easiest possible "hardest part" for the first i characters (Infinity: can't be split).
  const best = new Array<number>(letters.length + 1).fill(Infinity);
  best[0] = 0;
  for (let i = 0; i < letters.length; i++) {
    if (best[i] === Infinity) continue;
    for (let j = i + 1; j <= Math.min(letters.length, i + 6); j++) {
      const part = letters.slice(i, j).join('');
      const level = levels.get(part)?.level ?? (j === i + 1 ? chars?.get(part)?.level : undefined);
      if (level !== undefined) best[j] = Math.min(best[j], Math.max(best[i], level));
    }
  }
  const result = best[letters.length];
  return result === Infinity || result === 0 ? null : (result as HskLevel);
}

/** Display name of an HSK level: "HSK 3", or "HSK 7–9" for the advanced band. */
export const hskLabel = (level: number) => (level >= 7 ? 'HSK 7–9' : `HSK ${level}`);

/** A sentence's HSK level: the hardest of its Chinese words (0 if none is graded). */
export function gradeTokens(tokens: string[], levels: Map<string, { level: HskLevel }>, chars?: Map<string, { level: HskLevel }>): number {
  let max = 0;
  for (const t of tokens) {
    if (!/^\p{Script=Han}+$/u.test(t)) continue;
    max = Math.max(max, hskLevelOf(t, levels, chars) ?? 0);
  }
  return max;
}
