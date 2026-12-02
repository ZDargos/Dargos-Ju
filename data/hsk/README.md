# HSK word lists (2025 syllabus)

The official word, character and grammar lists of the current HSK syllabus (《HSK 考试大纲》, released
November 2025 by 中外语言交流合作中心, in force from July 2026), as mirrored from the official query
system at https://www.chinesetest.cn/syllabus by https://github.com/ofou/HSK3.0 (MIT, see `LICENSE`).

| File | Rows | Columns |
|---|---|---|
| `words.csv` | 11,000 | No., level (级别), word (词语), pinyin, part of speech |
| `characters.csv` | 3,088 | No., level, character (characters for recognition) |
| `grammar.csv` | 593 | No., level, category, item, grammar point, example sentences |
| `syllabus.csv` | 7 | Official counts per level |

Levels are 一级 … 六级 and 七-九级 (levels 7–9 are one band; the app calls it level 7, shown as "HSK 7–9").
A word that comes back at a higher level with another meaning lists both (`四级（五级）`); it counts
against the first. A few words have a sense number (`本1`, `本2`); `src/lib/hsk.ts` merges them and
keeps the lowest level.

Words per level (new at each level): 300, 200, 500, 1,000, 1,600, 1,800, 5,600 (11,000 in all;
10,896 different words once the sense numbers are merged).

Don't edit these files by hand: replace them with a newer copy from the source if the syllabus changes.
