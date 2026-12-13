import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { ApiError, getFileMeta, saveFile } from '../api';
import type { ExcalidrawEditorPanelHandle } from '../components/ExcalidrawEditorPanel';
import type { KanbanBoardViewHandle } from '../components/KanbanBoardView';
import type { MarkdownEditorHandle, PendingJumpTarget } from '../components/MarkdownEditor';
import type { CompareSession, OpenDocument } from '../App';
import { loadDocumentForTab, toDiskPayload } from '../App';
import { translate, translateError } from '../i18n/translations';
import type { AutosaveController } from '../lib/autosave';
import { confirmDesktopClose } from '../lib/desktop';
import { extractTextFormatMeta, getFileCategory } from '../lib/file-types';
import { findQueuedFile, type SaveQueueItem } from '../lib/save-queue';
import {
  clearLastOpenFile,
  getParentDir,
  saveLastOpenFile,
  updateFileUrl,
} from '../lib/storage';
import {
  closeTab,
  findTabByPath,
  generateTabId,
  getActiveTab,
  getTabTitle,
  isTabAttentionNeeded,
  isTabDirty,
  openFileInNewTab,
  removeRecentlyClosed,
  reorderTabs,
  switchTab,
  updateTab,
  type TabDocState,
  type TabKind,
  type TabsState,
} from '../lib/tabs';

export type PendingCloseGuardState =
  | { kind: 'tab'; tabId: string; fileNames: string[] }
  | { kind: 'app'; fileNames: string[] }
  | null;

export interface WorkspaceTabOpeners {
  openKanbanBoard: (path: string) => Promise<void>;
  openTimelineView: (path: string) => Promise<void>;
  openCardsView: (path: string) => Promise<void>;
}

export interface UseWorkspaceTabsOptions {
  isDesktopApp: boolean;
  tabsStateRef: MutableRefObject<TabsState>;
  docRef: MutableRefObject<OpenDocument | null>;
  saveQueueRef: MutableRefObject<SaveQueueItem[]>;
  hasMainFolderRef: MutableRefObject<boolean>;
  openRequestIdRef: MutableRefObject<number>;
  autosaveRef: MutableRefObject<AutosaveController | null>;
  editorHandleRef: MutableRefObject<MarkdownEditorHandle | null>;
  kanbanBoardRef: MutableRefObject<KanbanBoardViewHandle | null>;
  excalidrawTabPanelRef: MutableRefObject<ExcalidrawEditorPanelHandle | null>;
  excalidrawModalPanelRef: MutableRefObject<ExcalidrawEditorPanelHandle | null>;
  excalidrawModalRef: MutableRefObject<unknown>;
  tabExcalidrawConflictRef: MutableRefObject<unknown>;
  desktopDraftCreatesRef: MutableRefObject<Map<string, Promise<boolean>>>;
  openCompareForActiveRef: MutableRefObject<((currentEtag?: string) => Promise<void>) | null>;
  hydrateEditorFromTabRef: MutableRefObject<((tab: TabDocState | null) => void) | null>;
  tabOpenersRef: MutableRefObject<WorkspaceTabOpeners | null>;
  setDoc: Dispatch<SetStateAction<OpenDocument | null>>;
  setActiveBoardPath: Dispatch<SetStateAction<string | null>>;
  setCompareSession: Dispatch<SetStateAction<CompareSession | null>>;
  setDocSearchOpen: Dispatch<SetStateAction<boolean>>;
  setDocSearchTotalMatches: Dispatch<SetStateAction<number>>;
  setDocSearchActiveIndex: Dispatch<SetStateAction<number>>;
  setShowSaveAs: Dispatch<SetStateAction<boolean>>;
  setMenuOpen: Dispatch<SetStateAction<boolean>>;
  setConflictActive: Dispatch<SetStateAction<boolean>>;
  setMissingOnDisk: Dispatch<SetStateAction<boolean>>;
  setEditorError: Dispatch<SetStateAction<string | null>>;
  setPendingJump: Dispatch<SetStateAction<PendingJumpTarget | null>>;
  setPendingCloseGuard: Dispatch<SetStateAction<PendingCloseGuardState>>;
  commitTabsState: (updater: (prev: TabsState) => TabsState) => TabsState;
  promoteDesktopDraft: (tabId: string, content: string) => Promise<boolean>;
  handleSave: (force?: boolean) => Promise<boolean>;
  expandDir: (dirPath: string) => void;
  pushScopedRecentFile: (filePath: string) => void;
  showToast: (
    message: string | (() => string),
    options?: {
      durationMs?: number;
      actionLabel?: () => string;
      onAction?: () => void | Promise<void>;
    },
  ) => void;
}

export function useWorkspaceTabs(options: UseWorkspaceTabsOptions) {
  const {
    isDesktopApp,
    tabsStateRef,
    docRef,
    saveQueueRef,
    hasMainFolderRef,
    openRequestIdRef,
    autosaveRef,
    editorHandleRef,
    kanbanBoardRef,
    excalidrawTabPanelRef,
    excalidrawModalPanelRef,
    excalidrawModalRef,
    tabExcalidrawConflictRef,
    desktopDraftCreatesRef,
    openCompareForActiveRef,
    hydrateEditorFromTabRef,
    tabOpenersRef,
    setDoc,
    setActiveBoardPath,
    setCompareSession,
    setDocSearchOpen,
    setDocSearchTotalMatches,
    setDocSearchActiveIndex,
    setShowSaveAs,
    setMenuOpen,
    setConflictActive,
    setMissingOnDisk,
    setEditorError,
    setPendingJump,
    setPendingCloseGuard,
    commitTabsState,
    promoteDesktopDraft,
    handleSave,
    expandDir,
    pushScopedRecentFile,
    showToast,
  } = options;

  const hydrateEditorFromTab = useCallback(
    (
      tab: TabDocState | null,
      opts: { target?: { line: number; query: string }; focus?: boolean } = {},
    ) => {
      autosaveRef.current?.cancel();
      setCompareSession(null);
      setDocSearchOpen(false);
      setDocSearchTotalMatches(0);
      setDocSearchActiveIndex(-1);
      setShowSaveAs(false);
      setMenuOpen(false);

      if (!tab) {
        setActiveBoardPath(null);
        setDoc(null);
        setConflictActive(false);
        setMissingOnDisk(false);
        setEditorError(null);
        setPendingJump(null);
        clearLastOpenFile();
        updateFileUrl(null, true);
        return;
      }

      if (tab.kind && tab.kind !== 'doc') {
        autosaveRef.current?.pause();
        setDoc(null);
        setConflictActive(false);
        setMissingOnDisk(false);
        setEditorError(null);
        setPendingJump(null);
        setActiveBoardPath(tab.kind === 'board' ? tab.path : null);
        return;
      }

      setActiveBoardPath(null);

      const computedCategory = tab.isDraft
        ? 'markdown'
        : (getFileCategory(tab.name) ?? tab.fileCategory ?? 'markdown');

      if (
        tab.hasConflict ||
        tab.missingOnDisk ||
        tab.readOnly ||
        tab.tooLargeError ||
        tab.readError ||
        computedCategory === 'excalidraw'
      ) {
        autosaveRef.current?.pause();
      } else {
        autosaveRef.current?.resume();
      }

      setDoc((prev) => ({
        path: tab.path,
        name: tab.name,
        etag: tab.etag,
        mtime: tab.mtime,
        birthtime: tab.birthtime,
        size: tab.size,
        fileCategory: computedCategory,
        readOnly: tab.readOnly,
        encodingWarning: tab.encodingWarning,
        hasBom: tab.hasBom,
        lineEnding: tab.lineEnding,
        textFormat: tab.textFormat,
        tooLargeError: tab.tooLargeError,
        readError: tab.readError,
        savedContent: tab.savedContent,
        content: tab.content,
        docVersion: (prev?.docVersion ?? 0) + 1,
        isDraft: tab.isDraft,
        targetDir: tab.targetDir,
      }));
      setConflictActive(tab.hasConflict);
      setMissingOnDisk(tab.missingOnDisk);
      setEditorError(tab.saveError);
      setPendingJump(
        opts.target
          ? { line: opts.target.line, query: opts.target.query, key: Date.now() + Math.random() }
          : null,
      );

      if (!tab.isDraft && tab.path) {
        pushScopedRecentFile(tab.path);
        saveLastOpenFile(tab.path);
        const parent = getParentDir(tab.path);
        if (parent) expandDir(parent);
        updateFileUrl(tab.path, true);
      } else {
        updateFileUrl(null, true);
      }

      if (!opts.target) {
        const savedScroll = tab.scrollTop;
        const savedAnchor = tab.selectionAnchor;
        const savedHead = tab.selectionHead;
        const shouldFocus = Boolean(opts.focus);
        requestAnimationFrame(() => {
          if (
            typeof savedScroll === 'number' ||
            (typeof savedAnchor === 'number' && typeof savedHead === 'number')
          ) {
            editorHandleRef.current?.restoreViewState({
              scrollTop: savedScroll,
              anchor: savedAnchor,
              head: savedHead,
            });
          }
          if (shouldFocus) {
            editorHandleRef.current?.focus();
          }
        });
      }
    },
    [
      autosaveRef,
      editorHandleRef,
      setCompareSession,
      setDocSearchOpen,
      setDocSearchTotalMatches,
      setDocSearchActiveIndex,
      setShowSaveAs,
      setMenuOpen,
      setActiveBoardPath,
      setDoc,
      setConflictActive,
      setMissingOnDisk,
      setEditorError,
      setPendingJump,
      expandDir,
      pushScopedRecentFile,
    ],
  );
  hydrateEditorFromTabRef.current = hydrateEditorFromTab;

  const snapshotActiveTabView = useCallback(() => {
    if (!isDesktopApp) return;
    const activeId = tabsStateRef.current.activeTabId;
    const currentDoc = docRef.current;
    if (!activeId || !currentDoc) return;
    const viewState = editorHandleRef.current?.getViewState();
    commitTabsState((prev) =>
      updateTab(prev, activeId, (t) => {
        const matchesDoc =
          (Boolean(t.isDraft) && Boolean(currentDoc.isDraft)) ||
          (!t.isDraft && !currentDoc.isDraft && t.path === currentDoc.path);
        if (!matchesDoc) return t;
        return {
          ...t,
          content: currentDoc.content,
          scrollTop: viewState?.scrollTop ?? t.scrollTop,
          selectionAnchor: viewState?.anchor ?? t.selectionAnchor,
          selectionHead: viewState?.head ?? t.selectionHead,
        };
      }),
    );
  }, [isDesktopApp, tabsStateRef, docRef, editorHandleRef, commitTabsState]);

  const saveTabRecord = useCallback(
    async (tabId: string): Promise<'ok' | 'conflict' | 'missing' | 'error'> => {
      if (!isDesktopApp) return 'ok';
      const isActive = tabsStateRef.current.activeTabId === tabId;
      if (isActive) {
        snapshotActiveTabView();
      }
      const initialTab = tabsStateRef.current.tabs.find((t) => t.id === tabId);
      if (!initialTab || (initialTab.kind && initialTab.kind !== 'doc')) return 'ok';
      if (initialTab.isDraft && !(await promoteDesktopDraft(tabId, initialTab.content))) {
        return 'error';
      }

      const tab = tabsStateRef.current.tabs.find((t) => t.id === tabId);
      if (!tab || tab.isDraft) return 'ok';

      if (tab.missingOnDisk) return 'missing';
      if (tab.hasConflict) return 'conflict';
      if (tab.fileCategory === 'excalidraw') {
        if (isActive && excalidrawTabPanelRef.current) {
          const ok = await excalidrawTabPanelRef.current.flushSave();
          if (!ok) {
            const latest = tabsStateRef.current.tabs.find((t) => t.id === tabId);
            if (latest?.hasConflict || tabExcalidrawConflictRef.current) return 'conflict';
            return 'error';
          }
        }
        return 'ok';
      }
      if (
        tab.readOnly ||
        tab.tooLargeError ||
        tab.readError ||
        tab.fileCategory === 'image' ||
        tab.fileCategory === 'pdf'
      ) {
        return 'ok';
      }
      if (tab.content === tab.savedContent && !tab.saveError) return 'ok';

      try {
        const contentToSave = tab.content;
        const diskPayload = toDiskPayload(contentToSave, tab);
        const savedFormat = extractTextFormatMeta(diskPayload);
        const result = await saveFile(tab.path, diskPayload, tab.etag, false);
        commitTabsState((prev) =>
          updateTab(prev, tabId, (t) => ({
            ...t,
            etag: result.etag,
            mtime: result.mtime,
            birthtime: result.birthtime ?? t.birthtime,
            size: result.size ?? t.size,
            hasBom: savedFormat.hasBom,
            lineEnding: savedFormat.lineEnding,
            textFormat: savedFormat,
            savedContent: contentToSave,
            hasConflict: false,
            missingOnDisk: false,
            saveError: null,
          })),
        );
        if (tabsStateRef.current.activeTabId === tabId) {
          setDoc((prev) =>
            prev && prev.path === tab.path
              ? {
                  ...prev,
                  etag: result.etag,
                  mtime: result.mtime,
                  birthtime: result.birthtime ?? prev.birthtime,
                  size: result.size ?? prev.size,
                  hasBom: savedFormat.hasBom,
                  lineEnding: savedFormat.lineEnding,
                  textFormat: savedFormat,
                  savedContent: contentToSave,
                }
              : prev,
          );
          setConflictActive(false);
          setMissingOnDisk(false);
          setEditorError(null);
        }
        return 'ok';
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          commitTabsState((prev) =>
            updateTab(prev, tabId, (t) => ({ ...t, hasConflict: true })),
          );
          if (tabsStateRef.current.activeTabId === tabId) {
            setConflictActive(true);
            autosaveRef.current?.pause();
            void openCompareForActiveRef.current?.(err.currentEtag);
          }
          return 'conflict';
        }
        if (err instanceof ApiError && err.status === 404) {
          commitTabsState((prev) =>
            updateTab(prev, tabId, (t) => ({
              ...t,
              missingOnDisk: true,
              hasConflict: false,
            })),
          );
          if (tabsStateRef.current.activeTabId === tabId) {
            setMissingOnDisk(true);
            setConflictActive(false);
            autosaveRef.current?.pause();
          }
          return 'missing';
        }
        const msg = translateError(err, translate('workspace.couldNotSaveTheFile'));
        commitTabsState((prev) => updateTab(prev, tabId, (t) => ({ ...t, saveError: msg })));
        if (tabsStateRef.current.activeTabId === tabId) {
          setEditorError(msg);
        }
        return 'error';
      }
    },
    [
      isDesktopApp,
      tabsStateRef,
      excalidrawTabPanelRef,
      tabExcalidrawConflictRef,
      autosaveRef,
      openCompareForActiveRef,
      setDoc,
      setConflictActive,
      setMissingOnDisk,
      setEditorError,
      snapshotActiveTabView,
      commitTabsState,
      promoteDesktopDraft,
    ],
  );

  // Auto-save current file before switching/renaming/moving; returns false if aborted (e.g. 409 conflict)
  const ensureCurrentSaved = useCallback(async (): Promise<boolean> => {
    const current = docRef.current;
    if (!current) return true;
    if (current.fileCategory === 'excalidraw' && excalidrawTabPanelRef.current) {
      return excalidrawTabPanelRef.current.flushSave();
    }
    if (current.isDraft) {
      if (current.content.length > 0) {
        return handleSave(false);
      }
      return true;
    }
    const isQueued = Boolean(findQueuedFile(saveQueueRef.current, current.path));
    if (current.content === current.savedContent && !isQueued) return true;
    return handleSave(false);
  }, [docRef, excalidrawTabPanelRef, saveQueueRef, handleSave]);

  const switchToDesktopTab = useCallback(
    async (
      targetTabId: string,
      opts: { target?: { line: number; query: string }; openCompareIfConflict?: boolean } = {},
    ) => {
      if (!isDesktopApp) return;
      const requestId = ++openRequestIdRef.current;
      const prevActiveId = tabsStateRef.current.activeTabId;
      if (prevActiveId === targetTabId) {
        if (opts.target) {
          setCompareSession(null);
          setPendingJump({
            line: opts.target.line,
            query: opts.target.query,
            key: Date.now() + Math.random(),
          });
        }
        return;
      }

      if (prevActiveId) {
        if (kanbanBoardRef.current) {
          const ok = await kanbanBoardRef.current.flushPendingSaves();
          if (!ok) return;
        }
        snapshotActiveTabView();
        await saveTabRecord(prevActiveId);
        if (requestId !== openRequestIdRef.current) return;
      }

      const targetTab = tabsStateRef.current.tabs.find((t) => t.id === targetTabId);
      if (!targetTab) return;

      commitTabsState((prev) => switchTab(prev, targetTabId));
      hydrateEditorFromTab(targetTab, { target: opts.target });

      if ((targetTab.kind && targetTab.kind !== 'doc') || targetTab.isDraft || !targetTab.path) {
        return;
      }

      // Immediately verify target tab against disk on switch
      if (targetTab.hasConflict) {
        // Defer opening compare view until doc state updates
        window.setTimeout(() => {
          if (tabsStateRef.current.activeTabId === targetTabId) {
            void openCompareForActiveRef.current?.();
          }
        }, 0);
        return;
      }

      try {
        const meta = await getFileMeta(targetTab.path);
        if (tabsStateRef.current.activeTabId !== targetTabId) return;
        const latestTab = tabsStateRef.current.tabs.find((t) => t.id === targetTabId);
        if (!latestTab || latestTab.path !== targetTab.path) return;

        if (meta.etag !== latestTab.etag) {
          if (!isTabDirty(latestTab) || latestTab.readOnly || latestTab.tooLargeError) {
            const fresh = await loadDocumentForTab(targetTab.path);
            if (tabsStateRef.current.activeTabId !== targetTabId) return;
            commitTabsState((prev) =>
              updateTab(prev, targetTabId, (t) => ({
                ...t,
                etag: fresh.etag,
                mtime: fresh.mtime,
                birthtime: fresh.birthtime ?? t.birthtime,
                size: fresh.size,
                fileCategory: fresh.fileCategory,
                readOnly: fresh.readOnly,
                encodingWarning: fresh.encodingWarning,
                hasBom: fresh.hasBom,
                lineEnding: fresh.lineEnding,
                textFormat: fresh.textFormat,
                tooLargeError: fresh.tooLargeError,
                readError: fresh.readError,
                savedContent: fresh.savedContent,
                content: fresh.content,
                hasConflict: false,
                missingOnDisk: false,
                saveError: null,
              })),
            );
            setDoc((prev) =>
              prev && prev.path === fresh.path
                ? {
                    ...prev,
                    etag: fresh.etag,
                    mtime: fresh.mtime,
                    birthtime: fresh.birthtime ?? prev.birthtime,
                    size: fresh.size,
                    fileCategory: fresh.fileCategory,
                    readOnly: fresh.readOnly,
                    encodingWarning: fresh.encodingWarning,
                    hasBom: fresh.hasBom,
                    lineEnding: fresh.lineEnding,
                    textFormat: fresh.textFormat,
                    tooLargeError: fresh.tooLargeError,
                    readError: fresh.readError,
                    savedContent: fresh.savedContent,
                    content: fresh.content,
                    docVersion: prev.docVersion + 1,
                  }
                : prev,
            );
            showToast(() => translate('workspace.updatedFromDisk'));
          } else {
            commitTabsState((prev) =>
              updateTab(prev, targetTabId, (t) => ({ ...t, hasConflict: true })),
            );
            setConflictActive(true);
            autosaveRef.current?.pause();
            window.setTimeout(() => {
              if (tabsStateRef.current.activeTabId === targetTabId) {
                void openCompareForActiveRef.current?.();
              }
            }, 0);
          }
        }
      } catch (err) {
        if (tabsStateRef.current.activeTabId !== targetTabId) return;
        if (err instanceof ApiError && err.status === 404) {
          commitTabsState((prev) =>
            updateTab(prev, targetTabId, (t) => ({
              ...t,
              missingOnDisk: true,
              hasConflict: false,
            })),
          );
          setMissingOnDisk(true);
          setConflictActive(false);
          autosaveRef.current?.pause();
        }
      }
    },
    [
      isDesktopApp,
      openRequestIdRef,
      tabsStateRef,
      kanbanBoardRef,
      openCompareForActiveRef,
      autosaveRef,
      setCompareSession,
      setPendingJump,
      setDoc,
      setConflictActive,
      setMissingOnDisk,
      snapshotActiveTabView,
      saveTabRecord,
      commitTabsState,
      hydrateEditorFromTab,
      showToast,
    ],
  );

  const handleReorderDesktopTabs = useCallback(
    (activeId: string, overId: string) => {
      commitTabsState((prev) => reorderTabs(prev, activeId, overId));
    },
    [commitTabsState],
  );

  const handleCloseDesktopTab = useCallback(
    async (tabId: string, forceDiscard = false) => {
      if (!isDesktopApp) return;
      const tab = tabsStateRef.current.tabs.find((t) => t.id === tabId);
      if (!tab) return;

      if (!forceDiscard) {
        if (tabsStateRef.current.activeTabId === tabId) {
          snapshotActiveTabView();
        }
        const latest = tabsStateRef.current.tabs.find((t) => t.id === tabId);
        if (
          latest &&
          (!latest.isDraft ||
            latest.content.length > 0 ||
            desktopDraftCreatesRef.current.has(tabId))
        ) {
          const res = await saveTabRecord(tabId);
          if (res !== 'ok') {
            if (tabsStateRef.current.activeTabId !== tabId) {
              await switchToDesktopTab(tabId);
            }
            setPendingCloseGuard({
              kind: 'tab',
              tabId,
              fileNames: [getTabTitle(latest)],
            });
            return;
          }
        }
      }

      const wasActive = tabsStateRef.current.activeTabId === tabId;
      commitTabsState((prev) => closeTab(prev, tabId));
      if (wasActive) {
        const nextActive = getActiveTab(tabsStateRef.current);
        hydrateEditorFromTab(nextActive);
      }
    },
    [
      isDesktopApp,
      tabsStateRef,
      desktopDraftCreatesRef,
      setPendingCloseGuard,
      snapshotActiveTabView,
      saveTabRecord,
      switchToDesktopTab,
      commitTabsState,
      hydrateEditorFromTab,
    ],
  );

  const handleReopenClosedTab = useCallback(
    async (filePath?: string, kind?: TabKind) => {
      if (!isDesktopApp || !hasMainFolderRef.current) return;
      const fallbackItem = tabsStateRef.current.recentlyClosed[0];
      const targetPath = filePath ?? fallbackItem?.path;
      const targetKind =
        kind ?? (filePath === undefined ? fallbackItem?.kind : undefined) ?? 'doc';
      if (!targetPath) return;

      if (targetKind === 'cards') {
        await tabOpenersRef.current?.openCardsView(targetPath);
        return;
      }

      if (targetKind === 'timeline') {
        await tabOpenersRef.current?.openTimelineView(targetPath);
        return;
      }

      if (targetKind === 'board') {
        await tabOpenersRef.current?.openKanbanBoard(targetPath);
        return;
      }

      const existing = findTabByPath(tabsStateRef.current, targetPath);
      if (existing) {
        await switchToDesktopTab(existing.id);
        return;
      }

      const activeId = tabsStateRef.current.activeTabId;
      if (activeId) {
        snapshotActiveTabView();
        await saveTabRecord(activeId);
      }

      try {
        const docInput = await loadDocumentForTab(targetPath);
        const nextId = generateTabId();
        let openedTabId = nextId;
        commitTabsState((prev) => {
          const res = openFileInNewTab(prev, docInput, nextId);
          openedTabId = res.tabId;
          return res.state;
        });
        const openedTab = tabsStateRef.current.tabs.find((t) => t.id === openedTabId) ?? null;
        hydrateEditorFromTab(openedTab);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          commitTabsState((prev) => removeRecentlyClosed(prev, targetPath));
          showToast(() => translate('workspace.theFileIsNoLongerOn2'));
          return;
        }
        showToast(() => translateError(err, translate('workspace.couldNotReopenTheTab')));
      }
    },
    [
      isDesktopApp,
      hasMainFolderRef,
      tabsStateRef,
      tabOpenersRef,
      snapshotActiveTabView,
      saveTabRecord,
      switchToDesktopTab,
      commitTabsState,
      hydrateEditorFromTab,
      showToast,
    ],
  );

  const handleDesktopAppCloseRequested = useCallback(async () => {
    if (!isDesktopApp) return;
    if (excalidrawModalRef.current && excalidrawModalPanelRef.current) {
      const modalSaved = await excalidrawModalPanelRef.current.flushSave();
      if (!modalSaved) return;
    }
    snapshotActiveTabView();

    const tabIds = tabsStateRef.current.tabs.map((t) => t.id);
    for (const id of tabIds) {
      await saveTabRecord(id);
    }

    const blockedTabs = tabsStateRef.current.tabs.filter((t) => isTabAttentionNeeded(t));
    if (blockedTabs.length === 0) {
      await confirmDesktopClose();
      return;
    }

    const firstBlocked = blockedTabs[0];
    if (tabsStateRef.current.activeTabId !== firstBlocked.id) {
      commitTabsState((prev) => switchTab(prev, firstBlocked.id));
      hydrateEditorFromTab(firstBlocked);
    }
    setPendingCloseGuard({
      kind: 'app',
      fileNames: blockedTabs.map((t) => getTabTitle(t)),
    });
  }, [
    isDesktopApp,
    excalidrawModalRef,
    excalidrawModalPanelRef,
    tabsStateRef,
    setPendingCloseGuard,
    snapshotActiveTabView,
    saveTabRecord,
    commitTabsState,
    hydrateEditorFromTab,
  ]);

  return {
    hydrateEditorFromTab,
    snapshotActiveTabView,
    saveTabRecord,
    ensureCurrentSaved,
    switchToDesktopTab,
    handleReorderDesktopTabs,
    handleCloseDesktopTab,
    handleReopenClosedTab,
    handleDesktopAppCloseRequested,
  };
}
