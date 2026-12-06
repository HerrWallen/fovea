import { DotsThree } from '@phosphor-icons/react';
import { useI18n } from '../i18n';
import { LanguageSelect } from '../i18n/LanguageSelect';
import type { ThemeMode } from '../lib/storage';

export function WebAppearanceMenu({
  themeMode,
  onChangeTheme,
}: {
  themeMode?: ThemeMode;
  onChangeTheme?: (mode: ThemeMode) => void;
}) {
  const { t } = useI18n();
  return (
    <details className="web-appearance-menu" onKeyDown={(event) => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }
    }}>
      <summary className="sm-icon-btn" aria-label={t('toolbar.moreOptions')}>
        <DotsThree size={18} weight="bold" />
      </summary>
      <div className="dropdown-menu web-appearance-options">
        {themeMode && onChangeTheme && (
          <label>
            {t('settings.lightDark')}{' '}
            <select value={themeMode} onChange={(event) => onChangeTheme(event.currentTarget.value as ThemeMode)}>
              <option value="system">{t('settings.system')}</option>
              <option value="light">{t('settings.light')}</option>
              <option value="dark">{t('settings.dark')}</option>
            </select>
          </label>
        )}
        <LanguageSelect />
      </div>
    </details>
  );
}
