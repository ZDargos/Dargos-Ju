// Reading passages: short texts written for HSK level ranges (1–2, 2–3 … 6–9), each sentence with
// its translation. Source files are data/passages/hsk-<lo>-<hi>.txt; the build turns them into
// src/generated/passages.json, loaded when the reading screens need it.
//
// Source format (UTF-8):
//   # 中文标题 | English title          starts a passage
//   中文句子。 | English sentence.       one line per sentence, Chinese | English
//   (blank line)                         starts a new paragraph
//   // comment                           ignored

import { hashId } from './csv.ts';

export interface PassageLineSrc {
  zh: string;
  en: string;
}

export interface PassageSrc {
  /** Lowest and highest HSK level of the range (7 = HSK 7–9). */
  lo: number;
  hi: number;
  title: PassageLineSrc;
  paragraphs: PassageLineSrc[][];
}

/** One sentence of a built passage, with its word splits. */
export interface PassageLine {
  zh: string;
  en: string;
  tokens: string[];
  enTokens: string[];
}

export interface Passage {
  id: string;
  lo: number;
  hi: number;
  title: PassageLine;
  paragraphs: PassageLine[][];
  /** Chinese characters in the passage, for the list. */
  chars: number;
  /** English words in the passage. */
  words: number;
}

export const passageId = (lo: number, hi: number, titleZh: string) => `p${lo}-${hi}-${hashId(titleZh)}`;

/** Parses one range file. Throws on a line without a translation, so mistakes fail the build. */
export function parsePassages(text: string, lo: number, hi: number, file = ''): PassageSrc[] {
  const out: PassageSrc[] = [];
  let cur: PassageSrc | null = null;
  let para: PassageLineSrc[] = [];
  const endParagraph = () => {
    if (cur && para.length) cur.paragraphs.push(para);
    para = [];
  };
  const pair = (line: string, n: number): PassageLineSrc => {
    const i = line.indexOf('|');
    const zh = line.slice(0, i).trim();
    const en = line.slice(i + 1).trim();
    if (i < 0 || !zh || !en) throw new Error(`${file}:${n}: expected "Chinese | English", got: ${line}`);
    return { zh, en };
  };
  text.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, idx) => {
    const line = raw.trim();
    if (line.startsWith('//')) return;
    if (line.startsWith('#')) {
      endParagraph();
      cur = { lo, hi, title: pair(line.slice(1), idx + 1), paragraphs: [] };
      out.push(cur);
    } else if (!line) endParagraph();
    else {
      if (!cur) throw new Error(`${file}:${idx + 1}: text before the first "# title" line`);
      para.push(pair(line, idx + 1));
    }
  });
  endParagraph();
  return out;
}

/** The ranges passages are written for, as [lo, hi]; 7 stands for HSK 7–9. */
export const PASSAGE_RANGES: [number, number][] = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7]];

/** "HSK 1–2", "HSK 6–9". */
export const rangeLabel = (lo: number, hi: number) => `HSK ${lo}–${hi >= 7 ? 9 : hi}`;
