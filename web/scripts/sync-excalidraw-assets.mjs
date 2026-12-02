import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webDir, '..');

const candidateFontDirs = [
  path.join(repoRoot, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts'),
  path.join(webDir, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts'),
];

const sourceFontsDir = candidateFontDirs.find((dir) => fs.existsSync(dir));
if (!sourceFontsDir) {
  console.error('[sync-excalidraw-assets] FEL: Hittade inte @excalidraw/excalidraw/dist/prod/fonts.');
  process.exit(1);
}

const targetFontsDir = path.join(webDir, 'public/excalidraw-assets/fonts');
fs.mkdirSync(path.dirname(targetFontsDir), { recursive: true });
fs.rmSync(targetFontsDir, { recursive: true, force: true });
fs.cpSync(sourceFontsDir, targetFontsDir, { recursive: true });
