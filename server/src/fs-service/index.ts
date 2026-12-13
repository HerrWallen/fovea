import fs from 'node:fs/promises';
import path from 'node:path';
import { getCards, type CardsResponse } from '../cards.js';
import { getTimeline, type TimelineResponse } from '../timeline.js';
import { isKanbanDirReal } from './kanban.js';
import {
  HttpError,
  formatMtime,
  isAllowedFile,
  isInsideAssetsDir,
  isMarkdownFile,
  isWithinRoot,
  naturalCompare,
  parseRelativePath,
  resolveExistingPath,
  validateRelativeDirPath,
} from './paths.js';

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

export interface IndexResponse {
  dirs: string[];
  files: string[];
  kanbanDirs: string[];
  inboxDir: string;
  assetsDir: string;
  templatesDir: string;
  templatesDirStatus: 'configured' | 'autodetected' | 'missing' | 'none';
}

async function hasMarkdownFilesRecursive(
  rootRealPath: string,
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
    if (!isWithinRoot(rootRealPath, real)) continue;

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
      if (await hasMarkdownFilesRecursive(rootRealPath, real, visitedDirs)) {
        return true;
      }
    }
  }
  return false;
}

export async function listDirectory(
  rootRealPath: string,
  rawPath = '',
  assetsDir = 'attachments',
): Promise<TreeResponse> {
  const segments = parseRelativePath(rawPath, true);
  const { realPath } = await resolveExistingPath(rootRealPath, segments);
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

    if (!isWithinRoot(rootRealPath, entryRealPath)) {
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
    const realRelPath = path.relative(rootRealPath, entryRealPath).split(path.sep).join('/');
    const insideAssets =
      isInsideAssetsDir(relPath, normalizedAssetsDir) ||
      isInsideAssetsDir(realRelPath, normalizedAssetsDir);

    if (entryStat.isDirectory()) {
      if (insideAssets) {
        const hasMd = await hasMarkdownFilesRecursive(rootRealPath, entryRealPath);
        if (!hasMd) continue;
      }
      const isKanban = !insideAssets && (await isKanbanDirReal(entryRealPath));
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
    return naturalCompare(a.name, b.name);
  });

  return {
    path: segments.join('/'),
    entries,
  };
}

export async function resolveTemplatesDir(
  rootRealPath: string,
  configured: string,
): Promise<Pick<IndexResponse, 'templatesDir' | 'templatesDirStatus'>> {
  const segments = validateRelativeDirPath(configured, 'TEMPLATES_DIR');
  if (segments.length) {
    const templatesDir = segments.join('/');
    const realDir = await resolveExistingPath(rootRealPath, segments)
      .then(async ({ realPath }) =>
        realPath !== rootRealPath && (await fs.stat(realPath)).isDirectory() ? realPath : null,
      )
      .catch(() => null);
    if (!realDir) return { templatesDir, templatesDirStatus: 'missing' };
    const diskPath = path.relative(rootRealPath, realDir).split(path.sep).join('/');
    return {
      templatesDir: diskPath.toLowerCase() === templatesDir.toLowerCase() ? diskPath : templatesDir,
      templatesDirStatus: 'configured',
    };
  }

  const entries = await fs.readdir(rootRealPath, { withFileTypes: true }).catch(() => []);
  const candidates = entries
    .filter((entry) => entry.isDirectory() && entry.name.toLowerCase() === 'templates')
    .map((entry) => entry.name)
    .sort();
  const templatesDir =
    ['Templates', 'templates'].find((name) => candidates.includes(name)) ?? candidates[0] ?? '';
  return { templatesDir, templatesDirStatus: templatesDir ? 'autodetected' : 'none' };
}

/**
 * Recursively lists all visible subdirectories and allowed files under rootRealPath.
 * Skips hidden entries ("."), non-allowed files, broken symlinks, symlinks escaping root, and symlink cycles.
 */
export async function listIndex(
  rootRealPath: string,
  inboxDir = '',
  assetsDir = 'attachments',
  templatesDir = '',
): Promise<IndexResponse> {
  const templates = await resolveTemplatesDir(rootRealPath, templatesDir);
  const dirs: string[] = [];
  const files: string[] = [];
  const kanbanDirs: string[] = [];
  const visitedRealDirs = new Set<string>([rootRealPath]);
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

      if (!isWithinRoot(rootRealPath, entryRealPath)) {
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
        .relative(rootRealPath, entryRealPath)
        .split(path.sep)
        .join('/');
      const insideAssets =
        isInsideAssetsDir(relPath, normalizedAssetsDir) ||
        isInsideAssetsDir(realRelPath, normalizedAssetsDir);

      if (entryStat.isDirectory()) {
        if (visitedRealDirs.has(entryRealPath)) continue;
        visitedRealDirs.add(entryRealPath);
        if (!insideAssets || (await hasMarkdownFilesRecursive(rootRealPath, entryRealPath))) {
          dirs.push(relPath);
        }
        if (!insideAssets && (await isKanbanDirReal(entryRealPath))) {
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

  await walk(rootRealPath, []);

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

  visibleDirs.sort(naturalCompare);
  visibleKanbanDirs.sort(naturalCompare);
  files.sort(naturalCompare);

  return {
    dirs: visibleDirs,
    files,
    kanbanDirs: visibleKanbanDirs,
    inboxDir,
    assetsDir: normalizedAssetsDir,
    ...templates,
  };
}

export async function getTimelineForRoot(
  rootRealPath: string,
  rawPath: string,
  assetsDir = 'attachments',
  templatesDir = '',
): Promise<TimelineResponse> {
  return getTimeline(rootRealPath, rawPath, assetsDir, () =>
    resolveTemplatesDir(rootRealPath, templatesDir),
  );
}

export async function getCardsForRoot(
  rootRealPath: string,
  rawPath: string,
  assetsDir = 'attachments',
  templatesDir = '',
): Promise<CardsResponse> {
  return getCards(rootRealPath, rawPath, assetsDir, () =>
    resolveTemplatesDir(rootRealPath, templatesDir),
  );
}
