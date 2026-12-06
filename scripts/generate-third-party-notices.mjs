import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function collectNpmPackages() {
  const lockPath = path.join(rootDir, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const seen = new Map();

  for (const [pkgPath, entry] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath || !pkgPath.includes('node_modules/')) continue;
    const name = pkgPath.slice(pkgPath.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const version = entry.version ?? 'unknown';
    const license = entry.license ?? 'See package repository';
    const key = `${name}@${version}`;
    if (!seen.has(key)) {
      seen.set(key, { name, version, license });
    }
  }

  return [...seen.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

function collectCargoPackages() {
  const manifestPath = path.join(rootDir, 'desktop/src-tauri/Cargo.toml');
  const raw = execFileSync(
    'cargo',
    ['metadata', '--format-version', '1', '--manifest-path', manifestPath],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
  );
  const metadata = JSON.parse(raw);
  const seen = new Map();

  for (const pkg of metadata.packages ?? []) {
    if (pkg.name === 'fovea-desktop') continue;
    const key = `${pkg.name}@${pkg.version}`;
    if (!seen.has(key)) {
      seen.set(key, {
        name: pkg.name,
        version: pkg.version,
        license: pkg.license || pkg.license_file || 'See crate repository',
      });
    }
  }

  return [...seen.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

function readLocalLicense(relPath) {
  const fullPath = path.join(rootDir, relPath);
  if (!fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath, 'utf8').trim();
}

const BUNDLED_FONTS = [
  {
    name: 'Libre Baskerville (@fontsource/libre-baskerville)',
    license: 'OFL-1.1',
    source: 'https://github.com/impallari/Libre-Baskerville',
    licenseFile: 'node_modules/@fontsource/libre-baskerville/LICENSE',
  },
  {
    name: 'Space Mono (@fontsource/space-mono)',
    license: 'OFL-1.1',
    source: 'https://github.com/googlefonts/spacemono',
    licenseFile: 'node_modules/@fontsource/space-mono/LICENSE',
  },
  {
    name: 'Excalidraw bundled fonts (Assistant, Cascadia, ComicShanns, Excalifont, Liberation, Lilita, Nunito, Virgil, Xiaolai)',
    license: 'OFL-1.1 / MIT (bundled via @excalidraw/excalidraw)',
    source: 'https://github.com/excalidraw/excalidraw',
    licenseFile: 'node_modules/@excalidraw/excalidraw/LICENSE',
  },
];

const npmPackages = collectNpmPackages();
const cargoPackages = collectCargoPackages();

const licenseSections = [];
const seenLicenseTexts = new Set();
for (const font of BUNDLED_FONTS) {
  const text = readLocalLicense(font.licenseFile);
  if (text && !seenLicenseTexts.has(text)) {
    seenLicenseTexts.add(text);
    licenseSections.push(`### ${font.name} (${font.license})`, '', text, '');
  }
}

const lines = [
  'THIRD-PARTY SOFTWARE NOTICES AND INFORMATION',
  '============================================',
  '',
  'Fovea is licensed under the MIT License (see LICENSE).',
  'Fovea incorporates the following third-party open-source packages and bundled fonts.',
  '',
  '## Bundled Fonts and Assets',
  '',
  ...BUNDLED_FONTS.map((f) => `- ${f.name} — ${f.license} (${f.source})`),
  '',
  `## npm Dependencies (${npmPackages.length} locked packages from package-lock.json)`,
  '',
  ...npmPackages.map((p) => `- ${p.name}@${p.version} — ${p.license}`),
  '',
  `## Cargo Dependencies (${cargoPackages.length} crates from desktop/src-tauri/Cargo.toml)`,
  '',
  ...cargoPackages.map((p) => `- ${p.name}@${p.version} — ${p.license}`),
  '',
  ...(licenseSections.length > 0
    ? ['## Included License Texts', '', ...licenseSections]
    : []),
];

const outPath = path.join(rootDir, 'THIRD-PARTY-NOTICES');
fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
console.log(
  `Wrote ${outPath} (${BUNDLED_FONTS.length} font groups, ${npmPackages.length} npm packages, ${cargoPackages.length} Cargo crates, ${seenLicenseTexts.size} license texts)`,
);
