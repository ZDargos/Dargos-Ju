// Makes natural-sounding audio for every sentence and reading passage with Azure neural voices (free tier), so the app
// doesn't depend on each phone's text-to-speech. Run after `npm run sentences`:
//   AZURE_SPEECH_KEY=... AZURE_SPEECH_REGION=eastus node scripts/make-audio.ts [--limit 120]
// The GitHub workflow .github/workflows/audio.yml runs it whenever sentences change.
//
// - Files: public/audio/<lang>/<key>.mp3 (key from src/lib/audioKey.ts). Only missing or outdated
//   files are made, so re-running is cheap.
// - data/audio-manifest.json records each file's text, voice and source. Entries with
//   source "human" are native-speaker recordings that replaced the neural audio: never overwritten.
// - Dialogue ("A: ... B: ...") uses a different voice for each speaker.
// - Prints "more" when --limit stopped it early, so the workflow can commit and continue.
// - Stays within a monthly character budget (AUDIO_MONTHLY_BUDGET, default 400,000; the free tier
//   allows 500,000), counted in data/audio-usage.json, and stops when the next file would pass it.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audioKey, SAMPLE_SENTENCES, type AudioLang } from '../src/lib/audioKey.ts';
import { toSapi } from '../src/lib/pinyin.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'data', 'audio-manifest.json');
// Characters sent to Azure per month (UTC), so runs stop before the free tier's 500,000 a month.
const usagePath = join(root, 'data', 'audio-usage.json');
const BUDGET = Number(process.env.AUDIO_MONTHLY_BUDGET) || 400_000;

/** Voices per language: speaker A (and plain sentences), speaker B. Changing these remakes all neural audio. */
const VOICES: Record<AudioLang, { locale: string; a: string; b: string }> = {
  zh: { locale: 'zh-CN', a: 'zh-CN-XiaoxiaoNeural', b: 'zh-CN-YunxiNeural' },
  en: { locale: 'en-US', a: 'en-US-AvaNeural', b: 'en-US-AndrewNeural' },
};
const FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
// The free tier allows 20 requests a minute.
const GAP_MS = 3100;

interface ManifestEntry {
  lang: AudioLang;
  text: string;
  /** "neural" (generated) or "human" (a reviewed native-speaker recording). */
  source: 'neural' | 'human';
  voice: string;
}

const limitArg = process.argv.indexOf('--limit');
const limit = limitArg > 0 ? Number(process.argv[limitArg + 1]) : Infinity;
const key = process.env.AZURE_SPEECH_KEY;
const region = process.env.AZURE_SPEECH_REGION;

const manifest: Record<string, ManifestEntry> = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
const { sentences, lexicon, enLexicon, enLemma, enProper } = JSON.parse(readFileSync(join(root, 'src', 'generated', 'sentences.json'), 'utf8')) as {
  sentences: { zh: string; enClean: string; enTokens: string[] }[];
  lexicon: Record<string, { py: string; en: string }>;
  enLexicon: Record<string, { py: string; en: string }>;
  enLemma: Record<string, string>;
  enProper: string[];
};

// Everything the app speaks: each sentence in both languages, plus the samples.
const wanted = new Map<string, { lang: AudioLang; text: string; py?: string }>();
const want = (lang: AudioLang, text: string, py?: string) => wanted.set(audioKey(lang, text), { lang, text: text.trim(), py });
for (const s of sentences) {
  want('zh', s.zh);
  want('en', s.enClean);
}
for (const [lang, text] of Object.entries(SAMPLE_SENTENCES) as [AudioLang, string][]) want(lang, text);
// Reading passages: every sentence (and title) in both languages, played one by one by Listen.
const passagesPath = join(root, 'src', 'generated', 'passages.json');
if (existsSync(passagesPath)) {
  const { passages } = JSON.parse(readFileSync(passagesPath, 'utf8')) as { passages: { title: { zh: string; en: string }; paragraphs: { zh: string; en: string }[][] }[] };
  for (const p of passages)
    for (const l of [p.title, ...p.paragraphs.flat()]) {
      want('zh', l.zh);
      want('en', l.en);
    }
}
// Words and characters for word study (src/lib/vocab.ts): every Chinese word and character in the
// sentences, said with its dictionary reading, and every English dictionary form.
for (const [w, e] of Object.entries(lexicon)) want('zh', w, e.py);
const proper = new Set(enProper);
for (const s of sentences)
  for (const tok of s.enTokens) {
    if (!/^[A-Za-z][A-Za-z\d]*(?:['’-][A-Za-z\d]+)*$/.test(tok) || (proper.has(tok) && tok !== 'I') || /^[A-Z]{2,}$/.test(tok)) continue;
    const w = tok.toLowerCase();
    const lemma = enLemma[w] ?? w;
    if ((enLexicon[lemma] ?? enLexicon[w])?.en) want('en', lemma);
  }

const voiceLabel = (lang: AudioLang) => `${VOICES[lang].a}+${VOICES[lang].b}`;
const fileOf = (lang: AudioLang, k: string) => join(root, 'public', 'audio', lang, `${k}.mp3`);

const todo = [...wanted].filter(([k, w]) => {
  const m = manifest[k];
  if (m?.source === 'human') return false;
  return !m || m.voice !== voiceLabel(w.lang) || !existsSync(fileOf(w.lang, k));
});

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** SSML for a sentence; dialogue lines get alternating voices and the "A:" labels aren't read. */
function ssml(lang: AudioLang, text: string, py?: string): string {
  const v = VOICES[lang];
  // A single word is said with its dictionary reading, so characters with several readings come out right.
  const sapi = py && lang === 'zh' ? toSapi(py) : null;
  if (sapi) return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${v.locale}"><voice name="${v.a}"><phoneme alphabet="sapi" ph="${sapi}">${escapeXml(text)}</phoneme></voice></speak>`;
  const labels = [...text.matchAll(/(?:^|(?<=[.!?。！？…"”]))\s*([A-Z])\s*[:：]\s*/g)];
  const lines: { voice: string; text: string }[] =
    labels.length && labels[0].index === 0
      ? labels.map((m, i) => ({
          voice: m[1] === 'B' ? v.b : v.a,
          text: text.slice(m.index! + m[0].length, labels[i + 1]?.index ?? text.length),
        }))
      : [{ voice: v.a, text }];
  const body = lines
    .filter((l) => l.text.trim())
    .map((l) => `<voice name="${l.voice}">${escapeXml(l.text.trim())}</voice>`)
    .join('');
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${v.locale}">${body}</speak>`;
}

/**
 * Characters Azure bills for: every character spoken, Chinese/Japanese/Korean ones counted twice,
 * plus the reading in a <phoneme> tag. Counted on the generous side so the budget is never passed.
 */
function billable(lang: AudioLang, text: string, py?: string): number {
  const t = text.trim();
  const cjk = (t.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/g) ?? []).length;
  const sapi = py && lang === 'zh' ? toSapi(py) : null;
  return t.length + cjk + (sapi ? sapi.length + 40 : 0);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function synthesize(lang: AudioLang, text: string, py?: string): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key!,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': FORMAT,
        'User-Agent': 'dargos-ju-audio',
      },
      body: ssml(lang, text, py),
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    // If the engine rejects a reading, say the word without it.
    if (res.status === 400 && py) return synthesize(lang, text);
    if ((res.status === 429 || res.status >= 500) && attempt < 6) {
      await sleep(Number(res.headers.get('retry-after') ?? 0) * 1000 || 15000);
      continue;
    }
    throw new Error(`Azure TTS ${res.status}: ${await res.text()} (${lang}: ${text})`);
  }
}

function saveManifest() {
  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(manifestPath, JSON.stringify(sorted, null, 1) + '\n');
}

console.log(`${wanted.size} sentences need audio; ${todo.length} missing or outdated (about ${todo.reduce((n, [, w]) => n + billable(w.lang, w.text, w.py), 0).toLocaleString('en')} billable characters).`);
if (process.argv.includes('--dry-run')) {
  const dialogue = [...wanted.values()].find((w) => /^A[:：]/.test(w.text));
  if (dialogue) console.log(ssml(dialogue.lang, dialogue.text));
  process.exit(0);
}
if (todo.length && (!key || !region)) {
  console.log('AZURE_SPEECH_KEY / AZURE_SPEECH_REGION not set; skipping. The app falls back to device speech.');
  process.exit(0);
}
const usage: Record<string, number> = existsSync(usagePath) ? JSON.parse(readFileSync(usagePath, 'utf8')) : {};
const month = new Date().toISOString().slice(0, 7);
let made = 0;
let overBudget = false;
for (const [k, w] of todo) {
  if (made >= limit) break;
  const cost = billable(w.lang, w.text, w.py);
  if ((usage[month] ?? 0) + cost > BUDGET) {
    overBudget = true;
    break;
  }
  // Counted before the request, so a failed request still counts against the budget.
  usage[month] = (usage[month] ?? 0) + cost;
  writeFileSync(usagePath, JSON.stringify(usage, null, 1) + '\n');
  const audio = await synthesize(w.lang, w.text, w.py);
  mkdirSync(dirname(fileOf(w.lang, k)), { recursive: true });
  writeFileSync(fileOf(w.lang, k), audio);
  manifest[k] = { lang: w.lang, text: w.text, source: 'neural', voice: voiceLabel(w.lang) };
  made++;
  if (made % 20 === 0) {
    saveManifest();
    console.log(`  ${made}/${Math.min(todo.length, limit)}`);
  }
  await sleep(GAP_MS);
}
saveManifest();
console.log(`Made ${made} audio files; ${(usage[month] ?? 0).toLocaleString('en')} of ${BUDGET.toLocaleString('en')} characters used this month.`);
if (overBudget) console.log(`Stopped: this month's budget is used up. The rest is made next month; the app uses device speech until then.`);
else if (made < todo.length) console.log('more');
