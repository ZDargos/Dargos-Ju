// Watch feed: Chinese YouTube Shorts with tappable subtitles.
//
// The videos and their subtitles are made by a scheduled GitHub Actions job
// (.github/workflows/watch.yml, scripts/watch/) and kept on the repository's `watch-data` branch,
// which the app reads straight from GitHub. What you watch, skip, like and look up stays on this
// device and steers which videos come next: more from channels and topics you finish and like,
// fewer from ones you skip, at about your HSK level.

import type { FullEntry } from './segmenter';
import { getState } from './store';
import { HSK_BASE, isHskLevel } from './hsk';

export const WATCH_DATA_URL = 'https://raw.githubusercontent.com/ZDargos/Dargos-Ju/watch-data/';

/** One video in the feed's index (short keys, as scripts/watch/state.ts writes them). */
export interface WatchEntry {
  id: string;
  /** Title, channel, channel id, duration (s). */
  t: string;
  c: string;
  ci: string;
  d: number;
  /** HSK level covering 90% of its words (1–7, 0 if unknown). */
  h: number;
  /** Chinese words in the subtitles. */
  n: number;
  /** 'cc': the creator's subtitles; 'asr': transcribed from the audio. */
  s: 'cc' | 'asr';
  /** Day added, and the search or "channel" it came from. */
  a: string;
  k: string;
}

export interface WatchCue {
  /** Start and end (s), words, and each word's pinyin in context ('' for punctuation). */
  s: number;
  e: number;
  w: string[];
  p: string[];
}

export interface WatchVideo {
  id: string;
  t: string;
  c: string;
  d: number;
  s: 'cc' | 'asr';
  cues: WatchCue[];
  /** CC-CEDICT entries for every word and character in the subtitles. */
  dict: Record<string, FullEntry[]>;
  /** English for each sentence: cues a to b (missing until the translation step has run). */
  sents?: { a: number; b: number; en: string }[];
}

/** The English for the sentence a subtitle line belongs to. */
export function englishFor(video: WatchVideo, cue: number): string | undefined {
  return video.sents?.find((s) => s.a <= cue && cue <= s.b)?.en || undefined;
}

let indexCache: Promise<WatchEntry[]> | null = null;
const videoCache = new Map<string, Promise<WatchVideo>>();

export function loadWatchIndex(): Promise<WatchEntry[]> {
  indexCache ??= fetch(`${WATCH_DATA_URL}index.json`, { cache: 'no-cache' }).then(async (r) => {
    if (r.status === 404) return [];
    if (!r.ok) throw new Error(`index ${r.status}`);
    return ((await r.json()) as { videos: WatchEntry[] }).videos;
  });
  indexCache.catch(() => (indexCache = null));
  return indexCache;
}

export function loadWatchVideo(id: string): Promise<WatchVideo> {
  let p = videoCache.get(id);
  if (!p) {
    p = fetch(`${WATCH_DATA_URL}videos/${id}.json`).then((r) => {
      if (!r.ok) throw new Error(`video ${r.status}`);
      return r.json() as Promise<WatchVideo>;
    });
    p.catch(() => videoCache.delete(id));
    videoCache.set(id, p);
  }
  return p;
}

/** The subtitle line showing at a time: the current one, or the last one for a moment after it ends. */
export function cueAt(cues: WatchCue[], time: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].s <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return -1;
  return time <= cues[found].e + 1.2 ? found : -1;
}

// ---- What you watched (on this device only) ----

export interface WatchRecord {
  /** Channel id and the search it came from, so tastes can be learned from them. */
  ci: string;
  k: string;
  /** Furthest point reached, as a share of the video (several loops count as 1+). */
  w: number;
  /** Liked. */
  l?: boolean;
  /** Words looked up. */
  taps?: number;
  /** When last shown (ms). */
  at: number;
}

export interface WatchHistory {
  videos: Record<string, WatchRecord>;
  /** Words looked up, with how often. */
  words: Record<string, number>;
  /** Videos that wouldn't play (embedding turned off, removed). */
  broken: Record<string, true>;
}

const storeKey = () => `dj:watch:${getState().userId ?? 'local'}`;

export function loadHistory(): WatchHistory {
  try {
    const h = JSON.parse(localStorage.getItem(storeKey()) ?? 'null') as WatchHistory | null;
    if (h?.videos) return { ...h, words: h.words ?? {}, broken: h.broken ?? {} };
  } catch {
    /* start fresh */
  }
  return { videos: {}, words: {}, broken: {} };
}

export function saveHistory(h: WatchHistory) {
  try {
    localStorage.setItem(storeKey(), JSON.stringify(h));
  } catch {
    /* kept in memory for this visit */
  }
}

/**
 * The HSK level to aim for: the highest HSK level picked for study (3 if none), adjusted by how
 * many words you look up per minute of video.
 */
export function targetLevel(h: WatchHistory): number {
  const picked = getState().settings.studyLevels.filter(isHskLevel).map((l) => l - HSK_BASE);
  let level = picked.length ? Math.max(...picked) : 3;
  const recent = Object.values(h.videos).sort((a, b) => b.at - a.at).slice(0, 20).filter((r) => r.w > 0.5);
  if (recent.length >= 5) {
    const taps = recent.reduce((n, r) => n + (r.taps ?? 0), 0) / recent.length;
    if (taps >= 6) level -= 1;
    else if (taps < 0.5) level += 1;
  }
  return Math.min(7, Math.max(1, level));
}

/** How much you seem to like what a record says about a channel or topic: −1 to +3 per video. */
const signal = (r: WatchRecord) => (r.l ? 3 : 0) + (r.w >= 0.8 ? 1 : r.w < 0.2 ? -1 : 0);

/**
 * Picks the next `n` videos: not seen before, from channels and topics you finished or liked,
 * close to your level, with some chance and a nudge towards new videos so the feed doesn't narrow.
 */
export function pickNext(all: WatchEntry[], h: WatchHistory, exclude: Set<string>, n: number, lastChannel?: string): WatchEntry[] {
  const channel: Record<string, number> = {};
  const topic: Record<string, number> = {};
  const count: Record<string, number> = {};
  for (const r of Object.values(h.videos)) {
    channel[r.ci] = (channel[r.ci] ?? 0) + signal(r);
    topic[r.k] = (topic[r.k] ?? 0) + signal(r);
    count[r.ci] = (count[r.ci] ?? 0) + 1;
    count['k:' + r.k] = (count['k:' + r.k] ?? 0) + 1;
  }
  const target = targetLevel(h);
  const newest = all.reduce((m, v) => (v.a > m ? v.a : m), '');
  let pool = all.filter((v) => !exclude.has(v.id) && !h.broken[v.id] && !h.videos[v.id]);
  // Seen everything: start again with what was seen longest ago.
  if (pool.length < n)
    pool = all.filter((v) => !exclude.has(v.id) && !h.broken[v.id]).sort((a, b) => (h.videos[a.id]?.at ?? 0) - (h.videos[b.id]?.at ?? 0)).slice(0, Math.max(n * 4, 40));
  const scored = pool.map((v) => {
    const ch = (channel[v.ci] ?? 0) / ((count[v.ci] ?? 0) + 2);
    const tp = (topic[v.k] ?? 0) / ((count['k:' + v.k] ?? 0) + 2);
    const level = v.h ? -0.6 * Math.abs(v.h - target) : -0.5;
    const fresh = v.a === newest ? 0.5 : 0;
    return { v, score: 1.5 * ch + tp + level + fresh + Math.random() * 1.5 };
  });
  scored.sort((a, b) => b.score - a.score);
  // Not the same channel twice in a row.
  const out: WatchEntry[] = [];
  let prev = lastChannel;
  const rest = scored.map((s) => s.v);
  while (out.length < n && rest.length) {
    const i = rest.findIndex((v) => v.ci !== prev);
    const [v] = rest.splice(i < 0 ? 0 : i, 1);
    out.push(v);
    prev = v.ci;
  }
  return out;
}
