import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createTranslator } from '../../web/src/i18n/translations';

const locales = new URL('../../web/src/i18n/locales/', import.meta.url);

function readCatalog(file: string): Record<string, string> {
  return JSON.parse(readFileSync(new URL(file, locales), 'utf8'));
}

function placeholders(message: string): string[] {
  return Array.from(message.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g), ([, name]) => name).sort();
}

function collectSourceFiles(directory: URL, extension: string): URL[] {
  const results: URL[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(new URL(`${entry.name}/`, directory), extension));
      continue;
    }
    const name = entry.name;
    if (
      name.endsWith(extension) &&
      !name.endsWith('.test.ts') &&
      !name.endsWith('_tests.rs') &&
      name !== 'tests.rs'
    ) {
      results.push(new URL(name, directory));
    }
  }
  return results;
}

const english = readCatalog('en.json');
const catalogFiles = readdirSync(locales).filter((file) => file.endsWith('.json'));

describe('translation catalogs', () => {
  it('includes the required languages', () => {
    expect(catalogFiles).toEqual(expect.arrayContaining(['en.json', 'sv.json']));
    expect(Object.keys(english).length).toBeGreaterThan(0);
  });

  it.each(catalogFiles)('%s matches English keys and placeholders', (file) => {
    const catalog = readCatalog(file);
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(english).sort());

    for (const [key, message] of Object.entries(catalog)) {
      expect(typeof message, key).toBe('string');
      expect(message.trim(), key).not.toBe('');
      expect(placeholders(message), key).toEqual(placeholders(english[key]));
    }
  });

  it('translates error codes emitted by the Node and Rust backends', () => {
    const backends = [
      { directory: new URL('./', import.meta.url), extension: '.ts' },
      { directory: new URL('../../desktop/src-tauri/src/', import.meta.url), extension: '.rs' },
    ];
    for (const { directory, extension } of backends) {
      const codes = new Set<string>();
      const files = collectSourceFiles(directory, extension);
      for (const file of files) {
        const source = readFileSync(file, 'utf8');
        // Explicit service errors, wire errors and framework status-to-code mappings.
        for (const [, constructorCode, responseCode] of source.matchAll(
          /(?:new HttpError|ApiError::(?:new|with_details))\(\s*\d+,\s*['"]([a-z0-9_]+)['"]|(?:errorCode|error_code)["']?\s*:\s*['"]([a-z0-9_]+)['"]/g,
        )) {
          codes.add(constructorCode ?? responseCode);
        }
        for (const [, mapping] of source.matchAll(/(?:const errorCode =|let code = match status \{)([\s\S]*?);/g)) {
          for (const [, code] of mapping.matchAll(/['"]([a-z0-9_]+)['"]/g)) codes.add(code);
        }
      }
      expect(codes).toContain('unauthorized');
      expect(codes).toContain('conflict');
      for (const file of catalogFiles) {
        const catalog = readCatalog(file);
        for (const code of codes) {
          expect(catalog[`errors.${code}`], `${extension} error ${code} in ${file}`).toBeTruthy();
        }
      }
    }
  });

  it.each([
    ['sv', 'Visa som kort', 'Kortvy', 'Bokstavsordning (A–Ö)'],
    ['en', 'Show as cards', 'Cards view', 'Alphabetical (A–Z)'],
  ])('uses the Cards view wording in %s', (language, menu, tab, titleSort) => {
    const catalog = readCatalog(`${language}.json`);
    expect(catalog['desktopSidebar.showCardsView']).toBe(menu);
    expect(catalog['desktopTabBar.cardsView']).toBe(tab);
    expect(catalog['cards.sortTitle']).toBe(titleSort);
  });

  it('interpolates literal text and translates error codes in the selected language', () => {
    const { t, translateErrorCode } = createTranslator('sv');
    expect(t('login.title', { appName: '<Fovea> {$&}' })).toBe('Logga in i <Fovea> {$&}');
    expect(translateErrorCode('invalid_credentials')).toBe(t('errors.invalid_credentials'));
    expect(translateErrorCode('unknown')).toBe(t('errors.generic'));
    expect(translateErrorCode('unknown', 'Fallback')).toBe('Fallback');
  });
});
