import type { Language } from './translations';

export const LANGUAGE_KEY = 'fovea:language';

type MigrationStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;

export function migrateLocalStorage(storage: MigrationStorage): Language {
  const legacyKeys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
    .filter((key): key is string => key !== null && key.startsWith('simp-md:'));

  // Persist the language before removing any evidence of a legacy installation.
  if (storage.getItem(LANGUAGE_KEY) === null) {
    storage.setItem(LANGUAGE_KEY, legacyKeys.length > 0 ? 'sv' : 'en');
  }

  for (const key of legacyKeys) {
    const destination = `fovea:${key.slice('simp-md:'.length)}`;
    const value = storage.getItem(key);
    if (value !== null && storage.getItem(destination) === null) {
      storage.setItem(destination, value);
    }
    storage.removeItem(key);
  }

  return storage.getItem(LANGUAGE_KEY) === 'sv' ? 'sv' : 'en';
}
