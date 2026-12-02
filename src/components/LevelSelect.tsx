import { useContent } from '../lib/content';
import { updateSettings, useSettings } from '../lib/store';
import { levelSystem, levelsFor, pickLevels, selectedLevels, type LevelSystem } from '../lib/levels';
import { useT } from '../i18n';
import LevelPicker from './LevelPicker';

/**
 * Level system switch (Mandarin Blueprint or HSK) above the level chips. The switch is one setting
 * for the whole app; each system keeps its own picks for study and for games.
 */
export default function LevelSelect({ which }: { which: 'study' | 'game' }) {
  const t = useT();
  const content = useContent();
  const settings = useSettings();
  const system = levelSystem(settings);
  return (
    <>
      <div className="segmented" role="group" aria-label={t('Level system')} style={{ marginBottom: 12 }}>
        {(
          [
            ['mb', t('Mandarin Blueprint')],
            ['hsk', 'HSK'],
          ] as [LevelSystem, string][]
        ).map(([v, label]) => (
          <button key={v} className={system === v ? 'on' : ''} aria-pressed={system === v} onClick={() => updateSettings({ levelSystem: v })}>
            {label}
          </button>
        ))}
      </div>
      <LevelPicker
        levels={levelsFor(content, system)}
        selected={selectedLevels(content, settings, which)}
        onChange={(levels) => updateSettings(pickLevels(settings, which, levels))}
      />
    </>
  );
}
