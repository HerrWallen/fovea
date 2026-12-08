import { DEFAULT_PALETTE_ID, normalizePaletteId, type PaletteId } from './palettes';
import {
  buildNormalizedPathMap,
  findMatchingPath,
  normalizePathKey,
  samePath,
  stripDirPrefixNormalized,
} from './path-normalize';

const RECENT_FILES_KEY = 'fovea:recent-files';
const SIDEBAR_OPEN_KEY = 'fovea:sidebar-open';
const EXPANDED_DIRS_KEY = 'fovea:expanded-dirs';
const THEME_MODE_KEY = 'fovea:theme-mode';
const PALETTE_ID_KEY = 'fovea:palette';
const BULLET_THREADS_KEY = 'fovea:bullet-threads';
const SMOOTH_CURSOR_KEY = 'fovea:smooth-cursor';
const CURSOR_STYLE_KEY = 'fovea:cursor-style';
const LINE_WIDTH_KEY = 'fovea:line-width';
const LAST_OPEN_FILE_KEY = 'fovea:last-open-file';
const ZOOMED_DIR_KEY = 'fovea:zoomed-dir';
const LEGACY_ZOOMED_DIR_KEY = 'simp-md:zoomed-dir';
const MAX_RECENT_FILES = 8;

function getDefaultSessionStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Ignore restricted sessionStorage access
  }
  return null;
}

export function loadZoomedDir(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = getDefaultSessionStorage(),
): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ZOOMED_DIR_KEY);
    if (raw !== null) return raw.trim() || null;
    const legacy = storage.getItem(LEGACY_ZOOMED_DIR_KEY);
    if (legacy === null) return null;
    const zoomedDir = legacy.trim();
    try {
      if (zoomedDir) storage.setItem(ZOOMED_DIR_KEY, zoomedDir);
      storage.removeItem(LEGACY_ZOOMED_DIR_KEY);
    } catch {
      // The legacy value is still usable if storage cannot be updated.
    }
    return zoomedDir || null;
  } catch {
    return null;
  }
}

export function saveZoomedDir(
  dirPath: string | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null = getDefaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    const zoomedDir = dirPath?.trim();
    if (!zoomedDir) {
      clearZoomedDir(storage);
      return;
    }
    storage.setItem(ZOOMED_DIR_KEY, zoomedDir);
    storage.removeItem(LEGACY_ZOOMED_DIR_KEY);
  } catch {
    // Ignore
  }
}

export function clearZoomedDir(
  storage: Pick<Storage, 'removeItem'> | null = getDefaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(LEGACY_ZOOMED_DIR_KEY);
    storage.removeItem(ZOOMED_DIR_KEY);
  } catch {
    // Ignore
  }
}

export function loadLastOpenFile(storage?: Pick<Storage, 'getItem'>): string | null {
  try {
    const raw = (storage ?? localStorage).getItem(LAST_OPEN_FILE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveLastOpenFile(
  filePath: string,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    (storage ?? localStorage).setItem(LAST_OPEN_FILE_KEY, filePath);
  } catch {
    // Ignore
  }
}

export function clearLastOpenFile(storage?: Pick<Storage, 'removeItem'>): void {
  try {
    (storage ?? localStorage).removeItem(LAST_OPEN_FILE_KEY);
  } catch {
    // Ignore
  }
}

export type ThemeMode = 'system' | 'light' | 'dark';
export type LineWidthMode = 'narrow' | 'normal' | 'wide';

export function loadRawThemeMode(): ThemeMode | null {
  try {
    const raw = localStorage.getItem(THEME_MODE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
    return null;
  } catch {
    return null;
  }
}

export function loadThemeMode(): ThemeMode {
  return loadRawThemeMode() ?? 'system';
}

export function saveThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_MODE_KEY, mode);
  } catch {
    // Ignore
  }
}

export function loadPaletteId(): PaletteId {
  try {
    return normalizePaletteId(localStorage.getItem(PALETTE_ID_KEY));
  } catch {
    return DEFAULT_PALETTE_ID;
  }
}

export function savePaletteId(paletteId: PaletteId): void {
  try {
    localStorage.setItem(PALETTE_ID_KEY, normalizePaletteId(paletteId));
  } catch {
    // Ignore
  }
}

export function loadBulletThreads(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    return (storage ?? localStorage).getItem(BULLET_THREADS_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveBulletThreads(enabled: boolean, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(BULLET_THREADS_KEY, String(enabled));
  } catch {
    // Ignore restricted localStorage access.
  }
}

export function loadSmoothCursor(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    return (storage ?? localStorage).getItem(SMOOTH_CURSOR_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveSmoothCursor(enabled: boolean, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(SMOOTH_CURSOR_KEY, String(enabled));
  } catch {
    // Ignore restricted localStorage access.
  }
}

export function loadCursorStyle(storage?: Pick<Storage, 'getItem'>): 'line' | 'block' {
  try {
    return (storage ?? localStorage).getItem(CURSOR_STYLE_KEY) === 'block' ? 'block' : 'line';
  } catch {
    return 'line';
  }
}

export function saveCursorStyle(
  style: 'line' | 'block',
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    (storage ?? localStorage).setItem(CURSOR_STYLE_KEY, style);
  } catch {
    // Ignore restricted localStorage access.
  }
}

export function loadLineWidth(): LineWidthMode {
  try {
    const raw = localStorage.getItem(LINE_WIDTH_KEY);
    if (raw === 'narrow' || raw === 'normal' || raw === 'wide') return raw;
    return 'normal';
  } catch {
    return 'normal';
  }
}

export function saveLineWidth(mode: LineWidthMode): void {
  try {
    localStorage.setItem(LINE_WIDTH_KEY, mode);
  } catch {
    // Ignore
  }
}

function recentFilesKey(scopeKey?: string | null): string {
  return scopeKey ? `${RECENT_FILES_KEY}:${scopeKey}` : RECENT_FILES_KEY;
}

export function loadRecentFiles(
  scopeKey?: string | null,
  storage?: Pick<Storage, 'getItem'>,
): string[] {
  try {
    const raw = (storage ?? localStorage).getItem(recentFilesKey(scopeKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveRecentFiles(
  paths: string[],
  scopeKey?: string | null,
  storage?: Pick<Storage, 'setItem'>,
): string[] {
  const trimmed = paths.slice(0, MAX_RECENT_FILES);
  try {
    (storage ?? localStorage).setItem(recentFilesKey(scopeKey), JSON.stringify(trimmed));
  } catch {
    // Ignore quota errors
  }
  return trimmed;
}

export function pushRecentFile(
  current: string[],
  filePath: string,
  scopeKey?: string | null,
  storage?: Pick<Storage, 'setItem'>,
): string[] {
  const next = [filePath, ...current.filter((p) => !samePath(p, filePath))];
  return saveRecentFiles(next, scopeKey, storage);
}

export function replaceRecentFile(
  current: string[],
  oldPath: string,
  newPath: string,
  scopeKey?: string | null,
  storage?: Pick<Storage, 'setItem'>,
): string[] {
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const p of current) {
    const candidate = samePath(p, oldPath) ? newPath : p;
    const key = normalizePathKey(candidate);
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(candidate);
    }
  }
  return saveRecentFiles(deduped, scopeKey, storage);
}

export function pruneRecentFiles(
  current: string[],
  existingFiles: Set<string>,
  scopeKey?: string | null,
  storage?: Pick<Storage, 'setItem'>,
): string[] {
  const normalizedMap = buildNormalizedPathMap(existingFiles);
  const seen = new Set<string>();
  const next: string[] = [];
  let changed = false;
  for (const p of current) {
    const key = normalizePathKey(p);
    const canonical = normalizedMap.get(key);
    if (!canonical || seen.has(key)) {
      changed = true;
      continue;
    }
    seen.add(key);
    if (canonical !== p) changed = true;
    next.push(canonical);
  }
  if (changed || next.length !== current.length) {
    return saveRecentFiles(next, scopeKey, storage);
  }
  return current;
}

export function loadSidebarOpen(): boolean {
  try {
    const raw = localStorage.getItem(SIDEBAR_OPEN_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function saveSidebarOpen(open: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_OPEN_KEY, open ? 'true' : 'false');
  } catch {
    // Ignore
  }
}

export function loadExpandedDirs(): Set<string> {
  try {
    const raw = localStorage.getItem(EXPANDED_DIRS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === 'string'));
    }
    return new Set();
  } catch {
    return new Set();
  }
}

export function saveExpandedDirs(dirs: Set<string>): void {
  try {
    localStorage.setItem(EXPANDED_DIRS_KEY, JSON.stringify(Array.from(dirs)));
  } catch {
    // Ignore
  }
}

// --- URL helpers (/?file=..., /?board=..., /?timeline=..., /?cards=...) ---

export function getFileFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const file = params.get('file');
  return file && file.trim() ? file : null;
}

export function getBoardFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const board = params.get('board');
  return board && board.trim() ? board : null;
}

export function getTimelineFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const timeline = params.get('timeline');
  return timeline && timeline.trim() ? timeline : null;
}

export function getCardsFromUrl(): string | null {
  const cards = new URLSearchParams(window.location.search).get('cards');
  return cards?.trim() ? cards : null;
}

export function buildFileUrl(filePath: string): string {
  return `/?file=${encodeURIComponent(filePath)}`;
}

export function buildBoardUrl(boardPath: string): string {
  return `/?board=${encodeURIComponent(boardPath)}`;
}

export function buildTimelineUrl(dirPath: string): string {
  return `/?timeline=${encodeURIComponent(dirPath)}`;
}

export function buildCardsUrl(dirPath: string): string {
  return `/?cards=${encodeURIComponent(dirPath)}`;
}

export function updateFileUrl(filePath: string | null, replace = false): void {
  const nextUrl = filePath ? buildFileUrl(filePath) : '/';
  const currentUrl = window.location.pathname + window.location.search;
  if (currentUrl === nextUrl) return;
  if (replace) {
    window.history.replaceState(null, '', nextUrl);
  } else {
    window.history.pushState(null, '', nextUrl);
  }
}

export function updateBoardUrl(boardPath: string | null, replace = false): void {
  const nextUrl = boardPath ? buildBoardUrl(boardPath) : '/';
  const currentUrl = window.location.pathname + window.location.search;
  if (currentUrl === nextUrl) return;
  if (replace) {
    window.history.replaceState(null, '', nextUrl);
  } else {
    window.history.pushState(null, '', nextUrl);
  }
}

export function updateTimelineUrl(dirPath: string | null, replace = false): void {
  updateFolderViewUrl(dirPath ? buildTimelineUrl(dirPath) : '/', replace);
}

export function updateCardsUrl(dirPath: string | null, replace = false): void {
  updateFolderViewUrl(dirPath ? buildCardsUrl(dirPath) : '/', replace);
}

function updateFolderViewUrl(nextUrl: string, replace: boolean): void {
  const currentUrl = window.location.pathname + window.location.search;
  if (currentUrl === nextUrl) return;
  if (replace) {
    window.history.replaceState(null, '', nextUrl);
  } else {
    window.history.pushState(null, '', nextUrl);
  }
}

// --- Multi-term recursive search ---

export function matchesSearch(target: string, rawQuery: string): boolean {
  const terms = rawQuery
    .trim()
    .normalize('NFC')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (terms.length === 0) return true;
  const hay = target.normalize('NFC').toLowerCase();
  return terms.every((term) => hay.includes(term));
}

// --- Tree builder ---

export interface TreeNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  children?: TreeNode[];
}

export function buildFileTree(dirs: string[], files: string[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  const ensureDir = (dirPath: string): TreeNode => {
    const existing = dirMap.get(dirPath);
    if (existing) return existing;

    const parts = dirPath.split('/');
    const name = parts[parts.length - 1];
    const node: TreeNode = { name, path: dirPath, type: 'dir', children: [] };
    dirMap.set(dirPath, node);

    if (parts.length === 1) {
      root.push(node);
    } else {
      const parentPath = parts.slice(0, -1).join('/');
      const parent = ensureDir(parentPath);
      parent.children!.push(node);
    }
    return node;
  };

  for (const d of dirs) {
    ensureDir(d);
  }

  for (const f of files) {
    const parts = f.split('/');
    const name = parts[parts.length - 1];
    const fileNode: TreeNode = { name, path: f, type: 'file' };
    if (parts.length === 1) {
      root.push(fileNode);
    } else {
      const parentPath = parts.slice(0, -1).join('/');
      const parent = ensureDir(parentPath);
      parent.children!.push(fileNode);
    }
  }

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      if (a.type === 'file') {
        const aMd = a.name.toLowerCase().endsWith('.md');
        const bMd = b.name.toLowerCase().endsWith('.md');
        if (aMd !== bMd) return aMd ? -1 : 1;
      }
      return a.name.localeCompare(b.name, 'sv', { numeric: true, sensitivity: 'base' });
    });
    for (const n of nodes) {
      if (n.children) sortNodes(n.children);
    }
  };

  sortNodes(root);
  return root;
}

export function getBaseName(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return idx === -1 ? trimmed : trimmed.slice(idx + 1);
}

export function getParentDir(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

// --- Folder zoom helpers ---

export function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  if (!dirPath) return true;
  return stripDirPrefixNormalized(targetPath, dirPath) !== null;
}

export function filterDirsForZoom(dirs: string[], zoomedDir: string | null): string[] {
  if (!zoomedDir) return dirs;
  return dirs.filter((d) => isPathInsideDir(d, zoomedDir));
}

export function filterFilesForZoom(files: string[], zoomedDir: string | null): string[] {
  if (!zoomedDir) return files;
  return files.filter((f) => isPathInsideDir(f, zoomedDir));
}

export function getSubtreeForZoom(tree: TreeNode[], zoomedDir: string | null): TreeNode[] {
  if (!zoomedDir) return tree;
  const parts = zoomedDir.split('/').filter(Boolean);
  let currentNodes = tree;
  for (const part of parts) {
    const match = currentNodes.find((n) => n.type === 'dir' && samePath(n.name, part));
    if (!match) return [];
    currentNodes = match.children ?? [];
  }
  return currentNodes;
}

export function validateZoomedDir(zoomedDir: string | null, dirs: string[]): string | null {
  if (!zoomedDir) return null;
  return findMatchingPath(dirs, zoomedDir) ?? null;
}

export function formatZoomSearchParent(fullPath: string, zoomedDir: string | null): string {
  const parent = getParentDir(fullPath);
  if (!zoomedDir) return parent;
  if (samePath(parent, zoomedDir)) return '';
  const stripped = stripDirPrefixNormalized(parent, zoomedDir);
  if (stripped !== null) {
    return stripped;
  }
  return parent;
}
