import type { BigIntStats } from 'node:fs';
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

interface Candidate {
  relPath: string;
  name: string;
  relativeDir: string;
  realPath: string;
  stat: BigIntStats;
}

function checkPath(relPath: string, excludedDirs: Set<string>): void {
  if (relPath === '' || relPath === '/') {
    throw new HttpError(403, 'forbidden_timeline_folder', 'Huvudmappen kan inte öppnas i Tidslinjevy.');
  }

  const segments = relPath.split('/');
  if (relPath.includes('\0') || relPath.includes('\\') ||
      segments.some((segment) => !segment || segment === '.' || segment === '..' || /^[a-zA-Z]:/.test(segment))) {
    throw new HttpError(403, 'invalid_path', 'Ogiltig sökväg för Tidslinjevy.');
  }
  if (segments.some((segment) => segment.startsWith('.'))) {
    throw new HttpError(403, 'hidden_path', 'Dolda filer och mappar är inte åtkomliga.');
  }
  if ([...excludedDirs].some((dir) => isInsideAssetsDir(relPath, dir))) {
    throw new HttpError(403, 'forbidden_timeline_folder', 'Mappen kan inte öppnas i Tidslinjevy.');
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
      return new HttpError(500, 'internal_error', 'Kunde inte läsa tidslinjevyn.');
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

function extractTitle(body: string): string | undefined {
  let fence: string | undefined;
  for (const [line] of body.matchAll(/[^\n]+/g)) {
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
      continue;
    }
    if (fence || !/^#\s/.test(line)) continue;

    const heading = line.slice(1).trimEnd();
    let end = heading.length;
    while (heading[end - 1] === '#') end--;
    const text = end < heading.length && /\s/.test(heading[end - 1] ?? '')
      ? heading.slice(0, end).trim()
      : heading.trim();
    if (text) return text;
  }
}

function makeExcerpt(body: string): string {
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

async function readTimelineFile(candidate: Candidate): Promise<TimelineFile | undefined> {
  const { relPath, realPath, name, relativeDir, stat } = candidate;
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
  if (stat.size > MAX_TEXT_FILE_BYTES) return file;

  const handle = await fs.open(realPath, 'r');
  try {
    const currentStat = await handle.stat();
    if (!currentStat.isFile()) return undefined;
    if (currentStat.size > MAX_TEXT_FILE_BYTES) return file;
    const chunks: Buffer[] = [];
    // Bound the read even if the file grows after stat.
    for await (const chunk of handle.createReadStream({ end: MAX_TEXT_FILE_BYTES, autoClose: false })) {
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length > MAX_TEXT_FILE_BYTES) return file;

    // The Kanban parser uses splitFrontmatter and returns an empty body on splitError.
    const parsed = parseCardFrontmatter(bytes.toString('utf8'));
    if (!parsed.yamlError && parsed.metadata.archived) return undefined;
    const body = parsed.body.replace(/\r\n?/g, '\n');
    file.title = extractTitle(body) ?? file.title;
    file.tags = parsed.metadata.tags;
    const trimmed = body.trim();
    file.wordCount = trimmed ? trimmed.split(/\s+/).length : 0;
    file.excerpt = makeExcerpt(body);
    return file;
  } finally {
    await handle.close();
  }
}

export async function getTimeline(
  root: string,
  folderPath: string,
  assetsDir: string,
  resolveTemplatesDir: () => Promise<Pick<IndexResponse, 'templatesDir' | 'templatesDirStatus'>>,
): Promise<TimelineResponse> {
  const excludedDirs = new Set<string>();
  checkPath(folderPath, excludedDirs);

  excludedDirs.add(validateRelativeDirPath(assetsDir || 'attachments', 'ASSETS_DIR').join('/'));
  const templates = await resolveTemplatesDir();
  if (templates.templatesDirStatus === 'configured' || templates.templatesDirStatus === 'autodetected') {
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
    checkPath(relPath, excludedDirs);
    const realPath = await fs.realpath(path.join(root, relPath));
    checkPath(realRelativePath(root, realPath), excludedDirs);
    return realPath;
  }

  const visitedRealDirs = new Set<string>();
  const candidates: Candidate[] = [];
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
      if (entry.isFile() && !isTimelineMarkdown(entry.name)) continue;

      const relPath = `${relDir}/${entry.name}`;
      const realPath = await resolvePath(relPath).catch(() => undefined);
      if (!realPath) continue;
      const stat = await fs.lstat(realPath, { bigint: true }).catch(() => undefined);
      if (stat?.isDirectory()) {
        await scan(realPath, relPath, false);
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

  const realFolder = await resolvePath(folderPath).catch((err) => {
    throw err instanceof HttpError ? err : folderError(err);
  });
  const stat = await fs.lstat(realFolder).catch((err) => { throw folderError(err); });
  if (!stat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Angiven sökväg är inte en mapp.');
  }
  await scan(realFolder, folderPath, true);

  const ranked = candidates.map((candidate) => ({ candidate, key: naturalSortKey(candidate.relPath) }));
  ranked.sort((a, b) => {
    const aTime = a.candidate.stat.mtimeNs;
    const bTime = b.candidate.stat.mtimeNs;
    if (aTime !== bTime) return aTime > bTime ? -1 : 1;
    return compareSortKeys(a.key, b.key) || comparePaths(a.candidate.relPath, b.candidate.relPath);
  });

  const files: TimelineFile[] = [];
  const selected = ranked.slice(0, MAX_TIMELINE_FILES);
  for (let offset = 0; offset < selected.length; offset += TIMELINE_READ_CONCURRENCY) {
    const batch = selected.slice(offset, offset + TIMELINE_READ_CONCURRENCY);
    const results = await Promise.all(batch.map(async ({ candidate }) => {
      // Recheck the target after scanning in case a link or file was replaced.
      const real = await resolvePath(candidate.relPath).catch(() => undefined);
      if (real !== candidate.realPath) return undefined;
      return readTimelineFile(candidate).catch(() => undefined);
    }));
    for (const file of results) {
      if (file) files.push(file);
    }
  }
  return { folderPath, files, truncated: ranked.length > MAX_TIMELINE_FILES };
}
