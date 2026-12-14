// Shared state for the Watch feed pipeline (.github/workflows/watch.yml).
//
// Everything lives on the `watch-data` branch, checked out into WATCH_DIR (default ./watch-data):
//   index.json         every video in the feed, newest last (the app loads this first)
//   videos/<id>.json   one video's subtitles: words, pinyin and dictionary entries
//   state/queue.json   videos found but not processed yet
//   state/seen.json    every video id ever processed or turned down, with the reason
//   state/channels.json  channels seen so far and how many of their videos were usable
//   state/quota.json   YouTube Data API units used today (the quota resets at midnight Pacific)
//   state/searches.json  when each search was last run
//   state/runs.json    a short log of recent runs

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const WATCH_DIR = process.env.WATCH_DIR ?? join(process.cwd(), 'watch-data');

export interface QueuedVideo {
  id: string;
  /** Title, channel name and channel id. */
  t: string;
  c: string;
  ci: string;
  /** Duration in seconds. */
  d: number;
  /** Where it was found: a search query or "channel". */
  k: string;
}

/** One video in index.json (short keys: the index holds thousands). */
export interface IndexEntry {
  id: string;
  t: string;
  c: string;
  ci: string;
  d: number;
  /** HSK level that covers 90% of its words (1–7; 0 when nothing is graded). */
  h: number;
  /** Number of Chinese words in the subtitles. */
  n: number;
  /** 'cc': the creator's own subtitles; 'asr': transcribed from the audio. */
  s: 'cc' | 'asr';
  /** Day it was added (YYYY-MM-DD). */
  a: string;
  k: string;
}

export interface Index {
  v: 1;
  updated: string;
  videos: IndexEntry[];
}

export interface ChannelInfo {
  name: string;
  good: number;
  bad: number;
  /** Last time its Shorts were listed (ISO). */
  pulled?: string;
}

export function readJson<T>(rel: string, fallback: T): T {
  const p = join(WATCH_DIR, rel);
  if (!existsSync(p)) return fallback;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(rel: string, value: unknown, pretty = false) {
  const p = join(WATCH_DIR, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(value, null, pretty ? 1 : undefined) + '\n');
}

export const loadIndex = (): Index => readJson<Index>('index.json', { v: 1, updated: '', videos: [] });
export const loadQueue = () => readJson<QueuedVideo[]>('state/queue.json', []);
export const loadSeen = () => readJson<Record<string, string>>('state/seen.json', {});
export const loadChannels = () => readJson<Record<string, ChannelInfo>>('state/channels.json', {});

/** Today's date in California, where the YouTube API quota day starts. */
export const quotaDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

/** Whether a title is likely Japanese or Korean rather than Chinese (kana or hangul in it). */
export const looksJapaneseOrKorean = (s: string) => /[぀-ヿㇰ-ㇿ가-힯]/.test(s);
export const hasHan = (s: string) => /\p{Script=Han}/u.test(s);
