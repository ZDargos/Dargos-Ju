import { createContext, useContext } from 'react';
import { updateSettings, useSettings } from '../lib/store';
import { lookup, opsFor, type LearnLang } from '../lib/learn';
import { useT } from '../i18n';
import type { LexEntry } from '../types';

// "Pinyin" here means pronunciation shown over the language being learned: pinyin over Chinese,
// or phonetics (音标) over English in English-learning mode.

/** Pronunciation on/off for the screen below; game screens provide it so games don't need a prop. */
export const PinyinContext = createContext(false);
export const useShowPinyin = () => useContext(PinyinContext);

/** Whether pronunciation is switched on for a section (study, a game, stats). Off by default. */
export function usePinyin(section: string): boolean {
  const s = useSettings();
  return s.pinyin?.[pinyinKey(section, s.learning)] ?? false;
}

/** Each mode remembers its own switch per section (pinyin in Chinese mode, phonetics in English mode). */
const pinyinKey = (section: string, learning: LearnLang) => (learning === 'en' ? `en:${section}` : section);

/** Pronunciation switch for a section: whether it's on, a function that flips it, and labels. */
export function usePinyinSwitch(section: string) {
  const t = useT();
  const settings = useSettings();
  const key = pinyinKey(section, settings.learning);
  const on = settings.pinyin?.[key] ?? false;
  const english = settings.learning === 'en';
  const what = english ? t('phonetics') : t('pinyin');
  return {
    on,
    toggle: () => updateSettings({ pinyin: { ...settings.pinyin, [key]: !on } }),
    /** 音 or 拼 */
    mark: english ? '音' : '拼',
    label: on ? t('Hide {what}', { what }) : t('Show {what}', { what }),
  };
}

/** Small round button in the bottom-left corner that switches pronunciation on or off for a section. */
export function PinyinToggle({ section, aboveTabBar = false }: { section: string; aboveTabBar?: boolean }) {
  const t = useT();
  const settings = useSettings();
  const key = pinyinKey(section, settings.learning);
  const on = settings.pinyin?.[key] ?? false;
  const english = settings.learning === 'en';
  const what = english ? t('phonetics') : t('pinyin');
  return (
    <button
      className={`pinyin-fab${on ? ' on' : ''}${aboveTabBar ? ' above-tabs' : ''}`}
      aria-pressed={on}
      aria-label={on ? t('Hide {what}', { what }) : t('Show {what}', { what })}
      title={on ? t('Hide {what}', { what }) : t('Show {what}', { what })}
      onClick={() => updateSettings({ pinyin: { ...settings.pinyin, [key]: !on } })}
    >
      <span className="zh">{english ? '音' : '拼'}</span>
      <span className="pinyin-fab-label">{on ? t('on') : t('off')}</span>
    </button>
  );
}

/**
 * Text in the language being learned, with pronunciation over each word when `show` is on.
 * With `onWord`, every word can be tapped (reading passages open the dictionary this way), and
 * `flow` lets the text run on like a paragraph instead of being one centred block.
 */
export function PinyinText({ tokens, text, lexicon, show, lang = 'zh', className, style, onWord, flow = false }: {
  tokens: string[];
  text?: string;
  lexicon: Record<string, LexEntry>;
  show: boolean;
  lang?: LearnLang;
  className?: string;
  style?: React.CSSProperties;
  onWord?: (word: string) => void;
  flow?: boolean;
}) {
  const ops = opsFor(lang);
  const plain = text ?? ops.join(tokens);
  // Tappable words without pronunciation: one span per token, spaced as the text would be.
  if (onWord && !show)
    return (
      <span className={`${lang === 'zh' ? 'zh ' : ''}tap-text ${className ?? ''}`} style={style} lang={ops.speech}>
        {tokens.map((tok, i) => {
          const before = i ? ops.join(tokens.slice(0, i)) : '';
          const space = i > 0 && ops.join(tokens.slice(0, i + 1)).length > before.length + tok.length ? ' ' : '';
          return ops.isWord(tok) ? (
            <span key={i}>
              {space}
              <span className="tap-word" role="button" tabIndex={0} onClick={() => onWord(tok)} onKeyDown={(e) => e.key === 'Enter' && onWord(tok)}>{tok}</span>
            </span>
          ) : (
            <span key={i}>{space}{tok}</span>
          );
        })}
      </span>
    );
  if (!show)
    return (
      <span className={`${lang === 'zh' ? 'zh ' : ''}${className ?? ''}`} style={style} lang={ops.speech}>
        {plain}
      </span>
    );
  return (
    <span className={`${lang === 'zh' ? 'zh ' : 'en-words '}pinyin-text${flow ? ' flow' : ''} ${className ?? ''}`} style={style} lang={ops.speech}>
      {(flow ? keepTogether(tokens) : tokens.map((_, i) => [i])).map((group) => {
        const words = group.map((i) => {
          const tok = tokens[i];
          const tap = onWord && ops.isWord(tok);
          return (
            <span
              key={i}
              className={`pinyin-word${lang === 'en' && /^[,.!?;:%)]$/.test(tok) ? ' punct' : ''}${tap ? ' tap-word' : ''}`}
              {...(tap ? { role: 'button', tabIndex: 0, onClick: () => onWord(tok), onKeyDown: (e: React.KeyboardEvent) => e.key === 'Enter' && onWord(tok) } : {})}
            >
              <span className="py">{(ops.isWord(tok) && lookup(lexicon, tok)?.py) || '\u00a0'}</span>
              <span>{tok}</span>
            </span>
          );
        });
        return group.length === 1 ? words[0] : <span key={`g${group[0]}`} className="py-group">{words}</span>;
      })}
    </span>
  );
}

const CLOSING = /^[，。、；：！？”’）》…,.!?;:)%]+$/;
const OPENING = /^[“‘（《(]+$/;

/** Groups token indexes so punctuation never starts or ends a line on its own in flowing text. */
function keepTogether(tokens: string[]): number[][] {
  const groups: number[][] = [];
  let open: number[] = [];
  tokens.forEach((tok, i) => {
    if (CLOSING.test(tok) && groups.length && !open.length) groups[groups.length - 1].push(i);
    else if (OPENING.test(tok)) open.push(i);
    else {
      groups.push([...open, i]);
      open = [];
    }
  });
  if (open.length) groups.push(open);
  return groups;
}
