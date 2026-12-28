import { describe, expect, it } from 'vitest';
import { nextUnread, readKey } from '../components/ReadingList';
import type { Passage } from './passages';

const p = (id: string) => ({ id, lo: 1, hi: 2 }) as Passage;
const list = [p('a'), p('b'), p('c'), p('d')];

describe('nextUnread', () => {
  it('opens the first passage not read in this mode', () => {
    const read = { [readKey('zh', 'a')]: 'x', [readKey('en', 'b')]: 'x' };
    expect(nextUnread(list, read, 'zh')?.id).toBe('b');
    expect(nextUnread(list, read, 'en')?.id).toBe('a');
  });
  it('looks after the open passage first, then wraps around, never giving the open one', () => {
    const read = { [readKey('zh', 'd')]: 'x' };
    expect(nextUnread(list, read, 'zh', 'b')?.id).toBe('c');
    expect(nextUnread(list, read, 'zh', 'c')?.id).toBe('a');
    expect(nextUnread([p('a')], {}, 'zh', 'a')).toBeUndefined();
  });
  it('gives nothing once all are read', () => {
    const read = Object.fromEntries(list.map((x) => [readKey('zh', x.id), 'x']));
    expect(nextUnread(list, read, 'zh')).toBeUndefined();
  });
});
