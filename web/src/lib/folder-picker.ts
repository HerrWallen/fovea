import { getBaseName, getParentDir, matchesSearch } from './storage';
import { findMatchingPath, hasNormalizedPath, samePath } from './path-normalize';

export type CreateItemMode = 'file' | 'folder' | 'kanban' | 'sketch';

export interface FolderBreadcrumb {
  path: string;
  label: string;
}

export interface FolderEntry {
  path: string;
  name: string;
}

export interface FolderSearchHit {
  path: string;
  name: string;
  parent: string;
  isRoot: boolean;
  isVirtual: boolean;
}

export function normalizeDirPath(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/');
}

/**
 * Computes the default target folder for the Create modal based on entry point,
 * active Mappzoom and configured Inkorg. Files and sketches use the Inkorg default.
 */
export function resolveCreateDefaultDir(params: {
  mode: CreateItemMode;
  contextDir: string | null;
  zoomedDir: string | null;
  inboxDir: string;
  dirs: string[];
}): string {
  const { mode, contextDir, zoomedDir, inboxDir, dirs } = params;

  // Explicit contextual target (right-click, hover-+, MobileFileBrowser) is always preserved
  if (contextDir !== null) {
    return normalizeDirPath(contextDir);
  }

  const normalizedZoom = normalizeDirPath(zoomedDir);
  const canonicalZoom = normalizedZoom ? (findMatchingPath(dirs, normalizedZoom) ?? normalizedZoom) : '';
  const normalizedInbox = normalizeDirPath(inboxDir);
  const canonicalInbox = normalizedInbox ? (findMatchingPath(dirs, normalizedInbox) ?? normalizedInbox) : '';

  if (canonicalZoom) {
    if (mode === 'folder' || mode === 'kanban') {
      return canonicalZoom;
    }
    if (!canonicalInbox) {
      return canonicalZoom;
    }
    // Match last segment of configured inboxDir case-insensitively against direct children of zoomedDir
    const inboxLeaf = getBaseName(canonicalInbox).normalize('NFC').toLocaleLowerCase('sv');
    const localInbox = dirs.find(
      (d) =>
        samePath(getParentDir(d), canonicalZoom) &&
        getBaseName(d).normalize('NFC').toLocaleLowerCase('sv') === inboxLeaf,
    );
    return localInbox ?? canonicalZoom;
  }

  // No Mappzoom active
  if (mode === 'folder' || mode === 'kanban') {
    return '';
  }
  return canonicalInbox;
}

/**
 * Resolves the target directory when switching modes inside CreateItemModal.
 * Preserves the current folder after manual navigation
 * or when opened with an explicit contextual folder; otherwise switches between
 * the automatic defaults.
 */
export function resolveDirOnModeChange(params: {
  currentDir: string;
  nextMode: CreateItemMode;
  hasManualNav: boolean;
  contextDir: string | null;
  zoomedDir: string | null;
  inboxDir: string;
  dirs: string[];
}): string {
  const { currentDir, nextMode, hasManualNav, contextDir, zoomedDir, inboxDir, dirs } = params;
  if (hasManualNav || contextDir !== null) {
    return currentDir;
  }
  return resolveCreateDefaultDir({
    mode: nextMode,
    contextDir: null,
    zoomedDir,
    inboxDir,
    dirs,
  });
}

/**
 * True when `dirPath` points to the configured Inkorg which does not yet exist on disk.
 */
export function isVirtualInboxDir(
  dirPath: string,
  inboxDir: string,
  dirs: string[],
): boolean {
  const normalizedDir = normalizeDirPath(dirPath);
  const normalizedInbox = normalizeDirPath(inboxDir);
  if (!normalizedDir || !normalizedInbox) return false;
  if (!samePath(normalizedDir, normalizedInbox)) return false;
  return !hasNormalizedPath(dirs, normalizedDir);
}

/**
 * Builds clickable breadcrumb segments from root (`""`) down to `currentDir`.
 */
export function getBreadcrumbSegments(
  currentDir: string,
  rootLabel: string,
): FolderBreadcrumb[] {
  const normalized = normalizeDirPath(currentDir);
  const segments: FolderBreadcrumb[] = [{ path: '', label: rootLabel }];
  if (!normalized) return segments;

  const parts = normalized.split('/');
  for (let i = 0; i < parts.length; i++) {
    segments.push({
      path: parts.slice(0, i + 1).join('/'),
      label: parts[i],
    });
  }
  return segments;
}

/**
 * Returns direct child folders of `currentDir` in the index's existing A-Ö order.
 */
export function getDirectChildDirs(dirs: string[], currentDir: string): FolderEntry[] {
  const normalized = normalizeDirPath(currentDir);
  return dirs
    .filter((d) => samePath(getParentDir(d), normalized))
    .map((d) => ({ path: d, name: getBaseName(d) }));
}

/**
 * Flat case-insensitive search across the entire Huvudmapp (never restricted by Mappzoom),
 * including the top-level Huvudmapp and a virtual configured Inkorg if it does not yet exist.
 */
export function searchFolders(
  dirs: string[],
  query: string,
  rootLabel: string,
  inboxDir = '',
): FolderSearchHit[] {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const hits: FolderSearchHit[] = [];

  if (matchesSearch(rootLabel, trimmed)) {
    hits.push({
      path: '',
      name: rootLabel,
      parent: '',
      isRoot: true,
      isVirtual: false,
    });
  }

  for (const dirPath of dirs) {
    if (matchesSearch(dirPath, trimmed)) {
      hits.push({
        path: dirPath,
        name: getBaseName(dirPath),
        parent: getParentDir(dirPath),
        isRoot: false,
        isVirtual: false,
      });
    }
  }

  const normalizedInbox = normalizeDirPath(inboxDir);
  if (
    normalizedInbox &&
    !hasNormalizedPath(dirs, normalizedInbox) &&
    matchesSearch(normalizedInbox, trimmed)
  ) {
    hits.push({
      path: normalizedInbox,
      name: getBaseName(normalizedInbox),
      parent: getParentDir(normalizedInbox),
      isRoot: false,
      isVirtual: true,
    });
  }

  return hits;
}
