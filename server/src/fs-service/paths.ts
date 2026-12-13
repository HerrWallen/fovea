import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export interface FsServiceContext {
  readonly rootRealPath: string;
  withPathLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T>;
}

export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export const EXCALIDRAW_JSON_EXT = '.excalidraw';
export const EXCALIDRAW_SVG_EXT = '.excalidraw.svg';
export const EXCALIDRAW_EXT = EXCALIDRAW_JSON_EXT;
export type ExcalidrawExt = typeof EXCALIDRAW_JSON_EXT | typeof EXCALIDRAW_SVG_EXT;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const EDITABLE_TEXT_EXTS = new Set(['.txt', '.json', '.yaml', '.yml', '.csv']);
const READONLY_TEXT_EXTS = new Set(['.log']);

export const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export const LOSSY_UTF8_DECODER = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

export type FileCategory = 'markdown' | 'text' | 'log' | 'image' | 'pdf' | 'excalidraw';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

/**
 * Validates a relative POSIX directory path (may be empty for root).
 * Rejects absolute paths, traversal (".."), backslashes, null bytes, and hidden segments (".").
 */
export function validateRelativeDirPath(raw: string | undefined, label = 'Sökväg'): string[] {
  const input = (raw ?? '').trim().replace(/^\/+/, (m) => m); // keep leading slash so we reject it!
  if (input === '') return [];

  if (input.includes('\0') || input.includes('\\')) {
    throw new HttpError(400, 'invalid_path', `${label} innehåller ogiltiga tecken.`);
  }
  if (input.startsWith('/') || /^[a-zA-Z]:/.test(input)) {
    throw new HttpError(403, 'forbidden_path', `${label} får inte vara en absolut sökväg.`);
  }

  // Strip optional trailing slash for convenience (e.g. INBOX_DIR="Inbox/")
  const cleaned = input.replace(/\/+$/, '');
  if (cleaned === '') return [];

  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new HttpError(403, 'forbidden_path', `${label} innehåller ogiltig sökväg eller path traversal.`);
    }
    if (seg.startsWith('.')) {
      throw new HttpError(403, 'hidden_path', `${label} får inte innehålla dolda mappar.`);
    }
  }
  return segments;
}

export function formatTimestampMinute(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

export function formatEtag(stat: { mtimeNs: bigint; size: bigint; ino: bigint }): string {
  return `${stat.mtimeNs.toString(36)}-${stat.size.toString(36)}-${stat.ino.toString(36)}`;
}

export function formatMtime(stat: { mtimeMs: bigint }): string {
  return new Date(Number(stat.mtimeMs)).toISOString();
}

export function formatBirthtime(stat: { birthtimeMs?: bigint }): string | undefined {
  if (typeof stat.birthtimeMs !== 'bigint' || stat.birthtimeMs <= 0n) {
    return undefined;
  }
  return new Date(Number(stat.birthtimeMs)).toISOString();
}

export function splitFileExt(fileName: string): [string, string] {
  const baseIdx = fileName.lastIndexOf('/');
  const base = baseIdx === -1 ? fileName : fileName.slice(baseIdx + 1);
  if (base.startsWith('.')) return [fileName, ''];
  const lower = base.toLowerCase();
  if (lower.endsWith(EXCALIDRAW_SVG_EXT) && base.length > EXCALIDRAW_SVG_EXT.length) {
    const cut = fileName.length - EXCALIDRAW_SVG_EXT.length;
    return [fileName.slice(0, cut), fileName.slice(cut)];
  }
  if (lower.endsWith(EXCALIDRAW_JSON_EXT) && base.length > EXCALIDRAW_JSON_EXT.length) {
    const cut = fileName.length - EXCALIDRAW_JSON_EXT.length;
    return [fileName.slice(0, cut), fileName.slice(cut)];
  }
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return [fileName, ''];
  const cut = (baseIdx === -1 ? 0 : baseIdx + 1) + dotIdx;
  return [fileName.slice(0, cut), fileName.slice(cut)];
}

export function getFileCategory(fileName: string): FileCategory | null {
  const [, rawExt] = splitFileExt(fileName);
  const ext = rawExt.toLowerCase();
  if (ext === EXCALIDRAW_JSON_EXT || ext === EXCALIDRAW_SVG_EXT) return 'excalidraw';
  if (ext === '.md') return 'markdown';
  if (EDITABLE_TEXT_EXTS.has(ext)) return 'text';
  if (READONLY_TEXT_EXTS.has(ext)) return 'log';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  return null;
}

export function isAllowedFile(fileName: string): boolean {
  return getFileCategory(fileName) !== null;
}

export function isSearchableTextFile(fileName: string): boolean {
  const cat = getFileCategory(fileName);
  return cat === 'markdown' || cat === 'text' || cat === 'log';
}

export function isInsideAssetsDir(relPath: string, normalizedAssetsDir: string): boolean {
  return Boolean(
    normalizedAssetsDir &&
      (relPath === normalizedAssetsDir || relPath.startsWith(`${normalizedAssetsDir}/`)),
  );
}

export function isMarkdownFile(name: string): boolean {
  return name.toLowerCase().endsWith('.md');
}

export function isWithinRoot(rootRealPath: string, candidateRealPath: string): boolean {
  return (
    candidateRealPath === rootRealPath ||
    candidateRealPath.startsWith(rootRealPath + path.sep)
  );
}

export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'sv', { numeric: true, sensitivity: 'base' });
}

/**
 * Verifies that DATA_DIR is configured, exists as a directory, and is both readable and writable.
 * Fails fast with an actionable error message if any check fails.
 */
export async function validateDataDir(dataDir: string): Promise<string> {
  if (!dataDir || !dataDir.trim()) {
    throw new Error(
      'DATA_DIR är inte angiven. Montera din Markdown-mapp och sätt miljövariabeln DATA_DIR (t.ex. DATA_DIR=/data).',
    );
  }

  let realRoot: string;
  try {
    realRoot = await fs.realpath(dataDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `DATA_DIR ("${dataDir}") saknas eller går inte att läsa (${code ?? 'okänt fel'}). Kontrollera volymmontering och rättigheter.`,
    );
  }

  const stat = await fs.stat(realRoot);
  if (!stat.isDirectory()) {
    throw new Error(`DATA_DIR ("${dataDir}") är inte en mapp.`);
  }

  try {
    await fs.access(realRoot, fsConstants.R_OK | fsConstants.W_OK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `DATA_DIR ("${realRoot}") saknar läs- eller skrivrättigheter (${code ?? 'EACCES'}). Kontrollera user UID:GID i compose.yaml.`,
    );
  }

  const probePath = path.join(
    realRoot,
    `.fovea-probe-${process.pid}-${crypto.randomBytes(6).toString('hex')}`,
  );
  try {
    const handle = await fs.open(probePath, 'wx');
    await handle.close();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `DATA_DIR ("${realRoot}") är inte skrivbar (${code ?? 'okänt fel'}). Kontrollera filsystemets behörigheter och user UID:GID.`,
    );
  } finally {
    await fs.unlink(probePath).catch(() => {});
  }

  return realRoot;
}

export function validateWindowsSafeName(rawName: string | undefined, code: string, label: string): string {
  const raw = rawName ?? '';
  if (raw.endsWith(' ')) {
    throw new HttpError(400, code, `${label} får inte sluta med mellanslag eller punkt.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new HttpError(400, code, `${label} får inte vara tomt.`);
  }
  if (trimmed.endsWith('.') || trimmed.endsWith(' ')) {
    throw new HttpError(400, code, `${label} får inte sluta med mellanslag eller punkt.`);
  }
  if (trimmed.includes('..') || /[<>:"/\\|?*\x00-\x1f]/.test(trimmed)) {
    throw new HttpError(400, code, `${label} innehåller ogiltiga tecken.`);
  }
  if (trimmed.startsWith('.')) {
    throw new HttpError(400, code, `${label} får inte börja med punkt.`);
  }
  const baseUpper = (trimmed.split('.')[0] ?? '').trimEnd().toUpperCase();
  if (WINDOWS_RESERVED_NAMES.has(baseUpper)) {
    throw new HttpError(400, code, `${label} använder ett reserverat systemnamn (${baseUpper}).`);
  }
  return trimmed;
}

/**
 * Validates a relative POSIX-style path from the API and returns clean segments.
 * Rejects absolute paths, traversal (".."), backslashes, null bytes, and hidden segments (starting with ".").
 */
export function parseRelativePath(rawPath: string | undefined, allowEmpty: boolean): string[] {
  const input = rawPath ?? '';
  if (input === '') {
    if (allowEmpty) return [];
    throw new HttpError(400, 'invalid_path', 'Sökväg saknas.');
  }

  if (input.includes('\0') || input.includes('\\')) {
    throw new HttpError(400, 'invalid_path', 'Ogiltiga tecken i sökvägen.');
  }

  if (input.startsWith('/') || /^[a-zA-Z]:/.test(input)) {
    throw new HttpError(403, 'forbidden_path', 'Absoluta sökvägar är inte tillåtna.');
  }

  const segments = input.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new HttpError(403, 'forbidden_path', 'Ogiltig sökväg eller path traversal.');
    }
    if (seg.startsWith('.')) {
      throw new HttpError(403, 'hidden_path', 'Dolda filer och mappar är inte åtkomliga.');
    }
  }

  return segments;
}

export async function resolveExistingPath(
  rootRealPath: string,
  segments: string[],
): Promise<{ absolutePath: string; realPath: string }> {
  const absolutePath =
    segments.length === 0
      ? rootRealPath
      : path.join(rootRealPath, ...segments);

  let realPath: string;
  try {
    realPath = await fs.realpath(absolutePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new HttpError(404, 'not_found', 'Filen eller mappen hittades inte.');
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new HttpError(403, 'forbidden', 'Åtkomst nekad.');
    }
    throw err;
  }

  if (!isWithinRoot(rootRealPath, realPath)) {
    throw new HttpError(403, 'forbidden_path', 'Sökvägen pekar utanför rotmappen.');
  }

  return { absolutePath, realPath };
}

export async function resolveOrAutoCreateParentDir(
  rootRealPath: string,
  dirSegments: string[],
  autoCreateInboxDir = '',
): Promise<string> {
  try {
    const { realPath } = await resolveExistingPath(rootRealPath, dirSegments);
    return realPath;
  } catch (err) {
    if (!(err instanceof HttpError) || err.statusCode !== 404 || !autoCreateInboxDir) {
      throw err;
    }
    const inboxSegments = validateRelativeDirPath(autoCreateInboxDir, 'INBOX_DIR');
    if (inboxSegments.length === 0 || dirSegments.join('/') !== inboxSegments.join('/')) {
      throw err;
    }
    // Verify no existing ancestor is a symlink escaping root or a non-directory before mkdir
    let curAbs = rootRealPath;
    for (const seg of dirSegments) {
      curAbs = path.join(curAbs, seg);
      try {
        const stat = await fs.lstat(curAbs);
        if (stat.isSymbolicLink()) {
          const real = await fs.realpath(curAbs);
          if (!isWithinRoot(rootRealPath, real)) {
            throw new HttpError(403, 'forbidden_path', 'INBOX_DIR pekar utanför rotmappen.');
          }
        } else if (!stat.isDirectory()) {
          throw new HttpError(400, 'not_a_directory', 'Målmappen är inte en giltig mapp.');
        }
      } catch (prefixErr) {
        if (prefixErr instanceof HttpError) throw prefixErr;
        if ((prefixErr as NodeJS.ErrnoException).code === 'ENOENT') {
          break;
        }
        throw prefixErr;
      }
    }

    const targetDirAbs = path.join(rootRealPath, ...dirSegments);
    await fs.mkdir(targetDirAbs, { recursive: true });
    const targetDirReal = await fs.realpath(targetDirAbs);
    if (!isWithinRoot(rootRealPath, targetDirReal)) {
      throw new HttpError(403, 'forbidden_path', 'INBOX_DIR pekar utanför rotmappen.');
    }
    return targetDirReal;
  }
}

export async function writeAtomicUtf8(realPath: string, content: string, mode?: number): Promise<void> {
  const dir = path.dirname(realPath);
  const tmpName = `.fovea-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    await fs.writeFile(
      tmpPath,
      content,
      mode !== undefined ? { encoding: 'utf8', mode } : { encoding: 'utf8' },
    );
    await fs.rename(tmpPath, realPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}
