import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ABOUT_LINKS,
  OPEN_SOURCE_PROJECTS,
  advanceEasterEggCount,
  formatVersionInfo,
  parseChangelogForVersion,
} from '../../web/src/lib/about.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('parseChangelogForVersion', () => {
  const sampleChangelog = `# Changelog

## 0.2.0

- Future feature A
- Future feature B

## 0.1.39

- Added **About Fovea** dialog
- Improved Kanban cards

## 0.1.38

`;

  it('matches the exact running version even when newer versions exist above it', () => {
    expect(parseChangelogForVersion(sampleChangelog, '0.1.39')).toEqual([
      'Added About Fovea dialog',
      'Improved Kanban cards',
    ]);
  });

  it('returns an empty array when the running version is missing', () => {
    expect(parseChangelogForVersion(sampleChangelog, '0.1.40')).toEqual([]);
  });

  it('returns an empty array when the matching section has no bullet items', () => {
    expect(parseChangelogForVersion(sampleChangelog, '0.1.38')).toEqual([]);
  });
});

describe('formatVersionInfo', () => {
  it('formats web, macOS desktop, and Windows desktop strings without extra metadata', () => {
    expect(formatVersionInfo('0.1.39', false)).toBe('Fovea 0.1.39 (Web)');
    expect(formatVersionInfo('0.1.39', true, 'macos')).toBe('Fovea 0.1.39 (macOS Desktop)');
    expect(formatVersionInfo('0.1.39', true, 'windows')).toBe('Fovea 0.1.39 (Windows Desktop)');
  });
});

describe('advanceEasterEggCount', () => {
  it('triggers on the 5th activation and resets to 0', () => {
    let count = 0;
    for (let i = 0; i < 4; i += 1) {
      const step = advanceEasterEggCount(count);
      expect(step.triggered).toBe(false);
      count = step.nextCount;
    }
    expect(count).toBe(4);
    const fifth = advanceEasterEggCount(count);
    expect(fifth).toEqual({ nextCount: 0, triggered: true });
  });
});

describe('About links and FOSS list', () => {
  it('uses only fixed HTTPS URLs', () => {
    expect(ABOUT_LINKS.repository).toMatch(/^https:\/\//);
    expect(ABOUT_LINKS.issues).toMatch(/^https:\/\//);
    for (const project of OPEN_SOURCE_PROJECTS) {
      expect(project.url).toMatch(/^https:\/\//);
    }
  });
});

describe('License, notices, packaging and easter egg asset', () => {
  it('includes MIT license in root and all package manifests', () => {
    const licenseText = fs.readFileSync(path.join(rootDir, 'LICENSE'), 'utf8');
    expect(licenseText).toContain('MIT License');

    for (const rel of [
      'package.json',
      'web/package.json',
      'server/package.json',
      'desktop/package.json',
    ]) {
      const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, rel), 'utf8')) as {
        license?: string;
      };
      expect(pkg.license, rel).toBe('MIT');
    }

    const cargoToml = fs.readFileSync(
      path.join(rootDir, 'desktop/src-tauri/Cargo.toml'),
      'utf8',
    );
    expect(cargoToml).toMatch(/^license\s*=\s*"MIT"/m);
  });

  it('includes THIRD-PARTY-NOTICES covering bundled fonts and packages', () => {
    const notices = fs.readFileSync(path.join(rootDir, 'THIRD-PARTY-NOTICES'), 'utf8');
    expect(notices).toContain('Libre Baskerville');
    expect(notices).toContain('Space Mono');
    expect(notices).toContain('Excalidraw');
    expect(notices).toContain('npm Dependencies');
    expect(notices).toContain('Cargo Dependencies');
  });

  it('packages LICENSE and THIRD-PARTY-NOTICES in Dockerfile and tauri.conf.json', () => {
    const dockerfile = fs.readFileSync(path.join(rootDir, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('COPY CHANGELOG.md ./');
    expect(dockerfile).toContain('COPY LICENSE THIRD-PARTY-NOTICES ./');

    const tauriConf = fs.readFileSync(
      path.join(rootDir, 'desktop/src-tauri/tauri.conf.json'),
      'utf8',
    );
    expect(tauriConf).toContain('"../../LICENSE": "LICENSE"');
    expect(tauriConf).toContain('"../../THIRD-PARTY-NOTICES": "THIRD-PARTY-NOTICES"');
  });

  it('bundles a compact WebP cat image without EXIF or XMP metadata', () => {
    const imgPath = path.join(rootDir, 'web/src/assets/easter-egg.webp');
    const buf = fs.readFileSync(imgPath);
    expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(buf.subarray(8, 12).toString('ascii')).toBe('WEBP');
    expect(buf.length).toBeLessThan(250 * 1024);
    expect(buf.includes(Buffer.from('EXIF'))).toBe(false);
    expect(buf.includes(Buffer.from('XMP '))).toBe(false);
  });
});
