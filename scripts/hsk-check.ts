// Checks text against the HSK lists (data/hsk/words.csv, 2025 syllabus).
//
//   node scripts/hsk-check.ts                     how the current sentences spread over HSK levels
//   node scripts/hsk-check.ts --range 1-2 FILE    grades a passage (plain text, Chinese) for a range:
//                                                 words above the range, and the range's new words used
//   node scripts/hsk-check.ts --passages [FILE…]  checks the passage files (data/passages/*.txt) the same way,
//                                                 with each passage's longest line (see docs/writing-passages.md)
//
// Words are split the same way as sentences (jieba checked against CC-CEDICT). Words the list
// doesn't have are split into listed words (一个 → 一 + 个), then characters (没); anything still
// unlisted is reported.

import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parseCedict, segment, isHanWord } from '../src/lib/segmenter.ts';
import { parseSentenceCsv } from '../src/lib/csv.ts';
import { hskLabel, hskLevelOf, parseHskChars, parseHskWords } from '../src/lib/hsk.ts';
import { parsePassages } from '../src/lib/passages.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const words = parseHskWords(readFileSync(join(root, 'data', 'hsk', 'words.csv'), 'utf8'));
const chars_ = parseHskChars(readFileSync(join(root, 'data', 'hsk', 'characters.csv'), 'utf8'));
const args = process.argv.slice(2);
const rangeArg = args.indexOf('--range');

function grade(text: string, hi: number) {
  const dict = (grade as unknown as { dict?: ReturnType<typeof parseCedict> }).dict ??= parseCedict(gunzipSync(readFileSync(join(root, 'data', 'dict', 'cedict_1_0_ts_utf-8_mdbg.txt.gz'))).toString('utf8'));
  const jieba = createRequire(import.meta.url)('jieba-wasm/node') as { cut(text: string, hmm: boolean): string[] };
  const tokens = segment(text, dict, (t) => jieba.cut(t, true)).filter(isHanWord);
  const above: string[] = [];
  const unlisted: string[] = [];
  const top = new Set<string>();
  let topCount = 0;
  for (const t of tokens) {
    const l = hskLevelOf(t, words, chars_);
    if (!l) unlisted.push(t);
    else {
      if (l > hi) above.push(t);
      if (l === hi) topCount++;
      if (words.get(t)?.level === hi) top.add(t);
    }
  }
  return { tokens, above, unlisted, top, topCount };
}

if (args.includes('--passages')) {
  const dir = join(root, 'data', 'passages');
  const files = args.filter((a) => a.endsWith('.txt'));
  for (const f of files.length ? files : readdirSync(dir).filter((f) => f.endsWith('.txt')).map((f) => join(dir, f))) {
    const [lo, hiRaw] = f.split('/').pop()!.match(/\d/g)!.map(Number);
    const hi = Math.min(hiRaw, 7);
    for (const p of parsePassages(readFileSync(f, 'utf8'), lo, hi, f)) {
      const text = [p.title, ...p.paragraphs.flat()].map((l) => l.zh).join('');
      const g = grade(text, hi);
      const chars = [...text].filter((c) => isHanWord(c)).length;
      const longest = Math.max(...p.paragraphs.flat().map((l) => [...l.zh].filter((c) => isHanWord(c)).length));
      const flag = g.above.length || g.unlisted.length ? '  !!' : '';
      console.log(`${p.title.zh} (${chars} chars, ${g.tokens.length} words, longest line ${longest}): ${hskLabel(hi)} ${g.topCount} (${Math.round((g.topCount / g.tokens.length) * 100)}%, ${g.top.size} different)${flag}`);
      if (g.above.length) console.log(`   above: ${[...new Set(g.above)].map((w) => `${w}(${hskLevelOf(w, words, chars_)})`).join(' ')}`);
      if (g.unlisted.length) console.log(`   no list: ${[...new Set(g.unlisted)].join(' ')}`);
    }
  }
} else if (rangeArg < 0) {
  // Current sentences, using their saved word splits.
  const cache: Record<string, string[]> = JSON.parse(readFileSync(join(root, 'data', 'segmentation.json'), 'utf8'));
  const counts = new Map<string, number>();
  const unlisted = new Map<string, number>();
  let total = 0;
  for (const f of readdirSync(join(root, 'data', 'sentences')).filter((f) => f.endsWith('.csv'))) {
    for (const { zh } of parseSentenceCsv(readFileSync(join(root, 'data', 'sentences', f), 'utf8'))) {
      const tokens = cache[zh];
      if (!tokens) continue;
      total++;
      let max = 0;
      for (const t of tokens.filter(isHanWord)) {
        const l = hskLevelOf(t, words, chars_);
        if (l) max = Math.max(max, l);
        else unlisted.set(t, (unlisted.get(t) ?? 0) + 1);
      }
      const key = max ? hskLabel(max) : 'none';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  console.log(`${total} sentences by their hardest listed word:`);
  for (const [k, n] of [...counts].sort()) console.log(`  ${k}: ${n}`);
  console.log(`Words on no list (${unlisted.size}): ${[...unlisted].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w}×${n}`).join(' ')}`);
} else {
  const [lo, hi] = args[rangeArg + 1].split('-').map(Number);
  const file = args.find((a, i) => i !== rangeArg && i !== rangeArg + 1 && !a.startsWith('--'));
  if (!file || !lo || !hi) throw new Error('Usage: node scripts/hsk-check.ts --range 1-2 passage.txt');
  const dict = parseCedict(gunzipSync(readFileSync(join(root, 'data', 'dict', 'cedict_1_0_ts_utf-8_mdbg.txt.gz'))).toString('utf8'));
  const jieba = createRequire(import.meta.url)('jieba-wasm/node') as { cut(text: string, hmm: boolean): string[] };
  const tokens = segment(readFileSync(file, 'utf8'), dict, (t) => jieba.cut(t, true)).filter(isHanWord);
  const above: string[] = [];
  const unlisted: string[] = [];
  const top = new Set<string>();
  const byLevel = new Map<number, number>();
  for (const t of tokens) {
    const l = hskLevelOf(t, words, chars_);
    if (!l) unlisted.push(t);
    else {
      byLevel.set(l, (byLevel.get(l) ?? 0) + 1);
      if (l > hi) above.push(t);
      if (words.get(t)?.level === hi) top.add(t);
    }
  }
  const charCount = [...readFileSync(file, 'utf8')].filter((c) => isHanWord(c)).length;
  console.log(`${charCount} characters, ${tokens.length} words.`);
  console.log(`Words per level: ${[...byLevel].sort((a, b) => a[0] - b[0]).map(([l, n]) => `${hskLabel(l)} ${n}`).join(', ')}`);
  console.log(`${hskLabel(hi)} words used (${top.size}): ${[...top].join(' ')}`);
  console.log(`Above ${hskLabel(hi)} (${above.length}): ${[...new Set(above)].join(' ') || 'none'}`);
  console.log(`On no list (${unlisted.length}): ${[...new Set(unlisted)].join(' ') || 'none'}`);
  const inRange = tokens.length - above.length - unlisted.length;
  console.log(`At or below ${hskLabel(hi)}: ${Math.round((inRange / tokens.length) * 100)}%`);
}
