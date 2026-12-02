import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hskLabel, hskLevelOf, parseHskChars, parseHskWords, rowsPerLevel } from './hsk';

const text = readFileSync(join(__dirname, '..', '..', 'data', 'hsk', 'words.csv'), 'utf8');
const words = parseHskWords(text);
const chars = parseHskChars(readFileSync(join(__dirname, '..', '..', 'data', 'hsk', 'characters.csv'), 'utf8'));

describe('HSK word lists', () => {
  it('match the official counts per level', () => {
    expect(rowsPerLevel(text)).toEqual({ 1: 300, 2: 200, 3: 500, 4: 1000, 5: 1600, 6: 1800, 7: 5600 });
    expect(words.size).toBe(10896);
  });

  it('merge sense numbers and keep the lowest level', () => {
    expect(words.get('爱')).toMatchObject({ level: 1, py: 'ài' });
    expect(words.has('本1')).toBe(false);
    expect(words.get('本')?.level).toBe(1);
  });

  it('grade words the segmenter keeps together by their hardest part', () => {
    expect(hskLevelOf('一个', words)).toBe(1);
    expect(hskLevelOf('中国人', words)).toBe(1);
    expect(hskLevelOf('跑步', words)).toBe(2);
    expect(hskLevelOf('没', words)).toBeNull();
    expect(hskLevelOf('没', words, chars)).toBe(1);
    expect(hskLevelOf('㐀㐁', words, chars)).toBeNull();
    expect(chars.size).toBe(3088);
  });

  it('name the advanced band', () => {
    expect(hskLabel(3)).toBe('HSK 3');
    expect(hskLabel(7)).toBe('HSK 7–9');
  });
});
