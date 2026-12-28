import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { useContent } from '../lib/content';
import { useSettings } from '../lib/store';
import { hskOf, levelSystem, selectedLevels } from '../lib/levels';
import { PASSAGE_RANGES, rangeLabel, type Passage } from '../lib/passages';
import { useT } from '../i18n';
import { IconClose } from './Icons';

/** Key of a finished passage in settings.readPassages (each mode keeps its own). */
export const readKey = (lang: string, id: string) => `${lang}:${id}`;

/** The passages of one HSK range, in the order they're written. */
export const rangePassages = (passages: Passage[], lo: number, hi: number) => passages.filter((p) => p.lo === lo && p.hi === hi);

/**
 * The first passage of the list not read yet in this mode, leaving out `skip` (the one open now).
 * Looks after `skip` first, then wraps around to the start.
 */
export function nextUnread(list: Passage[], read: Record<string, string> | undefined, lang: string, skip?: string) {
  const from = skip ? list.findIndex((p) => p.id === skip) + 1 : 0;
  const order = [...list.slice(from), ...list.slice(0, from)];
  return order.find((p) => p.id !== skip && !read?.[readKey(lang, p.id)]);
}

/**
 * Reading passages on the Study page: one button per HSK range (1–2, 2–3 … 6–9) that opens the
 * next passage not read yet. With HSK levels picked, only the ranges that touch them are listed;
 * otherwise all of them. Once a range is all read, its button opens the list of its passages.
 */
export default function ReadingList() {
  const t = useT();
  const content = useContent();
  const settings = useSettings();
  const lang = settings.learning;
  const read = settings.readPassages ?? {};
  const [listed, setListed] = useState<[number, number] | null>(null);
  if (!content.passages) return <p className="muted center">{t('Loading…')}</p>;

  const picked = levelSystem(settings) === 'hsk' ? selectedLevels(content, settings, 'study').map(hskOf) : [];
  const ranges = PASSAGE_RANGES.filter(([lo, hi]) => !picked.length || picked.some((l) => l >= lo && l <= hi));
  const groups = ranges
    .map(([lo, hi]) => ({ lo, hi, list: rangePassages(content.passages!, lo, hi) }))
    .filter((g) => g.list.length);

  return (
    <>
      <p className="small muted" style={{ margin: '0 2px 10px' }}>
        {lang === 'en'
          ? t('Read at your own pace. Tap a word for its meaning; the buttons at the bottom show phonetics, translate the passage to Chinese and read it aloud.')
          : t('Read at your own pace. Tap a word for its meaning; the buttons at the bottom show pinyin, translate the passage to English and read it aloud.')}
      </p>
      <p className="small muted" style={{ margin: '0 2px 10px' }}>
        {t('Tap a level to open the next passage you haven’t read.')}
      </p>
      <ul className="list card" style={{ padding: '2px 16px' }}>
        {groups.map((g) => {
          const done = g.list.filter((p) => read[readKey(lang, p.id)]).length;
          const next = nextUnread(g.list, read, lang);
          const body = (
            <>
              <span className="grow" style={{ minWidth: 0 }}>
                <span className="passage-title">{rangeLabel(g.lo, g.hi)}</span>
                <span className="small muted passage-next">
                  {next ? (
                    <>
                      {t('Next:')}{' '}
                      <span className={lang === 'zh' ? 'zh' : ''} lang={lang === 'zh' ? 'zh-CN' : 'en'}>
                        {lang === 'en' ? next.title.en : next.title.zh}
                      </span>
                    </>
                  ) : (
                    t('All read. Tap to pick one to read again.')
                  )}
                </span>
              </span>
              <span className="small muted passage-count">{t('{done} of {total} read', { done, total: g.list.length })}</span>
              {next ? <span className="muted" aria-hidden>›</span> : <span className="passage-done" aria-hidden>✓</span>}
            </>
          );
          return (
            <li key={`${g.lo}-${g.hi}`}>
              {next ? (
                <Link to={`/read/${next.id}`} className="passage-row">{body}</Link>
              ) : (
                <button className="passage-row plain" onClick={() => setListed([g.lo, g.hi])}>{body}</button>
              )}
            </li>
          );
        })}
      </ul>
      {listed && (
        <PassageSheet
          lo={listed[0]}
          hi={listed[1]}
          onClose={() => setListed(null)}
        />
      )}
    </>
  );
}

/**
 * Bottom sheet listing one range's passages: those already read first (most recent first), then
 * those not read yet. Picking one opens it.
 */
export function PassageSheet({ lo, hi, current, onClose }: { lo: number; hi: number; current?: string; onClose: () => void }) {
  const t = useT();
  const content = useContent();
  const settings = useSettings();
  const navigate = useNavigate();
  const lang = settings.learning;
  const read = settings.readPassages ?? {};
  const list = rangePassages(content.passages ?? [], lo, hi);
  const when = (p: Passage) => read[readKey(lang, p.id)];
  const done = list.filter(when).sort((a, b) => when(b).localeCompare(when(a)));
  const todo = list.filter((p) => !when(p));
  const open = (p: Passage) => {
    onClose();
    if (p.id !== current) navigate(`/read/${p.id}`, { replace: !!current });
  };

  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={t('{range} passages', { range: rangeLabel(lo, hi) })} onClick={(e) => e.stopPropagation()}>
        <div className="spread">
          <strong>{t('{range} passages', { range: rangeLabel(lo, hi) })}</strong>
          <button className="icon-btn" onClick={onClose} aria-label={t('Close')}>
            <IconClose />
          </button>
        </div>
        <div className="section-title">{t('Already read ({n})', { n: done.length })}</div>
        {done.length ? (
          <ul className="list">
            {done.map((p) => <PassageRow key={p.id} p={p} lang={lang} done current={p.id === current} onOpen={() => open(p)} />)}
          </ul>
        ) : (
          <p className="small muted">{t('You haven’t finished any passages at this level yet.')}</p>
        )}
        {todo.length > 0 && (
          <>
            <div className="section-title">{t('Not read yet ({n})', { n: todo.length })}</div>
            <ul className="list">
              {todo.map((p) => <PassageRow key={p.id} p={p} lang={lang} done={false} current={p.id === current} onOpen={() => open(p)} />)}
            </ul>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}

function PassageRow({ p, lang, done, current, onOpen }: { p: Passage; lang: 'zh' | 'en'; done: boolean; current: boolean; onOpen: () => void }) {
  const t = useT();
  const target = lang === 'en' ? p.title.en : p.title.zh;
  const native = lang === 'en' ? p.title.zh : p.title.en;
  return (
    <li>
      <button className="passage-row plain" onClick={onOpen} aria-current={current || undefined}>
        <span className="grow" style={{ minWidth: 0 }}>
          <span className={`passage-title${lang === 'zh' ? ' zh' : ''}`} lang={lang === 'zh' ? 'zh-CN' : 'en'}>{target}</span>
          <span className="small muted" style={{ display: 'block' }}>
            <span lang={lang === 'zh' ? 'en' : 'zh-CN'} className={lang === 'en' ? 'zh' : ''}>{native}</span>
            {' · '}
            {current ? t('Open now') : lang === 'en' ? t('{n} words', { n: p.words }) : t('{n} characters', { n: p.chars })}
          </span>
        </span>
        {done ? <span className="passage-done" aria-label={t('Read')}>✓</span> : <span className="muted" aria-hidden>›</span>}
      </button>
    </li>
  );
}
