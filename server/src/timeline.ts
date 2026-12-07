import { constants, type BigIntStats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HttpError,
  MAX_TEXT_FILE_BYTES,
  formatBirthtime,
  formatMtime,
  isInsideAssetsDir,
  isMarkdownFile,
  type IndexResponse,
  validateRelativeDirPath,
} from './fs-service.js';
import { parseCardFrontmatter } from './kanban.js';

export const MAX_TIMELINE_FILES = 2000;
const TIMELINE_READ_CONCURRENCY = 12;
const MAX_EXCERPT_LINES = 15;
const MAX_EXCERPT_CHARS = 1200;

interface TimelineFile {
  path: string;
  name: string;
  relativeDir: string;
  title: string;
  tags: string[];
  mtime: string;
  birthtime?: string;
  wordCount: number;
  excerpt: string;
}

export interface TimelineResponse {
  folderPath: string;
  files: TimelineFile[];
  truncated: boolean;
}

export interface OverviewCandidate {
  relPath: string;
  name: string;
  relativeDir: string;
  realPath: string;
  stat: BigIntStats;
}

function checkPath(relPath: string, excludedDirs: Set<string>, forbiddenFolder: () => HttpError): void {
  if (relPath === '' || relPath === '/') {
    throw forbiddenFolder();
  }

  const segments = relPath.split('/');
  if (relPath.includes('\0') || relPath.includes('\\') ||
      segments.some((segment) => !segment || segment === '.' || segment === '..' || /^[a-zA-Z]:/.test(segment))) {
    throw new HttpError(403, 'invalid_path', 'Ogiltig sökväg.');
  }
  if (segments.some((segment) => segment.startsWith('.'))) {
    throw new HttpError(403, 'hidden_path', 'Dolda filer och mappar är inte åtkomliga.');
  }
  if ([...excludedDirs].some((dir) => isInsideAssetsDir(relPath, dir))) {
    throw forbiddenFolder();
  }
}

function folderError(err: unknown): HttpError {
  switch ((err as NodeJS.ErrnoException).code) {
    case 'ENOENT':
      return new HttpError(404, 'folder_not_found', 'Mappen hittades inte.');
    case 'ENOTDIR':
      return new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
    case 'EACCES':
    case 'EPERM':
      return new HttpError(403, 'forbidden', 'Åtkomst nekad.');
    default:
      return new HttpError(500, 'internal_error', 'Kunde inte läsa mappen.');
  }
}

function realRelativePath(root: string, realPath: string): string {
  const relative = path.relative(root, realPath);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) {
    throw new HttpError(403, 'invalid_path', 'Sökvägen pekar utanför Huvudmappen.');
  }
  return relative.split(path.sep).join('/');
}

function isTimelineMarkdown(name: string): boolean {
  return isMarkdownFile(name) && !name.toLowerCase().endsWith('.excalidraw.md');
}

function comparePaths(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

// Match the desktop file service's natural ordering, independent of ICU locale data.
function naturalSortKey(relPath: string): number[] {
  const key: number[] = [];
  for (const [part] of relPath.matchAll(/[0-9]+|[^0-9]/gu)) {
    if (/^[0-9]/.test(part)) {
      const digits = part.replace(/^0+/, '');
      key.push(1, digits.length);
      for (const digit of digits) key.push(digit.charCodeAt(0));
      continue;
    }

    const lower = part.toLowerCase().codePointAt(0)!;
    const letter = 'abcdefghijklmnopqrstuvwxyzåäö'.indexOf(String.fromCodePoint(lower));
    if (letter >= 0) key.push(3, letter);
    else if (lower < 48) key.push(0, lower);
    else if (lower < 97) key.push(2, lower);
    else key.push(4, lower);
  }
  return key;
}

function compareSortKeys(a: number[], b: number[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

export function* linesOutsideFences(body: string): Generator<string | null> {
  let fence: string | undefined;
  for (const line of body.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[0].trimStart();
    if (marker) {
      const info = line.slice(line.indexOf(marker) + marker.length);
      if (fence) {
        if (marker[0] === fence[0] && marker.length >= fence.length && /^[ \t]*$/.test(info)) {
          fence = undefined;
        }
      } else if (marker[0] === '~' || !info.includes('`')) {
        fence = marker;
      }
      yield null;
      continue;
    }
    yield fence ? null : line;
  }
}

export function extractTitle(body: string): string | undefined {
  for (const line of linesOutsideFences(body)) {
    if (line === null || !/^ {0,3}#[ \t]/.test(line)) continue;

    const heading = line.trimStart().slice(1).trimEnd();
    let end = heading.length;
    while (heading[end - 1] === '#') end--;
    const text = end < heading.length && /\s/.test(heading[end - 1] ?? '')
      ? heading.slice(0, end).trim()
      : heading.trim();
    if (text) return text;
  }
}

export function makeExcerpt(body: string): string {
  let offset = 0;
  let chars = 0;
  let lines = 1;
  for (const char of body) {
    if (chars === MAX_EXCERPT_CHARS || (char === '\n' && ++lines > MAX_EXCERPT_LINES)) break;
    offset += char.length;
    chars++;
  }
  return body.slice(0, offset);
}

export async function readOverviewBytes(
  { realPath, stat }: OverviewCandidate,
  stillResolves: () => Promise<boolean>,
  oversizedPrefixBytes = 0,
): Promise<{ bytes: Buffer; oversized: boolean } | undefined> {
  const oversizedFallback = { bytes: Buffer.alloc(0), oversized: true };
  if (!oversizedPrefixBytes && stat.size > MAX_TEXT_FILE_BYTES) return oversizedFallback;

  const handle = await fs.open(realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const currentStat = await handle.stat({ bigint: true });
    if (!currentStat.isFile() || currentStat.dev !== stat.dev || currentStat.ino !== stat.ino ||
        !await stillResolves()) return undefined;
    const oversized = currentStat.size > MAX_TEXT_FILE_BYTES;
    const limit = oversized ? oversizedPrefixBytes : MAX_TEXT_FILE_BYTES + 1;
    if (limit === 0) return oversizedFallback;
    const chunks: Buffer[] = [];
    // Bound the read even if the file grows after stat.
    for await (const chunk of handle.createReadStream({ end: limit - 1, autoClose: false })) {
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (oversized || bytes.length > MAX_TEXT_FILE_BYTES) {
      return { bytes: bytes.subarray(0, oversizedPrefixBytes), oversized: true };
    }
    return { bytes, oversized: false };
  } finally {
    await handle.close();
  }
}

export function countOverviewWords(body: string): number {
  let count = 0;
  for (const _ of body.matchAll(/\S+/g)) count++;
  return count;
}

async function readTimelineFile(
  candidate: OverviewCandidate,
  stillResolves: () => Promise<boolean>,
): Promise<TimelineFile | undefined> {
  const { relPath, name, relativeDir, stat } = candidate;
  const file: TimelineFile = {
    path: relPath,
    name,
    relativeDir,
    title: name.slice(0, -3).normalize('NFC'),
    tags: [],
    mtime: formatMtime(stat),
    wordCount: 0,
    excerpt: '',
  };
  const birthtime = formatBirthtime(stat);
  if (birthtime !== undefined) file.birthtime = birthtime;
  const content = await readOverviewBytes(candidate, stillResolves);
  if (!content) return undefined;
  if (content.oversized) return file;
  const parsed = parseCardFrontmatter(content.bytes.toString('utf8'));
  if (!parsed.yamlError && parsed.metadata.archived) return undefined;
  const body = parsed.body.replace(/\r\n?/g, '\n');
  file.title = extractTitle(body) ?? file.title;
  file.tags = parsed.metadata.tags;
  file.wordCount = countOverviewWords(body);
  file.excerpt = makeExcerpt(body);
  return file;
}

export type ResolveTemplatesDir = () => Promise<Pick<IndexResponse, 'templatesDir' | 'templatesDirStatus'>>;

export function getTimeline(
  root: string,
  folderPath: string,
  assetsDir: string,
  resolveTemplatesDir: ResolveTemplatesDir,
): Promise<TimelineResponse> {
  return getFolderOverview(root, folderPath, assetsDir, resolveTemplatesDir, {
    limit: MAX_TIMELINE_FILES,
    directOnly: false,
    forbiddenFolder: () => new HttpError(403, 'forbidden_timeline_folder', 'Mappen kan inte öppnas i Tidslinjevy.'),
    readFile: readTimelineFile,
  });
}

export async function resolveOverviewFolder(
  root: string,
  folderPath: string,
  assetsDir: string,
  resolveTemplatesDir: ResolveTemplatesDir,
  includeMissingTemplates: boolean,
  forbiddenFolder: () => HttpError,
): Promise<{ realFolder: string; resolvePath: (relPath: string) => Promise<string> }> {
  const excludedDirs = new Set<string>();
  checkPath(folderPath, excludedDirs, forbiddenFolder);

  excludedDirs.add(validateRelativeDirPath(assetsDir || 'attachments', 'ASSETS_DIR').join('/'));
  const templates = await resolveTemplatesDir();
  if (templates.templatesDirStatus === 'configured' || templates.templatesDirStatus === 'autodetected' ||
      (includeMissingTemplates && templates.templatesDirStatus === 'missing')) {
    excludedDirs.add(templates.templatesDir);
  }
  for (const dir of [...excludedDirs]) {
    // A configured directory can itself be a symlink.
    const canonical = await fs.realpath(path.join(root, dir))
      .then((real) => realRelativePath(root, real))
      .catch(() => undefined);
    if (canonical) excludedDirs.add(canonical);
  }

  async function resolvePath(relPath: string): Promise<string> {
    checkPath(relPath, excludedDirs, forbiddenFolder);
    const realPath = await fs.realpath(path.join(root, relPath));
    checkPath(realRelativePath(root, realPath), excludedDirs, forbiddenFolder);
    return realPath;
  }

  const realFolder = await resolvePath(folderPath).catch((err) => {
    throw err instanceof HttpError ? err : folderError(err);
  });
  const stat = await fs.lstat(realFolder).catch((err) => { throw folderError(err); });
  if (!stat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
  }
  return { realFolder, resolvePath };
}

export async function getFolderOverview<T>(
  root: string,
  folderPath: string,
  assetsDir: string,
  resolveTemplatesDir: ResolveTemplatesDir,
  options: {
    limit: number;
    directOnly: boolean;
    forbiddenFolder: () => HttpError;
    readFile: (candidate: OverviewCandidate, stillResolves: () => Promise<boolean>) => Promise<T | undefined>;
  },
): Promise<{ folderPath: string; files: T[]; truncated: boolean }> {
  const { limit, directOnly, forbiddenFolder, readFile } = options;
  const { realFolder, resolvePath } = await resolveOverviewFolder(
    root, folderPath, assetsDir, resolveTemplatesDir, directOnly, forbiddenFolder,
  );

  const visitedRealDirs = new Set<string>();
  const candidates: OverviewCandidate[] = [];
  async function scan(dir: string, relDir: string, selected: boolean): Promise<void> {
    if (visitedRealDirs.has(dir)) return;
    visitedRealDirs.add(dir);
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((err) => {
      if (selected) throw folderError(err);
      return [];
    });
    entries.sort((a, b) => Number(a.isSymbolicLink()) - Number(b.isSymbolicLink()) ||
      comparePaths(a.name, b.name));

    for (const entry of entries) {
      if ((directOnly || entry.isFile()) && !isTimelineMarkdown(entry.name)) continue;
      if (directOnly && !entry.isFile() && !entry.isSymbolicLink()) continue;

      const relPath = `${relDir}/${entry.name}`;
      const realPath = await resolvePath(relPath).catch(() => undefined);
      if (!realPath || (directOnly && path.dirname(realPath) !== dir)) continue;
      const stat = await fs.lstat(realPath, { bigint: true }).catch(() => undefined);
      if (stat?.isDirectory()) {
        if (!directOnly) await scan(realPath, relPath, false);
      } else if (stat?.isFile() && isTimelineMarkdown(entry.name) && isTimelineMarkdown(path.basename(realPath))) {
        candidates.push({
          relPath,
          name: entry.name,
          relativeDir: relDir === folderPath ? '' : relDir.slice(folderPath.length + 1),
          realPath,
          stat,
        });
      }
    }
  }

  await scan(realFolder, folderPath, true);

  const ranked = candidates.map((candidate) => ({ candidate, key: naturalSortKey(candidate.relPath) }));
  ranked.sort((a, b) => {
    const aTime = a.candidate.stat.mtimeNs;
    const bTime = b.candidate.stat.mtimeNs;
    if (aTime !== bTime) return aTime > bTime ? -1 : 1;
    return compareSortKeys(a.key, b.key) || comparePaths(a.candidate.relPath, b.candidate.relPath);
  });

  const files: T[] = [];
  const selected = ranked.slice(0, limit);
  for (let offset = 0; offset < selected.length; offset += TIMELINE_READ_CONCURRENCY) {
    const batch = selected.slice(offset, offset + TIMELINE_READ_CONCURRENCY);
    const results = await Promise.all(batch.map(async ({ candidate }) => {
      // Recheck the target after scanning in case a link or file was replaced.
      const stillResolves = async () =>
        await resolvePath(candidate.relPath).catch(() => undefined) === candidate.realPath;
      if (!await stillResolves()) return undefined;
      return readFile(candidate, stillResolves).catch(() => undefined);
    }));
    for (const file of results) {
      if (file !== undefined) files.push(file);
    }
  }
  return { folderPath, files, truncated: ranked.length > limit };
}
