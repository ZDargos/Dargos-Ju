# Writing reading passages

How to add passages to the Reading section. Follow this every time new passages are written, so
every set is graded the same way.

## The rule

**Both the vocabulary and the sentence structure must fit the level.** A passage for a range
(HSK 1–2, 2–3, 3–4, 4–5, 5–6, 6–9) may use any easier word or pattern, but nothing above the
range's higher level, and it is written to show that higher level's words and patterns in context.
A 1–2 passage leans on HSK 2, a 2–3 passage on HSK 3, and so on.

The levels are the **2025 HSK syllabus** only: `data/hsk/words.csv` (words), `data/hsk/characters.csv`
and `data/hsk/grammar.csv` (grammar points per level, with examples). Many words sit higher in the
2025 list than you'd expect (公园, 周末, 开心, 饿, 带, 放, 才, 刚, 如果, 可是, 然后 are HSK 3;
与其, 难免 are HSK 6; 龙舟, 农历 are HSK 7–9), so never trust memory: run the checker.

## Where passages live

One file per range: `data/passages/hsk-<lo>-<hi>.txt` (`hsk-6-9.txt` is HSK 6 to 7–9). Format:

```
// comment lines are ignored
# 中文标题 | English title
中文句子。 | English sentence.
第二句。 | Second sentence.

（a blank line starts a new paragraph）
```

- One sentence per line, Chinese then `|` then English. A line without a translation fails the build.
- Each line is one study unit: it gets its own audio, its own highlight while Listen plays and its own
  word splits, so keep one sentence (or one short quoted remark) per line.
- Add new passages at the end of the file. A passage's id comes from its range and Chinese title
  (`passageId`), so **never rename a published title**: readers' progress is keyed by it.
- Titles must be unique within a range (the build stops on a repeat). Also avoid repeating a topic
  already in the range: read the file's `#` lines first.

## Targets per range

Measured from the passages already written (65 per range for 1–2 and 2–3, 15 for the others);
new ones should sit in the same band. "Higher-level share" is the checker's percentage: aim for the
first figure, and rework any passage below the minimum by swapping in more of the higher level's words.

| Range | Characters | Sentences per line | Higher-level share | Key patterns of the higher level |
|---|---|---|---|---|
| 1–2 | 100–160 | short, mostly under 20 characters, at most about 25 | aim 20–35% HSK 2, at least 14% | 比, 得 complements, 过, 着, 虽然…但是, 因为…所以, 一…就, 已经, 快要…了, 还是, 别, 从…, 往, 给, 是…的, 让/叫, simple direction complements |
| 2–3 | 150–210 | most under 25 characters, at most about 30 | aim 18–30% HSK 3, at least 12% | 把, 被, 越来越, 越…越, 一边…一边, 除了…以外, 如果…就, 只要…就, 不但…而且, 为了, 先…然后, 才 / 就, 又…又, A跟B一样, 比…更, 极了, result and potential complements (看得懂) |
| 3–4 | 170–240 | | 12–20% HSK 4 | 不仅…而且, 即使…也, 无论…都, 既…又, 尽管…却, 由于, 于是, 甚至, 否则, 连…都 |
| 4–5 | 210–260 | | 10–20% HSK 5 | |
| 5–6 | 240–330 | | 8–18% HSK 6 | |
| 6–9 | 270–380 | | 6–12% HSK 7–9 | |

Sentence structure: check the patterns you use against `data/hsk/grammar.csv` (column 级别). For
example 把 and 被 sentences, 越来越, 一边…一边 and 如果…就 are HSK 3 grammar, so they belong in
2–3 passages and up, never in 1–2. A 1–2 passage uses single clauses or two clauses joined by the
HSK 1–2 connectors, no long modifiers before nouns, and no chains of three or more clauses.

## Content and style

- Write them yourself, as original text. Don't copy graded readers or textbooks (copyright).
- Everyday topics: family, school, work, shopping, food, travel, health, weather, hobbies,
  festivals, small stories with a beginning, a middle and an end. Higher ranges add opinion,
  society and news-style pieces.
- Two to four paragraphs. Mix first person and third person; give people simple names built from
  listed characters (小明, 小高, 王老师) so nothing shows up as "no list".
- Chinese punctuation in Chinese (，。？！“”：), plain English punctuation in English.
- **The English is natural, model English**, not a word-for-word gloss: English mode shows the same
  passages reversed (read in English, translate to Chinese), so the English is a text people learn
  from too. Keep its tense consistent and its level simple for the low ranges.

## Checking

1. `node scripts/hsk-check.ts --passages data/passages/hsk-1-2.txt` prints one line per passage:
   characters, words, the higher level's share, and the longest line. A `!!` line lists words above
   the range (`above:`) or on no list (`no list:`). **Fix every `!!`**: swap the word for a listed
   one, or rephrase. Re-run until no `!!` is left and every share is in the band above.
2. Read every sentence again for structure against the grammar list: the checker only sees words.
3. `npm run sentences` builds them into `src/generated/passages.json` and adds any new word splits to
   `data/segmentation.json` (commit that file too). If a word is split badly, fix it there and build again.
4. `npx tsc --noEmit -p .` and `npm test`.
5. Open Study → Reading at phone width in both modes (Settings → Language): the new titles show
   under the right HSK levels, tap-a-word works, pinyin (or IPA) and Translate line up.
6. Add a line to `src/lib/changelog.ts` with its Chinese in `src/i18n/zh.ts`.

## Audio and publishing

- Merging to main starts `audio.yml`, which makes Azure neural audio for every new passage line in
  both languages and redeploys the site; `deploy.yml` publishes the site.
- Azure's free tier is about 500,000 characters a month. `data/audio-usage.json` shows what this
  month has used. Roughly: one 1–2 passage costs about 650 characters (Chinese plus English), one 2–3
  passage about 900 (the 100 added on 2026-12-14 came to about 79,000). Higher ranges cost more: a 6–9
  passage is about 1,700, and passages at 4–5 and up also bring new words that get their own audio.
  `node scripts/make-audio.ts --dry-run` (after `npm run sentences`) prints the exact total.
- A batch bigger than what's left of the month is fine: `make-audio.ts` stops at the budget
  (AUDIO_MONTHLY_BUDGET, 400,000 by default) and `audio.yml` runs again on the 1st of each month to carry
  on. Until a line has its audio, the app reads it with device speech.
- After a merge made through the API, check that runs of `deploy.yml` and `audio.yml` started on the
  merge commit, and dispatch them by hand only if none did.
- HSK 5 and up sentence cards are picked from the 4–5, 5–6 and 6–9 passages at build time, so adding
  passages there also changes those sentence cards.
