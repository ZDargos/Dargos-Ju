// Watch feed, step 3: turn media.py's subtitles into feed entries.
//
// Splits every subtitle line into words (the app's own segmenter: jieba checked against
// CC-CEDICT), adds pinyin read in context (pinyin-pro) and the dictionary entries for every word
// and character, grades the video by HSK level, and adds it to index.json. Also takes the batch's
// videos off the queue and keeps count of which channels give usable videos.
//
// Usage: node scripts/watch/build.ts <media output dir>
//        node scripts/watch/build.ts --pick <n>     prints the next n video ids to process

import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { pinyin } from 'pinyin-pro';
import { fullEntries, isHanWord, parseCedict, segment } from '../../src/lib/segmenter.ts';
import { hskLevelOf, parseHskChars, parseHskWords } from '../../src/lib/hsk.ts';
import { isBeginnerSource, loadChannels, loadIndex, loadQueue, loadSeen, mergeFound, readJson, writeJson, type IndexEntry, type QueuedVideo } from './state.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

interface MediaResult {
  id: string;
  src?: 'cc' | 'asr';
  cues?: { s: number; e: number; text: string }[];
  reject?: string;
  error?: string;
}

/** A subtitle line in a video file: start, end, words, and each word's pinyin ('' for punctuation). */
export interface WatchCue {
  s: number;
  e: number;
  w: string[];
  p: string[];
}

const MAX_ATTEMPTS = 3;

if (process.argv[2] === '--pick') {
  const n = Number(process.argv[3] ?? 20);
  const seen = loadSeen();
  const queue = loadQueue();
  const channels = loadChannels();
  // New videos from the finding step join the queue first.
  if (mergeFound(queue, seen, channels)) {
    writeJson('state/queue.json', queue);
    writeJson('state/seen.json', seen);
    writeJson('state/channels.json', channels);
  }
  // Easy videos first: from the easy-Chinese searches, or from channels whose videos so far came
  // out at HSK 3 or below. Then the rest in order. Videos that failed before go last, so one
  // broken video doesn't hold up the queue.
  const levels: Record<string, number[]> = {};
  for (const v of loadIndex().videos) if (v.h) (levels[v.ci] ??= []).push(v.h);
  const easyChannel = (ci: string) => {
    const l = levels[ci];
    return !!l && l.length >= 2 && l.reduce((a, b) => a + b, 0) / l.length <= 3.5;
  };
  const rank = (q: QueuedVideo) => (q.id in seen ? 2 : isBeginnerSource(q.k) || easyChannel(q.ci) ? 0 : 1);
  const ids = queue
    .filter((q) => !(q.id in seen) || seen[q.id].startsWith('error'))
    .map((q, i) => ({ q, i, r: rank(q) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .slice(0, n)
    .map((x) => x.q.id);
  console.log(ids.join('\n'));
  process.exit(0);
}

const mediaDir = process.argv[2];
if (!mediaDir || !existsSync(mediaDir)) {
  console.error('Usage: node scripts/watch/build.ts <media output dir>');
  process.exit(1);
}

const results: MediaResult[] = readdirSync(mediaDir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(join(mediaDir, f), 'utf8')) as MediaResult);

const dictText = gunzipSync(readFileSync(join(root, 'data', 'dict', 'cedict_1_0_ts_utf-8_mdbg.txt.gz'))).toString('utf8');
const dict = parseCedict(dictText);
const jieba = createRequire(import.meta.url)('jieba-wasm/node') as { cut(text: string, hmm: boolean): string[] };
const cut = (text: string) => jieba.cut(text, true);
const hskWords = parseHskWords(readFileSync(join(root, 'data', 'hsk', 'words.csv'), 'utf8'));
const hskChars = parseHskChars(readFileSync(join(root, 'data', 'hsk', 'characters.csv'), 'utf8'));

const index = loadIndex();
const queue = loadQueue();
const seen = loadSeen();
const channels = loadChannels();
const attempts = readJson<Record<string, number>>('state/attempts.json', {});
const queued = new Map(queue.map((q) => [q.id, q]));
const today = new Date().toISOString().slice(0, 10);

/** Words of a line with the pinyin of each, read in context (了 le, 还 hái …), dictionary tones. */
function wordsOf(text: string): { w: string[]; p: string[] } {
  const w = segment(text, dict, cut);
  const chars = pinyin(text.replace(/\s+/g, ''), { type: 'all', toneType: 'symbol', toneSandhi: false });
  const p: string[] = [];
  let i = 0;
  for (const tok of w) {
    const syl: string[] = [];
    for (let k = 0; k < [...tok].length && i < chars.length; k++, i++) if (chars[i].isZh && chars[i].pinyin) syl.push(chars[i].pinyin);
    p.push(isHanWord(tok) ? syl.join(' ') : '');
  }
  return { w, p };
}

/** The HSK level that covers 90% of the video's word uses (ungraded words, like names, left out). */
function gradeVideo(words: string[]): number {
  const levels = words.map((w) => hskLevelOf(w, hskWords, hskChars)).filter((l): l is NonNullable<typeof l> => l !== null).sort((a, b) => a - b);
  return levels.length ? levels[Math.min(levels.length - 1, Math.floor(levels.length * 0.9))] : 0;
}

// Every video in the batch failing means YouTube is refusing this machine, not that the videos are
// broken: keep them all in the queue untouched and tell the workflow to stop (exit code 3).
if (results.length >= 3 && results.every((r) => r.error)) {
  console.log(`Every video in the batch failed (${results[0].error}). YouTube may be blocking this runner.`);
  process.exit(3);
}

const done = new Set<string>();
const built: { id: string; cues: WatchCue[]; words: string[]; meta: QueuedVideo; src: 'cc' | 'asr' }[] = [];
let ok = 0;
let rejected = 0;
let failed = 0;

for (const r of results) {
  const meta = queued.get(r.id);
  if (r.error) {
    attempts[r.id] = (attempts[r.id] ?? 0) + 1;
    failed++;
    if (attempts[r.id] >= MAX_ATTEMPTS) {
      seen[r.id] = 'error';
      done.add(r.id);
    } else seen[r.id] = `error:${attempts[r.id]}`;
    continue;
  }
  done.add(r.id);
  delete attempts[r.id];
  if (r.reject || !r.cues || !meta) {
    seen[r.id] = r.reject ?? 'missing';
    if (meta?.ci && channels[meta.ci]) channels[meta.ci].bad++;
    rejected++;
    continue;
  }
  const cues: WatchCue[] = [];
  const words: string[] = [];
  for (const c of r.cues) {
    const { w, p } = wordsOf(c.text);
    if (!w.length) continue;
    cues.push({ s: c.s, e: Math.max(c.e, c.s + 0.3), w, p });
    words.push(...w.filter(isHanWord));
  }
  built.push({ id: r.id, cues, words, meta, src: r.src ?? 'asr' });
}

// Dictionary entries for every word and character in the batch, read from CC-CEDICT once.
const keys = new Set<string>();
for (const b of built) for (const w of b.words) for (const k of [w, ...w]) keys.add(k);
const preferred: Record<string, string> = {};
for (const k of keys) {
  const e = dict.get(k);
  if (e) preferred[k] = e.py;
}
const entries = fullEntries(dictText, keys, preferred);

for (const b of built) {
  const vdict: Record<string, { py: string; defs: string[] }[]> = {};
  for (const w of b.words) for (const k of [w, ...w]) if (entries[k] && !vdict[k]) vdict[k] = entries[k].map((e) => ({ py: e.py, defs: e.defs.slice(0, 8) }));
  writeJson(`videos/${b.id}.json`, { v: 1, id: b.id, t: b.meta.t, c: b.meta.c, ci: b.meta.ci, d: b.meta.d, s: b.src, cues: b.cues, dict: vdict });
  const entry: IndexEntry = { id: b.id, t: b.meta.t, c: b.meta.c, ci: b.meta.ci, d: b.meta.d, h: gradeVideo(b.words), n: b.words.length, s: b.src, a: today, k: b.meta.k };
  index.videos = index.videos.filter((v) => v.id !== b.id);
  index.videos.push(entry);
  seen[b.id] = 'ok';
  if (b.meta.ci) (channels[b.meta.ci] ??= { name: b.meta.c, good: 0, bad: 0 }).good++;
  ok++;
}

index.updated = new Date().toISOString();
writeJson('index.json', index);
writeJson('state/queue.json', queue.filter((q) => !done.has(q.id)));
writeJson('state/seen.json', seen);
writeJson('state/channels.json', channels);
writeJson('state/attempts.json', attempts);
console.log(`Added ${ok}, turned down ${rejected}, failed ${failed}. Feed: ${index.videos.length} videos.`);
