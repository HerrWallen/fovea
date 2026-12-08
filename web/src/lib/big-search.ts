import type { ContentSearchFileHit } from '../api';
import {
  buildNormalizedPathMap,
  hasNormalizedPath,
  normalizePathKey,
  samePath,
  stripDirPrefixNormalized,
} from './path-normalize';
import {
  filterDirsForZoom,
  filterFilesForZoom,
  formatZoomSearchParent,
  getBaseName,
  isPathInsideDir,
  matchesSearch,
} from './storage';

export const BIG_SEARCH_MAX_SNIPPETS = 4;
export const BIG_SEARCH_CONTEXT_CHARS = 180;
export const BIG_SEARCH_DEBOUNCE_MS = 250;

export type BigSearchScopeMode = 'zoom' | 'all';
export type BigSearchColumn = 'left' | 'right';
export type BigSearchOpenSource = 'button' | 'shortcut' | 'bridge';

export interface BigSearchSessionMemory {
  query: string;
  zoomedDir: string | null;
  scopeMode: BigSearchScopeMode;
}

export type BigSearchLeftItem =
  | { kind: 'dir'; path: string; name: string; parent: string }
  | { kind: 'file'; path: string; name: string; parent: string }
  | { kind: 'recent'; path: string; name: string; parent: string };

export interface BigSearchRightItem {
  kind: 'snippet';
  path: string;
  name: string;
  parent: string;
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchLength: number;
  query: string;
}

export interface BigSearchSelection {
  column: BigSearchColumn;
  index: number;
  userNavigated: boolean;
}

export interface BigSearchOpenResolution {
  query: string;
  selectAll: boolean;
  scopeMode: BigSearchScopeMode;
}

export function isZoomDirAvailable(zoomedDir: string | null, dirs?: string[]): boolean {
  if (!zoomedDir) return false;
  if (!dirs || dirs.length === 0) return true;
  return hasNormalizedPath(dirs, zoomedDir);
}

export function getEffectiveSearchDir(
  zoomedDir: string | null,
  scopeMode: BigSearchScopeMode,
  dirs?: string[],
): string | null {
  if (scopeMode === 'all') return null;
  if (!isZoomDirAvailable(zoomedDir, dirs)) return null;
  return zoomedDir;
}

/**
 * Resolves initial query, selection behavior, and scope mode when opening Storsök.
 * Priority:
 *  1. Bridge from sidebar Cmd/Ctrl+K
 *  2. Single-line editor selection (when opened via Cmd/Ctrl+Shift+F)
 *  3. Last session search term (selected, as long as Mappzoom is unchanged)
 */
export function resolveBigSearchOpenState(params: {
  source: BigSearchOpenSource;
  bridgeQuery?: string | null;
  editorSelection?: string | null;
  memory: BigSearchSessionMemory | null;
  zoomedDir: string | null;
  dirs?: string[];
}): BigSearchOpenResolution {
  const zoomAvailable = isZoomDirAvailable(params.zoomedDir, params.dirs);
  const memoryMatchesZoom =
    params.memory !== null &&
    (params.memory.zoomedDir === params.zoomedDir || samePath(params.memory.zoomedDir, params.zoomedDir));

  const scopeMode: BigSearchScopeMode = !zoomAvailable
    ? 'all'
    : memoryMatchesZoom
      ? params.memory!.scopeMode
      : 'zoom';

  if (params.source === 'bridge') {
    const bridged = params.bridgeQuery?.trim() ?? '';
    if (bridged) {
      return { query: bridged, selectAll: false, scopeMode };
    }
  }

  if (params.source === 'shortcut') {
    const selected = params.editorSelection?.trim() ?? '';
    if (selected && !selected.includes('\n') && !selected.includes('\r')) {
      return { query: selected, selectAll: true, scopeMode };
    }
  }

  if (memoryMatchesZoom && params.memory!.query) {
    return { query: params.memory!.query, selectAll: true, scopeMode };
  }

  return { query: '', selectAll: false, scopeMode };
}

export function buildBigSearchLeftItems(params: {
  query: string;
  dirs: string[];
  files: string[];
  recentFiles: string[];
  activeDir: string | null;
}): BigSearchLeftItem[] {
  const visibleDirs = filterDirsForZoom(params.dirs, params.activeDir);
  const visibleFiles = filterFilesForZoom(params.files, params.activeDir);
  const trimmed = params.query.trim();

  if (!trimmed) {
    const visibleFileMap = buildNormalizedPathMap(visibleFiles);
    return params.recentFiles
      .map((p) => visibleFileMap.get(normalizePathKey(p)))
      .filter((p): p is string => Boolean(p))
      .map((filePath) => ({
        kind: 'recent',
        path: filePath,
        name: getBaseName(filePath),
        parent: formatZoomSearchParent(filePath, params.activeDir),
      }));
  }

  const matchTarget = (fullPath: string) =>
    params.activeDir ? (stripDirPrefixNormalized(fullPath, params.activeDir) ?? fullPath) : fullPath;

  const matchedDirs: BigSearchLeftItem[] = visibleDirs
    .filter((d) => matchesSearch(matchTarget(d), trimmed))
    .map((d) => ({
      kind: 'dir',
      path: d,
      name: getBaseName(d),
      parent: formatZoomSearchParent(d, params.activeDir),
    }));

  const matchedFiles: BigSearchLeftItem[] = visibleFiles
    .filter((f) => matchesSearch(matchTarget(f), trimmed))
    .map((f) => ({
      kind: 'file',
      path: f,
      name: getBaseName(f),
      parent: formatZoomSearchParent(f, params.activeDir),
    }));

  return [...matchedDirs, ...matchedFiles];
}

export function flattenContentHits(
  hits: ContentSearchFileHit[],
  activeDir: string | null,
  query: string,
): BigSearchRightItem[] {
  const trimmed = query.trim();
  const items: BigSearchRightItem[] = [];
  for (const hit of hits) {
    const parent = formatZoomSearchParent(hit.path, activeDir);
    for (const snippet of hit.snippets) {
      items.push({
        kind: 'snippet',
        path: hit.path,
        name: hit.name,
        parent,
        line: snippet.line,
        column: snippet.column,
        text: snippet.text,
        matchStart: snippet.matchStart,
        matchLength: snippet.matchLength,
        query: trimmed,
      });
    }
  }
  return items;
}

export function createInitialBigSearchSelection(
  leftCount: number,
  rightCount: number,
): BigSearchSelection {
  if (leftCount > 0) {
    return { column: 'left', index: 0, userNavigated: false };
  }
  if (rightCount > 0) {
    return { column: 'right', index: 0, userNavigated: false };
  }
  return { column: 'left', index: -1, userNavigated: false };
}

export function reconcileBigSearchSelection(
  current: BigSearchSelection,
  leftCount: number,
  rightCount: number,
): BigSearchSelection {
  if (leftCount === 0 && rightCount === 0) {
    return { column: 'left', index: -1, userNavigated: current.userNavigated };
  }

  if (!current.userNavigated) {
    if (leftCount > 0) {
      return { column: 'left', index: 0, userNavigated: false };
    }
    return { column: 'right', index: 0, userNavigated: false };
  }

  if (current.column === 'left') {
    if (leftCount > 0) {
      const clamped = current.index < 0 ? 0 : Math.min(current.index, leftCount - 1);
      return { column: 'left', index: clamped, userNavigated: true };
    }
    return { column: 'right', index: 0, userNavigated: true };
  }

  if (rightCount > 0) {
    const clamped = current.index < 0 ? 0 : Math.min(current.index, rightCount - 1);
    return { column: 'right', index: clamped, userNavigated: true };
  }
  return { column: 'left', index: 0, userNavigated: true };
}

export function stepBigSearchSelection(
  current: BigSearchSelection,
  delta: -1 | 1,
  leftCount: number,
  rightCount: number,
): BigSearchSelection {
  if (leftCount === 0 && rightCount === 0) {
    return { column: 'left', index: -1, userNavigated: true };
  }

  let activeCol = current.column;
  let count = activeCol === 'left' ? leftCount : rightCount;
  if (count === 0) {
    activeCol = activeCol === 'left' ? 'right' : 'left';
    count = activeCol === 'left' ? leftCount : rightCount;
    return {
      column: activeCol,
      index: delta > 0 ? 0 : count - 1,
      userNavigated: true,
    };
  }

  if (current.index < 0) {
    return {
      column: activeCol,
      index: delta > 0 ? 0 : count - 1,
      userNavigated: true,
    };
  }

  const nextIndex = Math.max(0, Math.min(count - 1, current.index + delta));
  return {
    column: activeCol,
    index: nextIndex,
    userNavigated: true,
  };
}

export function switchBigSearchColumn(
  current: BigSearchSelection,
  leftCount: number,
  rightCount: number,
): BigSearchSelection {
  if (leftCount === 0 && rightCount === 0) {
    return current;
  }

  const targetCol: BigSearchColumn = current.column === 'left' ? 'right' : 'left';
  const targetCount = targetCol === 'left' ? leftCount : rightCount;
  if (targetCount > 0) {
    return {
      column: targetCol,
      index: 0,
      userNavigated: true,
    };
  }

  const currentCount = current.column === 'left' ? leftCount : rightCount;
  if (currentCount > 0) {
    return {
      column: current.column,
      index: current.index < 0 ? 0 : Math.min(current.index, currentCount - 1),
      userNavigated: true,
    };
  }

  return current;
}

export type BigSearchEnterTarget =
  | { side: 'left'; item: BigSearchLeftItem }
  | { side: 'right'; item: BigSearchRightItem };

export function resolveBigSearchEnterTarget(
  selection: BigSearchSelection,
  leftItems: BigSearchLeftItem[],
  rightItems: BigSearchRightItem[],
): BigSearchEnterTarget | null {
  if (
    selection.column === 'left' &&
    selection.index >= 0 &&
    selection.index < leftItems.length
  ) {
    return { side: 'left', item: leftItems[selection.index] };
  }
  if (
    selection.column === 'right' &&
    selection.index >= 0 &&
    selection.index < rightItems.length
  ) {
    return { side: 'right', item: rightItems[selection.index] };
  }
  if (leftItems.length > 0) {
    return { side: 'left', item: leftItems[0] };
  }
  if (rightItems.length > 0) {
    return { side: 'right', item: rightItems[0] };
  }
  return null;
}

export function shouldExitZoomForFolder(
  folderPath: string,
  zoomedDir: string | null,
): boolean {
  if (!zoomedDir) return false;
  return !samePath(folderPath, zoomedDir) && !isPathInsideDir(folderPath, zoomedDir);
}
