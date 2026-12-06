import { translate } from '../i18n/translations';
import type { FileCategory, TextFormatMeta } from './file-types';

export const MAX_RECENTLY_CLOSED_TABS = 15;

const TABS_STORAGE_PREFIX = 'fovea:desktop-tabs:';

export interface TabDocState {
  id: string;
  kind?: 'doc' | 'board';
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
  kind?: 'doc' | 'board';
}

export interface TabsState {
  tabs: TabDocState[];
  activeTabId: string | null;
  recentlyClosed: RecentlyClosedTab[];
}

export interface PersistedTabEntry {
  kind: 'doc' | 'board';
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
  if (tab.isDraft) {
    return translate('workspace.newNote');
  }
  const stripped = tab.name.replace(/\.md$/i, '').trim();
  return stripped || tab.name || translate('tabs.untitled');
}

export function isTabDirty(tab: TabDocState): boolean {
  if (tab.kind === 'board') return false;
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
  return state.tabs.find((t) => (t.kind ?? 'doc') === 'doc' && !t.isDraft && t.path === filePath);
}

export function findTabByBoardPath(state: TabsState, boardPath: string): TabDocState | undefined {
  return state.tabs.find((t) => t.kind === 'board' && t.path === boardPath);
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
    fileCategory: doc.fileCategory,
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

function makeBoardTab(id: string, boardPath: string, boardName: string): TabDocState {
  return {
    id,
    kind: 'board',
    path: boardPath,
    name: boardName,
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
  kind: 'doc' | 'board' = 'doc',
): RecentlyClosedTab[] {
  if (!targetPath) return list;
  const filtered = list.filter(
    (item) => !(item.path === targetPath && (item.kind ?? 'doc') === kind),
  );
  return filtered.length === list.length ? list : filtered;
}

/**
 * Opens a saved file in the active tab (single-click in sidebar/search or wikilink).
 * Deduplicates: if the file is already open in any tab, switches to that tab instead.
 * Never overwrites an active kanban board tab — opens a separate tab instead.
 */
export function openFileInActiveTab(
  state: TabsState,
  doc: NewTabDocInput,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  const existing = findTabByPath(state, doc.path);
  if (existing) {
    return {
      state: {
        ...state,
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

  if (activeIdx === -1 || state.tabs[activeIdx].kind === 'board') {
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
  const existing = findTabByBoardPath(state, boardPath);
  if (existing) {
    return {
      state: {
        ...state,
        activeTabId: existing.id,
        recentlyClosed: removePathFromRecentlyClosed(state.recentlyClosed, boardPath, 'board'),
      },
      tabId: existing.id,
      reusedExisting: true,
    };
  }

  const tab = makeBoardTab(nextId, boardPath, boardName);
  return {
    state: {
      tabs: [...state.tabs, tab],
      activeTabId: tab.id,
      recentlyClosed: removePathFromRecentlyClosed(state.recentlyClosed, boardPath, 'board'),
    },
    tabId: tab.id,
    reusedExisting: false,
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
    return {
      state: {
        ...state,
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
 * Opens a latent quick-inbox draft in a new tab (+ button / Cmd+T).
 * If the currently active tab is already an empty draft, reuses it instead of stacking empty drafts.
 */
export function openDraftTab(
  state: TabsState,
  nextId: string,
): { state: TabsState; tabId: string; reusedExisting: boolean } {
  const active = getActiveTab(state);
  if (active && active.isDraft && active.content.length === 0) {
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
    const deduped = state.recentlyClosed.filter(
      (item) => !(item.path === target.path && (item.kind ?? 'doc') === targetKind),
    );
    nextRecentlyClosed = [
      {
        path: target.path,
        name: target.name,
        closedAt: now,
        ...(targetKind === 'board' ? { kind: 'board' as const } : {}),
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
  kind: 'doc' | 'board' = 'doc',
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
  next: { path: string; name: string; etag?: string; mtime?: string; birthtime?: string },
): TabsState {
  const nextTabs = state.tabs.map((tab) => {
    if (tab.kind === 'board' || tab.isDraft || tab.path !== oldPath) return tab;
    return {
      ...tab,
      path: next.path,
      name: next.name,
      etag: next.etag ?? tab.etag,
      mtime: next.mtime ?? tab.mtime,
      birthtime: next.birthtime ?? tab.birthtime,
    };
  });

  const seenClosed = new Set<string>();
  const nextRecentlyClosed: RecentlyClosedTab[] = [];
  for (const item of state.recentlyClosed) {
    const itemKind = item.kind ?? 'doc';
    const mappedPath = itemKind === 'doc' && item.path === oldPath ? next.path : item.path;
    const key = `${itemKind}:${mappedPath}`;
    if (seenClosed.has(key)) continue;
    seenClosed.add(key);
    nextRecentlyClosed.push(
      itemKind === 'doc' && item.path === oldPath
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
    const kind: 'doc' | 'board' = tab.kind === 'board' ? 'board' : 'doc';
    const key = `${kind}:${tab.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    openEntries.push({ kind, path: tab.path });
    if (kind === 'doc') {
      openPaths.push(tab.path);
    }
  }

  const active = getActiveTab(state);
  const activeKind: 'doc' | 'board' = active?.kind === 'board' ? 'board' : 'doc';
  const activeEntry: PersistedTabEntry | null =
    active && !active.isDraft && active.path ? { kind: activeKind, path: active.path } : null;
  const activePath =
    activeEntry && activeEntry.kind === 'doc' ? activeEntry.path : null;

  const recentlyClosed = state.recentlyClosed
    .filter((item) => {
      const k: 'doc' | 'board' = item.kind === 'board' ? 'board' : 'doc';
      return item.path && !seen.has(`${k}:${item.path}`);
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
 * Filters persisted open tabs & recently closed tabs against the current file and board index,
 * silently dropping any files/boards deleted or deactivated on disk since the previous session.
 */
export function filterPersistedSnapshot(
  snapshot: PersistedTabsSnapshot,
  existingFiles: Set<string>,
  existingBoards: Set<string> = new Set(),
): PersistedTabsSnapshot {
  const rawEntries: PersistedTabEntry[] =
    Array.isArray(snapshot.openEntries) && snapshot.openEntries.length > 0
      ? snapshot.openEntries
      : snapshot.openPaths.map((p) => ({ kind: 'doc' as const, path: p }));

  const openEntries: PersistedTabEntry[] = [];
  const openPaths: string[] = [];
  const seenOpen = new Set<string>();
  for (const entry of rawEntries) {
    if (!entry || !entry.path) continue;
    const kind: 'doc' | 'board' = entry.kind === 'board' ? 'board' : 'doc';
    const exists = kind === 'board' ? existingBoards.has(entry.path) : existingFiles.has(entry.path);
    const key = `${kind}:${entry.path}`;
    if (!exists || seenOpen.has(key)) continue;
    seenOpen.add(key);
    openEntries.push({ kind, path: entry.path });
    if (kind === 'doc') {
      openPaths.push(entry.path);
    }
  }

  const rawActiveEntry: PersistedTabEntry | null =
    snapshot.activeEntry && snapshot.activeEntry.path
      ? snapshot.activeEntry
      : snapshot.activePath
        ? { kind: 'doc', path: snapshot.activePath }
        : null;
  const activeEntry =
    rawActiveEntry && seenOpen.has(`${rawActiveEntry.kind}:${rawActiveEntry.path}`)
      ? rawActiveEntry
      : openEntries[0] ?? null;
  const activePath =
    activeEntry && activeEntry.kind === 'doc'
      ? activeEntry.path
      : openPaths[0] ?? null;

  const recentlyClosed: RecentlyClosedTab[] = [];
  const seenClosed = new Set<string>();
  for (const item of snapshot.recentlyClosed) {
    if (!item || typeof item.path !== 'string') continue;
    const kind: 'doc' | 'board' = item.kind === 'board' ? 'board' : 'doc';
    const key = `${kind}:${item.path}`;
    const exists = kind === 'board' ? existingBoards.has(item.path) : existingFiles.has(item.path);
    if (!exists || seenOpen.has(key) || seenClosed.has(key)) {
      continue;
    }
    seenClosed.add(key);
    recentlyClosed.push(kind === 'board' ? { ...item, kind: 'board' } : item);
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
              (x.kind === 'doc' || x.kind === 'board'),
          )
      : undefined;
    const activeEntry =
      parsed.activeEntry &&
      typeof parsed.activeEntry.path === 'string' &&
      parsed.activeEntry.path.length > 0 &&
      (parsed.activeEntry.kind === 'doc' || parsed.activeEntry.kind === 'board')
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
