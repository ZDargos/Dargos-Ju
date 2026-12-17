// Shared state for the Watch feed pipeline (.github/workflows/watch.yml).
//
// Everything lives on the `watch-data` branch, checked out into WATCH_DIR (default ./watch-data):
//   index.json         every video in the feed, newest last (the app loads this first)
//   videos/<id>.json   one video's subtitles: words, pinyin and dictionary entries
//   state/found/*.json new videos from the finding step, not yet added to the queue
//   state/queue.json   videos found but not processed yet
//   state/seen.json    every video id ever processed or turned down, with the reason
//   state/channels.json  channels seen so far and how many of their videos were usable
//   state/discover.json  the finding step's own state: API units used today (the quota resets at
//                      midnight Pacific), when each search ran, when each channel was last listed
//
// The finding step (discover.ts, on GitHub) and the subtitle step (build.ts, on a PC) can run at
// the same time, so they never write the same file: finding only adds new files to state/found/,
// and the subtitle step folds them into the queue.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
/** Characters only written Cantonese uses (嘅 咗 睇 …): the audio would be Cantonese, so the pinyin would be wrong. */
export const looksCantonese = (s: string) => /[嘅咗嚟喺啲睇嘢佢哋咩乜冇唔畀攞嗰]/.test(s);

/** A batch of new videos from the finding step. */
export interface Found {
  queue: QueuedVideo[];
  /** Videos looked at and turned down (not Chinese, not a Short …). */
  seen: Record<string, string>;
  /** New channels: id → name. */
  channels: Record<string, string>;
}

export function loadFound(): (Found & { file: string })[] {
  const dir = join(WATCH_DIR, 'state', 'found');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ ...readJson<Found>(`state/found/${f}`, { queue: [], seen: {}, channels: {} }), file: join(dir, f) }));
}

/** Folds the finding step's new files into the queue, seen list and channels, and removes them. */
export function mergeFound(queue: QueuedVideo[], seen: Record<string, string>, channels: Record<string, ChannelInfo>): number {
  const ids = new Set(queue.map((q) => q.id));
  let added = 0;
  for (const f of loadFound()) {
    for (const q of f.queue) {
      if (ids.has(q.id) || q.id in seen) continue;
      ids.add(q.id);
      queue.push(q);
      added++;
    }
    for (const [id, why] of Object.entries(f.seen)) seen[id] ??= why;
    for (const [id, name] of Object.entries(f.channels)) channels[id] ??= { name, good: 0, bad: 0 };
    rmSync(f.file);
  }
  return added;
}

/**
 * Searches for easy Chinese: slow, simple, everyday speech, children's content and learner
 * material. They run every time (even when the queue is long), and what they find is made
 * into subtitles before the rest of the queue.
 */
export const BEGINNER_QUERIES = [
  '简单中文', '慢速中文', '慢速中文听力', '中文听力 初级', '初级中文', 'HSK1 听力', 'HSK2 听力', 'HSK3 听力',
  '中文入门', '汉语入门 对话', '日常中文对话', '简单中文对话', '中文小故事', '中文儿童故事', '睡前故事',
  '儿童故事', '幼儿园', '宝宝学说话', '亲子对话', '小朋友对话', '绘本故事', '绘本朗读', '儿歌',
  '动画片 中文', '小猪佩奇 中文', '汪汪队 中文', '中文 comprehensible input', 'learn chinese slow',
  'chinese for beginners shorts', 'easy chinese', '一句话中文', '每日一句中文', '中文口语 一分钟',
  '点菜 中文', '买东西 中文对话', '问路 中文', '自我介绍 中文',
];
export const isBeginnerSource = (k: string) => BEGINNER_QUERIES.includes(k);
