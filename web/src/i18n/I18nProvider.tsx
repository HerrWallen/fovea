import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { isTauriDesktop, updateDesktopSettings } from '../lib/desktop';
import { LANGUAGE_KEY } from './storageMigration';
import { createTranslator, setActiveLanguage, type Language } from './translations';

const I18nContext = createContext({
  language: 'en' as Language,
  ...createTranslator(),
  applyLanguage: (_language: Language) => {},
  changeLanguage: async (_language: Language) => {},
  languageError: false,
});

export function I18nProvider({
  language: initialLanguage = 'en',
  children,
}: {
  language?: Language;
  children: ReactNode;
}) {
  const [language, setLanguage] = useState(initialLanguage);
  const [languageError, setLanguageError] = useState(false);
  const writes = useRef(Promise.resolve());
  const confirmedLanguage = useRef(initialLanguage);

  const applyLanguage = useCallback((next: Language) => {
    setActiveLanguage(next);
    document.documentElement.lang = next;
    try {
      localStorage.setItem(LANGUAGE_KEY, next);
    } catch {
      // The language still applies for this session.
    }
    setLanguage(next);
  }, []);

  const changeLanguage = useCallback(async (next: Language) => {
    applyLanguage(next);
    setLanguageError(false);
    if (!isTauriDesktop()) return;
    const pending = writes.current.then(async () => {
      await updateDesktopSettings({ language: next });
      confirmedLanguage.current = next;
    });
    writes.current = pending.catch(() => {});
    const latest = writes.current;
    try {
      await pending;
    } catch {
      if (latest === writes.current) {
        applyLanguage(confirmedLanguage.current);
        setLanguageError(true);
      }
    }
  }, [applyLanguage]);

  const initializeLanguage = useCallback((next: Language) => {
    confirmedLanguage.current = next;
    applyLanguage(next);
  }, [applyLanguage]);

  const value = useMemo(() => ({
    language, ...createTranslator(language), applyLanguage: initializeLanguage, changeLanguage, languageError,
  }), [language, initializeLanguage, changeLanguage, languageError]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
