import { describe, expect, it } from 'vitest';
import { cueAt, type WatchCue } from './watch';

const cue = (s: number, e: number): WatchCue => ({ s, e, w: ['你好'], p: ['nǐ hǎo'] });

describe('cueAt', () => {
  const cues = [cue(0.5, 2), cue(2.2, 4), cue(8, 9)];
  it('finds the line being said', () => {
    expect(cueAt(cues, 0.2)).toBe(-1);
    expect(cueAt(cues, 1)).toBe(0);
    expect(cueAt(cues, 2.1)).toBe(0);
    expect(cueAt(cues, 3)).toBe(1);
  });
  it('keeps a line up for a moment after it ends, then clears it', () => {
    expect(cueAt(cues, 4.9)).toBe(1);
    expect(cueAt(cues, 6)).toBe(-1);
    expect(cueAt(cues, 8.5)).toBe(2);
  });
});
