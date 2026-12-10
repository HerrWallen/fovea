import { I18nProvider, type Language } from './i18n';
import { migrateLocalStorage } from './i18n/storageMigration';
import { setActiveLanguage } from './i18n/translations';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { isTauriDesktop } from './lib/desktop';
import './fonts.css';
import './palettes.css';
import './styles.css';
import './windowsScrollbars.css';

if ('serviceWorker' in navigator && import.meta.env.PROD && !isTauriDesktop()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration failed (e.g. non-HTTPS non-localhost) — ignore silently
    });
  });
}

let language: Language = 'en';
try {
  language = migrateLocalStorage(window.localStorage);
} catch {
  // Storage may be restricted or full.
  language = document.documentElement.lang === 'sv' ? 'sv' : 'en';
}
setActiveLanguage(language);
document.documentElement.lang = language;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider language={language}>
      <App />
    </I18nProvider>
  </StrictMode>,
);
