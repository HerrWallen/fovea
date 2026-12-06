import { useI18n } from './I18nProvider';

export function LanguageSelect({ disabled = false }: { disabled?: boolean }) {
  const { language, t, changeLanguage } = useI18n();
  return (
    <label>
      {t('language.label')}{' '}
      <select value={language} disabled={disabled} onChange={(event) => {
        void changeLanguage(event.currentTarget.value === 'sv' ? 'sv' : 'en');
      }}>
        <option value="en" lang="en">{t('language.en')}</option>
        <option value="sv" lang="sv">{t('language.sv')}</option>
      </select>
    </label>
  );
}
