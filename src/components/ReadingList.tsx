import { Link } from 'react-router-dom';
import { useContent } from '../lib/content';
import { useSettings } from '../lib/store';
import { hskOf, levelSystem, selectedLevels } from '../lib/levels';
import { PASSAGE_RANGES, rangeLabel, type Passage } from '../lib/passages';
import { useT } from '../i18n';

/** Key of a finished passage in settings.readPassages (each mode keeps its own). */
export const readKey = (lang: string, id: string) => `${lang}:${id}`;

/**
 * Reading passages on the Study page, grouped by HSK range (1–2, 2–3 … 6–9). With HSK levels
 * picked, only the ranges that touch them are listed; otherwise all of them.
 */
export default function ReadingList() {
  const t = useT();
  const content = useContent();
  const settings = useSettings();
  const lang = settings.learning;
  const read = settings.readPassages ?? {};
  if (!content.passages) return <p className="muted center">{t('Loading…')}</p>;

  const picked = levelSystem(settings) === 'hsk' ? selectedLevels(content, settings, 'study').map(hskOf) : [];
  const ranges = PASSAGE_RANGES.filter(([lo, hi]) => !picked.length || picked.some((l) => l >= lo && l <= hi));
  const groups = ranges
    .map(([lo, hi]) => ({ lo, hi, list: content.passages!.filter((p) => p.lo === lo && p.hi === hi) }))
    .filter((g) => g.list.length);

  return (
    <>
      <p className="small muted" style={{ margin: '0 2px 10px' }}>
        {lang === 'en'
          ? t('Read at your own pace. Tap a word for its meaning; the buttons at the bottom show phonetics, translate the passage to Chinese and read it aloud.')
          : t('Read at your own pace. Tap a word for its meaning; the buttons at the bottom show pinyin, translate the passage to English and read it aloud.')}
      </p>
      {groups.map((g) => {
        const done = g.list.filter((p) => read[readKey(lang, p.id)]).length;
        return (
          <section key={`${g.lo}-${g.hi}`}>
            <div className="section-title spread">
              <span>{rangeLabel(g.lo, g.hi)}</span>
              <span className="small muted">{t('{done} of {total} read', { done, total: g.list.length })}</span>
            </div>
            <ul className="list card" style={{ padding: "2px 16px" }}>
              {g.list.map((p) => (
                <PassageRow key={p.id} p={p} lang={lang} done={!!read[readKey(lang, p.id)]} />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

function PassageRow({ p, lang, done }: { p: Passage; lang: 'zh' | 'en'; done: boolean }) {
  const t = useT();
  const target = lang === 'en' ? p.title.en : p.title.zh;
  const native = lang === 'en' ? p.title.zh : p.title.en;
  return (
    <li>
      <Link to={`/read/${p.id}`} className="term-row passage-row">
        <span className="grow" style={{ minWidth: 0 }}>
          <span className={`passage-title${lang === 'zh' ? ' zh' : ''}`} lang={lang === 'zh' ? 'zh-CN' : 'en'}>{target}</span>
          <span className="small muted" style={{ display: 'block' }} lang={lang === 'zh' ? 'en' : 'zh-CN'}>
            {native} · {lang === 'en' ? t('{n} words', { n: p.words }) : t('{n} characters', { n: p.chars })}
          </span>
        </span>
        {done ? <span className="passage-done" aria-label={t('Read')}>✓</span> : <span className="muted" aria-hidden>›</span>}
      </Link>
    </li>
  );
}
