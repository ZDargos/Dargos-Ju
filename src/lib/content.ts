// Sentence content: levels built from data/sentences/*.csv at build time, plus sentences the
// admin added in the app (custom_sentences) and manual word-split fixes (segment_overrides).

import { useSyncExternalStore } from 'react';
import { get, set } from 'idb-keyval';
import built from '../generated/sentences.json';
import { supabase } from './supabase';
import { wordsOf } from './segmenter';
import { cleanEnglish, isEnglishWord, tokenizeEnglish } from './english';
import { gradeTokens, HSK_BASE, type HskLevel } from './hsk';
import type { Passage } from './passages';
import type { LexEntry, Level, Sentence } from '../types';

/** HSK word lists (src/generated/hsk.json): word → [level, pinyin, short meaning]. */
export interface HskData {
  words: Record<string, [number, string, string]>;
  chars: Record<string, [number, string, string]>;
  readings: Record<string, string[]>;
}

interface PassageData {
  passages: Passage[];
  lexicon: Record<string, LexEntry>;
  enLexicon: Record<string, LexEntry>;
  enLemma: Record<string, string>;
}

interface Extras {
  hsk: HskData | null;
  hskLevels: Map<string, { level: HskLevel }> | null;
  hskCharLevels: Map<string, { level: HskLevel }> | null;
  passages: PassageData | null;
}

interface Remote {
  custom: {
    id: string;
    level: number;
    zh: string;
    en: string;
    tokens: string[];
    lex: Record<string, LexEntry>;
    en_clean?: string | null;
    en_lex?: Record<string, LexEntry>;
  }[];
  overrides: { sentence_id: string; tokens: string[]; lex: Record<string, LexEntry> }[];
}

export interface Content {
  sentences: Sentence[];
  byId: Map<string, Sentence>;
  levels: Level[];
  lexicon: Record<string, LexEntry>;
  /** Every reading of Chinese words that have several (胖: pàng, pán). */
  readings: Record<string, string[]>;
  /** Word → ids of sentences containing it. */
  wordIndex: Map<string, string[]>;
  /** English words (lowercase) → IPA and Chinese meaning, for English-learning mode. */
  enLexicon: Record<string, LexEntry>;
  /** English word form → dictionary form ("went" → "go"). */
  enLemma: Record<string, string>;
  /** English words that keep their capital letter on tiles (names, "I"). */
  enProper: Set<string>;
  /** English dictionary form → ids of sentences containing it. */
  enWordIndex: Map<string, string[]>;
  /** HSK word lists, once loaded (loadExtras). */
  hsk: HskData | null;
  /** Reading passages, once loaded (loadExtras). */
  passages: Passage[] | null;
}

const CACHE_KEY = 'dj:content';
const listeners = new Set<() => void>();
let remote: Remote = { custom: [], overrides: [] };
let extras: Extras = { hsk: null, hskLevels: null, hskCharLevels: null, passages: null };
let content = assemble(remote);

function assemble(r: Remote): Content {
  // Built-in words win; HSK and passage words fill in the rest once loaded.
  const lexicon: Record<string, LexEntry> = {};
  const enLexicon: Record<string, LexEntry> = {};
  const readings: Record<string, string[]> = {};
  if (extras.hsk) {
    for (const [w, [, py, en]] of Object.entries(extras.hsk.chars)) if (en) lexicon[w] = { py, en };
    for (const [w, [, py, en]] of Object.entries(extras.hsk.words)) if (en) lexicon[w] = { py, en };
    Object.assign(readings, extras.hsk.readings);
  }
  if (extras.passages) {
    Object.assign(lexicon, extras.passages.lexicon);
    Object.assign(enLexicon, extras.passages.enLexicon);
  }
  Object.assign(lexicon, built.lexicon as Record<string, LexEntry>);
  Object.assign(enLexicon, built.enLexicon as Record<string, LexEntry>);
  Object.assign(readings, built.readings ?? {});
  const enLemma = { ...(extras.passages?.enLemma ?? {}), ...(built.enLemma as Record<string, string>) };
  const overrides = new Map(r.overrides.map((o) => [o.sentence_id, o]));
  const sentences: Sentence[] = [];
  for (const s of built.sentences as Sentence[]) {
    const o = overrides.get(s.id);
    sentences.push(o ? { ...s, tokens: o.tokens } : s);
    if (o) Object.assign(lexicon, o.lex);
  }
  for (const c of r.custom) {
    const o = overrides.get(c.id);
    const enClean = c.en_clean || cleanEnglish(c.en);
    const tokens = o?.tokens ?? c.tokens;
    const hsk = extras.hskLevels ? gradeTokens(tokens, extras.hskLevels, extras.hskCharLevels ?? undefined) : 0;
    sentences.push({ id: c.id, level: c.level, zh: c.zh, en: c.en, tokens, enClean, enTokens: tokenizeEnglish(enClean), hsk, custom: true });
    Object.assign(lexicon, c.lex, o?.lex);
    Object.assign(enLexicon, c.en_lex);
  }

  // Mandarin Blueprint levels (the CSV levels); HSK levels are listed by lib/levels.ts.
  const levelMap = new Map<number, Level>();
  for (const s of sentences) {
    if (s.level >= HSK_BASE) continue;
    const l = levelMap.get(s.level) ?? { level: s.level, name: `Level ${s.level}`, count: 0 };
    l.count++;
    levelMap.set(s.level, l);
  }
  const levels = [...levelMap.values()].sort((a, b) => a.level - b.level);

  const wordIndex = new Map<string, string[]>();
  for (const s of sentences) {
    for (const w of new Set(wordsOf(s.tokens))) {
      const list = wordIndex.get(w);
      if (list) list.push(s.id);
      else wordIndex.set(w, [s.id]);
    }
  }
  const enWordIndex = new Map<string, string[]>();
  for (const s of sentences) {
    for (const t of new Set(s.enTokens.filter(isEnglishWord).map((t) => enLemma[t.toLowerCase()] ?? t.toLowerCase().replace(/'s$/, '')))) {
      const list = enWordIndex.get(t);
      if (list) list.push(s.id);
      else enWordIndex.set(t, [s.id]);
    }
  }
  return {
    sentences,
    byId: new Map(sentences.map((s) => [s.id, s])),
    levels,
    lexicon,
    readings,
    wordIndex,
    enLexicon,
    enLemma,
    enProper: new Set(built.enProper as string[]),
    enWordIndex,
    hsk: extras.hsk,
    passages: extras.passages?.passages ?? null,
  };
}

function publish(r: Remote) {
  remote = r;
  content = assemble(r);
  listeners.forEach((l) => l());
}

export const getContent = () => content;

export function useContent(): Content {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => content,
  );
}

/** Loads cached remote content immediately, then refreshes it from Supabase. */
export async function loadRemoteContent() {
  try {
    const cached = (await get(CACHE_KEY)) as Remote | undefined;
    if (cached) publish(cached);
  } catch {
    /* no cache */
  }
  await refreshRemoteContent();
}

export async function refreshRemoteContent() {
  const [c, o] = await Promise.all([
    supabase.from('custom_sentences').select('id, level, zh, en, tokens, lex, en_clean, en_lex').order('created_at'),
    supabase.from('segment_overrides').select('sentence_id, tokens, lex'),
  ]);
  if (c.error || o.error) throw c.error ?? o.error;
  const next: Remote = { custom: c.data ?? [], overrides: o.data ?? [] };
  publish(next);
  set(CACHE_KEY, next).catch(() => undefined);
}

const toLevels = (rec: Record<string, [number, string, string]>) => new Map(Object.entries(rec).map(([w, [level]]) => [w, { level: level as HskLevel }]));

let extrasLoad: Promise<void> | null = null;

/**
 * Loads the HSK word lists and the reading passages (separate files, so the first screen doesn't
 * wait for them) and adds their words to the content. Safe to call more than once.
 */
export function loadExtras(): Promise<void> {
  extrasLoad ??= Promise.all([import('../generated/hsk.json'), import('../generated/passages.json')])
    .then(([h, p]) => {
      const hsk = h.default as unknown as HskData;
      extras = { hsk, hskLevels: toLevels(hsk.words), hskCharLevels: toLevels(hsk.chars), passages: p.default as unknown as PassageData };
      publish(remote);
    })
    .catch((e) => {
      extrasLoad = null;
      throw e;
    });
  return extrasLoad;
}

export const builtInSentenceIds = new Set((built.sentences as Sentence[]).map((s) => s.id));
export const getRemote = () => remote;
