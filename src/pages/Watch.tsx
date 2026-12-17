import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { updateSettings, useSettings } from '../lib/store';
import { useT } from '../i18n';
import { HSK_LEVELS, hskLabel } from '../lib/hsk';
import { IconClose, IconSettings } from '../components/Icons';
import { loadYouTube, YT_STATE, type YTPlayer } from '../lib/youtube';
import {
  cueAt,
  englishFor,
  loadHistory,
  loadWatchIndex,
  loadWatchVideo,
  pickNext,
  saveHistory,
  type WatchCue,
  type WatchEntry,
  type WatchHistory,
  type WatchVideo,
} from '../lib/watch';
import DictPanel from '../components/DictPanel';

/**
 * Watch: a vertical feed of Chinese YouTube Shorts. Swipe up for the next one; the subtitles at the
 * bottom show the words being said, with pinyin, and any word can be tapped for its meaning.
 * Videos play in YouTube's own embedded player; one player is reused for the whole feed so that
 * once sound is allowed (a tap on iPhone), the next videos play with sound too.
 */
export default function Watch() {
  const t = useT();
  const settings = useSettings();
  if (settings.learning === 'en')
    return (
      <div className="watch-note">
        <p>{t('Watch has Chinese videos for now. Switch to learning Chinese in Settings to use it.')}</p>
        <Link className="btn" to="/settings">{t('Settings')}</Link>
      </div>
    );
  return <Feed />;
}

type Gate = 'none' | 'tap' | 'direct';
const BATCH = 6;

function Feed() {
  const t = useT();
  const settings = useSettings();
  const showPinyin = settings.pinyin?.watch ?? true;
  const showEnglish = settings.watchEnglish ?? false;
  const levels = useMemo(() => settings.watchLevels ?? [], [settings.watchLevels]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [all, setAll] = useState<WatchEntry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [items, setItems] = useState<WatchEntry[]>([]);
  const [active, setActive] = useState(0);
  const [videos, setVideos] = useState<Record<string, WatchVideo | 'error'>>({});
  const [cue, setCue] = useState(-1);
  const [gate, setGate] = useState<Gate>('tap');
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [word, setWord] = useState<string | null>(null);
  const [, bump] = useState(0);

  const scroller = useRef<HTMLDivElement>(null);
  const playerBox = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const ready = useRef(false);
  const history = useRef<WatchHistory>(loadHistory());
  const progress = useRef<HTMLDivElement>(null);
  const resumeAfterDict = useRef(false);
  const started = useRef(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const activeRef = useRef(active);
  activeRef.current = active;

  const load = useCallback(() => {
    setFailed(false);
    loadWatchIndex()
      .then(setAll)
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  // The videos the level filter lets through (all of them when no level is picked).
  const pool = useMemo(() => (all && levels.length ? all.filter((v) => levels.includes(Math.min(v.h, 7))) : all), [all, levels]);
  // A new filter: keep the video playing now, and replace the ones after it.
  useEffect(() => {
    if (!pool) return;
    setItems((cur) => {
      const kept = cur.slice(0, activeRef.current + 1);
      return [...kept, ...pickNext(pool, history.current, new Set(kept.map((v) => v.id)), BATCH, kept[kept.length - 1]?.ci)];
    });
  }, [pool]);

  const current = items[active];

  // Keep a few videos ready below the one playing, and their subtitles loaded.
  useEffect(() => {
    if (!pool) return;
    if (active + 3 >= items.length) {
      const more = pickNext(pool, history.current, new Set(items.map((v) => v.id)), BATCH, items[items.length - 1]?.ci);
      if (more.length) setItems((cur) => [...cur, ...more]);
    }
    for (const v of items.slice(active, active + 2)) {
      if (videos[v.id]) continue;
      loadWatchVideo(v.id)
        .then((data) => setVideos((m) => ({ ...m, [v.id]: data })))
        .catch(() => setVideos((m) => ({ ...m, [v.id]: 'error' })));
    }
  }, [pool, active, items, videos]);

  /** Updates what's remembered about a video (how far it was watched, liked, words looked up). */
  const record = useCallback((v: WatchEntry, patch: (r: WatchHistory['videos'][string]) => void) => {
    const h = history.current;
    const r = (h.videos[v.id] ??= { ci: v.ci, k: v.k, w: 0, at: Date.now() });
    r.at = Date.now();
    patch(r);
    saveHistory(h);
  }, []);

  const next = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: (activeRef.current + 1) * el.clientHeight, behavior: 'smooth' });
  }, []);

  // The one YouTube player, created once.
  useEffect(() => {
    let cancelled = false;
    const box = playerBox.current;
    if (!box || !current) return;
    if (player.current) return;
    const host = document.createElement('div');
    box.appendChild(host);
    loadYouTube()
      .then((YT) => {
        if (cancelled) return;
        player.current = new YT.Player(host, {
          videoId: current.id,
          width: '100%',
          height: '100%',
          host: 'https://www.youtube-nocookie.com',
          playerVars: { playsinline: 1, controls: 0, rel: 0, modestbranding: 1, iv_load_policy: 3, fs: 0, disablekb: 1, cc_load_policy: 0, autoplay: 0 },
          events: {
            onReady: () => {
              ready.current = true;
              bump((n) => n + 1);
            },
            onStateChange: (e) => {
              if (e.data === YT_STATE.PLAYING) {
                started.current = true;
                setGate('none');
                setPaused(false);
              } else if (e.data === YT_STATE.PAUSED) setPaused(true);
              else if (e.data === YT_STATE.ENDED) {
                // Loop, like a short-video app.
                const v = itemsRef.current[activeRef.current];
                if (v) record(v, (r) => (r.w = Math.max(r.w, 1)));
                e.target.seekTo(0, true);
                e.target.playVideo();
              }
            },
            onError: () => {
              // Embedding turned off or the video was removed: never show it again, move on.
              const v = itemsRef.current[activeRef.current];
              if (v) {
                history.current.broken[v.id] = true;
                saveHistory(history.current);
              }
              next();
            },
          },
        });
      })
      .catch(() => setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [current, next, record]);

  useEffect(
    () => () => {
      player.current?.destroy();
      player.current = null;
    },
    [],
  );

  // A new video becomes the active one: play it (once sound has been allowed) from the start.
  const shownId = useRef<string | null>(null);
  useEffect(() => {
    const p = player.current;
    if (!p || !ready.current || !current || shownId.current === current.id) return;
    const first = shownId.current === null;
    shownId.current = current.id;
    setCue(-1);
    if (progress.current) progress.current.style.transform = 'scaleX(0)';
    if (first && !started.current) return; // the first video was loaded with the player
    p.loadVideoById(current.id);
    setPaused(false);
    // If the browser won't start it by itself, ask for a tap.
    const check = setTimeout(() => {
      const s = player.current?.getPlayerState();
      if (s !== YT_STATE.PLAYING && s !== YT_STATE.BUFFERING) setGate((g) => (g === 'none' ? 'tap' : g));
    }, 2500);
    return () => clearTimeout(check);
  });

  // Follow the playhead: subtitle line, progress bar, how far the video was watched.
  const subs = current ? videos[current.id] : undefined;
  useEffect(() => {
    if (!current) return;
    const timer = setInterval(() => {
      const p = player.current;
      if (!p || !ready.current || shownId.current !== current.id) return;
      const time = p.getCurrentTime?.() ?? 0;
      const dur = p.getDuration?.() || current.d;
      if (progress.current && dur) progress.current.style.transform = `scaleX(${Math.min(1, time / dur)})`;
      if (subs && subs !== 'error') setCue(cueAt(subs.cues, time + 0.15));
      if (dur && time > 0.5) {
        const r = history.current.videos[current.id];
        if (!r || time / dur > r.w + 0.1) record(current, (x) => (x.w = Math.max(x.w, time / dur)));
      }
    }, 100);
    return () => clearInterval(timer);
  }, [current, subs, record]);

  // Which slide is on screen.
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const i = Math.round(el.scrollTop / el.clientHeight);
    if (i !== activeRef.current && i >= 0 && i < itemsRef.current.length) {
      setActive(i);
      setWord(null);
      const v = itemsRef.current[i];
      if (v) record(v, () => undefined);
    }
  };

  const start = () => {
    const p = player.current;
    if (!p || !ready.current) return;
    p.unMute();
    setMuted(false);
    p.playVideo();
    // Some browsers (iPhone) only start a video from a tap on the video itself.
    setTimeout(() => {
      const s = player.current?.getPlayerState();
      if (s !== YT_STATE.PLAYING && s !== YT_STATE.BUFFERING) setGate('direct');
    }, 1200);
  };

  const togglePlay = () => {
    const p = player.current;
    if (!p || !ready.current) return;
    if (gate !== 'none') return start();
    if (p.getPlayerState() === YT_STATE.PLAYING) p.pauseVideo();
    else p.playVideo();
  };

  const openWord = (w: string) => {
    const p = player.current;
    resumeAfterDict.current = p?.getPlayerState() === YT_STATE.PLAYING;
    p?.pauseVideo();
    setWord(w);
    if (current) record(current, (r) => (r.taps = (r.taps ?? 0) + 1));
    history.current.words[w] = (history.current.words[w] ?? 0) + 1;
    saveHistory(history.current);
  };
  const closeWord = () => {
    setWord(null);
    if (resumeAfterDict.current) player.current?.playVideo();
  };

  const toggleMute = () => {
    const p = player.current;
    if (!p) return;
    if (p.isMuted()) p.unMute();
    else p.mute();
    setMuted(!muted);
  };

  const liked = current ? !!history.current.videos[current.id]?.l : false;
  const toggleLike = () => {
    if (!current) return;
    record(current, (r) => (r.l = !r.l));
    bump((n) => n + 1);
  };

  if (failed)
    return (
      <div className="watch-note">
        <p>{t('Could not load the videos. Check your connection and try again.')}</p>
        <button className="btn" onClick={load}>{t('Try again')}</button>
      </div>
    );
  if (!all) return <div className="watch-note"><p className="muted">{t('Loading videos…')}</p></div>;
  const filter = filterOpen && <LevelFilter all={all} levels={levels} onClose={() => setFilterOpen(false)} />;
  if (!items.length)
    return (
      <div className="watch-note">
        {levels.length ? (
          <>
            <p>{t('No videos at the levels you picked yet.')}</p>
            <button className="btn" onClick={() => setFilterOpen(true)}>{t('Change levels')}</button>
          </>
        ) : (
          <p>{t('No videos yet. New ones are added every few hours.')}</p>
        )}
        {filter}
      </div>
    );

  return (
    <div className={`watch${gate === 'direct' ? ' direct' : ''}`}>
      <div className="watch-feed" ref={scroller} onScroll={onScroll} aria-label={t('Videos')}>
        <div className="watch-player" ref={playerBox} style={{ top: `${active * 100}%` }} />
        {items.map((v, i) => (
          <section key={v.id} className={`watch-slide${i === active ? ' active' : ''}`} aria-hidden={i !== active}>
            {i !== active && <img className="watch-thumb" src={`https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`} alt="" loading="lazy" />}
            {i === active && (
              <>
                <button className="watch-tap" onClick={togglePlay} aria-label={paused || gate !== 'none' ? t('Play') : t('Pause')} />
                <button className={`watch-filter${levels.length ? ' on' : ''}`} onClick={() => setFilterOpen(true)} aria-label={t('Choose HSK levels')}>
                  <IconSettings />
                  {levels.length > 0 && <span className="watch-filter-count">{levels.length}</span>}
                </button>
                <header className="watch-info">
                  <div className="watch-channel">{v.c}</div>
                  <div className="watch-title" lang="zh-CN">{v.t}</div>
                  <div className="watch-tags">
                    {v.h > 0 && <span className="watch-tag">{hskLabel(v.h)}</span>}
                    {v.s === 'asr' && <span className="watch-tag">{t('Auto subtitles')}</span>}
                  </div>
                </header>
                {gate === 'tap' && (
                  <button className="watch-start" onClick={start}>
                    <span aria-hidden>▶</span> {t('Tap to start')}
                  </button>
                )}
                {gate === 'direct' && <div className="watch-hint">{t('Tap the video to start')}</div>}
                {gate === 'none' && paused && !word && <div className="watch-paused" aria-hidden>▶</div>}
                <div className="watch-rail">
                  <button className={`watch-btn${liked ? ' on' : ''}`} onClick={toggleLike} aria-pressed={liked} aria-label={liked ? t('Unlike') : t('Like')}>
                    <svg viewBox="0 0 24 24" aria-hidden><path d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.3 2.4h2c.7-1.2 2.2-2.4 4.3-2.4 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z" /></svg>
                  </button>
                  <button
                    className={`watch-btn py${showPinyin ? ' on' : ''}`}
                    onClick={() => updateSettings({ pinyin: { ...settings.pinyin, watch: !showPinyin } })}
                    aria-pressed={showPinyin}
                    aria-label={showPinyin ? t('Hide {what}', { what: t('pinyin') }) : t('Show {what}', { what: t('pinyin') })}
                  >
                    <span className="zh" aria-hidden>拼</span>
                  </button>
                  <button
                    className={`watch-btn py${showEnglish ? ' on' : ''}`}
                    onClick={() => updateSettings({ watchEnglish: !showEnglish })}
                    aria-pressed={showEnglish}
                    aria-label={showEnglish ? t('Hide English translation') : t('Show English translation')}
                  >
                    <span className="watch-en" aria-hidden>EN</span>
                  </button>
                  <button className="watch-btn" onClick={toggleMute} aria-label={muted ? t('Sound on') : t('Sound off')}>
                    <svg viewBox="0 0 24 24" aria-hidden>
                      <path d="M11 5L6 9H2v6h4l5 4V5z" />
                      {muted ? <path d="M22 9l-6 6M16 9l6 6" /> : <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" />}
                    </svg>
                  </button>
                  <a className="watch-btn" href={`https://www.youtube.com/shorts/${v.id}`} target="_blank" rel="noreferrer" aria-label={t('Open on YouTube')}>
                    <svg viewBox="0 0 24 24" aria-hidden><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></svg>
                  </a>
                </div>
                <Subtitle
                  cue={subs && subs !== 'error' ? subs.cues[cue] : undefined}
                  pinyin={showPinyin}
                  english={showEnglish && subs && subs !== 'error' ? englishFor(subs, cue) : undefined}
                  onWord={openWord}
                />
                <div className="watch-progress"><div ref={progress} /></div>
              </>
            )}
          </section>
        ))}
      </div>
      {filter}
      {word && <DictPanel word={word} lang="zh" entries={subs && subs !== 'error' ? subs.dict : undefined} onClose={closeWord} />}
    </div>
  );
}

const HAN_WORD = /^\p{Script=Han}+$/u;

/** The line being said, each word with its pinyin above; Chinese words can be tapped. */
const Subtitle = memo(function Subtitle({ cue, pinyin, english, onWord }: { cue?: WatchCue; pinyin: boolean; english?: string; onWord: (w: string) => void }) {
  if (!cue) return <div className="watch-subs empty" />;
  return (
    <div className={`watch-subs${pinyin ? ' py' : ''}`}>
      <div className="watch-subs-box">
      <p className="zh" lang="zh-CN">
        {cue.w.map((w, i) =>
          HAN_WORD.test(w) ? (
            <button key={i} className="watch-word" onClick={() => onWord(w)}>
              {pinyin && <span className="py">{cue.p[i]}</span>}
              <span>{w}</span>
            </button>
          ) : (
            <span key={i} className="watch-word punct">
              {pinyin && <span className="py">{' '}</span>}
              <span>{w}</span>
            </span>
          ),
        )}
      </p>
      {english && <p className="watch-en-line" lang="en">{english}</p>}
      </div>
    </div>
  );
});

/** Levels shown in the filter: HSK 1–6, 7–9, and videos that couldn't be graded. */
const FILTER_LEVELS = [...HSK_LEVELS, 0];

/** Sheet for choosing which HSK levels the feed shows; any number of them, none for all. */
function LevelFilter({ all, levels, onClose }: { all: WatchEntry[]; levels: number[]; onClose: () => void }) {
  const t = useT();
  const counts = useMemo(() => {
    const c: Record<number, number> = {};
    for (const v of all) c[Math.min(v.h, 7)] = (c[Math.min(v.h, 7)] ?? 0) + 1;
    return c;
  }, [all]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const toggle = (l: number) => updateSettings({ watchLevels: levels.includes(l) ? levels.filter((x) => x !== l) : [...levels, l].sort((a, b) => a - b) });
  const shown = levels.length ? levels.reduce((n, l) => n + (counts[l] ?? 0), 0) : all.length;
  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={t('Choose HSK levels')} onClick={(e) => e.stopPropagation()}>
        <div className="spread">
          <h2 style={{ margin: 0, fontSize: 20 }}>{t('Levels')}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t('Close')}>
            <IconClose />
          </button>
        </div>
        <p className="small muted">{t('Show only videos at the levels you pick. Pick none to see every video.')}</p>
        <div className="watch-levels">
          {FILTER_LEVELS.map((l) => (
            <button key={l} className={`chip${levels.includes(l) ? ' on' : ''}`} aria-pressed={levels.includes(l)} onClick={() => toggle(l)}>
              {l ? hskLabel(l) : t('Not graded')}
              <span className="count">{counts[l] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="spread" style={{ marginTop: 16 }}>
          <span className="small muted">{t('{n} videos', { n: shown })}</span>
          <div className="row">
            {levels.length > 0 && (
              <button className="btn ghost" onClick={() => updateSettings({ watchLevels: [] })}>{t('Show all')}</button>
            )}
            <button className="btn accent" onClick={onClose}>{t('Done')}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
