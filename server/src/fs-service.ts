import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import {
  KANBAN_FILE_NAME,
  defaultKanbanColumns,
  type KanbanCardMetadata,
  type KanbanCardMetadataPatch,
  type KanbanColumn,
  parseCardFrontmatter,
  parseKanbanBoardFile,
  patchCardFrontmatter,
  resolveKanbanCardRef,
  rewriteBoardOrderForRename,
  rewriteCardReferencesForRename,
  serializeNewKanbanBoardFile,
  updateKanbanBoardFile,
} from './kanban.js';
import { getTimeline, resolveOverviewFolder, type TimelineResponse } from './timeline.js';
import { getCards, type CardsResponse } from './cards.js';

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

export interface TreeEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  mtime?: string;
  size?: number;
  isKanban?: boolean;
}

export interface TreeResponse {
  path: string;
  entries: TreeEntry[];
}

export interface FileMeta {
  path: string;
  etag: string;
  mtime: string;
  birthtime?: string;
  size?: number;
}

export interface ImageAssetResponse {
  realPath: string;
  size: number;
  contentType: string;
  isSvg: boolean;
  isPdf?: boolean;
  fileName?: string;
}

export interface FileResponse extends FileMeta {
  name: string;
  content: string;
  readOnly?: boolean;
  encodingWarning?: boolean;
}

export interface IndexResponse {
  dirs: string[];
  files: string[];
  kanbanDirs: string[];
  inboxDir: string;
  assetsDir: string;
  templatesDir: string;
  templatesDirStatus: 'configured' | 'autodetected' | 'missing' | 'none';
}

export interface UploadedAssetResponse {
  path: string;
  name: string;
  mime: string;
  size: number;
}

export interface FolderResponse {
  name: string;
  path: string;
}

export interface MoveRenameResponse extends FileMeta {
  oldPath: string;
  name: string;
  kanbanRefUpdates?: {
    updatedRefs: number;
    failedCards: Array<{ path: string; error: string }>;
  };
}

export interface KanbanCardItem {
  path: string;
  name: string;
  title: string;
  etag: string;
  mtime: string;
  birthtime?: string;
  size: number;
  metadata: KanbanCardMetadata;
  body: string;
  content: string;
  yamlError: string | null;
  readOnly: boolean;
  encodingWarning: boolean;
  tooLargeError?: { size: number; maxBytes: number } | null;
}

export interface KanbanBoardResponse {
  folderPath: string;
  etag: string;
  version: number;
  description?: string;
  columns: KanbanColumn[];
  order: Record<string, string[]>;
  boardError: string | null;
  cards: KanbanCardItem[];
}

export interface KanbanConfigUpdateResponse {
  etag: string;
  description?: string;
  columns: KanbanColumn[];
  order: Record<string, string[]>;
  updatedCards: string[];
  failedCards: Array<{ path: string; error: string }>;
}

export interface KanbanCardDependentsResponse {
  isKanbanCard: boolean;
  dependentPaths: string[];
}

export interface TrashFileResponse {
  trashedPath: string;
  originalPath: string;
  name: string;
}

export interface TrashItem {
  trashPath: string;
  originalPath: string;
  name: string;
  mtime: string;
}

export interface TrashRestoreResponse {
  restoredPath: string;
  name: string;
  renamed: boolean;
}

export interface SearchSnippet {
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchLength: number;
}

export interface ContentSearchFileHit {
  path: string;
  name: string;
  totalMatches: number;
  snippets: SearchSnippet[];
}

export interface ContentSearchResponse {
  query: string;
  hits: ContentSearchFileHit[];
  truncated: boolean;
}

const TRASH_DIR_NAME = '.trash';
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_EXCALIDRAW_FILE_BYTES = 8 * 1024 * 1024;
export const EXCALIDRAW_JSON_EXT = '.excalidraw';
export const EXCALIDRAW_SVG_EXT = '.excalidraw.svg';
export const EXCALIDRAW_EXT = EXCALIDRAW_JSON_EXT;
export type ExcalidrawExt = typeof EXCALIDRAW_JSON_EXT | typeof EXCALIDRAW_SVG_EXT;
const MAX_SEARCH_FILE_BYTES = MAX_TEXT_FILE_BYTES;
const MAX_SEARCH_FILE_HITS = 50;
const SEARCH_CONCURRENCY = 12;
const DEFAULT_SEARCH_MAX_SNIPPETS = 2;
const MIN_SEARCH_MAX_SNIPPETS = 1;
const MAX_SEARCH_MAX_SNIPPETS = 10;
const DEFAULT_SEARCH_CONTEXT_CHARS = 100;
const MIN_SEARCH_CONTEXT_CHARS = 40;
const MAX_SEARCH_CONTEXT_CHARS = 300;
const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024;

export interface SearchContentOptions {
  maxSnippets?: number;
  contextChars?: number;
  assetsDir?: string;
}

function clampSearchInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  const truncated = Math.trunc(value);
  return Math.max(min, Math.min(max, truncated));
}
const GENERIC_IMAGE_STEM_RE = /^(?:|blob|image|paste|pasted[-_ ]?image|screenshot)$/i;

function formatAssetTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function detectImageFormatFromBuffer(
  buf: Buffer,
): { ext: '.png' | '.jpg' | '.gif' | '.webp'; mime: string } | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }

  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  if (buf.length >= 6) {
    const header6 = buf.subarray(0, 6).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return { ext: '.gif', mime: 'image/gif' };
    }
  }

  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }

  return null;
}

export function sanitizeAssetStem(rawFileName: string | undefined): string | null {
  if (!rawFileName) return null;
  const baseName = path.posix.basename(rawFileName.replace(/\\/g, '/')).trim();
  if (!baseName) return null;

  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx === 0) return null;
  const rawStem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  if (GENERIC_IMAGE_STEM_RE.test(rawStem.trim())) {
    return null;
  }

  const normalized = rawStem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 80)
    .replace(/[-_.]+$/g, '');

  return normalized.length > 0 ? normalized : null;
}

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

function formatInboxTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function formatEtag(stat: { mtimeNs: bigint; size: bigint; ino: bigint }): string {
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

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const EDITABLE_TEXT_EXTS = new Set(['.txt', '.json', '.yaml', '.yml', '.csv']);
const READONLY_TEXT_EXTS = new Set(['.log']);
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const LOSSY_UTF8_DECODER = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

export type FileCategory = 'markdown' | 'text' | 'log' | 'image' | 'pdf' | 'excalidraw';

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
  if (ext in IMAGE_MIME_TYPES) return 'image';
  if (ext === '.pdf') return 'pdf';
  return null;
}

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

function getAllowedImageMime(fileName: string): string | null {
  const [, rawExt] = splitFileExt(fileName);
  const ext = rawExt.toLowerCase();
  if (ext === EXCALIDRAW_SVG_EXT) return 'image/svg+xml';
  return IMAGE_MIME_TYPES[ext] ?? null;
}

const DOWNLOAD_MIME_TYPES: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.pdf': 'application/pdf',
  [EXCALIDRAW_JSON_EXT]: 'application/json; charset=utf-8',
  [EXCALIDRAW_SVG_EXT]: 'image/svg+xml',
  ...IMAGE_MIME_TYPES,
};

function getDownloadMime(fileName: string): string {
  const [, rawExt] = splitFileExt(fileName);
  const ext = rawExt.toLowerCase();
  return DOWNLOAD_MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function isMarkdownFile(name: string): boolean {
  return name.toLowerCase().endsWith('.md');
}

function isWithinRoot(rootRealPath: string, candidateRealPath: string): boolean {
  return (
    candidateRealPath === rootRealPath ||
    candidateRealPath.startsWith(rootRealPath + path.sep)
  );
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

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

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

export class FsService {
  readonly rootRealPath: string;
  private readonly pathLocks = new Map<string, Promise<void>>();

  constructor(rootRealPath: string) {
    this.rootRealPath = rootRealPath;
  }

  private async withPathLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.pathLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.pathLocks.set(lockKey, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.pathLocks.get(lockKey) === chained) {
        this.pathLocks.delete(lockKey);
      }
    }
  }

  /**
   * Validates a relative POSIX-style path from the API and returns clean segments.
   * Rejects absolute paths, traversal (".."), backslashes, null bytes, and hidden segments (starting with ".").
   */
  private parseRelativePath(rawPath: string | undefined, allowEmpty: boolean): string[] {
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

  /**
   * Validates a single filename for creating a new Markdown file.
   * Auto-appends ".md" if omitted.
   */
  private normalizeNewFileName(rawName: string | undefined): string {
    const trimmed = validateWindowsSafeName(rawName, 'invalid_filename', 'Filnamnet');
    if (isMarkdownFile(trimmed)) {
      const stem = validateWindowsSafeName(trimmed.slice(0, -3), 'invalid_filename', 'Filnamnet');
      return `${stem}${trimmed.slice(-3)}`;
    }
    return `${trimmed}.md`;
  }

  private async resolveExistingPath(
    segments: string[],
  ): Promise<{ absolutePath: string; realPath: string }> {
    const absolutePath =
      segments.length === 0
        ? this.rootRealPath
        : path.join(this.rootRealPath, ...segments);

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

    if (!isWithinRoot(this.rootRealPath, realPath)) {
      throw new HttpError(403, 'forbidden_path', 'Sökvägen pekar utanför rotmappen.');
    }

    return { absolutePath, realPath };
  }

  private async hasMarkdownFilesRecursive(
    dirReal: string,
    visitedDirs = new Set<string>(),
  ): Promise<boolean> {
    if (visitedDirs.has(dirReal)) return false;
    visitedDirs.add(dirReal);

    let entries;
    try {
      entries = await fs.readdir(dirReal, { withFileTypes: true });
    } catch {
      return false;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const abs = path.join(dirReal, entry.name);
      let real: string;
      try {
        real = await fs.realpath(abs);
      } catch {
        continue;
      }
      if (!isWithinRoot(this.rootRealPath, real)) continue;

      let stat;
      try {
        stat = await fs.stat(real);
      } catch {
        continue;
      }

      if (stat.isFile() && isMarkdownFile(entry.name)) {
        return true;
      }
      if (stat.isDirectory()) {
        if (await this.hasMarkdownFilesRecursive(real, visitedDirs)) {
          return true;
        }
      }
    }
    return false;
  }

  async listDirectory(rawPath = '', assetsDir = 'attachments'): Promise<TreeResponse> {
    const segments = this.parseRelativePath(rawPath, true);
    const { realPath } = await this.resolveExistingPath(segments);
    const normalizedAssetsDir = validateRelativeDirPath(assetsDir || 'attachments', 'ASSETS_DIR').join(
      '/',
    );

    const dirStat = await fs.stat(realPath);
    if (!dirStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
    }

    const dirEntries = await fs.readdir(realPath, { withFileTypes: true });
    const entries: TreeEntry[] = [];

    for (const entry of dirEntries) {
      if (entry.name.startsWith('.')) continue;

      const entryAbsPath = path.join(realPath, entry.name);
      let entryRealPath: string;
      try {
        entryRealPath = await fs.realpath(entryAbsPath);
      } catch {
        // Broken symlink or unreadable entry — skip
        continue;
      }

      if (!isWithinRoot(this.rootRealPath, entryRealPath)) {
        // Symlink pointing outside root — hide from listing
        continue;
      }

      let entryStat;
      try {
        entryStat = await fs.stat(entryRealPath, { bigint: true });
      } catch {
        continue;
      }

      const relPath = [...segments, entry.name].join('/');
      const realRelPath = path.relative(this.rootRealPath, entryRealPath).split(path.sep).join('/');
      const insideAssets =
        isInsideAssetsDir(relPath, normalizedAssetsDir) ||
        isInsideAssetsDir(realRelPath, normalizedAssetsDir);

      if (entryStat.isDirectory()) {
        if (insideAssets) {
          const hasMd = await this.hasMarkdownFilesRecursive(entryRealPath);
          if (!hasMd) continue;
        }
        const isKanban = !insideAssets && (await this.isKanbanDirReal(entryRealPath));
        entries.push({
          name: entry.name,
          path: relPath,
          type: 'dir',
          ...(isKanban ? { isKanban: true } : {}),
        });
      } else if (
        entryStat.isFile() &&
        (insideAssets ? isMarkdownFile(entry.name) : isAllowedFile(entry.name))
      ) {
        entries.push({
          name: entry.name,
          path: relPath,
          type: 'file',
          mtime: formatMtime(entryStat),
          size: Number(entryStat.size),
        });
      }
    }

    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      if (a.type === 'file') {
        const aMd = isMarkdownFile(a.name);
        const bMd = isMarkdownFile(b.name);
        if (aMd !== bMd) return aMd ? -1 : 1;
      }
      return a.name.localeCompare(b.name, 'sv', { numeric: true, sensitivity: 'base' });
    });

    return {
      path: segments.join('/'),
      entries,
    };
  }

  async readFile(rawPath: string): Promise<FileResponse> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    const category = getFileCategory(fileName);
    if (
      category !== 'markdown' &&
      category !== 'text' &&
      category !== 'log' &&
      category !== 'excalidraw'
    ) {
      throw new HttpError(
        400,
        'unsupported_file_type',
        'Endast .md, skisser (.excalidraw, .excalidraw.svg) och tillåtna textfiler kan öppnas.',
      );
    }

    const { realPath } = await this.resolveExistingPath(segments);
    const stat = await fs.stat(realPath, { bigint: true });
    if (!stat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    const size = Number(stat.size);
    if (category === 'excalidraw' && size > MAX_EXCALIDRAW_FILE_BYTES) {
      throw new HttpError(
        413,
        'file_too_large',
        'Skissfilen är större än 8 MiB och kan inte öppnas i editorn.',
        {
          size,
          maxBytes: MAX_EXCALIDRAW_FILE_BYTES,
          path: segments.join('/'),
          name: fileName,
          etag: formatEtag(stat),
          mtime: formatMtime(stat),
          birthtime: formatBirthtime(stat),
        },
      );
    }
    if (category !== 'markdown' && category !== 'excalidraw' && size > MAX_TEXT_FILE_BYTES) {
      throw new HttpError(
        413,
        'file_too_large',
        'Textfilen är större än 2 MiB och kan inte öppnas i editorn.',
        {
          size,
          maxBytes: MAX_TEXT_FILE_BYTES,
          path: segments.join('/'),
          name: fileName,
          etag: formatEtag(stat),
          mtime: formatMtime(stat),
          birthtime: formatBirthtime(stat),
        },
      );
    }

    const buf = await fs.readFile(realPath);
    let content: string;
    let encodingWarning = false;
    try {
      content = STRICT_UTF8_DECODER.decode(buf);
    } catch {
      content = LOSSY_UTF8_DECODER.decode(buf);
      encodingWarning = true;
    }

    return {
      path: segments.join('/'),
      name: fileName,
      content,
      etag: formatEtag(stat),
      mtime: formatMtime(stat),
      birthtime: formatBirthtime(stat),
      size,
      readOnly: category === 'log' || encodingWarning,
      encodingWarning,
    };
  }

  async getFileMeta(rawPath: string): Promise<FileMeta> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    if (!isAllowedFile(fileName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Filtypen stöds inte.');
    }

    const { realPath } = await this.resolveExistingPath(segments);
    const stat = await fs.stat(realPath, { bigint: true });
    if (!stat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    return {
      path: segments.join('/'),
      etag: formatEtag(stat),
      mtime: formatMtime(stat),
      birthtime: formatBirthtime(stat),
      size: Number(stat.size),
    };
  }

  private async resolveOrAutoCreateParentDir(
    dirSegments: string[],
    autoCreateInboxDir = '',
  ): Promise<string> {
    try {
      const { realPath } = await this.resolveExistingPath(dirSegments);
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
      let curAbs = this.rootRealPath;
      for (const seg of dirSegments) {
        curAbs = path.join(curAbs, seg);
        try {
          const stat = await fs.lstat(curAbs);
          if (stat.isSymbolicLink()) {
            const real = await fs.realpath(curAbs);
            if (!isWithinRoot(this.rootRealPath, real)) {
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

      const targetDirAbs = path.join(this.rootRealPath, ...dirSegments);
      await fs.mkdir(targetDirAbs, { recursive: true });
      const targetDirReal = await fs.realpath(targetDirAbs);
      if (!isWithinRoot(this.rootRealPath, targetDirReal)) {
        throw new HttpError(403, 'forbidden_path', 'INBOX_DIR pekar utanför rotmappen.');
      }
      return targetDirReal;
    }
  }

  async createFile(
    rawDir = '',
    rawName = '',
    content = '',
    autoCreateInboxDir = '',
  ): Promise<FileResponse> {
    const dirSegments = this.parseRelativePath(rawDir, true);
    const fileName = this.normalizeNewFileName(rawName);
    const parentRealPath = await this.resolveOrAutoCreateParentDir(dirSegments, autoCreateInboxDir);

    const parentStat = await fs.stat(parentRealPath);
    if (!parentStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Målmappen är inte en giltig mapp.');
    }

    const targetPath = path.join(parentRealPath, fileName);

    // Check if an entry already exists (including broken symlinks)
    try {
      await fs.lstat(targetPath);
      throw new HttpError(409, 'already_exists', `Filen "${fileName}" finns redan.`);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    try {
      if (!content) {
        await fs.writeFile(targetPath, '', { flag: 'wx' });
      } else {
        const tmpName = `.fovea-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
        const tmpPath = path.join(parentRealPath, tmpName);
        const temporary = await fs.open(tmpPath, 'wx');
        try {
          try {
            await temporary.writeFile(content, 'utf8');
          } finally {
            await temporary.close();
          }
          // Publish the complete file without replacing a concurrent create.
          try {
            await fs.link(tmpPath, targetPath);
          } catch (error) {
            if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code ?? '')) {
              throw error;
            }
            await fs.writeFile(targetPath, content, { encoding: 'utf8', flag: 'wx' });
          }
        } finally {
          await fs.unlink(tmpPath).catch(() => {});
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new HttpError(409, 'already_exists', `Filen "${fileName}" finns redan.`);
      }
      throw err;
    }

    const stat = await fs.stat(targetPath, { bigint: true });
    const relPath = [...dirSegments, fileName].join('/');
    return {
      path: relPath,
      name: fileName,
      content,
      etag: formatEtag(stat),
      mtime: formatMtime(stat),
      birthtime: formatBirthtime(stat),
    };
  }

  async saveFile(
    rawPath: string,
    content: string,
    expectedEtag: string | undefined,
    force = false,
  ): Promise<FileMeta> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    const category = getFileCategory(fileName);
    if (category === 'log') {
      throw new HttpError(
        403,
        'read_only_file',
        'Loggfiler (.log) öppnas alltid i läsläge och kan inte ändras.',
      );
    }
    if (category !== 'markdown' && category !== 'text' && category !== 'excalidraw') {
      throw new HttpError(
        400,
        'unsupported_file_type',
        'Endast Markdown-, skiss- och redigerbara textfiler kan sparas.',
      );
    }
    if (category === 'excalidraw') {
      const byteSize = Buffer.byteLength(content, 'utf8');
      if (byteSize > MAX_EXCALIDRAW_FILE_BYTES) {
        throw new HttpError(
          413,
          'file_too_large',
          'Skissfilen överskrider gränsen på 8 MiB och kunde inte sparas.',
          {
            size: byteSize,
            maxBytes: MAX_EXCALIDRAW_FILE_BYTES,
          },
        );
      }
    }

    if (!force && (!expectedEtag || typeof expectedEtag !== 'string')) {
      throw new HttpError(
        400,
        'missing_etag',
        'Versionsmarkör (etag) krävs vid sparning.',
      );
    }

    // Must already exist on disk — never silently recreate a deleted/moved file!
    const { realPath } = await this.resolveExistingPath(segments);
    const existingStat = await fs.stat(realPath, { bigint: true });
    if (!existingStat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    // Never overwrite a non-UTF-8 file from the plain-text editor
    const existingBytes = await fs.readFile(realPath);
    try {
      STRICT_UTF8_DECODER.decode(existingBytes);
    } catch {
      throw new HttpError(
        403,
        'invalid_utf8_readonly',
        'Filen på disk är inte kodad i UTF-8 och är låst i läsläge för att undvika dataförlust.',
      );
    }

    const currentEtag = formatEtag(existingStat);
    if (!force && currentEtag !== expectedEtag) {
      throw new HttpError(
        409,
        'conflict',
        'Filen har ändrats på disk sedan du öppnade den.',
        {
          currentEtag,
          mtime: formatMtime(existingStat),
        },
      );
    }

    // Atomic write: hidden temp file in the SAME directory + rename
    const dir = path.dirname(realPath);
    const tmpName = `.fovea-tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    const tmpPath = path.join(dir, tmpName);
    const mode = Number(existingStat.mode & 0o777n);

    try {
      await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode });
      await fs.rename(tmpPath, realPath);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }

    const newStat = await fs.stat(realPath, { bigint: true });
    return {
      path: segments.join('/'),
      etag: formatEtag(newStat),
      mtime: formatMtime(newStat),
      birthtime: formatBirthtime(newStat),
      size: Number(newStat.size),
    };
  }

  /**
   * Recursively lists all visible subdirectories and .md files under rootRealPath.
   * Skips hidden entries ("."), non-.md files, broken symlinks, symlinks escaping root, and symlink cycles.
   */
  private async resolveTemplatesDir(configured: string): Promise<
    Pick<IndexResponse, 'templatesDir' | 'templatesDirStatus'>
  > {
    const segments = validateRelativeDirPath(configured, 'TEMPLATES_DIR');
    if (segments.length) {
      const templatesDir = segments.join('/');
      const realDir = await this.resolveExistingPath(segments)
        .then(async ({ realPath }) =>
          realPath !== this.rootRealPath && (await fs.stat(realPath)).isDirectory() ? realPath : null,
        )
        .catch(() => null);
      if (!realDir) return { templatesDir, templatesDirStatus: 'missing' };
      const diskPath = path.relative(this.rootRealPath, realDir).split(path.sep).join('/');
      return {
        templatesDir: diskPath.toLowerCase() === templatesDir.toLowerCase() ? diskPath : templatesDir,
        templatesDirStatus: 'configured',
      };
    }

    const entries = await fs.readdir(this.rootRealPath, { withFileTypes: true }).catch(() => []);
    const candidates = entries
      .filter((entry) => entry.isDirectory() && entry.name.toLowerCase() === 'templates')
      .map((entry) => entry.name)
      .sort();
    const templatesDir = ['Templates', 'templates'].find((name) => candidates.includes(name))
      ?? candidates[0] ?? '';
    return { templatesDir, templatesDirStatus: templatesDir ? 'autodetected' : 'none' };
  }

  async listIndex(inboxDir = '', assetsDir = 'attachments', templatesDir = ''): Promise<IndexResponse> {
    const templates = await this.resolveTemplatesDir(templatesDir);
    const dirs: string[] = [];
    const files: string[] = [];
    const kanbanDirs: string[] = [];
    const visitedRealDirs = new Set<string>([this.rootRealPath]);
    const normalizedAssetsDir = validateRelativeDirPath(assetsDir || 'attachments', 'ASSETS_DIR').join(
      '/',
    );

    const walk = async (currentRealDir: string, relSegments: string[]): Promise<void> => {
      let dirEntries;
      try {
        dirEntries = await fs.readdir(currentRealDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of dirEntries) {
        if (entry.name.startsWith('.')) continue;

        const entryAbsPath = path.join(currentRealDir, entry.name);
        let entryRealPath: string;
        try {
          entryRealPath = await fs.realpath(entryAbsPath);
        } catch {
          continue;
        }

        if (!isWithinRoot(this.rootRealPath, entryRealPath)) {
          continue;
        }

        let entryStat;
        try {
          entryStat = await fs.stat(entryRealPath);
        } catch {
          continue;
        }

        const nextSegments = [...relSegments, entry.name];
        const relPath = nextSegments.join('/');
        const realRelPath = path
          .relative(this.rootRealPath, entryRealPath)
          .split(path.sep)
          .join('/');
        const insideAssets =
          isInsideAssetsDir(relPath, normalizedAssetsDir) ||
          isInsideAssetsDir(realRelPath, normalizedAssetsDir);

        if (entryStat.isDirectory()) {
          if (visitedRealDirs.has(entryRealPath)) continue;
          visitedRealDirs.add(entryRealPath);
          if (!insideAssets || (await this.hasMarkdownFilesRecursive(entryRealPath))) {
            dirs.push(relPath);
          }
          if (!insideAssets && (await this.isKanbanDirReal(entryRealPath))) {
            kanbanDirs.push(relPath);
          }
          await walk(entryRealPath, nextSegments);
        } else if (
          entryStat.isFile() &&
          (insideAssets ? isMarkdownFile(entry.name) : isAllowedFile(entry.name))
        ) {
          files.push(relPath);
        }
      }
    };

    await walk(this.rootRealPath, []);

    let visibleDirs = dirs;
    let visibleKanbanDirs = kanbanDirs;
    if (normalizedAssetsDir) {
      const hasMarkdownInAssets = files.some((f) => f.startsWith(`${normalizedAssetsDir}/`));
      if (!hasMarkdownInAssets) {
        visibleDirs = dirs.filter(
          (d) => d !== normalizedAssetsDir && !d.startsWith(`${normalizedAssetsDir}/`),
        );
      }
      visibleKanbanDirs = kanbanDirs.filter(
        (d) => d !== normalizedAssetsDir && !d.startsWith(`${normalizedAssetsDir}/`),
      );
    }

    const cmp = (a: string, b: string) =>
      a.localeCompare(b, 'sv', { numeric: true, sensitivity: 'base' });
    visibleDirs.sort(cmp);
    visibleKanbanDirs.sort(cmp);
    files.sort(cmp);

    return {
      dirs: visibleDirs,
      files,
      kanbanDirs: visibleKanbanDirs,
      inboxDir,
      assetsDir: normalizedAssetsDir,
      ...templates,
    };
  }

  async getTimeline(
    rawPath: string,
    assetsDir = 'attachments',
    templatesDir = '',
  ): Promise<TimelineResponse> {
    return getTimeline(this.rootRealPath, rawPath, assetsDir, () => this.resolveTemplatesDir(templatesDir));
  }

  async getCards(rawPath: string, assetsDir = 'attachments', templatesDir = ''): Promise<CardsResponse> {
    return getCards(this.rootRealPath, rawPath, assetsDir, () => this.resolveTemplatesDir(templatesDir));
  }

  async createFolder(
    rawParentDir = '',
    rawName = '',
    autoCreateInboxDir = '',
  ): Promise<FolderResponse> {
    const parentSegments = this.parseRelativePath(rawParentDir, true);
    const trimmed = validateWindowsSafeName(rawName, 'invalid_folder_name', 'Mappnamnet');

    const parentRealPath = await this.resolveOrAutoCreateParentDir(
      parentSegments,
      autoCreateInboxDir,
    );
    const parentStat = await fs.stat(parentRealPath);
    if (!parentStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Överordnad sökväg är inte en mapp.');
    }

    const targetPath = path.join(parentRealPath, trimmed);
    try {
      await fs.lstat(targetPath);
      throw new HttpError(409, 'already_exists', `Mappen "${trimmed}" finns redan.`);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    try {
      await fs.mkdir(targetPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new HttpError(409, 'already_exists', `Mappen "${trimmed}" finns redan.`);
      }
      throw err;
    }

    return {
      name: trimmed,
      path: [...parentSegments, trimmed].join('/'),
    };
  }

  private normalizeRenamedFileName(oldName: string, rawNewName: string | undefined): string {
    const trimmed = validateWindowsSafeName(rawNewName, 'invalid_filename', 'Filnamnet');

    const [, oldExt] = splitFileExt(oldName);

    if (isMarkdownFile(oldName)) {
      if (trimmed.toLowerCase().endsWith('.md')) {
        const stem = validateWindowsSafeName(trimmed.slice(0, -3), 'invalid_filename', 'Filnamnet');
        return `${stem}${oldExt || '.md'}`;
      }
      const [, typedExtRaw] = splitFileExt(trimmed);
      const typedExt = typedExtRaw.toLowerCase();
      if (typedExt && typedExt !== '.md' && getFileCategory(trimmed) !== null) {
        throw new HttpError(
          400,
          'extension_change_forbidden',
          'Filändelsen är låst och kan inte ändras.',
        );
      }
      return `${trimmed}${oldExt || '.md'}`;
    }

    const [, typedExt] = splitFileExt(trimmed);
    if (oldExt && typedExt.toLowerCase() === oldExt.toLowerCase()) {
      if (trimmed.length <= oldExt.length) {
        throw new HttpError(400, 'invalid_filename', 'Filnamnet saknar namn före filändelsen.');
      }
      const stem = validateWindowsSafeName(
        trimmed.slice(0, trimmed.length - oldExt.length),
        'invalid_filename',
        'Filnamnet',
      );
      return `${stem}${oldExt}`;
    }

    if (typedExt) {
      throw new HttpError(
        400,
        'extension_change_forbidden',
        'Filändelsen är låst och kan inte ändras.',
      );
    }

    return `${trimmed}${oldExt}`;
  }

  async renameFile(rawPath: string, rawNewName: string): Promise<MoveRenameResponse> {
    const segments = this.parseRelativePath(rawPath, false);
    const oldName = segments[segments.length - 1];
    if (!isAllowedFile(oldName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte döpas om.');
    }

    const newName = this.normalizeRenamedFileName(oldName, rawNewName);
    const { realPath: sourceRealPath } = await this.resolveExistingPath(segments);
    const sourceStat = await fs.stat(sourceRealPath, { bigint: true });
    if (!sourceStat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    const parentSegments = segments.slice(0, -1);
    const oldPath = segments.join('/');
    const newPath = [...parentSegments, newName].join('/');

    if (newName === oldName) {
      return {
        oldPath,
        path: newPath,
        name: newName,
        etag: formatEtag(sourceStat),
        mtime: formatMtime(sourceStat),
        birthtime: formatBirthtime(sourceStat),
        size: Number(sourceStat.size),
      };
    }

    const parentRealPath = path.dirname(sourceRealPath);
    const isKanbanMdRename =
      parentSegments.length > 0 &&
      isMarkdownFile(oldName) &&
      (await this.isKanbanDirReal(parentRealPath));
    const directMdBeforeRename = isKanbanMdRename
      ? (await this.listDirectMarkdownEntries(parentRealPath, parentSegments)).map(
          (entry) => entry.name,
        )
      : [];

    const targetPath = path.join(parentRealPath, newName);
    const isCaseOnlyRename =
      oldName.normalize('NFC').toLowerCase() === newName.normalize('NFC').toLowerCase();

    try {
      const targetLstat = await fs.lstat(targetPath, { bigint: true });
      if (!isCaseOnlyRename || targetLstat.ino !== sourceStat.ino) {
        throw new HttpError(409, 'already_exists', `Det finns redan en fil som heter "${newName}".`);
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    await fs.rename(sourceRealPath, targetPath);
    const updatedStat = await fs.stat(targetPath, { bigint: true });

    let kanbanRefUpdates:
      | { updatedRefs: number; failedCards: Array<{ path: string; error: string }> }
      | undefined;
    if (isKanbanMdRename) {
      kanbanRefUpdates = await this.updateKanbanReferencesAfterRename(
        parentSegments,
        parentRealPath,
        oldName,
        newName,
        directMdBeforeRename,
      );
    }

    return {
      oldPath,
      path: newPath,
      name: newName,
      etag: formatEtag(updatedStat),
      mtime: formatMtime(updatedStat),
      birthtime: formatBirthtime(updatedStat),
      size: Number(updatedStat.size),
      ...(kanbanRefUpdates ? { kanbanRefUpdates } : {}),
    };
  }

  async moveFile(rawPath: string, rawTargetDir = ''): Promise<MoveRenameResponse> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    if (!isAllowedFile(fileName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte flyttas.');
    }

    const targetDirSegments = this.parseRelativePath(rawTargetDir, true);
    const { realPath: sourceRealPath } = await this.resolveExistingPath(segments);
    const sourceStat = await fs.stat(sourceRealPath, { bigint: true });
    if (!sourceStat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    const { realPath: targetDirRealPath } = await this.resolveExistingPath(targetDirSegments);
    const targetDirStat = await fs.stat(targetDirRealPath);
    if (!targetDirStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Målsökvägen är inte en mapp.');
    }

    const oldPath = segments.join('/');
    const newPath = [...targetDirSegments, fileName].join('/');
    const targetPath = path.join(targetDirRealPath, fileName);

    if (path.dirname(sourceRealPath) === targetDirRealPath) {
      return {
        oldPath,
        path: newPath,
        name: fileName,
        etag: formatEtag(sourceStat),
        mtime: formatMtime(sourceStat),
        birthtime: formatBirthtime(sourceStat),
      };
    }

    try {
      await fs.lstat(targetPath);
      throw new HttpError(
        409,
        'already_exists',
        `Filen "${fileName}" finns redan i målmappen.`,
      );
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    await fs.rename(sourceRealPath, targetPath);
    const updatedStat = await fs.stat(targetPath, { bigint: true });

    return {
      oldPath,
      path: newPath,
      name: fileName,
      etag: formatEtag(updatedStat),
      mtime: formatMtime(updatedStat),
      birthtime: formatBirthtime(updatedStat),
    };
  }

  async createInboxFile(
    inboxDir: string,
    content: string,
    now = new Date(),
  ): Promise<FileResponse> {
    const dirSegments = validateRelativeDirPath(inboxDir, 'INBOX_DIR');
    return this.writeInboxFile(dirSegments.join('/'), content, async () => {
      const targetDirAbs =
        dirSegments.length === 0
          ? this.rootRealPath
          : path.join(this.rootRealPath, ...dirSegments);

      // Ensure INBOX_DIR exists (create recursively if missing) and verify realpath stays inside root
      if (dirSegments.length > 0) {
        await fs.mkdir(targetDirAbs, { recursive: true });
      }
      const targetDirReal = await fs.realpath(targetDirAbs);
      if (!isWithinRoot(this.rootRealPath, targetDirReal)) {
        throw new HttpError(403, 'forbidden_path', 'INBOX_DIR pekar utanför rotmappen.');
      }
      return targetDirReal;
    }, now);
  }

  async createTargetedInboxFile(
    dir: string, content: string, assetsDir: string, templatesDir: string,
  ): Promise<FileResponse> {
    return this.writeInboxFile(dir, content, async () => {
      const { realFolder } = await resolveOverviewFolder(
        this.rootRealPath, dir, assetsDir, () => this.resolveTemplatesDir(templatesDir), true,
        () => new HttpError(403, 'forbidden_inbox_folder', 'Ett utkast kan inte sparas i mappen.'),
      );
      return realFolder;
    });
  }

  private async writeInboxFile(
    dir: string,
    content: string,
    resolveTarget: () => Promise<string>,
    now = new Date(),
  ): Promise<FileResponse> {
    if (!content || content.length === 0) {
      throw new HttpError(400, 'empty_content', 'Skriv minst ett tecken innan snabb-inboxfilen skapas.');
    }

    const targetDirReal = await resolveTarget();
    const baseName = formatInboxTimestamp(now);
    let fileName = `${baseName}.md`;
    let targetPath = path.join(targetDirReal, fileName);
    let suffix = 1;

    // Exclusive create with -2, -3... on collision
    while (true) {
      let handle;
      try {
        handle = await fs.open(targetPath, 'wx');
        await handle.writeFile(content, 'utf8');
        await handle.close();
        break;
      } catch (err) {
        await handle?.close().catch(() => {});
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          suffix += 1;
          fileName = `${baseName}-${suffix}.md`;
          targetPath = path.join(targetDirReal, fileName);
          if (suffix > 999) {
            throw new HttpError(500, 'inbox_collision', 'Kunde inte hitta ledigt filnamn i inboxen.');
          }
          continue;
        }
        throw err;
      }
    }

    const stat = await fs.stat(targetPath, { bigint: true });
    const relPath = dir ? `${dir}/${fileName}` : fileName;
    return {
      path: relPath,
      name: fileName,
      content,
      etag: formatEtag(stat),
      mtime: formatMtime(stat),
      birthtime: formatBirthtime(stat),
    };
  }

  private stripExcalidrawSuffixes(raw: string, alsoStripSvg = false): string {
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

  async createExcalidraw(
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

    const dirSegments = this.parseRelativePath(rawDir, true);
    const parentRealPath = await this.resolveOrAutoCreateParentDir(dirSegments, autoCreateInboxDir);
    const parentStat = await fs.stat(parentRealPath);
    if (!parentStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Målmappen är inte en giltig mapp.');
    }

    let stem = (name ?? baseName ?? '').trim();
    // The creation dialog supplies name; copies still use baseName and can get a numbered suffix.
    const hasExactName = name !== undefined && stem.length > 0;
    if (hasExactName) {
      stem = this.stripExcalidrawSuffixes(stem, false);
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
      stem = this.stripExcalidrawSuffixes(stem, true);
      if (!stem || stem.startsWith('.')) {
        throw new HttpError(400, 'invalid_filename', 'Filnamnet får inte vara tomt eller börja med punkt.');
      }
      stem = validateWindowsSafeName(stem, 'invalid_filename', 'Filnamnet');
    } else {
      stem = `Skiss-${formatInboxTimestamp(now)}`;
    }

    const effectiveContent = content !== undefined && content.length > 0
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

  /**
   * Read-only image asset lookup within rootRealPath.
   * Applies the same traversal, hidden-segment, and symlink-containment checks as the file API,
   * and restricts responses strictly to whitelisted image extensions.
   */
  async readImageAsset(
    rawPath: string,
    rawFromDir = '',
    options: { download?: boolean } = {},
  ): Promise<ImageAssetResponse> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    const download = Boolean(options.download);
    const category = getFileCategory(fileName);

    let contentType: string;
    if (download) {
      if (!isAllowedFile(fileName)) {
        throw new HttpError(403, 'unsupported_asset_type', 'Filtypen tillåts inte för nedladdning.');
      }
      contentType = getDownloadMime(fileName);
    } else if (category === 'pdf') {
      contentType = 'application/pdf';
    } else {
      const imageMime = getAllowedImageMime(fileName);
      if (!imageMime) {
        throw new HttpError(
          403,
          'unsupported_asset_type',
          'Endast tillåtna bildformat (png, jpg, jpeg, gif, webp, svg) och PDF kan visas.',
        );
      }
      contentType = imageMime;
    }

    const fromSegments = rawFromDir ? this.parseRelativePath(rawFromDir, true) : [];

    // Try: 1) relative to fromDir (if provided), 2) relative to root, 3) recursive basename search for image wikilinks (single segment)
    const candidates: string[][] = [];
    if (fromSegments.length > 0) {
      candidates.push([...fromSegments, ...segments]);
    }
    candidates.push(segments);

    let resolvedRealPath: string | null = null;
    let resolvedSize = 0;
    for (const candidate of candidates) {
      try {
        const { realPath } = await this.resolveExistingPath(candidate);
        const stat = await fs.stat(realPath);
        if (stat.isFile()) {
          resolvedRealPath = realPath;
          resolvedSize = stat.size;
          break;
        }
      } catch (err) {
        if (err instanceof HttpError && err.statusCode === 404) {
          continue;
        }
        throw err;
      }
    }

    if (!resolvedRealPath && segments.length === 1 && !download && category === 'image') {
      resolvedRealPath = await this.findImageByName(fileName);
      if (resolvedRealPath) {
        const stat = await fs.stat(resolvedRealPath);
        resolvedSize = stat.size;
      }
    }

    if (!resolvedRealPath) {
      throw new HttpError(404, 'not_found', 'Filen hittades inte.');
    }

    if (!download) {
      if (category === 'pdf' && resolvedSize > MAX_PDF_FILE_BYTES) {
        throw new HttpError(
          413,
          'file_too_large',
          'PDF-filen är större än 50 MiB och kan inte visas i appen.',
          { size: resolvedSize, maxBytes: MAX_PDF_FILE_BYTES },
        );
      }
      if ((category === 'image' || category === 'excalidraw') && resolvedSize > MAX_IMAGE_FILE_BYTES) {
        throw new HttpError(
          413,
          'file_too_large',
          'Bilden är större än 25 MiB och kan inte visas i appen.',
          { size: resolvedSize, maxBytes: MAX_IMAGE_FILE_BYTES },
        );
      }
    }

    if (!download && category === 'pdf') {
      await this.validatePdfFileHeadTail(resolvedRealPath, resolvedSize);
    }

    return {
      realPath: resolvedRealPath,
      size: resolvedSize,
      contentType,
      isSvg: contentType === 'image/svg+xml',
      isPdf: contentType === 'application/pdf',
      fileName: path.basename(resolvedRealPath),
    };
  }

  private async validatePdfFileHeadTail(realPath: string, size: number): Promise<void> {
    if (size < 10) {
      throw new HttpError(
        422,
        'invalid_pdf',
        'PDF-filen är trasig eller ofullständig och kan inte förhandsvisas.',
        { size },
      );
    }
    const handle = await fs.open(realPath, 'r');
    try {
      const headBuf = Buffer.alloc(5);
      const { bytesRead: headRead } = await handle.read(headBuf, 0, 5, 0);
      if (headRead < 5 || headBuf.toString('latin1') !== '%PDF-') {
        throw new HttpError(
          422,
          'invalid_pdf',
          'PDF-filen är trasig eller ofullständig och kan inte förhandsvisas.',
          { size },
        );
      }
      const tailLen = Math.min(size, 1024);
      const tailBuf = Buffer.alloc(tailLen);
      await handle.read(tailBuf, 0, tailLen, size - tailLen);
      if (!tailBuf.toString('latin1').includes('%%EOF')) {
        throw new HttpError(
          422,
          'invalid_pdf',
          'PDF-filen är trasig eller ofullständig och kan inte förhandsvisas.',
          { size },
        );
      }
    } finally {
      await handle.close();
    }
  }

  private async findImageByName(targetName: string): Promise<string | null> {
    const lowerTarget = targetName.toLowerCase();
    const visitedDirs = new Set<string>([this.rootRealPath]);

    const walk = async (dirReal: string): Promise<string | null> => {
      let entries;
      try {
        entries = await fs.readdir(dirReal, { withFileTypes: true });
      } catch {
        return null;
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const abs = path.join(dirReal, entry.name);
        let real: string;
        try {
          real = await fs.realpath(abs);
        } catch {
          continue;
        }
        if (!isWithinRoot(this.rootRealPath, real)) continue;

        let stat;
        try {
          stat = await fs.stat(real);
        } catch {
          continue;
        }

        if (stat.isFile() && entry.name.toLowerCase() === lowerTarget) {
          return real;
        }
        if (stat.isDirectory() && !visitedDirs.has(real)) {
          visitedDirs.add(real);
          const found = await walk(real);
          if (found) return found;
        }
      }
      return null;
    };

    return walk(this.rootRealPath);
  }

  private async ensureTrashRoot(createIfMissing: boolean): Promise<string | null> {
    const trashAbs = path.join(this.rootRealPath, TRASH_DIR_NAME);
    let stat;
    try {
      stat = await fs.lstat(trashAbs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        if (!createIfMissing) return null;
        await fs.mkdir(trashAbs, { recursive: true });
        const createdReal = await fs.realpath(trashAbs);
        if (!isWithinRoot(this.rootRealPath, createdReal)) {
          throw new HttpError(403, 'forbidden_path', 'Papperskorgen pekar utanför rotmappen.');
        }
        return createdReal;
      }
      throw err;
    }

    if (stat.isSymbolicLink()) {
      const real = await fs.realpath(trashAbs);
      if (!isWithinRoot(this.rootRealPath, real)) {
        throw new HttpError(403, 'forbidden_path', 'Papperskorgen pekar utanför rotmappen.');
      }
      const targetStat = await fs.stat(real);
      if (!targetStat.isDirectory()) {
        throw new HttpError(400, 'not_a_directory', '.trash är inte en giltig mapp.');
      }
      return real;
    }

    if (!stat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', '.trash är inte en giltig mapp.');
    }

    return trashAbs;
  }

  private async pickUniquePath(dirReal: string, desiredName: string, style: 'trash' | 'restore', language = 'en'): Promise<{ fileName: string; fullPath: string; renamed: boolean }> {
    const ext = path.extname(desiredName);
    const base = ext ? desiredName.slice(0, -ext.length) : desiredName;

    const exists = async (candidate: string): Promise<boolean> => {
      try {
        await fs.lstat(candidate);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw err;
      }
    };

    const firstPath = path.join(dirReal, desiredName);
    if (!(await exists(firstPath))) {
      return { fileName: desiredName, fullPath: firstPath, renamed: false };
    }

    const suffix = language === 'sv' ? 'återställd' : 'restored';
    for (let i = 2; i <= 9999; i++) {
      const candidateName =
        style === 'trash'
          ? `${base}-${i}${ext}`
          : i === 2
            ? `${base} (${suffix})${ext}`
            : `${base} (${suffix} ${i - 1})${ext}`;
      const candidatePath = path.join(dirReal, candidateName);
      if (!(await exists(candidatePath))) {
        return { fileName: candidateName, fullPath: candidatePath, renamed: true };
      }
    }

    throw new HttpError(409, 'collision', 'Kunde inte hitta ett ledigt filnamn.');
  }

  async trashFile(rawPath: string): Promise<TrashFileResponse> {
    const segments = this.parseRelativePath(rawPath, false);
    const fileName = segments[segments.length - 1];
    if (!isAllowedFile(fileName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte flyttas till papperskorgen.');
    }

    const { realPath: sourceRealPath } = await this.resolveExistingPath(segments);
    const stat = await fs.stat(sourceRealPath);
    if (!stat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
    }

    const trashRoot = (await this.ensureTrashRoot(true))!;
    const parentSegments = segments.slice(0, -1);
    const destDirAbs =
      parentSegments.length === 0 ? trashRoot : path.join(trashRoot, ...parentSegments);

    if (parentSegments.length > 0) {
      await fs.mkdir(destDirAbs, { recursive: true });
    }
    const destDirReal = await fs.realpath(destDirAbs);
    if (!isWithinRoot(trashRoot, destDirReal)) {
      throw new HttpError(403, 'forbidden_path', 'Målsökvägen i papperskorgen pekar utanför rotmappen.');
    }

    const { fileName: destFileName, fullPath: destPath } = await this.pickUniquePath(
      destDirReal,
      fileName,
      'trash',
    );

    await fs.rename(sourceRealPath, destPath);
    const now = new Date();
    await fs.utimes(destPath, now, now).catch(() => {});

    return {
      trashedPath: [...parentSegments, destFileName].join('/'),
      originalPath: segments.join('/'),
      name: destFileName,
    };
  }

  async deleteEmptyFolder(rawPath: string): Promise<{ deletedPath: string }> {
    const segments = this.parseRelativePath(rawPath, false);
    const { realPath } = await this.resolveExistingPath(segments);
    const stat = await fs.stat(realPath);
    if (!stat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
    }

    if (await this.isKanbanDirReal(realPath)) {
      throw new HttpError(
        409,
        'kanban_folder',
        'Avaktivera kanbanbrädan innan mappen tas bort.',
      );
    }

    const entries = await fs.readdir(realPath);
    if (entries.length > 0) {
      throw new HttpError(409, 'folder_not_empty', 'Mappen är inte tom på disk');
    }

    try {
      await fs.rmdir(realPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOTEMPTY' || code === 'EEXIST') {
        throw new HttpError(409, 'folder_not_empty', 'Mappen är inte tom på disk');
      }
      throw err;
    }

    return { deletedPath: segments.join('/') };
  }

  async listTrash(): Promise<{ items: TrashItem[] }> {
    const trashRoot = await this.ensureTrashRoot(false);
    if (!trashRoot) {
      return { items: [] };
    }

    const collected: Array<TrashItem & { mtimeNs: bigint }> = [];
    const visitedDirs = new Set<string>([trashRoot]);

    const walk = async (dirReal: string, relSegments: string[]): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dirReal, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;

        const abs = path.join(dirReal, entry.name);
        let real: string;
        try {
          real = await fs.realpath(abs);
        } catch {
          continue;
        }
        if (!isWithinRoot(trashRoot, real)) continue;

        let stat;
        try {
          stat = await fs.stat(real, { bigint: true });
        } catch {
          continue;
        }

        const nextSegments = [...relSegments, entry.name];
        const relPath = nextSegments.join('/');

        if (stat.isDirectory()) {
          if (visitedDirs.has(real)) continue;
          visitedDirs.add(real);
          await walk(real, nextSegments);
        } else if (stat.isFile() && isAllowedFile(entry.name)) {
          collected.push({
            trashPath: relPath,
            originalPath: relPath,
            name: entry.name,
            mtime: formatMtime(stat),
            mtimeNs: stat.mtimeNs,
          });
        }
      }
    };

    await walk(trashRoot, []);

    collected.sort((a, b) => {
      if (a.mtimeNs !== b.mtimeNs) {
        return b.mtimeNs > a.mtimeNs ? 1 : -1;
      }
      return a.trashPath.localeCompare(b.trashPath, 'sv', { numeric: true, sensitivity: 'base' });
    });

    return {
      items: collected.map(({ mtimeNs: _mtimeNs, ...rest }) => rest),
    };
  }

  async restoreTrashFile(rawTrashPath: string, language = 'en'): Promise<TrashRestoreResponse> {
    const segments = this.parseRelativePath(rawTrashPath, false);
    const fileName = segments[segments.length - 1];
    if (!isAllowedFile(fileName)) {
      throw new HttpError(400, 'unsupported_file_type', 'Filtypen kan inte återställas.');
    }

    const trashRoot = await this.ensureTrashRoot(false);
    if (!trashRoot) {
      throw new HttpError(404, 'not_found', 'Filen hittades inte i papperskorgen.');
    }

    const sourceAbs = path.join(trashRoot, ...segments);
    let sourceReal: string;
    try {
      sourceReal = await fs.realpath(sourceAbs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new HttpError(404, 'not_found', 'Filen hittades inte i papperskorgen.');
      }
      throw err;
    }

    if (!isWithinRoot(trashRoot, sourceReal)) {
      throw new HttpError(403, 'forbidden_path', 'Sökvägen pekar utanför papperskorgen.');
    }

    const sourceStat = await fs.stat(sourceReal);
    if (!sourceStat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Angiven sökväg i papperskorgen är inte en fil.');
    }

    const parentSegments = segments.slice(0, -1);
    const destDirAbs =
      parentSegments.length === 0
        ? this.rootRealPath
        : path.join(this.rootRealPath, ...parentSegments);

    if (parentSegments.length > 0) {
      await fs.mkdir(destDirAbs, { recursive: true });
    }
    const destDirReal = await fs.realpath(destDirAbs);
    if (!isWithinRoot(this.rootRealPath, destDirReal)) {
      throw new HttpError(403, 'forbidden_path', 'Målmappen pekar utanför rotmappen.');
    }

    const { fileName: restoredFileName, fullPath: destPath, renamed } = await this.pickUniquePath(
      destDirReal,
      fileName,
      'restore',
      language,
    );

    await fs.rename(sourceReal, destPath);

    // Clean up empty parent folders inside .trash/ (never deleting .trash itself)
    let curDir = path.dirname(sourceReal);
    while (curDir !== trashRoot && curDir.startsWith(trashRoot + path.sep)) {
      const remaining = await fs.readdir(curDir).catch(() => null);
      if (!remaining || remaining.length > 0) break;
      await fs.rmdir(curDir).catch(() => {});
      curDir = path.dirname(curDir);
    }

    return {
      restoredPath: [...parentSegments, restoredFileName].join('/'),
      name: restoredFileName,
      renamed,
    };
  }

  private buildSearchSnippet(
    lineText: string,
    matchIndex: number,
    matchLength: number,
    contextChars = DEFAULT_SEARCH_CONTEXT_CHARS,
  ): Omit<SearchSnippet, 'line' | 'column'> {
    const maxLen = contextChars;
    const contextBefore = Math.floor(maxLen / 3);

    let winStart = Math.max(0, matchIndex - contextBefore);
    if (winStart === 0) {
      while (winStart < matchIndex && /\s/.test(lineText[winStart])) {
        winStart += 1;
      }
    }
    const winEnd = Math.min(lineText.length, winStart + maxLen);
    if (winEnd - winStart < maxLen && winStart > 0) {
      winStart = Math.max(0, winEnd - maxLen);
    }

    const prefix = winStart > 0 ? '…' : '';
    const suffix = winEnd < lineText.length ? '…' : '';
    const slice = lineText.slice(winStart, winEnd);
    const clampedMatchLen = Math.min(matchLength, Math.max(0, winEnd - matchIndex));

    return {
      text: `${prefix}${slice}${suffix}`,
      matchStart: prefix.length + (matchIndex - winStart),
      matchLength: clampedMatchLen,
    };
  }

  /**
   * Index-free case-insensitive content search across visible .md files.
   * Skips hidden entries ("."), symlinks outside rootRealPath, non-.md files, and files > 2 MiB.
   */
  async searchContent(
    rawQuery: string,
    rawDir = '',
    options: SearchContentOptions = {},
  ): Promise<ContentSearchResponse> {
    const query = rawQuery.trim();
    if (query.length < 2) {
      return { query, hits: [], truncated: false };
    }

    const maxSnippets = clampSearchInt(
      options.maxSnippets,
      DEFAULT_SEARCH_MAX_SNIPPETS,
      MIN_SEARCH_MAX_SNIPPETS,
      MAX_SEARCH_MAX_SNIPPETS,
    );
    const contextChars = clampSearchInt(
      options.contextChars,
      DEFAULT_SEARCH_CONTEXT_CHARS,
      MIN_SEARCH_CONTEXT_CHARS,
      MAX_SEARCH_CONTEXT_CHARS,
    );

    const dirSegments = this.parseRelativePath(rawDir, true);
    const { realPath: startRealDir } = await this.resolveExistingPath(dirSegments);
    const startStat = await fs.stat(startRealDir);
    if (!startStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Angiven sökmapp är inte en mapp.');
    }

    const normalizedAssetsDir = validateRelativeDirPath(
      options.assetsDir?.trim() || 'attachments',
      'ASSETS_DIR',
    ).join('/');

    const candidates: Array<{ relPath: string; name: string; realPath: string }> = [];
    const visitedDirs = new Set<string>([startRealDir]);

    const collect = async (dirReal: string, relSegments: string[]): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dirReal, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;

        const abs = path.join(dirReal, entry.name);
        let real: string;
        try {
          real = await fs.realpath(abs);
        } catch {
          continue;
        }
        if (!isWithinRoot(this.rootRealPath, real)) continue;

        let stat;
        try {
          stat = await fs.stat(real);
        } catch {
          continue;
        }

        const nextSegments = [...relSegments, entry.name];
        const relPath = nextSegments.join('/');
        const realRelPath = path.relative(this.rootRealPath, real).split(path.sep).join('/');
        const insideAssets =
          isInsideAssetsDir(relPath, normalizedAssetsDir) ||
          isInsideAssetsDir(realRelPath, normalizedAssetsDir);
        if (stat.isDirectory()) {
          if (visitedDirs.has(real)) continue;
          visitedDirs.add(real);
          await collect(real, nextSegments);
        } else if (
          stat.isFile() &&
          (insideAssets ? isMarkdownFile(entry.name) : isSearchableTextFile(entry.name)) &&
          stat.size <= MAX_SEARCH_FILE_BYTES
        ) {
          candidates.push({
            relPath,
            name: entry.name,
            realPath: real,
          });
        }
      }
    };

    await collect(startRealDir, dirSegments);
    candidates.sort((a, b) =>
      a.relPath.localeCompare(b.relPath, 'sv', { numeric: true, sensitivity: 'base' }),
    );

    const lowerQuery = query.toLowerCase();
    const hits: ContentSearchFileHit[] = [];
    let truncated = false;

    const scanFile = async (candidate: {
      relPath: string;
      name: string;
      realPath: string;
    }): Promise<ContentSearchFileHit | null> => {
      let text: string;
      try {
        const buf = await fs.readFile(candidate.realPath);
        text = STRICT_UTF8_DECODER.decode(buf);
      } catch {
        return null;
      }
      if (!text.toLowerCase().includes(lowerQuery)) {
        return null;
      }

      const lines = text.split(/\r?\n/);
      const snippets: SearchSnippet[] = [];
      let totalMatches = 0;

      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        const lowerLine = lineText.toLowerCase();
        const idx = lowerLine.indexOf(lowerQuery);
        if (idx === -1) continue;

        totalMatches += 1;
        if (snippets.length < maxSnippets) {
          const snip = this.buildSearchSnippet(lineText, idx, query.length, contextChars);
          snippets.push({
            line: i + 1,
            column: idx + 1,
            ...snip,
          });
        }
      }

      if (totalMatches === 0) return null;
      return {
        path: candidate.relPath,
        name: candidate.name,
        totalMatches,
        snippets,
      };
    };

    for (let i = 0; i < candidates.length; i += SEARCH_CONCURRENCY) {
      const batch = candidates.slice(i, i + SEARCH_CONCURRENCY);
      const batchResults = await Promise.all(batch.map((c) => scanFile(c)));
      for (const hit of batchResults) {
        if (!hit) continue;
        if (hits.length >= MAX_SEARCH_FILE_HITS) {
          truncated = true;
          break;
        }
        hits.push(hit);
      }
      if (truncated) break;
    }

    return {
      query,
      hits,
      truncated,
    };
  }

  /**
   * Validates magic bytes, sanitizes/generates filename, and writes an uploaded image
   * exclusively into `assetsDir` within `rootRealPath`.
   */
  async saveImageAsset(
    assetsDir: string,
    data: Buffer,
    rawFileName?: string,
    now = new Date(),
  ): Promise<UploadedAssetResponse> {
    if (data.byteLength === 0) {
      throw new HttpError(400, 'empty_file', 'Bildfilen är tom.');
    }
    if (data.byteLength > MAX_UPLOAD_IMAGE_BYTES) {
      throw new HttpError(413, 'payload_too_large', 'Bilden är för stor (max 10 MiB).');
    }

    const detected = detectImageFormatFromBuffer(data);
    if (!detected) {
      throw new HttpError(
        415,
        'unsupported_media_type',
        'Endast bildformaten PNG, JPEG, GIF och WebP stöds (SVG tillåts inte).',
      );
    }

    const dirSegments = validateRelativeDirPath(assetsDir || 'attachments', 'ASSETS_DIR');
    if (dirSegments.length === 0) {
      dirSegments.push('attachments');
    }

    const targetDirAbs = path.join(this.rootRealPath, ...dirSegments);
    await fs.mkdir(targetDirAbs, { recursive: true });
    const targetDirReal = await fs.realpath(targetDirAbs);
    if (!isWithinRoot(this.rootRealPath, targetDirReal)) {
      throw new HttpError(403, 'forbidden_path', 'ASSETS_DIR pekar utanför rotmappen.');
    }

    const stem = sanitizeAssetStem(rawFileName) ?? `bild-${formatAssetTimestamp(now)}`;
    let fileName = `${stem}${detected.ext}`;
    let targetPath = path.join(targetDirReal, fileName);
    let suffix = 1;

    while (true) {
      let handle;
      try {
        handle = await fs.open(targetPath, 'wx');
        await handle.writeFile(data);
        await handle.close();
        break;
      } catch (err) {
        await handle?.close().catch(() => {});
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          suffix += 1;
          fileName = `${stem}-${suffix}${detected.ext}`;
          targetPath = path.join(targetDirReal, fileName);
          if (suffix > 9999) {
            throw new HttpError(500, 'asset_collision', 'Kunde inte hitta ledigt filnamn för bilden.');
          }
          continue;
        }
        throw err;
      }
    }

    return {
      path: [...dirSegments, fileName].join('/'),
      name: fileName,
      mime: detected.mime,
      size: data.byteLength,
    };
  }

  private async isKanbanDirReal(dirRealPath: string): Promise<boolean> {
    const markerAbs = path.join(dirRealPath, KANBAN_FILE_NAME);
    try {
      const lst = await fs.lstat(markerAbs);
      return !lst.isSymbolicLink() && lst.isFile();
    } catch {
      return false;
    }
  }

  private async resolveSafeKanbanMarker(dirRealPath: string): Promise<string> {
    const markerAbs = path.join(dirRealPath, KANBAN_FILE_NAME);
    let lst;
    try {
      lst = await fs.lstat(markerAbs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        throw new HttpError(404, 'board_not_found', 'Mappen är inte en kanbanbräda.');
      }
      if (code === 'EACCES' || code === 'EPERM') {
        throw new HttpError(403, 'forbidden', 'Åtkomst nekad.');
      }
      throw err;
    }
    if (lst.isSymbolicLink()) {
      throw new HttpError(403, 'forbidden_path', 'Kanbanmarkören får inte vara en symlänk.');
    }
    let realPath: string;
    try {
      realPath = await fs.realpath(markerAbs);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        throw new HttpError(404, 'board_not_found', 'Mappen är inte en kanbanbräda.');
      }
      if (code === 'EACCES' || code === 'EPERM') {
        throw new HttpError(403, 'forbidden', 'Åtkomst nekad.');
      }
      throw err;
    }
    if (!isWithinRoot(this.rootRealPath, realPath) || path.dirname(realPath) !== dirRealPath) {
      throw new HttpError(403, 'forbidden_path', 'Kanbanfilen pekar utanför brädmappen.');
    }
    const stat = await fs.stat(realPath);
    if (!stat.isFile()) {
      throw new HttpError(400, 'not_a_file', 'Kanbanmarkören är inte en vanlig fil.');
    }
    return realPath;
  }

  private assertSafeResolvedBoardDir(dirRealPath: string, normalizedAssetsDir: string): string {
    const realRelPath = path
      .relative(this.rootRealPath, dirRealPath)
      .split(path.sep)
      .join('/');
    if (!realRelPath || realRelPath.startsWith('..')) {
      throw new HttpError(
        403,
        'forbidden_board_folder',
        'Huvudmappen kan inte användas som kanbanbräda.',
      );
    }
    if (realRelPath.split('/').some((seg) => seg.startsWith('.'))) {
      throw new HttpError(
        403,
        'forbidden_board_folder',
        'Dolda mappar kan inte användas som kanbanbräda.',
      );
    }
    if (normalizedAssetsDir && isInsideAssetsDir(realRelPath, normalizedAssetsDir)) {
      throw new HttpError(
        403,
        'forbidden_board_folder',
        'Bildmappen kan inte användas som kanbanbräda.',
      );
    }
    return realRelPath;
  }

  private validateBoardDirSegments(
    rawPath: string | undefined,
    assetsDir = 'attachments',
  ): { segments: string[]; relPath: string; normalizedAssetsDir: string } {
    const trimmed = (rawPath ?? '').trim();
    if (!trimmed || trimmed === '/') {
      throw new HttpError(
        403,
        'forbidden_board_folder',
        'Huvudmappen kan inte användas som kanbanbräda.',
      );
    }
    const segments = this.parseRelativePath(trimmed, false);
    const relPath = segments.join('/');
    const normalizedAssetsDir = validateRelativeDirPath(
      assetsDir || 'attachments',
      'ASSETS_DIR',
    ).join('/');
    if (normalizedAssetsDir && isInsideAssetsDir(relPath, normalizedAssetsDir)) {
      throw new HttpError(
        403,
        'forbidden_board_folder',
        'Bildmappen kan inte användas som kanbanbräda.',
      );
    }
    return { segments, relPath, normalizedAssetsDir };
  }

  private async writeAtomicUtf8(realPath: string, content: string, mode?: number): Promise<void> {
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

  private async listDirectMarkdownEntries(
    dirRealPath: string,
    segments: string[],
  ): Promise<Array<{ name: string; relPath: string; realPath: string }>> {
    const entries = await fs.readdir(dirRealPath, { withFileTypes: true });
    const items: Array<{ name: string; relPath: string; realPath: string }> = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.') || !isMarkdownFile(entry.name)) continue;
      const abs = path.join(dirRealPath, entry.name);
      let real: string;
      try {
        real = await fs.realpath(abs);
      } catch {
        continue;
      }
      if (!isWithinRoot(this.rootRealPath, real)) continue;
      if (path.dirname(real) !== dirRealPath || path.basename(real).startsWith('.')) continue;
      try {
        const st = await fs.stat(real);
        if (st.isFile()) {
          items.push({
            name: entry.name,
            relPath: [...segments, entry.name].join('/'),
            realPath: real,
          });
        }
      } catch {
        continue;
      }
    }
    return items;
  }

  private async readCardItem(
    relPath: string,
    fileName: string,
    realPath: string,
  ): Promise<KanbanCardItem> {
    const stat = await fs.stat(realPath, { bigint: true });
    const size = Number(stat.size);
    const title = fileName.replace(/\.md$/i, '').normalize('NFC');
    const etag = formatEtag(stat);
    const mtime = formatMtime(stat);
    const birthtime = formatBirthtime(stat);

    if (size > MAX_TEXT_FILE_BYTES) {
      return {
        path: relPath,
        name: fileName,
        title,
        etag,
        mtime,
        birthtime,
        size,
        metadata: {
          status: null,
          priority: null,
          tags: [],
          parent: null,
          blocked_by: [],
          archived: false,
        },
        body: '',
        content: '',
        yamlError: 'Filen överskrider storleksgränsen på 2 MiB.',
        readOnly: true,
        encodingWarning: false,
        tooLargeError: { size, maxBytes: MAX_TEXT_FILE_BYTES },
      };
    }

    const buf = await fs.readFile(realPath);
    let content: string;
    let encodingWarning = false;
    try {
      content = STRICT_UTF8_DECODER.decode(buf);
    } catch {
      content = LOSSY_UTF8_DECODER.decode(buf);
      encodingWarning = true;
    }

    const parsed = parseCardFrontmatter(content);
    return {
      path: relPath,
      name: fileName,
      title,
      etag,
      mtime,
      birthtime,
      size,
      metadata: parsed.metadata,
      body: parsed.body,
      content,
      yamlError: parsed.yamlError,
      readOnly: encodingWarning,
      encodingWarning,
      tooLargeError: null,
    };
  }

  private async updateKanbanReferencesAfterRename(
    parentSegments: string[],
    parentRealPath: string,
    oldCardName: string,
    newCardName: string,
    directMdBeforeRename: string[],
  ): Promise<{ updatedRefs: number; failedCards: Array<{ path: string; error: string }> }> {
    let updatedRefs = 0;
    const failedCards: Array<{ path: string; error: string }> = [];

    // 1. Update `.kanban.md` card order (serialized via path lock)
    try {
      const markerReal = await this.resolveSafeKanbanMarker(parentRealPath);
      await this.withPathLock(markerReal, async () => {
        const markerStat = await fs.stat(markerReal);
        if (markerStat.size > MAX_TEXT_FILE_BYTES) {
          throw new Error('.kanban.md överskrider 2 MiB.');
        }
        const markerBytes = await fs.readFile(markerReal);
        let markerRaw: string;
        try {
          markerRaw = STRICT_UTF8_DECODER.decode(markerBytes);
        } catch {
          throw new Error('.kanban.md är inte giltig UTF-8.');
        }
        const nextBoardRaw = rewriteBoardOrderForRename(markerRaw, oldCardName, newCardName);
        if (nextBoardRaw !== null) {
          await this.writeAtomicUtf8(markerReal, nextBoardRaw, markerStat.mode & 0o777);
        }
      });
    } catch (err) {
      failedCards.push({
        path: [...parentSegments, KANBAN_FILE_NAME].join('/'),
        error: err instanceof Error ? err.message : 'Kunde inte uppdatera kortordningen.',
      });
    }

    // 2. Update `parent` and `blocked_by` across sibling `.md` files in board folder
    const cardEntries = await this.listDirectMarkdownEntries(parentRealPath, parentSegments).catch(
      () => [],
    );
    for (const cardEntry of cardEntries) {
      if (cardEntry.name === newCardName) continue;
      try {
        const updated = await this.withPathLock(cardEntry.realPath, async () => {
          const st = await fs.stat(cardEntry.realPath, { bigint: true });
          if (!st.isFile()) return false;
          if (Number(st.size) > MAX_TEXT_FILE_BYTES) {
            failedCards.push({
              path: cardEntry.relPath,
              error: 'Filen överskrider storleksgränsen på 2 MiB.',
            });
            return false;
          }
          const bytes = await fs.readFile(cardEntry.realPath);
          let rawContent: string;
          try {
            rawContent = STRICT_UTF8_DECODER.decode(bytes);
          } catch {
            failedCards.push({
              path: cardEntry.relPath,
              error: 'Filen är inte giltig UTF-8.',
            });
            return false;
          }
          const rewritten = rewriteCardReferencesForRename(
            rawContent,
            oldCardName,
            newCardName,
            directMdBeforeRename,
          );
          if (!rewritten) return false;
          await this.writeAtomicUtf8(
            cardEntry.realPath,
            rewritten.content,
            Number(st.mode & 0o777n),
          );
          return true;
        });
        if (updated) {
          updatedRefs += 1;
        }
      } catch (err) {
        failedCards.push({
          path: cardEntry.relPath,
          error: err instanceof Error ? err.message : 'Kunde inte uppdatera referenser.',
        });
      }
    }

    return { updatedRefs, failedCards };
  }

  async getKanbanBoard(rawPath: string, assetsDir = 'attachments'): Promise<KanbanBoardResponse> {
    const { segments, relPath, normalizedAssetsDir } = this.validateBoardDirSegments(
      rawPath,
      assetsDir,
    );
    const { realPath: dirRealPath } = await this.resolveExistingPath(segments);
    this.assertSafeResolvedBoardDir(dirRealPath, normalizedAssetsDir);

    const dirStat = await fs.stat(dirRealPath);
    if (!dirStat.isDirectory()) {
      throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
    }

    const markerRealPath = await this.resolveSafeKanbanMarker(dirRealPath);
    const markerStat = await fs.stat(markerRealPath, { bigint: true });
    if (Number(markerStat.size) > MAX_TEXT_FILE_BYTES) {
      throw new HttpError(413, 'file_too_large', '.kanban.md är för stor.');
    }
    const markerBytes = await fs.readFile(markerRealPath);
    let markerRaw = '';
    let markerEncodingError: string | null = null;
    try {
      markerRaw = STRICT_UTF8_DECODER.decode(markerBytes);
    } catch {
      markerRaw = LOSSY_UTF8_DECODER.decode(markerBytes);
      markerEncodingError = '.kanban.md är inte giltig UTF-8 och visas i läsläge.';
    }
    const parsedBoard = parseKanbanBoardFile(markerRaw);

    const cardCandidates = await this.listDirectMarkdownEntries(dirRealPath, segments);

    cardCandidates.sort((a, b) =>
      a.name.localeCompare(b.name, 'sv', { numeric: true, sensitivity: 'base' }),
    );

    const cardResults = await Promise.all(
      cardCandidates.map(async (c): Promise<KanbanCardItem | null> => {
        try {
          return await this.readCardItem(c.relPath, c.name, c.realPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
          }
          return {
            path: c.relPath,
            name: c.name,
            title: c.name.replace(/\.md$/i, '').normalize('NFC'),
            etag: '',
            mtime: new Date().toISOString(),
            birthtime: undefined,
            size: 0,
            metadata: {
              status: null,
              priority: null,
              tags: [],
              parent: null,
              blocked_by: [],
              archived: false,
            },
            body: '',
            content: '',
            yamlError: err instanceof Error ? err.message : 'Kunde inte läsa kortet.',
            readOnly: true,
            encodingWarning: false,
            tooLargeError: null,
          };
        }
      }),
    );
    const cards = cardResults.filter((card): card is KanbanCardItem => card !== null);

    return {
      folderPath: relPath,
      etag: formatEtag(markerStat),
      version: parsedBoard.version,
      ...(parsedBoard.description !== undefined ? { description: parsedBoard.description } : {}),
      columns: parsedBoard.columns,
      order: parsedBoard.order,
      boardError: markerEncodingError ?? parsedBoard.boardError,
      cards,
    };
  }

  async createOrConvertKanbanBoard(
    rawPath: string,
    createFolder: boolean,
    assetsDir = 'attachments',
    language = 'en',
  ): Promise<KanbanBoardResponse> {
    const { segments, relPath, normalizedAssetsDir } = this.validateBoardDirSegments(
      rawPath,
      assetsDir,
    );

    let dirRealPath: string;
    let createdNewDir = false;
    if (createFolder) {
      const folderName = validateWindowsSafeName(
        segments[segments.length - 1],
        'invalid_folder_name',
        'Mappnamnet',
      );
      const parentSegments = segments.slice(0, -1);
      const { realPath: parentRealPath } = await this.resolveExistingPath(parentSegments);
      const parentStat = await fs.stat(parentRealPath);
      if (!parentStat.isDirectory()) {
        throw new HttpError(400, 'not_a_directory', 'Överordnad sökväg är inte en mapp.');
      }
      if (parentRealPath !== this.rootRealPath) {
        this.assertSafeResolvedBoardDir(parentRealPath, normalizedAssetsDir);
      }
      const targetDirAbs = path.join(parentRealPath, folderName);
      try {
        await fs.lstat(targetDirAbs);
        throw new HttpError(409, 'already_exists', `Mappen "${folderName}" finns redan.`);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      try {
        await fs.mkdir(targetDirAbs);
        createdNewDir = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new HttpError(409, 'already_exists', `Mappen "${folderName}" finns redan.`);
        }
        throw err;
      }
      dirRealPath = await fs.realpath(targetDirAbs);
      if (!isWithinRoot(this.rootRealPath, dirRealPath)) {
        await fs.rmdir(dirRealPath).catch(() => {});
        throw new HttpError(403, 'forbidden_path', 'Mappen pekar utanför rotmappen.');
      }
      try {
        this.assertSafeResolvedBoardDir(dirRealPath, normalizedAssetsDir);
      } catch (err) {
        await fs.rmdir(dirRealPath).catch(() => {});
        throw err;
      }
    } else {
      const resolved = await this.resolveExistingPath(segments);
      dirRealPath = resolved.realPath;
      this.assertSafeResolvedBoardDir(dirRealPath, normalizedAssetsDir);
      const st = await fs.stat(dirRealPath);
      if (!st.isDirectory()) {
        throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
      }
    }

    const markerAbs = path.join(dirRealPath, KANBAN_FILE_NAME);
    const initialContent = serializeNewKanbanBoardFile(defaultKanbanColumns(language));
    let handle;
    try {
      handle = await fs.open(markerAbs, 'wx');
      await handle.writeFile(initialContent, 'utf8');
    } catch (err) {
      if (createdNewDir) {
        await fs.rmdir(dirRealPath).catch(() => {});
      }
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new HttpError(409, 'already_kanban', 'Mappen är redan en kanbanbräda.');
      }
      throw err;
    } finally {
      await handle?.close();
    }

    return this.getKanbanBoard(relPath, assetsDir);
  }

  async deactivateKanbanBoard(
    rawPath: string,
    assetsDir = 'attachments',
  ): Promise<{ deactivatedPath: string }> {
    const { segments, relPath, normalizedAssetsDir } = this.validateBoardDirSegments(
      rawPath,
      assetsDir,
    );
    const { realPath: dirRealPath } = await this.resolveExistingPath(segments);
    this.assertSafeResolvedBoardDir(dirRealPath, normalizedAssetsDir);
    const markerReal = await this.resolveSafeKanbanMarker(dirRealPath);
    await fs.unlink(markerReal);
    return { deactivatedPath: relPath };
  }

  async updateKanbanConfig(params: {
    path: string;
    expectedEtag: string;
    description?: string | null;
    columns?: KanbanColumn[];
    order?: Record<string, string[]>;
    renameColumns?: Array<{ from: string; to: string }>;
    assetsDir?: string;
  }): Promise<KanbanConfigUpdateResponse> {
    if (
      params.description !== undefined &&
      params.description !== null &&
      typeof params.description !== 'string'
    ) {
      throw new HttpError(400, 'invalid_board_config', 'Brädans beskrivning måste vara text.');
    }
    if (params.columns !== undefined) {
      if (!Array.isArray(params.columns)) {
        throw new HttpError(400, 'invalid_board_config', 'Kolumner måste vara en lista.');
      }
      for (const col of params.columns) {
        if (
          col &&
          col.description !== undefined &&
          col.description !== null &&
          typeof col.description !== 'string'
        ) {
          throw new HttpError(
            400,
            'invalid_board_config',
            'Kolumnens beskrivning måste vara text.',
          );
        }
      }
    }
    const assetsDir = params.assetsDir ?? 'attachments';
    const { segments, normalizedAssetsDir } = this.validateBoardDirSegments(params.path, assetsDir);
    const { realPath: dirRealPath } = await this.resolveExistingPath(segments);
    this.assertSafeResolvedBoardDir(dirRealPath, normalizedAssetsDir);
    const markerReal = await this.resolveSafeKanbanMarker(dirRealPath);

    const markerWriteResult = await this.withPathLock(markerReal, async () => {
      const markerStat = await fs.stat(markerReal, { bigint: true });
      if (Number(markerStat.size) > MAX_TEXT_FILE_BYTES) {
        throw new HttpError(413, 'file_too_large', '.kanban.md är för stor.');
      }
      const currentEtag = formatEtag(markerStat);

      if (!params.expectedEtag || currentEtag !== params.expectedEtag) {
        throw new HttpError(409, 'conflict', 'Brädkonfigurationen har ändrats på disk.', {
          currentEtag,
        });
      }

      const markerBytes = await fs.readFile(markerReal);
      let markerRaw: string;
      try {
        markerRaw = STRICT_UTF8_DECODER.decode(markerBytes);
      } catch {
        throw new HttpError(409, 'invalid_board_config', '.kanban.md är inte giltig UTF-8.');
      }
      const parsed = parseKanbanBoardFile(markerRaw);
      if (parsed.boardError) {
        throw new HttpError(409, 'invalid_board_config', parsed.boardError);
      }

      const nextColumns = params.columns ?? parsed.columns;
      const nextOrder = params.order ?? parsed.order;

      let nextRaw: string;
      try {
        nextRaw = updateKanbanBoardFile(markerRaw, nextColumns, nextOrder, {
          updateColumns: params.columns !== undefined,
          description: params.description,
          renameColumns: params.renameColumns,
        });
      } catch (err) {
        throw new HttpError(
          400,
          'invalid_board_config',
          err instanceof Error ? err.message : 'Ogiltig kolumnkonfiguration.',
        );
      }

      await this.writeAtomicUtf8(markerReal, nextRaw, Number(markerStat.mode & 0o777n));
      const newMarkerStat = await fs.stat(markerReal, { bigint: true });
      return { nextRaw, newMarkerStat };
    });

    const { nextRaw, newMarkerStat } = markerWriteResult;
    const updatedCards: string[] = [];
    const failedCards: Array<{ path: string; error: string }> = [];

    const renames = (params.renameColumns ?? []).filter(
      (r) => r.from.trim() && r.to.trim() && r.from.trim() !== r.to.trim(),
    );
    if (renames.length > 0) {
      const renameMap = new Map<string, string>();
      for (const r of renames) {
        renameMap.set(r.from.trim().toLocaleLowerCase('sv'), r.to.trim());
      }

      const cardEntries = await this.listDirectMarkdownEntries(dirRealPath, segments);
      for (const card of cardEntries) {
        try {
          const wasUpdated = await this.withPathLock(card.realPath, async () => {
            const st = await fs.stat(card.realPath, { bigint: true });
            if (Number(st.size) > MAX_TEXT_FILE_BYTES) {
              failedCards.push({ path: card.relPath, error: 'Filen överskrider 2 MiB.' });
              return false;
            }
            const bytes = await fs.readFile(card.realPath);
            let rawCard: string;
            try {
              rawCard = STRICT_UTF8_DECODER.decode(bytes);
            } catch {
              failedCards.push({ path: card.relPath, error: 'Filen är inte giltig UTF-8.' });
              return false;
            }
            const parsedCard = parseCardFrontmatter(rawCard);
            if (parsedCard.yamlError) {
              failedCards.push({ path: card.relPath, error: parsedCard.yamlError });
              return false;
            }
            const status = parsedCard.metadata.status;
            if (!status) return false;
            const mappedTo = renameMap.get(status.toLocaleLowerCase('sv'));
            if (!mappedTo || mappedTo === status) return false;

            const patched = patchCardFrontmatter(rawCard, { status: mappedTo });
            await this.writeAtomicUtf8(card.realPath, patched.content, Number(st.mode & 0o777n));
            return true;
          });
          if (wasUpdated) {
            updatedCards.push(card.relPath);
          }
        } catch (err) {
          failedCards.push({
            path: card.relPath,
            error: err instanceof Error ? err.message : 'Kunde inte uppdatera status.',
          });
        }
      }
    }

    const reparsed = parseKanbanBoardFile(nextRaw);
    return {
      etag: formatEtag(newMarkerStat),
      ...(reparsed.description !== undefined ? { description: reparsed.description } : {}),
      columns: reparsed.columns,
      order: reparsed.order,
      updatedCards,
      failedCards,
    };
  }

  async updateKanbanCardMetadata(params: {
    path: string;
    expectedEtag: string;
    patch: KanbanCardMetadataPatch;
    assetsDir?: string;
  }): Promise<KanbanCardItem> {
    const segments = this.parseRelativePath(params.path, false);
    if (segments.length < 2) {
      throw new HttpError(400, 'invalid_card_path', 'Kanbankort måste ligga i en brädmapp.');
    }
    const fileName = segments[segments.length - 1];
    if (!isMarkdownFile(fileName)) {
      throw new HttpError(
        400,
        'unsupported_file_type',
        'Endast Markdown-filer stöds som kanbankort.',
      );
    }
    const assetsDir = params.assetsDir ?? 'attachments';
    const normalizedAssetsDir = validateRelativeDirPath(
      assetsDir || 'attachments',
      'ASSETS_DIR',
    ).join('/');
    const relPath = segments.join('/');
    if (normalizedAssetsDir && isInsideAssetsDir(relPath, normalizedAssetsDir)) {
      throw new HttpError(403, 'forbidden_board_folder', 'Bildmappen stöds inte.');
    }

    const parentSegments = segments.slice(0, -1);
    const { realPath: parentRealPath } = await this.resolveExistingPath(parentSegments);
    this.assertSafeResolvedBoardDir(parentRealPath, normalizedAssetsDir);
    await this.resolveSafeKanbanMarker(parentRealPath);

    const { realPath } = await this.resolveExistingPath(segments);
    if (path.dirname(realPath) !== parentRealPath || path.basename(realPath).startsWith('.')) {
      throw new HttpError(403, 'forbidden_path', 'Kortet ligger inte i den angivna brädmappen.');
    }

    return this.withPathLock(realPath, async () => {
      const existingStat = await fs.stat(realPath, { bigint: true });
      if (!existingStat.isFile()) {
        throw new HttpError(400, 'not_a_file', 'Angiven sökväg är inte en fil.');
      }
      if (Number(existingStat.size) > MAX_TEXT_FILE_BYTES) {
        throw new HttpError(413, 'file_too_large', 'Kortet är större än 2 MiB.');
      }

      const bytes = await fs.readFile(realPath);
      let rawContent: string;
      try {
        rawContent = STRICT_UTF8_DECODER.decode(bytes);
      } catch {
        throw new HttpError(
          403,
          'invalid_utf8_readonly',
          'Filen på disk är inte kodad i UTF-8 och är låst i läsläge.',
        );
      }

      const currentEtag = formatEtag(existingStat);
      if (!params.expectedEtag || params.expectedEtag !== currentEtag) {
        const currentCard = await this.readCardItem(relPath, fileName, realPath);
        throw new HttpError(409, 'conflict', 'Kortet har ändrats på disk.', {
          currentEtag,
          currentCard,
        });
      }

      let patched;
      try {
        patched = patchCardFrontmatter(rawContent, params.patch);
      } catch (err) {
        throw new HttpError(
          422,
          'invalid_yaml',
          err instanceof Error ? err.message : 'Ogiltig YAML frontmatter.',
        );
      }

      await this.writeAtomicUtf8(realPath, patched.content, Number(existingStat.mode & 0o777n));
      return this.readCardItem(relPath, fileName, realPath);
    });
  }

  async getKanbanCardDependents(
    rawPath: string,
    assetsDir = 'attachments',
  ): Promise<KanbanCardDependentsResponse> {
    const segments = this.parseRelativePath(rawPath, false);
    if (segments.length < 2) {
      return { isKanbanCard: false, dependentPaths: [] };
    }
    const fileName = segments[segments.length - 1];
    if (!isMarkdownFile(fileName)) {
      return { isKanbanCard: false, dependentPaths: [] };
    }

    const normalizedAssetsDir = validateRelativeDirPath(
      assetsDir || 'attachments',
      'ASSETS_DIR',
    ).join('/');
    const parentSegments = segments.slice(0, -1);
    const { realPath: parentRealPath } = await this.resolveExistingPath(parentSegments);
    try {
      this.assertSafeResolvedBoardDir(parentRealPath, normalizedAssetsDir);
    } catch {
      return { isKanbanCard: false, dependentPaths: [] };
    }
    if (!(await this.isKanbanDirReal(parentRealPath))) {
      return { isKanbanCard: false, dependentPaths: [] };
    }

    const cardEntries = await this.listDirectMarkdownEntries(parentRealPath, parentSegments);
    const mdNames = cardEntries.map((entry) => entry.name);
    const dependentPaths: string[] = [];

    for (const card of cardEntries) {
      if (card.name === fileName) continue;
      try {
        const st = await fs.stat(card.realPath);
        if (!st.isFile() || st.size > MAX_TEXT_FILE_BYTES) continue;
        const bytes = await fs.readFile(card.realPath);
        const content = LOSSY_UTF8_DECODER.decode(bytes);
        const parsed = parseCardFrontmatter(content);
        if (parsed.yamlError) continue;

        const parentMatches =
          parsed.metadata.parent !== null &&
          resolveKanbanCardRef(parsed.metadata.parent, mdNames).resolvedName === fileName;
        const blockedMatches = parsed.metadata.blocked_by.some(
          (ref) => resolveKanbanCardRef(ref, mdNames).resolvedName === fileName,
        );
        if (parentMatches || blockedMatches) {
          dependentPaths.push(card.relPath);
        }
      } catch {
        continue;
      }
    }

    return { isKanbanCard: true, dependentPaths };
  }
}
