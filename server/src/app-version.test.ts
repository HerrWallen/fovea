import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import viteConfig from '../../web/vite.config.js';
import { parseChangelogForVersion } from '../../web/src/lib/about.ts';

const root = new URL('../../', import.meta.url);

function readVersion(path: string): string {
  return JSON.parse(readFileSync(new URL(path, root), 'utf8')).version;
}

it('keeps the web, server and Tauri versions in sync with the root package', () => {
  const version = readVersion('package.json');
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);

  for (const path of ['web/package.json', 'server/package.json', 'desktop/src-tauri/tauri.conf.json']) {
    expect(readVersion(path), path).toBe(version);
  }

  const cargoPath = 'desktop/src-tauri/Cargo.toml';
  const cargoManifest = readFileSync(new URL(cargoPath, root), 'utf8');
  const cargoPackage = cargoManifest.split(/^\[/m).find((section) => section.startsWith('package]'));
  const cargoVersion = cargoPackage?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  expect(cargoVersion, cargoPath).toBe(version);
});

it('injects the root package version into the Vite build', () => {
  expect(viteConfig.define?.__APP_VERSION__).toBe(JSON.stringify(readVersion('package.json')));
  expect(typeof viteConfig.define?.__APP_CHANGELOG__).toBe('string');
});

it('includes a non-empty CHANGELOG.md entry for the current version', () => {
  const version = readVersion('package.json');
  const changelog = readFileSync(new URL('CHANGELOG.md', root), 'utf8');
  expect(parseChangelogForVersion(changelog, version).length).toBeGreaterThan(0);
});
