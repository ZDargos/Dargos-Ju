// Build step: turns every CSV in data/sentences/ into a level, splits sentences into words,
// and writes the app's sentence bundle plus a compact dictionary for the admin page.
//
// Word splits are computed once and cached in data/segmentation.json. Edit that file to fix
// a split by hand; the cached value always wins over the automatic segmenter.

import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSentenceCsv, sentenceId } from '../src/lib/csv.ts';
import { gradeTokens, HSK_BASE, parseHskChars, parseHskWords } from '../src/lib/hsk.ts';
import { parsePassages, passageId, type Passage, type PassageLine } from '../src/lib/passages.ts';
import { createRequire } from 'node:module';
import { fullEntries, parseCedict, segment, shortDefs, wordsOf, type DictEntry } from '../src/lib/segmenter.ts';
import { cleanEnglish, isEnglishWord, properNouns, tokenizeEnglish } from '../src/lib/english.ts';
import { fullEntry, lemmaOf, normalizeIpa, shortGloss, type EcdictEntry, type EnFullEntry } from '../src/lib/englishDict.ts';

const jieba = createRequire(import.meta.url)('jieba-wasm/node') as { cut(text: string, hmm: boolean): string[] };
const cut = (text: string) => jieba.cut(text, true);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const sentencesDir = join(root, 'data', 'sentences');
const cachePath = join(root, 'data', 'segmentation.json');
const outPath = join(root, 'src', 'generated', 'sentences.json');
const dictOutPath = join(root, 'public', 'dict', 'cedict-lite.json');

const dictText = gunzipSync(readFileSync(join(root, 'data', 'dict', 'cedict_1_0_ts_utf-8_mdbg.txt.gz'))).toString('utf8');
const dict = parseCedict(dictText);

const cache: Record<string, string[]> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
let newlySegmented = 0;

const levels: { level: number; name: string; count: number }[] = [];
const sentences: { id: string; level: number; zh: string; en: string; tokens: string[]; enClean: string; enTokens: string[]; hsk: number }[] = [];

// English-learning mode uses proofread English (data/english-corrections.json, keyed by the Chinese
// sentence); anything not corrected there is cleaned automatically.
const corrections: Record<string, string> = JSON.parse(readFileSync(join(root, 'data', 'english-corrections.json'), 'utf8'));

const files = readdirSync(sentencesDir).filter((f) => f.toLowerCase().endsWith('.csv'));
for (const file of files) {
  const m = /(\d+)(?!.*\d)/.exec(file);
  if (!m) {
    console.warn(`Skipping ${file}: no level number in the file name (expected e.g. ..._LVL_20.csv)`);
    continue;
  }
  const level = Number(m[1]);
  const pairs = parseSentenceCsv(readFileSync(join(sentencesDir, file), 'utf8'));
  const seen = new Set<string>();
  for (const { zh, en } of pairs) {
    const id = sentenceId(level, zh);
    if (seen.has(id)) continue;
    seen.add(id);
    let tokens = cache[zh];
    if (!tokens) {
      tokens = segment(zh, dict, cut);
      cache[zh] = tokens;
      newlySegmented++;
    }
    const enClean = corrections[zh] ?? cleanEnglish(en);
    sentences.push({ id, level, zh, en, tokens, enClean, enTokens: tokenizeEnglish(enClean), hsk: 0 });
  }
  levels.push({ level, name: `Level ${level}`, count: seen.size });
}
levels.sort((a, b) => a.level - b.level);

// HSK (2025 syllabus, data/hsk): every sentence's level is the level of its hardest word.
const hskWords = parseHskWords(readFileSync(join(root, 'data', 'hsk', 'words.csv'), 'utf8'));
const hskChars = parseHskChars(readFileSync(join(root, 'data', 'hsk', 'characters.csv'), 'utf8'));
for (const s of sentences) s.hsk = gradeTokens(s.tokens, hskWords, hskChars);

const tokensOf = (zh: string) => {
  let tokens = cache[zh];
  if (!tokens) {
    tokens = segment(zh, dict, cut);
    cache[zh] = tokens;
    newlySegmented++;
  }
  return tokens;
};

// Reading passages (data/passages/hsk-<lo>-<hi>.txt, written for a range of HSK levels; hsk-6-9 is 6 to 7–9).
const passagesDir = join(root, 'data', 'passages');
const passages: Passage[] = [];
const line = (l: { zh: string; en: string }): PassageLine => ({ zh: l.zh, en: l.en, tokens: tokensOf(l.zh), enTokens: tokenizeEnglish(l.en) });
for (const file of existsSync(passagesDir) ? readdirSync(passagesDir).filter((f) => /^hsk-\d-\d\.txt$/.test(f)).sort() : []) {
  const [lo, hiRaw] = file.match(/\d/g)!.map(Number);
  const hi = Math.min(hiRaw, 7);
  const seenIds = new Set<string>();
  for (const p of parsePassages(readFileSync(join(passagesDir, file), 'utf8'), lo, hi, file)) {
    const id = passageId(lo, hi, p.title.zh);
    if (seenIds.has(id)) throw new Error(`${file}: two passages are called ${p.title.zh}`);
    seenIds.add(id);
    const paragraphs = p.paragraphs.map((para) => para.map(line));
    const all = paragraphs.flat();
    passages.push({
      id,
      lo,
      hi,
      title: line(p.title),
      paragraphs,
      chars: all.reduce((n, l) => n + l.tokens.filter((t) => /^\p{Script=Han}+$/u.test(t)).join('').length, 0),
      words: all.reduce((n, l) => n + l.enTokens.filter(isEnglishWord).length, 0),
    });
  }
}

// Sentence cards and games for HSK 5 and up come from the passages: the sentences of that level that
// bring in the most words of that level not covered yet (shorter ones first), until none adds any.
const known = new Set(sentences.map((s) => s.zh));
const hanLength = (tokens: string[]) => tokens.filter((t) => /^\p{Script=Han}+$/u.test(t)).join('').length;
const fromPassages: Record<number, number> = {};
for (const level of [5, 6, 7]) {
  const wordsAt = (tokens: string[]) => tokens.filter((t) => hskWords.get(t)?.level === level);
  const covered = new Set(sentences.filter((s) => s.hsk === level).flatMap((s) => wordsAt(s.tokens)));
  const candidates = passages
    .filter((p) => p.hi >= level && p.lo <= level)
    .flatMap((p) => p.paragraphs.flat())
    .filter((l) => !known.has(l.zh) && gradeTokens(l.tokens, hskWords, hskChars) === level && hanLength(l.tokens) >= 6 && hanLength(l.tokens) <= 40);
  for (;;) {
    let best: PassageLine | null = null;
    let bestNew = 0;
    for (const c of candidates) {
      if (known.has(c.zh)) continue;
      const fresh = new Set(wordsAt(c.tokens).filter((w) => !covered.has(w))).size;
      if (fresh > bestNew || (fresh === bestNew && fresh > 0 && best && c.zh.length < best.zh.length)) {
        best = c;
        bestNew = fresh;
      }
    }
    if (!best) break;
    known.add(best.zh);
    for (const w of wordsAt(best.tokens)) covered.add(w);
    const lv = HSK_BASE + level;
    sentences.push({ id: sentenceId(lv, best.zh), level: lv, zh: best.zh, en: best.en, tokens: best.tokens, enClean: best.en, enTokens: best.enTokens, hsk: level });
    fromPassages[level] = (fromPassages[level] ?? 0) + 1;
  }
}
sentences.sort((a, b) => a.level - b.level);

// Lexicon: every word and every single character that appears, with pinyin and a short gloss.
function zhLexicon(tokenLists: string[][], skip: Record<string, DictEntry> = {}): Record<string, DictEntry> {
  const out: Record<string, DictEntry> = {};
  for (const tokens of tokenLists)
    for (const w of wordsOf(tokens))
      for (const key of new Set([w, ...w])) {
        if (out[key] || skip[key]) continue;
        const e = dict.get(key);
        if (e) out[key] = e;
      }
  return out;
}
const lexicon = zhLexicon(sentences.map((s) => s.tokens));

// English words: phonetics and a short Chinese meaning (ECDICT), plus each word's dictionary form.
const ecdict: Record<string, EcdictEntry> = JSON.parse(gunzipSync(readFileSync(join(root, 'data', 'dict', 'ecdict-subset.json.gz'))).toString('utf8'));
function enWords(tokenLists: string[][], skip: { lex: Record<string, DictEntry>; lemma: Record<string, string> } = { lex: {}, lemma: {} }) {
  const lex: Record<string, DictEntry> = {};
  const lemmas: Record<string, string> = {};
  const full: Record<string, EnFullEntry> = {};
  for (const tokens of tokenLists) {
    for (const t of tokens) {
      if (!isEnglishWord(t)) continue;
      const w = t.toLowerCase();
      if (lex[w] || lemmas[w] || skip.lex[w] || skip.lemma[w]) continue;
      const lemma = lemmaOf(w, ecdict);
      if (lemma !== w) lemmas[w] = lemma;
      const e = ecdict[w] ?? ecdict[lemma];
      if (e) lex[w] = { py: normalizeIpa(e.ipa || ecdict[lemma]?.ipa || ''), en: shortGloss(e.zh) || shortGloss(ecdict[lemma]?.zh ?? []) };
      for (const key of new Set([w, lemma])) {
        const f = fullEntry(key, ecdict);
        if (f) full[key] = f;
      }
    }
  }
  return { lex, lemmas, full };
}
const en = enWords(sentences.map((s) => s.enTokens));
const enLexicon = en.lex;
const enLemma = en.lemmas;
const enFull = en.full;
const enProper = [...properNouns(sentences.map((s) => s.enTokens))];

// Full dictionary entries (all readings and meanings) for the tap-a-word panel; loaded on demand.
const preferred = Object.fromEntries(Object.entries(lexicon).map(([w, e]) => [w, e.py]));
const full = fullEntries(dictText, new Set(Object.keys(lexicon)), preferred);
// Every reading of words that have several (胖: pàng, pán), so the duel accepts any of them.
const readingsOf = (entries: Record<string, { py: string }[]>) => {
  const out: Record<string, string[]> = {};
  for (const [w, list] of Object.entries(entries)) {
    const pys = [...new Set(list.map((e) => e.py))];
    if (pys.length > 1) out[w] = pys;
  }
  return out;
};
const readings = readingsOf(full);

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify({ levels, sentences, lexicon, readings, enLexicon, enLemma, enProper }));
writeFileSync(join(dirname(outPath), 'dictionary.json'), JSON.stringify(full));

// Passages (loaded by the reading screens): their text plus the words the sentence bundle lacks.
const passageLines = passages.flatMap((p) => [p.title, ...p.paragraphs.flat()]);
const passageLex = zhLexicon(passageLines.map((l) => l.tokens), lexicon);
const passageEn = enWords(passageLines.map((l) => l.enTokens), { lex: enLexicon, lemma: enLemma });
writeFileSync(join(dirname(outPath), 'passages.json'), JSON.stringify({ passages, lexicon: passageLex, enLexicon: passageEn.lex, enLemma: passageEn.lemmas }));
writeFileSync(join(dirname(outPath), 'en-dictionary.json'), JSON.stringify({ ...passageEn.full, ...enFull }));

// HSK word lists (loaded when needed): level, pinyin and short meaning of every word and character.
// The meaning comes from the CC-CEDICT reading that matches the syllabus pinyin.
const hskKeys = new Set([...hskWords.keys(), ...hskChars.keys()]);
const hskFull = fullEntries(dictText, hskKeys, preferred);
const plain = (py: string) => py.toLowerCase().replace(/[\s'’·∥-]/g, '');
const hsk: { words: Record<string, [number, string, string]>; chars: Record<string, [number, string, string]>; readings: Record<string, string[]> } = {
  words: {},
  chars: {},
  readings: readingsOf(hskFull),
};
let noGloss = 0;
const hskEntry = (w: string, level: number, py?: string): [number, string, string] => {
  const entries = hskFull[w] ?? [];
  const match = (py && entries.find((e) => plain(e.py) === plain(py))) || entries[0];
  if (!match) noGloss++;
  let gloss = match ? shortDefs(match.defs) : '';
  // "erhua variant of 好玩 (hǎo wán)": use the meaning of the plain word.
  const base = /^(?:erhua )?variant of (\p{Script=Han}+)/u.exec(gloss)?.[1];
  if (base && dict.get(base)) gloss = dict.get(base)!.en;
  return [level, (match?.py ?? py ?? '').replace(/ r$/, 'r'), gloss];
};
for (const [w, h] of hskWords) hsk.words[w] = hskEntry(w, h.level, h.py);
for (const [c, h] of hskChars) hsk.chars[c] = hskEntry(c, h.level, hskWords.get(c)?.py);
writeFileSync(join(dirname(outPath), 'hsk.json'), JSON.stringify(hsk));

// Full entries for HSK and passage words the main dictionary lacks; the tap-a-word panel loads them when needed.
const extraKeys = new Set([...hskKeys, ...Object.keys(passageLex)].filter((w) => !full[w]));
writeFileSync(join(dirname(outPath), 'dictionary-extra.json'), JSON.stringify(fullEntries(dictText, extraKeys, preferred)));

// Sorted, one entry per line, so manual edits and diffs stay readable.
const sortedKeys = Object.keys(cache).sort();
writeFileSync(
  cachePath,
  '{\n' + sortedKeys.map((k) => `  ${JSON.stringify(k)}: ${JSON.stringify(cache[k])}`).join(',\n') + '\n}\n',
);

// Compact dictionary (words up to 4 characters) for segmenting sentences added in the admin page.
mkdirSync(dirname(dictOutPath), { recursive: true });
const lite: Record<string, [string, string]> = {};
for (const [w, e] of dict) if (w.length <= 4) lite[w] = [e.py, e.en.slice(0, 60)];
writeFileSync(dictOutPath, JSON.stringify(lite));

// Compact English dictionary for English sentences added in the admin page.
const enLite: Record<string, [string, string, string]> = {};
for (const [w, e] of Object.entries(ecdict)) enLite[w] = [normalizeIpa(e.ipa), shortGloss(e.zh), lemmaOf(w, ecdict)];
writeFileSync(join(dirname(dictOutPath), 'ecdict-lite.json'), JSON.stringify(enLite));

// Which sentences have pre-made audio (public/audio/<lang>/<key>.mp3, made by scripts/make-audio.ts).
const audioIndex: Record<string, string[]> = { zh: [], en: [] };
for (const lang of ['zh', 'en']) {
  const dir = join(root, 'public', 'audio', lang);
  if (existsSync(dir)) audioIndex[lang] = readdirSync(dir).filter((f) => f.endsWith('.mp3')).map((f) => f.slice(0, -4)).sort();
}
writeFileSync(join(dirname(outPath), 'audio-index.json'), JSON.stringify(audioIndex));

console.log(
  `Sentences: ${sentences.length} in ${levels.length} levels (${levels.map((l) => l.level).join(', ')}); ` +
    `${newlySegmented} newly segmented; lexicon ${Object.keys(lexicon).length} entries; English words ${Object.keys(enLexicon).length}. ` +
    `Passages: ${passages.length}; HSK 5+ sentences from passages: ${JSON.stringify(fromPassages)}; HSK words without a meaning: ${noGloss}.`,
);
