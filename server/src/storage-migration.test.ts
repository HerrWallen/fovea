import { describe, expect, it } from 'vitest';
import { migrateLocalStorage } from '../../web/src/i18n/storageMigration';

function memoryStorage(values: Record<string, string> = {}) {
  const entries = new Map(Object.entries(values));
  return {
    entries,
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}

describe('Fovea local storage migration', () => {
  it('initializes a new installation in English', () => {
    const storage = memoryStorage({ unrelated: 'keep' });
    expect(migrateLocalStorage(storage)).toBe('en');
    expect(Object.fromEntries(storage.entries)).toEqual({ unrelated: 'keep', 'fovea:language': 'en' });
  });

  it('moves scoped and unscoped keys, defaults to Swedish and can run twice', () => {
    const storage = memoryStorage({
      'simp-md:theme-mode': 'dark',
      'simp-md:recent-files:notes': '[]',
    });
    expect(migrateLocalStorage(storage)).toBe('sv');
    expect(migrateLocalStorage(storage)).toBe('sv');
    expect(Object.fromEntries(storage.entries)).toEqual({
      'fovea:theme-mode': 'dark',
      'fovea:recent-files:notes': '[]',
      'fovea:language': 'sv',
    });
  });

  it('preserves existing Fovea values, including an explicit English preference and empty strings', () => {
    const storage = memoryStorage({
      'simp-md:palette': 'nord',
      'fovea:palette': '',
      'fovea:language': 'en',
    });
    expect(migrateLocalStorage(storage)).toBe('en');
    expect(Object.fromEntries(storage.entries)).toEqual({ 'fovea:palette': '', 'fovea:language': 'en' });
  });

  it('resumes when storage writes failed partway through', () => {
    const storage = memoryStorage({ 'simp-md:first': 'one', 'simp-md:second': 'two' });
    const setItem = storage.setItem;
    storage.setItem = (key, value) => {
      if (key === 'fovea:second') throw new Error('Storage full');
      setItem(key, value);
    };
    expect(() => migrateLocalStorage(storage)).toThrow('Storage full');
    expect(storage.getItem('simp-md:second')).toBe('two');
    storage.setItem = setItem;
    expect(migrateLocalStorage(storage)).toBe('sv');
    expect(storage.getItem('fovea:first')).toBe('one');
    expect(storage.getItem('fovea:second')).toBe('two');
  });
});
