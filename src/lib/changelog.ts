// What changed in each update, shown under Settings → What's new. Newest first. Every update that
// changes something people can see adds a few very short lines here (wrapped in msg() and
// translated in src/i18n/zh.ts, like any interface text).

import { msg } from '../i18n/msg';

export interface ChangelogEntry {
  /** YYYY-MM-DD */
  date: string;
  items: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    date: '2026-12-28',
    items: [
      msg('Reading: tap a level to go straight to the next passage you haven’t read'),
      msg('Reading: the ✓ button at the top of a passage lists the ones you’ve read'),
      msg('Reading: 600 new passages, 100 for each HSK range'),
      msg('Many more HSK 5, 6 and 7–9 sentences, taken from the new passages'),
      msg('Natural-voice audio for the new passages is added over the next two months'),
    ],
  },
  {
    date: '2026-12-17',
    items: [
      msg('Watch: pick which HSK levels to see with the button at the top right'),
      msg('Watch: many more easy videos for beginners'),
    ],
  },
  {
    date: '2026-12-15',
    items: [msg('Watch: an EN button shows the English translation under the subtitles')],
  },
  {
    date: '2026-12-14',
    items: [
      msg('Reading: 100 new passages, 50 for HSK 1–2 and 50 for HSK 2–3'),
      msg('Watch: swipe through Chinese Shorts with subtitles and pinyin; tap any word for its meaning'),
      msg('Watch: new videos are added every few hours, and the feed learns what you like'),
    ],
  },
  {
    date: '2026-12-12',
    items: [msg('Reading: a round speed button next to Listen (1.0x, 1.5x, 0.5x, 0.75x); it remembers your last speed')],
  },
  {
    date: '2026-12-03',
    items: [msg('Reading: Listen on iPhone now reads the whole passage, not just the first line')],
  },
  {
    date: '2026-12-02',
    items: [
      msg('Levels: switch between Mandarin Blueprint and HSK (2025 syllabus, HSK 1 to 7–9)'),
      msg('All 11,000 HSK words and 3,088 characters to study and play'),
      msg('Reading: 90 short passages from HSK 1–2 to HSK 6–9'),
      msg('Reading: pinyin, translate and listen from the bar at the bottom; tap any word'),
      msg('New HSK 5, 6 and 7–9 sentences taken from the passages'),
      msg('15 XP the first time you finish a passage'),
    ],
  },
  {
    date: '2026-10-23',
    items: [
      msg('Word cards: Change definition (pick one or write your own)'),
      msg('Pinyin duel: missed words come back once the list runs out; a draw counts as a win for both'),
      msg('Study: a Back button to look at the cards you just saw'),
      msg('Vs games no longer get stuck on "Waiting for… to finish"'),
      msg('Typing games stay above the phone keyboard'),
      msg('Full deck study: every card once per pass'),
      msg('Hide cards while studying, or in Manage cards'),
      msg('Manage cards: group cards by a word they contain'),
      msg('Typing games keep the keyboard open between words'),
      msg('A pop-up after each update points to What\'s new'),
      msg('Pinyin duel: every reading counts (胖 = pàng or pán)'),
      msg('Pinyin duel: Easy, Medium and Hard clocks'),
      msg('Pinyin duel: a wrong guess costs time, not a life'),
      msg('Pinyin duel: only the player who missed sees the answer'),
      msg('Word summary after duels and speed rounds'),
      msg('Challenges wait in a banner while you use the app'),
      msg('Speed rounds: choose Definitions or Pinyin'),
      msg('This changelog'),
    ],
  },
  {
    date: '2026-10-22',
    items: [
      msg('Study single words and characters; add your own words'),
      msg('New games: Speed round, Reverse speed round, Pinyin duel'),
      msg('Word order removed'),
      msg('XP, levels, daily goals, streaks, challenges and badges'),
      msg('Natural voices for every sentence and word'),
      msg('Lend your voice: record sentences and rate recordings'),
      msg('English-learning mode with a Chinese interface'),
      msg('Game sentences no longer repeat until all have come up'),
    ],
  },
];
