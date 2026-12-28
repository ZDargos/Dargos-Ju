import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useContent } from '../lib/content';
import { getState, updateSettings, useSettings } from '../lib/store';
import { lexiconFor, projectLine, type LearnLang } from '../lib/learn';
import { rangeLabel } from '../lib/passages';
import { reportSpeechError, setPlayingRate, speak, stopSpeaking, ttsAvailable } from '../lib/tts';
import { XP_RULES } from '../lib/xp';
import { langName, useT } from '../i18n';
import { PinyinText, usePinyinSwitch } from '../components/Pinyin';
import DictPanel from '../components/DictPanel';
import { nextUnread, PassageSheet, rangePassages, readKey } from '../components/ReadingList';
import { IconBack } from '../components/Icons';

/** Speeds the round button cycles through, in tap order. */
export const READING_RATES = [1, 1.5, 0.5, 0.75];
/** "1.0x", "1.5x", "0.5x", "0.75x". */
export const rateLabel = (rate: number) => `${Number.isInteger(rate) ? rate.toFixed(1) : rate}x`;

/**
 * A reading passage: read at your own pace, tap any word for the dictionary, and use the bar stuck
 * to the bottom of the screen to show pinyin (phonetics in English mode), switch the whole passage
 * to your own language and back, or have it read aloud sentence by sentence.
 */
export default function Reader() {
  const { id } = useParams();
  // A fresh reader for each passage, so moving to the next one starts at the top with nothing playing.
  return <PassageReader key={id} id={id} />;
}

function PassageReader({ id }: { id?: string }) {
  const t = useT();
  const navigate = useNavigate();
  const content = useContent();
  const settings = useSettings();
  // The mode stays fixed while the passage is open.
  const [lang] = useState<LearnLang>(() => getState().settings.learning);
  const other: LearnLang = lang === 'zh' ? 'en' : 'zh';
  const pinyin = usePinyinSwitch('reading');
  const [translated, setTranslated] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const [dict, setDict] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const run = useRef(0);
  const anchor = useRef<{ index: number; top: number } | null>(null);
  // Stays at the speed last picked (saved in settings). Read through a ref so a change made while
  // listening applies to the line playing now and every line after it.
  const rate = READING_RATES.includes(settings.readingRate ?? 1) ? settings.readingRate ?? 1 : 1;
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const nextRate = () => {
    const next = READING_RATES[(READING_RATES.indexOf(rate) + 1) % READING_RATES.length];
    rateRef.current = next;
    updateSettings({ readingRate: next });
    setPlayingRate(next);
  };

  const passage = content.passages?.find((p) => p.id === id);
  const lexicon = lexiconFor(content, lang);
  // Title first, then the sentences, numbered in reading order.
  const lines = useMemo(() => (passage ? [passage.title, ...passage.paragraphs.flat()].map((l) => projectLine(l, lang)) : []), [passage, lang]);
  const done = passage ? !!settings.readPassages?.[readKey(lang, passage.id)] : false;
  const range = passage ? rangePassages(content.passages!, passage.lo, passage.hi) : [];
  const readHere = range.filter((p) => settings.readPassages?.[readKey(lang, p.id)]).length;
  const next = passage ? nextUnread(range, settings.readPassages, lang, passage.id) : undefined;

  useEffect(() => () => {
    run.current++;
    stopSpeaking();
  }, []);
  // Open at the top, not wherever the list was scrolled to.
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [id]);

  // Switching languages keeps the sentence at the top of the screen in place.
  const flip = () => {
    const els = [...document.querySelectorAll<HTMLElement>('[data-line]')];
    const first = els.find((el) => el.getBoundingClientRect().bottom > 64);
    anchor.current = first ? { index: Number(first.dataset.line), top: first.getBoundingClientRect().top } : null;
    stopListening();
    setTranslated((v) => !v);
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a) return;
    anchor.current = null;
    const el = document.querySelector<HTMLElement>(`[data-line="${a.index}"]`);
    if (el) window.scrollBy(0, el.getBoundingClientRect().top - a.top);
  }, [translated]);

  function stopListening() {
    run.current++;
    setNow(null);
    stopSpeaking();
  }

  async function listen() {
    if (now !== null) return stopListening();
    const token = ++run.current;
    const els = [...document.querySelectorAll<HTMLElement>('[data-line]')];
    // Start from the first sentence on screen.
    const start = Math.max(0, els.findIndex((el) => el.getBoundingClientRect().bottom > 64));
    const speechLang = translated ? other : lang;
    for (let i = start; i < lines.length; i++) {
      if (run.current !== token) return;
      setNow(i);
      const el = document.querySelector<HTMLElement>(`[data-line="${i}"]`);
      const r = el?.getBoundingClientRect();
      if (el && r && (r.top < 64 || r.bottom > window.innerHeight - 96)) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      try {
        await speak(translated ? lines[i].native : lines[i].target, rateRef.current, speechLang);
      } catch (e) {
        reportSpeechError(e);
        break;
      }
    }
    if (run.current === token) setNow(null);
  }

  const finish = () => {
    if (!passage || done) return;
    updateSettings({ readPassages: { ...getState().settings.readPassages, [readKey(lang, passage.id)]: new Date().toISOString() } });
  };

  const header = (
    <div className="review-top">
      <button className="icon-btn" onClick={() => navigate('/')} aria-label={t('Back')}>
        <IconBack />
      </button>
      <span className="small muted grow">{passage ? rangeLabel(passage.lo, passage.hi) : ''}</span>
      {passage && (
        <button className="btn sm" onClick={() => setListOpen(true)} aria-label={t('Passages at this level, {n} read', { n: readHere })}>
          <span className="passage-done" aria-hidden>✓</span> {t('{n} read', { n: readHere })}
        </button>
      )}
    </div>
  );
  if (!content.passages) return <>{header}<p className="muted center">{t('Loading…')}</p></>;
  if (!passage) return <>{header}<p className="muted center">{t('This passage is no longer available.')}</p></>;

  const shownLang = translated ? other : lang;
  const space = shownLang === 'en' ? ' ' : '';
  const line = (i: number) => {
    const l = lines[i];
    return (
      <span key={i} data-line={i} className={`read-line${now === i ? ' now' : ''}`}>
        {translated ? (
          <span className={shownLang === 'zh' ? 'zh' : ''} lang={shownLang === 'zh' ? 'zh-CN' : 'en'}>{l.native}</span>
        ) : (
          <PinyinText tokens={l.tokens} text={l.target} lexicon={lexicon} show={pinyin.on} lang={lang} onWord={setDict} flow />
        )}
        {space}
      </span>
    );
  };

  let n = 0;
  return (
    <div className={`reader${shownLang === 'en' ? ' en' : ''}${pinyin.on && !translated ? ' with-py' : ''}`}>
      {header}
      <h2 className="reader-title">{line(n++)}</h2>
      <div className="reader-text">
        {passage.paragraphs.map((para, p) => (
          <p key={p}>{para.map(() => line(n++))}</p>
        ))}
      </div>
      <div className="center" style={{ margin: '24px 0 8px' }}>
        {done ? (
          <div className="reader-next">
            <p className="small muted" style={{ margin: 0 }}>✓ {t('Read')}</p>
            {next ? (
              <button className="btn accent" onClick={() => navigate(`/read/${next.id}`, { replace: true })}>
                {t('Next passage')} ›
              </button>
            ) : (
              <p className="small muted" style={{ margin: 0 }}>{t('You’ve read every passage at this level.')}</p>
            )}
          </div>
        ) : (
          <button className="btn accent" onClick={finish}>
            {t('Finished reading (+{n} XP)', { n: XP_RULES.passage })}
          </button>
        )}
      </div>

      <nav className="reader-footer" aria-label={t('Reading tools')}>
        <div className="reader-footer-inner">
          <button className={`btn${pinyin.on && !translated ? ' on' : ''}`} aria-pressed={pinyin.on} disabled={translated} onClick={pinyin.toggle} title={pinyin.label} aria-label={pinyin.label}>
            <span className="zh" aria-hidden>{pinyin.mark}</span> {lang === 'en' ? t('Phonetics') : t('Pinyin')}
          </button>
          <button className={`btn${translated ? ' on' : ''}`} aria-pressed={translated} onClick={flip} aria-label={translated ? t('Back to {lang}', { lang: langName(lang) }) : t('Translate to {lang}', { lang: langName(other) })}>
            <span className="zh" aria-hidden>译</span> {translated ? langName(lang) : langName(other)}
          </button>
          {ttsAvailable() && (
            <button className={`btn${now !== null ? ' on' : ''}`} aria-pressed={now !== null} onClick={listen}>
              <span aria-hidden>{now !== null ? '■' : '▶'}</span> {now !== null ? t('Stop') : t('Listen')}
            </button>
          )}
          {ttsAvailable() && (
            <button className="btn reader-rate" onClick={nextRate} aria-label={t('Reading speed {rate}. Tap to change.', { rate: rateLabel(rate) })} title={t('Reading speed')}>
              {rateLabel(rate)}
            </button>
          )}
        </div>
      </nav>
      {listOpen && <PassageSheet lo={passage.lo} hi={passage.hi} current={passage.id} onClose={() => setListOpen(false)} />}
      {dict && <DictPanel word={dict} lang={lang} onClose={() => setDict(null)} />}
    </div>
  );
}
