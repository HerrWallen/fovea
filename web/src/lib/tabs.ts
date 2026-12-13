import { translate } from '../i18n/translations';
import { getFileCategory, type FileCategory, type TextFormatMeta } from './file-types';
import {
  buildNormalizedPathMap,
  normalizePathKey,
  samePath,
} from './path-normalize';
import { getBaseName } from './storage';

export const MAX_RECENTLY_CLOSED_TABS = 15;

const TABS_STORAGE_PREFIX = 'fovea:desktop-tabs:';

export type TabKind = 'doc' | 'board' | 'timeline' | 'cards';
type FolderTabKind = Exclude<TabKind, 'doc'>;

export interface TabDocState {
  id: string;
  kind?: TabKind;
  path: string;
  name: string;
  etag: string;
  mtime?: string;
  birthtime?: string;
  size?: number;
  fileCategory?: FileCategory;
  readOnly?: boolean;
  encodingWarning?: boolean;
  hasBom?: boolean;
  lineEnding?: '\r\n' | '\n';
  textFormat?: TextFormatMeta;
  tooLargeError?: { size: number; maxBytes: number } | null;
  readError?: string | null;
  savedContent: string;
  content: string;
  isDraft: boolean;
  targetDir?: string;
  hasConflict: boolean;
  missingOnDisk: boolean;
  saveError: string | null;
  scrollTop?: number;
  selectionAnchor?: number;
  selectionHead?: number;
}

export interface NewTabDocInput {
  path: string;
  name: string;
  etag: string;
  mtime?: string;
  birthtime?: string;
  size?: number;
  fileCategory?: FileCategory;
  readOnly?: boolean;
  encodingWarning?: boolean;
  hasBom?: boolean;
  lineEnding?: '\r\n' | '\n';
  textFormat?: TextFormatMeta;
  tooLargeError?: { size: number; maxBytes: number } | null;
  readError?: string | null;
  savedContent: string;
  content: string;
}

export interface RecentlyClosedTab {
  path: string;
  name: string;
  closedAt: number;
  kind?: TabKind;
}

export interface TabsState {
  tabs: TabDocState[];
  activeTabId: string | null;
  recentlyClosed: RecentlyClosedTab[];
}

export interface PersistedTabEntry {
  kind: TabKind;
  path: string;
}

export interface PersistedTabsSnapshot {
  openPaths: string[];
  activePath: string | null;
  openEntries?: PersistedTabEntry[];
  activeEntry?: PersistedTabEntry | null;
  recentlyClosed: RecentlyClosedTab[];
}

let tabIdCounter = 1;

export function generateTabId(): string {
  tabIdCounter += 1;
  return `tab-${Date.now().toString(36)}-${tabIdCounter.toString(36)}`;
}

export function createEmptyTabsState(): TabsState {
  return {
    tabs: [],
    activeTabId: null,
    recentlyClosed: [],
  };
}

export function getTabTitle(tab: Pick<TabDocState, 'name' | 'isDraft' | 'kind'>): string {
  if (tab.kind === 'board') {
    return tab.name || translate('desktopTabBar.kanbanBoard');
  }
  if (tab.kind === 'timeline') {
    return tab.name || translate('desktopTabBar.timelineView');
  }
  if (tab.kind === 'cards') {
    return tab.name || translate('desktopTabBar.cardsView');
  }
  if (tab.isDraft) {
    return translate('workspace.newNote');
  }
  const stripped = tab.name.replace(/\.md$/i, '').trim();
  return stripped || tab.name || translate('tabs.untitled');
}

export function isTabDirty(tab: TabDocState): boolean {
  if ((tab.kind ?? 'doc') !== 'doc') return false;
  if (tab.isDraft) {
    return tab.content.length > 0;
  }
  return tab.content !== tab.savedContent;
}

/**
 * True when a tab failed to save (e.g. 409 conflict, 404 missing, or write error)
 * and must display a subtle indicator dot and block silent closing.
 */
export function isTabAttentionNeeded(tab: TabDocState): boolean {
  return tab.hasConflict || tab.missingOnDisk || Boolean(tab.saveError);
}

export function getActiveTab(state: TabsState): TabDocState | null {
  if (!state.activeTabId) return null;
  return state.tabs.find((t) => t.id === state.activeTabId) ?? null;
}

export function findTabByPath(state: TabsState, filePath: string): TabDocState | undefined {
  return state.tabs.find((t) => (t.kind ?? 'doc') === 'doc' && !t.isDraft && samePath(t.path, filePath));
}

export function findTabByBoardPath(state: TabsState, boardPath: string): TabDocState | undefined {
  return state.tabs.find((t) => t.kind === 'board' && samePath(t.path, boardPath));
}

export function findTabByTimelinePath(state: TabsState, dirPath: string): TabDocState | undefined {
  return state.tabs.find((t) => t.kind === 'timeline' && samePath(t.path, dirPath));
}

export function findTabByCardsPath(state: TabsState, dirPath: string): TabDocState | undefined {
  return state.tabs.find((t) => t.kind === 'cards' && samePath(t.path, dirPath));
}

function resolveTabFileCategory(
  fileName: string,
  fallback?: FileCategory,
): FileCategory | undefined {
  const computed = fileName ? getFileCategory(fileName) : null;
  return computed ?? fallback;
}

function makeSavedTab(id: string, doc: NewTabDocInput): TabDocState {
  return {
    id,
    kind: 'doc',
    path: doc.path,
    name: doc.name,
    etag: doc.etag,
    mtime: doc.mtime,
    birthtime: doc.birthtime,
    size: doc.size,
    fileCategory: resolveTabFileCategory(doc.name || doc.path, doc.fileCategory),
    readOnly: doc.readOnly,
    encodingWarning: doc.encodingWarning,
    hasBom: doc.hasBom,
    lineEnding: doc.lineEnding,
    textFormat: doc.textFormat,
    tooLargeError: doc.tooLargeError,
    readError: doc.readError,
    savedContent: doc.savedContent,
    content: doc.content,
    isDraft: false,
    hasConflict: false,
    missingOnDisk: false,
    saveError: null,
  };
}

function makeFolderTab(id: string, kind: FolderTabKind, path: string, name: string): TabDocState {
  return {
    id,
    kind,
    path,
    name,
    etag: '',
    savedContent: '',
    content: '',
    isDraft: false,
    hasConflict: false,
    missingOnDisk: false,
    saveError: null,
  };
}

function removePathFromRecentlyClosed(
  list: RecentlyClosedTab[],
  targetPath: string,
  kind: TabKind = 'doc',
): RecentlyClosedTab[] {
  if (!targetPath) return list;
  const filtered = list.filter(
    (item) => !(samePath(item.path, targetPath) && (item.kind ?? 'doc') === kind),
  );
  return filtered.length === list.length ? list : filtered;
}

/**
 * Opens a saved file in the active tab (single-click in sidebar/search or wikilink).
 * Deduplicates: if the file is already open in any tab, switches to that tab instead.
 * Opens a separate document tab when a folder view is active.
 */
export function openFileInActiveTab(
  state: TabsState,
  doc: NewTabDocInput,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  const existing = findTabByPath(state, doc.path);
  if (existing) {
    const nextTabs =
      existing.path !== doc.path || existing.name !== doc.name
        ? state.tabs.map((t) =>
            t.id === existing.id ? { ...t, path: doc.path, name: doc.name } : t,
          )
        : state.tabs;
    return {
      state: {
        ...state,
        tabs: nextTabs,
        activeTabId: existing.id,
        recentlyClosed: removePathFromRecentlyClosed(state.recentlyClosed, doc.path, 'doc'),
      },
      tabId: existing.id,
      reusedExisting: true,
    };
  }

  const nextRecentlyClosed = removePathFromRecentlyClosed(state.recentlyClosed, doc.path, 'doc');
  const activeIdx = state.activeTabId
    ? state.tabs.findIndex((t) => t.id === state.activeTabId)
    : -1;

  if (activeIdx === -1 || (state.tabs[activeIdx].kind ?? 'doc') !== 'doc') {
    const tab = makeSavedTab(nextId, doc);
    return {
      state: {
        tabs: [...state.tabs, tab],
        activeTabId: tab.id,
        recentlyClosed: nextRecentlyClosed,
      },
      tabId: tab.id,
      reusedExisting: false,
    };
  }

  // Replace the active tab's content in-place (preserving strip position and id)
  const targetId = state.tabs[activeIdx].id;
  const replaced = makeSavedTab(targetId, doc);
  const nextTabs = state.tabs.slice();
  nextTabs[activeIdx] = replaced;

  return {
    state: {
      tabs: nextTabs,
      activeTabId: targetId,
      recentlyClosed: nextRecentlyClosed,
    },
    tabId: targetId,
    reusedExisting: false,
  };
}

/**
 * Opens a kanban board in its own tab (or switches to it if already open).
 */
export function openBoardInTab(
  state: TabsState,
  boardPath: string,
  boardName: string,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  return openFolderInTab(state, 'board', boardPath, boardName, nextId);
}

export function openTimelineInTab(
  state: TabsState,
  dirPath: string,
  dirName: string,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  return openFolderInTab(state, 'timeline', dirPath, dirName, nextId);
}

export function openCardsInTab(
  state: TabsState,
  dirPath: string,
  dirName: string,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  return openFolderInTab(state, 'cards', dirPath, dirName, nextId);
}

function openFolderInTab(
  state: TabsState,
  kind: FolderTabKind,
  path: string,
  name: string,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  const existing = state.tabs.find((tab) => tab.kind === kind && samePath(tab.path, path));
  const tab = existing ?? makeFolderTab(nextId, kind, path, name);
  const nextTabs = existing
    ? existing.path !== path || existing.name !== name
      ? state.tabs.map((t) => (t.id === existing.id ? { ...t, path, name } : t))
      : state.tabs
    : [...state.tabs, tab];
  return {
    state: {
      tabs: nextTabs,
      activeTabId: tab.id,
      recentlyClosed: removePathFromRecentlyClosed(state.recentlyClosed, path, kind),
    },
    tabId: tab.id,
    reusedExisting: Boolean(existing),
  };
}

/**
 * Opens a saved file in a new tab (Cmd+click, middle-click, "Öppna i ny flik", or reopen from history).
 * Deduplicates: if already open, switches to the existing tab instead.
 */
export function openFileInNewTab(
  state: TabsState,
  doc: NewTabDocInput,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  const existing = findTabByPath(state, doc.path);
  if (existing) {
    const nextTabs =
      existing.path !== doc.path || existing.name !== doc.name
        ? state.tabs.map((t) =>
            t.id === existing.id ? { ...t, path: doc.path, name: doc.name } : t,
          )
        : state.tabs;
    return {
      state: {
        ...state,
        tabs: nextTabs,
        activeTabId: existing.id,
        recentlyClosed: removePathFromRecentlyClosed(state.recentlyClosed, doc.path),
      },
      tabId: existing.id,
      reusedExisting: true,
    };
  }

  const tab = makeSavedTab(nextId, doc);
  return {
    state: {
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
      recentlyClosed: removePathFromRecentlyClosed(state.recentlyClosed, doc.path),
    },
    tabId: tab.id,
    reusedExisting: false,
  };
}

/**
 * Opens a draft in a new tab with an optional destination folder.
 * Reuses an active empty draft with the same destination.
 */
export function openDraftTab(
  state: TabsState,
  nextId: string,
  { targetDir }: { targetDir?: string } = {},
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  const active = getActiveTab(state);
  if (
    active &&
    active.isDraft &&
    active.content.length === 0 &&
    samePath(active.targetDir ?? '', targetDir ?? '') &&
    (active.targetDir === undefined) === (targetDir === undefined)
  ) {
    return {
      state,
      tabId: active.id,
      reusedExisting: true,
    };
  }

  const draft: TabDocState = {
    id: nextId,
    path: '',
    name: '',
    etag: '',
    savedContent: '',
    content: '',
    isDraft: true,
    ...(targetDir !== undefined ? { targetDir } : {}),
    hasConflict: false,
    missingOnDisk: false,
    saveError: null,
  };

  return {
    state: {
      ...state,
      tabs: [...state.tabs, draft],
      activeTabId: draft.id,
    },
    tabId: draft.id,
    reusedExisting: false,
  };
}

export function promoteDraftTab(
  state: TabsState,
  tabId: string,
  created: {
    path: string;
    name: string;
    etag: string;
    mtime?: string;
    birthtime?: string;
    savedContent: string;
  },
): TabsState {
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            path: created.path,
            name: created.name,
            etag: created.etag,
            mtime: created.mtime,
            birthtime: created.birthtime,
            savedContent: created.savedContent,
            isDraft: false,
            targetDir: undefined,
            hasConflict: false,
            missingOnDisk: false,
            saveError: null,
          }
        : tab,
    ),
    recentlyClosed: removePathFromRecentlyClosed(state.recentlyClosed, created.path),
  };
}

export function switchTab(state: TabsState, tabId: string): TabsState {
  if (state.activeTabId === tabId) return state;
  if (!state.tabs.some((t) => t.id === tabId)) return state;
  return {
    ...state,
    activeTabId: tabId,
  };
}

/**
 * Reorders open tabs by moving `activeId` to the position of `overId`.
 * Preserves `activeTabId`, `recentlyClosed`, and all tab objects untouched.
 */
export function reorderTabs(state: TabsState, activeId: string, overId: string): TabsState {
  if (activeId === overId || state.tabs.length <= 1) return state;
  const fromIdx = state.tabs.findIndex((t) => t.id === activeId);
  const toIdx = state.tabs.findIndex((t) => t.id === overId);
  if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return state;

  const nextTabs = state.tabs.slice();
  const [moved] = nextTabs.splice(fromIdx, 1);
  nextTabs.splice(toIdx, 0, moved);
  return {
    ...state,
    tabs: nextTabs,
  };
}

export function updateTab(
  state: TabsState,
  tabId: string,
  updater: (tab: TabDocState) => TabDocState,
): TabsState {
  let changed = false;
  const nextTabs = state.tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    const updated = updater(tab);
    if (updated !== tab) changed = true;
    return updated;
  });
  return changed ? { ...state, tabs: nextTabs } : state;
}

/**
 * Closes a tab by id.
 * - Saved tabs are pushed to the front of `recentlyClosed` (deduplicated, capped at 15).
 * - Empty/unsaved draft tabs are NOT added to `recentlyClosed`.
 * - Closing the last tab sets `activeTabId` to `null` (window stays open with empty workspace).
 */
export function closeTab(
  state: TabsState,
  tabId: string,
  now = Date.now(),
  options: { recordInHistory?: boolean } = {},
): TabsState {
  const { recordInHistory = true } = options;
  const idx = state.tabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return state;

  const target = state.tabs[idx];
  const nextTabs = [...state.tabs.slice(0, idx), ...state.tabs.slice(idx + 1)];

  let nextActiveId = state.activeTabId;
  if (state.activeTabId === tabId) {
    if (nextTabs.length === 0) {
      nextActiveId = null;
    } else if (idx < nextTabs.length) {
      nextActiveId = nextTabs[idx].id;
    } else {
      nextActiveId = nextTabs[nextTabs.length - 1].id;
    }
  }

  let nextRecentlyClosed = state.recentlyClosed;
  if (recordInHistory && !target.isDraft && target.path) {
    const targetKind = target.kind ?? 'doc';
    const deduped = removePathFromRecentlyClosed(state.recentlyClosed, target.path, targetKind);
    nextRecentlyClosed = [
      {
        path: target.path,
        name: target.name,
        closedAt: now,
        ...(targetKind !== 'doc' ? { kind: targetKind } : {}),
      },
      ...deduped,
    ].slice(0, MAX_RECENTLY_CLOSED_TABS);
  }

  return {
    tabs: nextTabs,
    activeTabId: nextActiveId,
    recentlyClosed: nextRecentlyClosed,
  };
}

export function removeRecentlyClosed(
  state: TabsState,
  filePath: string,
  kind: TabKind = 'doc',
): TabsState {
  const next = removePathFromRecentlyClosed(state.recentlyClosed, filePath, kind);
  return next === state.recentlyClosed ? state : { ...state, recentlyClosed: next };
}

/**
 * Updates path/name (and optional metadata) across both active/inactive open tabs
 * and `recentlyClosed` when a file is renamed or moved.
 */
export function applyFileRenamedOrMoved(
  state: TabsState,
  oldPath: string,
  next: {
    path: string;
    name: string;
    etag?: string;
    mtime?: string;
    birthtime?: string;
    size?: number;
    content?: string;
    savedContent?: string;
    hasBom?: boolean;
    lineEnding?: '\r\n' | '\n';
    textFormat?: TextFormatMeta;
  },
): TabsState {
  const nextTabs = state.tabs.map((tab) => {
    if ((tab.kind ?? 'doc') !== 'doc' || tab.isDraft || !samePath(tab.path, oldPath)) return tab;
    const nextContent = next.content ?? tab.content;
    return {
      ...tab,
      path: next.path,
      name: next.name,
      etag: next.etag ?? tab.etag,
      mtime: next.mtime ?? tab.mtime,
      birthtime: next.birthtime ?? tab.birthtime,
      size: next.size ?? tab.size,
      content: nextContent,
      savedContent: next.savedContent ?? tab.savedContent,
      hasBom: next.hasBom ?? tab.hasBom,
      lineEnding: next.lineEnding ?? tab.lineEnding,
      textFormat: next.textFormat ?? tab.textFormat,
      selectionAnchor:
        next.content !== undefined && tab.selectionAnchor !== undefined
          ? Math.min(tab.selectionAnchor, nextContent.length)
          : tab.selectionAnchor,
      selectionHead:
        next.content !== undefined && tab.selectionHead !== undefined
          ? Math.min(tab.selectionHead, nextContent.length)
          : tab.selectionHead,
    };
  });

  const seenClosed = new Set<string>();
  const nextRecentlyClosed: RecentlyClosedTab[] = [];
  for (const item of state.recentlyClosed) {
    const itemKind = item.kind ?? 'doc';
    const isMatch = itemKind === 'doc' && samePath(item.path, oldPath);
    const mappedPath = isMatch ? next.path : item.path;
    const key = `${itemKind}:${normalizePathKey(mappedPath)}`;
    if (seenClosed.has(key)) continue;
    seenClosed.add(key);
    nextRecentlyClosed.push(
      isMatch
        ? { ...item, path: next.path, name: next.name }
        : item,
    );
  }

  return {
    ...state,
    tabs: nextTabs,
    recentlyClosed: nextRecentlyClosed,
  };
}

/**
 * Automatically closes any open tab (active or inactive) whose file was sent to `.trash/`,
 * without recording it in `recentlyClosed`, and prunes matching entries from `recentlyClosed`.
 */
export function applyFileTrashed(state: TabsState, filePath: string): TabsState {
  const existing = findTabByPath(state, filePath);
  let nextState = state;
  if (existing) {
    nextState = closeTab(nextState, existing.id, Date.now(), { recordInHistory: false });
  }
  return removeRecentlyClosed(nextState, filePath, 'doc');
}

/**
 * Closes any open board tab whose board was deactivated, without recording in history.
 */
export function applyBoardDeactivated(state: TabsState, boardPath: string): TabsState {
  const existing = findTabByBoardPath(state, boardPath);
  let nextState = state;
  if (existing) {
    nextState = closeTab(nextState, existing.id, Date.now(), { recordInHistory: false });
  }
  return removeRecentlyClosed(nextState, boardPath, 'board');
}

export function pruneMissingTimelineTabs(state: TabsState, existingDirs: Set<string>): TabsState {
  return pruneMissingFolderTabs(state, existingDirs, 'timeline');
}

export function pruneMissingCardsTabs(state: TabsState, existingDirs: Set<string>): TabsState {
  return pruneMissingFolderTabs(state, existingDirs, 'cards');
}

function pruneMissingFolderTabs(state: TabsState, existingDirs: Set<string>, kind: FolderTabKind): TabsState {
  const dirMap = buildNormalizedPathMap(existingDirs);
  let nextState = state;
  for (const tab of state.tabs) {
    if (tab.kind === kind && !dirMap.has(normalizePathKey(tab.path))) {
      nextState = closeTab(nextState, tab.id, 0, { recordInHistory: false });
    }
  }
  let tabsCanonicalized = false;
  const canonicalTabs = nextState.tabs.map((tab) => {
    if (tab.kind !== kind) return tab;
    const canonical = dirMap.get(normalizePathKey(tab.path));
    if (canonical && canonical !== tab.path) {
      tabsCanonicalized = true;
      return { ...tab, path: canonical, name: getBaseName(canonical) || canonical };
    }
    return tab;
  });
  if (tabsCanonicalized) {
    nextState = { ...nextState, tabs: canonicalTabs };
  }
  let closedChanged = false;
  const recentlyClosed: RecentlyClosedTab[] = [];
  for (const item of nextState.recentlyClosed) {
    if (item.kind !== kind) {
      recentlyClosed.push(item);
      continue;
    }
    const canonical = dirMap.get(normalizePathKey(item.path));
    if (!canonical) {
      closedChanged = true;
      continue;
    }
    if (canonical !== item.path) {
      closedChanged = true;
      recentlyClosed.push({ ...item, path: canonical, name: getBaseName(canonical) || canonical });
    } else {
      recentlyClosed.push(item);
    }
  }
  return closedChanged
    ? { ...nextState, recentlyClosed }
    : nextState;
}

/**
 * Canonicalizes open tab and recentlyClosed paths to the index's actual on-disk
 * paths when matched across NFC/NFD normalization variants, without closing any tabs.
 */
export function reconcileTabPathsWithIndex(
  state: TabsState,
  index: { files: Iterable<string>; dirs: Iterable<string>; kanbanDirs: Iterable<string> },
): TabsState {
  const fileMap = buildNormalizedPathMap(index.files);
  const dirMap = buildNormalizedPathMap(index.dirs);
  const boardMap = buildNormalizedPathMap(index.kanbanDirs);

  const resolveCanonical = (kind: TabKind, path: string): string | undefined => {
    const key = normalizePathKey(path);
    if (kind === 'board') return boardMap.get(key);
    if (kind === 'timeline' || kind === 'cards') return dirMap.get(key);
    return fileMap.get(key);
  };

  let tabsChanged = false;
  const nextTabs = state.tabs.map((tab) => {
    if (tab.isDraft || !tab.path) return tab;
    const kind = tab.kind ?? 'doc';
    const canonical = resolveCanonical(kind, tab.path);
    if (canonical && canonical !== tab.path) {
      tabsChanged = true;
      return { ...tab, path: canonical, name: getBaseName(canonical) || canonical };
    }
    return tab;
  });

  let closedChanged = false;
  const nextRecentlyClosed = state.recentlyClosed.map((item) => {
    if (!item.path) return item;
    const kind = item.kind ?? 'doc';
    const canonical = resolveCanonical(kind, item.path);
    if (canonical && canonical !== item.path) {
      closedChanged = true;
      return { ...item, path: canonical, name: getBaseName(canonical) || canonical };
    }
    return item;
  });

  if (!tabsChanged && !closedChanged) return state;
  return {
    ...state,
    tabs: tabsChanged ? nextTabs : state.tabs,
    recentlyClosed: closedChanged ? nextRecentlyClosed : state.recentlyClosed,
  };
}

/**
 * Maps Cmd+1..Cmd+9 to a tab id (Cmd+9 jumps to the last tab when >= 9 tabs are open).
 */
export function getTabIdForShortcut(state: TabsState, digit1To9: number): string | null {
  if (digit1To9 < 1 || digit1To9 > 9 || state.tabs.length === 0) return null;
  if (digit1To9 === 9 && state.tabs.length >= 9) {
    return state.tabs[state.tabs.length - 1].id;
  }
  return state.tabs[digit1To9 - 1]?.id ?? null;
}

/**
 * Maps Ctrl+Tab (+1) / Ctrl+Shift+Tab (-1) to the next/previous tab id with wrap-around.
 */
export function getAdjacentTabId(state: TabsState, delta: 1 | -1): string | null {
  if (state.tabs.length <= 1) return state.activeTabId;
  const idx = state.activeTabId
    ? state.tabs.findIndex((t) => t.id === state.activeTabId)
    : -1;
  const baseIdx = idx === -1 ? 0 : idx;
  const nextIdx = (baseIdx + delta + state.tabs.length) % state.tabs.length;
  return state.tabs[nextIdx].id;
}

// --- Persistence helpers (keyed per Huvudmapp in localStorage on tauri://localhost) ---

export function serializeTabsState(state: TabsState): PersistedTabsSnapshot {
  const openPaths: string[] = [];
  const openEntries: PersistedTabEntry[] = [];
  const seen = new Set<string>();
  for (const tab of state.tabs) {
    if (tab.isDraft || !tab.path) continue;
    const kind = tab.kind ?? 'doc';
    const key = `${kind}:${normalizePathKey(tab.path)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    openEntries.push({ kind, path: tab.path });
    if (kind === 'doc') {
      openPaths.push(tab.path);
    }
  }

  const active = getActiveTab(state);
  const activeKind = active?.kind ?? 'doc';
  const activeEntry: PersistedTabEntry | null =
    active && !active.isDraft && active.path ? { kind: activeKind, path: active.path } : null;
  const activePath =
    activeEntry && activeEntry.kind === 'doc' ? activeEntry.path : null;

  const recentlyClosed = state.recentlyClosed
    .filter((item) => {
      const k = item.kind ?? 'doc';
      return item.path && !seen.has(`${k}:${normalizePathKey(item.path)}`);
    })
    .slice(0, MAX_RECENTLY_CLOSED_TABS);

  return {
    openPaths,
    activePath,
    openEntries,
    activeEntry,
    recentlyClosed,
  };
}

/**
 * Drops persisted entries whose document or folder view no longer exists in the index.
 */
export function filterPersistedSnapshot(
  snapshot: PersistedTabsSnapshot,
  existingFiles: Set<string>,
  existingBoards: Set<string> = new Set(),
  existingDirs?: Set<string>,
): PersistedTabsSnapshot {
  const fileMap = buildNormalizedPathMap(existingFiles);
  const boardMap = buildNormalizedPathMap(existingBoards);
  const dirMap = existingDirs ? buildNormalizedPathMap(existingDirs) : null;

  function resolveCanonical(kind: TabKind, path: string): string | null {
    const key = normalizePathKey(path);
    if (kind === 'timeline' || kind === 'cards') {
      if (!dirMap) return path;
      return dirMap.get(key) ?? null;
    }
    if (kind === 'board') return boardMap.get(key) ?? null;
    return fileMap.get(key) ?? null;
  }

  const rawEntries: PersistedTabEntry[] =
    Array.isArray(snapshot.openEntries) && snapshot.openEntries.length > 0
      ? snapshot.openEntries
      : snapshot.openPaths.map((p) => ({ kind: 'doc' as const, path: p }));

  const openEntries: PersistedTabEntry[] = [];
  const openPaths: string[] = [];
  const seenOpen = new Map<string, PersistedTabEntry>();
  for (const entry of rawEntries) {
    if (!entry || !entry.path) continue;
    const { kind } = entry;
    const canonical = resolveCanonical(kind, entry.path);
    if (!canonical) continue;
    const key = `${kind}:${normalizePathKey(canonical)}`;
    if (seenOpen.has(key)) continue;
    const resolvedEntry: PersistedTabEntry = { kind, path: canonical };
    seenOpen.set(key, resolvedEntry);
    openEntries.push(resolvedEntry);
    if (kind === 'doc') {
      openPaths.push(canonical);
    }
  }

  const rawActiveEntry: PersistedTabEntry | null =
    snapshot.activeEntry && snapshot.activeEntry.path
      ? snapshot.activeEntry
      : snapshot.activePath
        ? { kind: 'doc', path: snapshot.activePath }
        : null;
  const activeEntry =
    (rawActiveEntry
      ? seenOpen.get(`${rawActiveEntry.kind}:${normalizePathKey(rawActiveEntry.path)}`)
      : undefined) ??
    openEntries[0] ??
    null;
  const activePath =
    activeEntry && activeEntry.kind === 'doc'
      ? activeEntry.path
      : openPaths[0] ?? null;

  const recentlyClosed: RecentlyClosedTab[] = [];
  const seenClosed = new Set<string>();
  for (const item of snapshot.recentlyClosed) {
    if (!item || typeof item.path !== 'string') continue;
    const kind = item.kind ?? 'doc';
    const canonical = resolveCanonical(kind, item.path);
    if (!canonical) continue;
    const key = `${kind}:${normalizePathKey(canonical)}`;
    if (seenOpen.has(key) || seenClosed.has(key)) {
      continue;
    }
    seenClosed.add(key);
    recentlyClosed.push(
      canonical !== item.path
        ? { ...item, path: canonical, name: getBaseName(canonical) || canonical }
        : item,
    );
    if (recentlyClosed.length >= MAX_RECENTLY_CLOSED_TABS) break;
  }

  return {
    openPaths,
    activePath,
    openEntries,
    activeEntry,
    recentlyClosed,
  };
}

function tabsStorageKey(mainFolder: string): string {
  return `${TABS_STORAGE_PREFIX}${mainFolder}`;
}

function isTabKind(kind: unknown): kind is TabKind {
  return kind === 'doc' || kind === 'board' || kind === 'timeline' || kind === 'cards';
}

export function loadPersistedTabs(
  mainFolder: string | null,
  storage: Pick<Storage, 'getItem'> = localStorage,
): PersistedTabsSnapshot | null {
  if (!mainFolder) return null;
  try {
    const raw = storage.getItem(tabsStorageKey(mainFolder));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedTabsSnapshot>;
    const openPaths = Array.isArray(parsed.openPaths)
      ? parsed.openPaths.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : [];
    const activePath =
      typeof parsed.activePath === 'string' && parsed.activePath.length > 0
        ? parsed.activePath
        : null;
    const openEntries = Array.isArray(parsed.openEntries)
      ? parsed.openEntries
          .filter(
            (x): x is PersistedTabEntry =>
              Boolean(x) &&
              typeof x.path === 'string' &&
              x.path.length > 0 &&
              isTabKind(x.kind),
          )
      : undefined;
    const activeEntry =
      parsed.activeEntry &&
      typeof parsed.activeEntry.path === 'string' &&
      parsed.activeEntry.path.length > 0 &&
      isTabKind(parsed.activeEntry.kind)
        ? parsed.activeEntry
        : undefined;
    const recentlyClosed = Array.isArray(parsed.recentlyClosed)
      ? parsed.recentlyClosed
          .filter(
            (x): x is RecentlyClosedTab =>
              Boolean(x) &&
              typeof x.path === 'string' &&
              x.path.length > 0 &&
              typeof x.name === 'string',
          )
          .slice(0, MAX_RECENTLY_CLOSED_TABS)
          .map(({ kind, ...item }) => isTabKind(kind) ? { ...item, kind } : item)
      : [];
    return { openPaths, activePath, openEntries, activeEntry, recentlyClosed };
  } catch {
    return null;
  }
}

export function savePersistedTabs(
  mainFolder: string | null,
  state: TabsState,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  if (!mainFolder) return;
  try {
    const snapshot = serializeTabsState(state);
    storage.setItem(tabsStorageKey(mainFolder), JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearPersistedTabs(
  mainFolder: string | null,
  storage: Pick<Storage, 'removeItem'> = localStorage,
): void {
  if (!mainFolder) return;
  try {
    storage.removeItem(tabsStorageKey(mainFolder));
  } catch {
    // Ignore
  }
}
