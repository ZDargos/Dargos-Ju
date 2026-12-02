import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useContent } from '../lib/content';
import { updateSettings, useStore } from '../lib/store';
import { fullDeckProgress, studyCounts } from '../lib/srs';
import { studyUnits } from '../lib/studyUnits';
import { useMyWords } from '../lib/myWords';
import MyWords from '../components/MyWords';
import ReadingList from '../components/ReadingList';
import { langParams, useT } from '../i18n';
import LevelSelect from '../components/LevelSelect';
import { selectedLevels } from '../lib/levels';
import InstallHint from '../components/InstallHint';
import { IconMic } from '../components/IconsExtra';
import { useVoices, voiceProgress } from '../lib/voices';
import { useXp } from '../lib/useXp';
import { GoalRing } from '../components/XpBits';
import type { Settings } from '../types';

export default function Study() {
  const t = useT();
  const content = useContent();
  const settings = useStore((s) => s.settings);
  const cards = useStore((s) => s.cards);
  const navigate = useNavigate();
  const names = langParams(settings.learning);

  const levels = selectedLevels(content, settings, 'study');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const words = settings.studyDeck === 'words';
  const reading = settings.studyDeck === 'reading';
  const wordKind = settings.learning === 'zh' ? settings.wordKind ?? 'both' : 'words';
  const myWords = useMyWords();
  const units = useMemo(
    () => studyUnits(content, settings, words, levels),
    [content, words, settings.learning, levels.join(','), wordKind, myWords], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const full = !!settings.fullDeck;
  const hiddenCount = (settings.hiddenCards ?? []).filter((k) => (settings.learning === 'en' ? k.startsWith('en:') : !k.startsWith('en:'))).length;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const deck = useMemo(() => (full ? fullDeckProgress(units, settings) : { done: 0, total: 0 }), [full, units, settings, cards]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const counts = useMemo(() => studyCounts(units, settings), [units, settings, cards]);
  const newLimit = words ? settings.wordsNewPerDay ?? 15 : settings.newPerDay;
  const newLeft = Math.max(0, newLimit - counts.newToday);
  const newInSession = Math.min(newLeft, counts.newAvailable, Math.max(0, settings.sessionSize - counts.due));
  const canStudy = units.length > 0 && (counts.due > 0 || newInSession > 0);
  useVoices();
  const xp = useXp();
  // Most people can lend their voice in the language they aren't learning.
  const voiceLang = settings.learning === 'zh' ? 'en' : 'zh';
  const voiced = voiceProgress(content, voiceLang);

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden>句</div>
          <h1>Dargos Ju</h1>
        </div>
        <Link
          to="/progress"
          className="xp-header"
          aria-label={t('Level {n}. {xp} of {goal} XP today. {streak} day streak. Open your progress.', { n: xp.level, xp: xp.today.xp, goal: xp.today.goal, streak: xp.streak })}
        >
          <span className="xp-header-text">
            <strong>{t('Lv {n}', { n: xp.level })}</strong>
            <span className="small muted">🔥 {xp.streak}</span>
          </span>
          <GoalRing value={xp.today.xp} goal={xp.today.goal} size={40}>
            <span className="small" style={{ fontWeight: 700 }}>{xp.today.met ? '✓' : `${Math.floor((xp.today.xp / xp.today.goal) * 100)}%`}</span>
          </GoalRing>
        </Link>
      </header>

      <Link to="/settings" className="mode-chip" aria-label={t('Learning {target}. Change in Settings.', names)}>
        {t('Learning {target}', names)} <span aria-hidden>›</span>
      </Link>

      <InstallHint />

      <div className="card">
        <LevelSelect which="study" />
      </div>

      <div className="section-title">{t('Study')}</div>
      <div className="card">
        <div className="segmented" role="group" aria-label={t('What to study')} style={{ marginBottom: 10 }}>
          {(
            [
              ['sentences', t('Sentences')],
              ['words', t('Words')],
              ['reading', t('Reading')],
            ] as const
          ).map(([v, label]) => (
            <button key={v} className={(settings.studyDeck ?? 'sentences') === v ? 'on' : ''} aria-pressed={(settings.studyDeck ?? 'sentences') === v} onClick={() => updateSettings({ studyDeck: v })}>
              {label}
            </button>
          ))}
        </div>
        {!reading && (<>
        {words && settings.learning === 'zh' && (
          <div className="segmented" role="group" aria-label={t('Words or characters')} style={{ marginBottom: 10 }}>
            {(
              [
                ['words', t('Words')],
                ['chars', t('Characters')],
                ['both', t('Both')],
              ] as const
            ).map(([v, label]) => (
              <button key={v} className={wordKind === v ? 'on' : ''} aria-pressed={wordKind === v} onClick={() => updateSettings({ wordKind: v })}>
                {label}
              </button>
            ))}
          </div>
        )}
        {words && <p className="small muted" style={{ margin: '0 2px 10px' }}>{t('{n} different words in the selected levels.', { n: units.length })}</p>}
        <div className="segmented" role="group" aria-label={t('Card direction')}>
          {(
            [
              ['both', t('Both')],
              ['r', t('Reading')],
              ['p', t('Producing')],
            ] as [Settings['directions'], string][]
          ).map(([v, label]) => (
            <button key={v} className={settings.directions === v ? 'on' : ''} aria-pressed={settings.directions === v} onClick={() => updateSettings({ directions: v })}>
              {label}
            </button>
          ))}
        </div>
        <p className="small muted" style={{ margin: '10px 2px 0' }}>
          {words
            ? t('Reading shows a {target} word and you give its meaning. Producing shows the meaning and you say the {target} word.', names)
            : t('Reading shows {target} and you translate it. Producing shows {native} and you say or write the {target}.', names)}
        </p>
        </>)}
      </div>

      {reading && <ReadingList />}

      {!reading && (<>
      {words && <MyWords />}

      <div className="card" style={{ marginTop: 12, paddingTop: 4, paddingBottom: 4 }}>
        <div className="toggle-row">
          <div>
            <div style={{ fontWeight: 600 }}>{t('Full deck')}</div>
            <div className="small muted">{t('Go through every card of the selected levels once, in random order, before the deck is shuffled again. Each level combination keeps its own place.')}</div>
          </div>
          <label className="switch" aria-label={t('Full deck')}>
            <input type="checkbox" checked={full} onChange={(e) => updateSettings({ fullDeck: e.target.checked })} />
            <span />
          </label>
        </div>
        <div className="toggle-row">
          <div className="small muted">{hiddenCount ? t('{n} cards hidden', { n: hiddenCount }) : t('Hide cards you never want to see again.')}</div>
          <Link to="/cards" className="btn sm">{t('Manage cards')}</Link>
        </div>
      </div>

      {full ? (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="spread small" style={{ marginBottom: 6 }}>
            <strong>{t('This pass through the deck')}</strong>
            <span className="muted">{deck.done} / {deck.total}</span>
          </div>
          <div className="progress" aria-hidden><div style={{ width: `${deck.total ? (deck.done / deck.total) * 100 : 0}%` }} /></div>
        </div>
      ) : (
      <div className="stat-grid" style={{ marginTop: 12, gridTemplateColumns: 'repeat(3, 1fr)' }}>
        <div className="stat">
          <div className="value">{levels.length ? counts.due : '–'}</div>
          <div className="label">{t('Due now')}</div>
        </div>
        <div className="stat">
          <div className="value">{levels.length ? newInSession : '–'}</div>
          <div className="label">{t('New this session')}</div>
        </div>
        <div className="stat">
          <div className="value">{levels.length ? counts.newAvailable : '–'}</div>
          <div className="label">{t('Unseen')}</div>
        </div>
      </div>
      )}

      <div className="stack" style={{ marginTop: 16 }}>
        {full ? (
          <button className="btn accent block" disabled={!deck.total} onClick={() => navigate(words ? '/review?mode=full&deck=words' : '/review?mode=full')}>
            {!deck.total ? t('Pick a level to start') : deck.done ? t('Continue the deck') : t('Start the deck')}
          </button>
        ) : (
          <button className="btn accent block" disabled={!canStudy} onClick={() => navigate(words ? '/review?mode=study&deck=words' : '/review?mode=study')}>
            {canStudy ? t('Start session') : levels.length ? t('All caught up') : t('Pick a level to start')}
          </button>
        )}
        <button className="btn block" disabled={!levels.length || counts.seen === 0} onClick={() => navigate(words ? '/review?mode=extra&deck=words' : '/review?mode=extra')}>
          {t('Extra practice on weak cards')}
        </button>
        {!full && levels.length > 0 && counts.due === 0 && newLeft === 0 && counts.newAvailable > 0 && (
          <p className="small muted center">{t("You've reached today's limit of {n} new cards. You can raise it in Settings.", { n: newLimit })}</p>
        )}
      </div>
      </>)}

      <Link to="/voice" className="card voice-card">
        <span className="voice-icon"><IconMic /></span>
        <span className="grow">
          <strong>{t('Lend your voice')}</strong>
          <span className="small muted" style={{ display: 'block' }}>{t('Record sentences in your native language for other learners.')}</span>
          <span className="progress" style={{ display: 'block', marginTop: 8 }} aria-hidden><span style={{ display: 'block', height: '100%', width: `${voiced.total ? (voiced.done / voiced.total) * 100 : 0}%`, background: 'var(--accent)' }} /></span>
          <span className="small muted" style={{ display: 'block', marginTop: 4 }}>{t('{done} of {total} {lang} sentences have a real voice', { ...voiced, lang: langParams(voiceLang).target })}</span>
        </span>
      </Link>
    </>
  );
}
