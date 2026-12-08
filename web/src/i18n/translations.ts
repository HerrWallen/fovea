import en from './locales/en.json';
import sv from './locales/sv.json';
import { adaptShortcutText } from '../lib/platform';

export type Language = 'en' | 'sv';
export type TranslationKey = keyof typeof en;
export type TranslationParams = Readonly<Record<string, string | number>>;

const locales = { en, sv } satisfies Record<Language, Record<TranslationKey, string>>;
const placeholder = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

function isTranslationKey(key: string): key is TranslationKey {
  return Object.hasOwn(en, key);
}

export function createTranslator(language: Language = 'en') {
  function t(key: TranslationKey, params?: TranslationParams): string {
    const message = locales[language]?.[key] ?? en[key];
    const formatted = message.replace(placeholder, (token, name: string) =>
      params && Object.hasOwn(params, name) ? String(params[name]) : token,
    );
    return adaptShortcutText(formatted);
  }

  function translateErrorCode(code: string | null | undefined, fallback?: string): string {
    const key = `errors.${code}`;
    return isTranslationKey(key) ? t(key) : fallback ?? t('errors.generic');
  }

  return { t, translateErrorCode };
}

export const { t, translateErrorCode } = createTranslator();

// Used by API calls, editor widgets and callbacks that outlive a React render.
let activeLanguage: Language = 'en';
let activeTranslator = createTranslator();

export function setActiveLanguage(language: Language): void {
  activeLanguage = language;
  activeTranslator = createTranslator(language);
}

export function getActiveLanguage(): Language {
  return activeLanguage;
}

export function translate(key: TranslationKey, params?: TranslationParams): string {
  return activeTranslator.t(key, params);
}

export function translateError(error: unknown, fallback?: string): string {
  const code = error && typeof error === 'object'
    ? 'errorCode' in error ? error.errorCode : 'code' in error ? error.code : undefined
    : undefined;
  return typeof code === 'string'
    ? activeTranslator.translateErrorCode(code)
    : fallback ?? activeTranslator.translateErrorCode(undefined);
}
