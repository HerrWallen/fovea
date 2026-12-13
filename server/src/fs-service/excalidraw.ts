import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileResponse } from './files.js';
import {
  EXCALIDRAW_JSON_EXT,
  EXCALIDRAW_SVG_EXT,
  type ExcalidrawExt,
  HttpError,
  formatBirthtime,
  formatEtag,
  formatMtime,
  formatTimestampMinute,
  parseRelativePath,
  resolveOrAutoCreateParentDir,
  validateWindowsSafeName,
} from './paths.js';

export const MAX_EXCALIDRAW_FILE_BYTES = 8 * 1024 * 1024;

export function createEmptyExcalidrawJson(): string {
  return `${JSON.stringify(
    {
      type: 'excalidraw',
      version: 2,
      source: 'fovea',
      elements: [],
      appState: {
        viewBackgroundColor: '#ffffff',
        gridSize: null,
      },
      files: {},
    },
    null,
    2,
  )}\n`;
}

export function createEmptyExcalidrawSvg(): string {
  const payload = JSON.stringify({
    type: 'excalidraw',
    version: 2,
    source: 'fovea',
    elements: [],
    appState: { viewBackgroundColor: '#ffffff' },
    files: {},
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64');
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600">',
    `<metadata><!-- payload-type:application/vnd.excalidraw+json --><!-- payload-version:2 --><!-- payload-start -->${encoded}<!-- payload-end --></metadata>`,
    '<rect x="0" y="0" width="800" height="600" fill="#ffffff"/>',
    '</svg>\n',
  ].join('');
}

function stripExcalidrawSuffixes(raw: string, alsoStripSvg = false): string {
  let s = raw;
  while (true) {
    const lower = s.toLowerCase();
    if (lower.endsWith(EXCALIDRAW_SVG_EXT)) {
      s = s.slice(0, -EXCALIDRAW_SVG_EXT.length);
    } else if (lower.endsWith(EXCALIDRAW_JSON_EXT)) {
      s = s.slice(0, -EXCALIDRAW_JSON_EXT.length);
    } else if (alsoStripSvg && lower.endsWith('.svg')) {
      s = s.slice(0, -4);
    } else {
      break;
    }
  }
  return s;
}

export async function createExcalidraw(
  rootRealPath: string,
  rawDir = '',
  { name, baseName, ext }: { name?: string; baseName?: string; ext?: ExcalidrawExt } = {},
  content?: string,
  autoCreateInboxDir = '',
  now = new Date(),
): Promise<FileResponse> {
  const targetExt: ExcalidrawExt =
    ext === undefined
      ? EXCALIDRAW_JSON_EXT
      : ext === EXCALIDRAW_JSON_EXT || ext === EXCALIDRAW_SVG_EXT
        ? ext
        : (() => {
            throw new HttpError(
              400,
              'invalid_body',
              'Ogiltig skissändelse. Använd .excalidraw eller .excalidraw.svg.',
            );
          })();

  const dirSegments = parseRelativePath(rawDir, true);
  const parentRealPath = await resolveOrAutoCreateParentDir(
    rootRealPath,
    dirSegments,
    autoCreateInboxDir,
  );
  const parentStat = await fs.stat(parentRealPath);
  if (!parentStat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Målmappen är inte en giltig mapp.');
  }

  let stem = (name ?? baseName ?? '').trim();
  // The creation dialog supplies name; copies still use baseName and can get a numbered suffix.
  const hasExactName = name !== undefined && stem.length > 0;
  if (hasExactName) {
    stem = stripExcalidrawSuffixes(stem, false);
    stem = stem.replace(/[\/\\:*?"<>|\p{Cc}]/gu, '-').replace(/^[.\s]+/u, '').trimEnd();
    if (!stem) {
      throw new HttpError(400, 'invalid_filename', 'Filnamnet får inte vara tomt.');
    }
    stem = validateWindowsSafeName(stem, 'invalid_filename', 'Filnamnet');
  } else if (stem) {
    if (
      stem.includes('/') ||
      stem.includes('\\') ||
      stem.includes('\0') ||
      stem.includes('..') ||
      stem.startsWith('.')
    ) {
      throw new HttpError(400, 'invalid_filename', 'Filnamnet innehåller ogiltiga tecken.');
    }
    stem = stripExcalidrawSuffixes(stem, true);
    if (!stem || stem.startsWith('.')) {
      throw new HttpError(400, 'invalid_filename', 'Filnamnet får inte vara tomt eller börja med punkt.');
    }
    stem = validateWindowsSafeName(stem, 'invalid_filename', 'Filnamnet');
  } else {
    stem = `Skiss-${formatTimestampMinute(now)}`;
  }

  const effectiveContent =
    content !== undefined && content.length > 0
      ? content
      : targetExt === EXCALIDRAW_SVG_EXT
        ? createEmptyExcalidrawSvg()
        : createEmptyExcalidrawJson();
  const byteSize = Buffer.byteLength(effectiveContent, 'utf8');
  if (byteSize > MAX_EXCALIDRAW_FILE_BYTES) {
    throw new HttpError(
      413,
      'file_too_large',
      'Skissfilen överskrider gränsen på 8 MiB och kunde inte skapas.',
      { size: byteSize, maxBytes: MAX_EXCALIDRAW_FILE_BYTES },
    );
  }

  let fileName = `${stem}${targetExt}`;
  let targetPath = path.join(parentRealPath, fileName);
  let suffix = 1;

  while (true) {
    let exists = false;
    try {
      await fs.lstat(targetPath);
      exists = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    if (!exists) {
      let handle;
      try {
        handle = await fs.open(targetPath, 'wx');
        await handle.writeFile(effectiveContent, 'utf8');
        await handle.close();
        break;
      } catch (err) {
        await handle?.close().catch(() => {});
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          // File already existed before we opened it exclusively
        } else {
          if (handle) await fs.unlink(targetPath).catch(() => {});
          throw err;
        }
      }
    }

    if (hasExactName) {
      throw new HttpError(409, 'already_exists', `Filen "${fileName}" finns redan.`);
    }
    suffix += 1;
    if (suffix > 999) {
      throw new HttpError(500, 'excalidraw_collision', 'Kunde inte hitta ledigt skissnamn.');
    }
    fileName = `${stem}-${suffix}${targetExt}`;
    targetPath = path.join(parentRealPath, fileName);
  }

  const stat = await fs.stat(targetPath, { bigint: true });
  const relPath = [...dirSegments, fileName].join('/');
  return {
    path: relPath,
    name: fileName,
    content: effectiveContent,
    etag: formatEtag(stat),
    mtime: formatMtime(stat),
    birthtime: formatBirthtime(stat),
    size: Number(stat.size),
  };
}
