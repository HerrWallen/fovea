import {
  useCallback,
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import {
  ApiError,
  createFile,
  createFolder,
  createOrConvertKanbanBoard,
  deactivateKanbanBoard,
  deleteEmptyFolder,
  getKanbanCardDependents,
  moveFile,
  readFile,
  renameFile,
  restoreTrashFile,
  saveFile,
  trashFile,
} from '../api';
import type { CardsRenamedFile, CardsViewSnapshot } from '../components/CardsView';
import type { CompareSession, OpenDocument, ViewportMode } from '../App';
import { toDiskPayload } from '../App';
import { translate, translateError } from '../i18n/translations';
import type { AutosaveController } from '../lib/autosave';
import { syncRenamedCardHeading } from '../lib/card-heading';
import { openInDefaultApp, revealInFinder } from '../lib/desktop';
import { extractTextFormatMeta } from '../lib/file-types';
import type { CreateItemMode } from '../lib/folder-picker';
import { isPathInSet, samePath } from '../lib/path-normalize';
import { IS_WINDOWS } from '../lib/platform';
import {
  removeQueuedFile,
  removeQueuedFileIfUnchanged,
  type QueueWriteResult,
} from '../lib/save-queue';
import {
  clearLastOpenFile,
  getBaseName,
  getParentDir,
  saveLastOpenFile,
  updateBoardUrl,
  updateFileUrl,
} from '../lib/storage';
import {
  applyBoardDeactivated,
  applyFileRenamedOrMoved,
  applyFileTrashed,
  findTabByPath,
  generateTabId,
  getActiveTab,
  openFileInNewTab,
  updateTab,
  type TabDocState,
  type TabsState,
} from '../lib/tabs';
import { renderTemplate } from '../lib/templates';

export interface DependentsConfirmState {
  action: 'trash' | 'move';
  filePath: string;
  targetDir?: string;
  dependentPaths: string[];
}

export interface CreateModalState {
  initialMode: CreateItemMode;
  contextDir: string | null;
  lockFolder?: boolean;
}

export interface UseFileOperationsOptions {
  isDesktopApp: boolean;
  viewport: ViewportMode;
  doc: OpenDocument | null;
  renameTargetPath: string | null;
  renameSyncHeading: boolean;
  moveTargetPath: string | null;
  saveAsDir: string;
  saveAsName: string;
  kanbanDirSet: Set<string>;
  activeBoardPath: string | null;
  deactivateBoardTarget: string | null;
  tabsStateRef: MutableRefObject<TabsState>;
  docRef: MutableRefObject<OpenDocument | null>;
  mainFolderRef: MutableRefObject<string | null>;
  hasMainFolderRef: MutableRefObject<boolean>;
  modalSubmitLockRef: MutableRefObject<boolean>;
  autosaveRef: MutableRefObject<AutosaveController | null>;
  openCompareForActiveRef: MutableRefObject<((currentEtag?: string) => Promise<void>) | null>;
  cardsSnapshotsRef: MutableRefObject<Map<string, CardsViewSnapshot>>;
  cardsRenameNonceRef: MutableRefObject<number>;
  visibleCardsPathRef: MutableRefObject<string | null>;
  visibleTimelinePathRef: MutableRefObject<string | null>;
  setDoc: Dispatch<SetStateAction<OpenDocument | null>>;
  setSaving: Dispatch<SetStateAction<boolean>>;
  setConflictActive: Dispatch<SetStateAction<boolean>>;
  setCompareSession: Dispatch<SetStateAction<CompareSession | null>>;
  setMissingOnDisk: Dispatch<SetStateAction<boolean>>;
  setShowSaveAs: Dispatch<SetStateAction<boolean>>;
  setSaveAsDir: Dispatch<SetStateAction<string>>;
  setSaveAsName: Dispatch<SetStateAction<string>>;
  setSaveAsError: Dispatch<SetStateAction<string | null>>;
  setEditorError: Dispatch<SetStateAction<string | null>>;
  setActiveBoardPath: Dispatch<SetStateAction<string | null>>;
  setActiveTimelinePath: (path: string | null) => void;
  setActiveCardsPath: (path: string | null) => void;
  setTabletDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setMobileScreen: Dispatch<SetStateAction<'start' | 'browser' | 'editor'>>;
  setModalBusy: Dispatch<SetStateAction<boolean>>;
  setModalError: Dispatch<SetStateAction<string | null>>;
  setCreateModalState: Dispatch<SetStateAction<CreateModalState | null>>;
  setSessionExpired: Dispatch<SetStateAction<boolean>>;
  setShowRenameModal: Dispatch<SetStateAction<boolean>>;
  setRenameTargetPath: Dispatch<SetStateAction<string | null>>;
  setRenameSyncHeading: Dispatch<SetStateAction<boolean>>;
  setShowMoveModal: Dispatch<SetStateAction<boolean>>;
  setMoveTargetPath: Dispatch<SetStateAction<string | null>>;
  setDependentsConfirm: Dispatch<SetStateAction<DependentsConfirmState | null>>;
  setCardsRenamedFile: Dispatch<SetStateAction<CardsRenamedFile | null>>;
  setCardsRefreshNonce: Dispatch<SetStateAction<number>>;
  setBoardRefreshNonce: Dispatch<SetStateAction<number>>;
  setDeactivateBoardTarget: Dispatch<SetStateAction<string | null>>;
  refreshIndex: () => Promise<unknown>;
  expandDir: (dirPath: string) => void;
  snapshotActiveTabView: () => void;
  saveTabRecord: (tabId: string) => Promise<'ok' | 'conflict' | 'missing' | 'error'>;
  switchToDesktopTab: (tabId: string) => Promise<void>;
  commitTabsState: (updater: (prev: TabsState) => TabsState) => TabsState;
  hydrateEditorFromTab: (
    tab: TabDocState | null,
    opts?: { target?: { line: number; query: string }; focus?: boolean },
  ) => void;
  ensureCurrentSaved: () => Promise<boolean>;
  openKanbanBoard: (dirPath: string) => Promise<void>;
  createStandaloneSketch: (targetDir: string, name: string) => Promise<void>;
  openFile: (
    filePath: string,
    opts?: {
      updateHistory?: boolean;
      target?: { line: number; query: string };
      mode?: 'active' | 'new-tab';
      skipKanbanFlush?: boolean;
    },
  ) => Promise<unknown>;
  pushScopedRecentFile: (filePath: string) => void;
  replaceScopedRecentFile: (oldPath: string, newPath: string) => void;
  removeScopedRecentFile: (filePath: string) => void;
  applyQueueWrite: (res: QueueWriteResult) => void;
  handleUnauthorized: () => void;
  showToast: (
    message: string | (() => string),
    options?: {
      durationMs?: number;
      actionLabel?: () => string;
      onAction?: () => void | Promise<void>;
    },
  ) => void;
}

export function useFileOperations(options: UseFileOperationsOptions) {
  const {
    isDesktopApp,
    viewport,
    doc,
    renameTargetPath,
    renameSyncHeading,
    moveTargetPath,
    saveAsDir,
    saveAsName,
    kanbanDirSet,
    activeBoardPath,
    deactivateBoardTarget,
    tabsStateRef,
    docRef,
    mainFolderRef,
    hasMainFolderRef,
    modalSubmitLockRef,
    autosaveRef,
    openCompareForActiveRef,
    cardsSnapshotsRef,
    cardsRenameNonceRef,
    visibleCardsPathRef,
    visibleTimelinePathRef,
    setDoc,
    setSaving,
    setConflictActive,
    setCompareSession,
    setMissingOnDisk,
    setShowSaveAs,
    setSaveAsDir,
    setSaveAsName,
    setSaveAsError,
    setEditorError,
    setActiveBoardPath,
    setActiveTimelinePath,
    setActiveCardsPath,
    setTabletDrawerOpen,
    setMobileScreen,
    setModalBusy,
    setModalError,
    setCreateModalState,
    setSessionExpired,
    setShowRenameModal,
    setRenameTargetPath,
    setRenameSyncHeading,
    setShowMoveModal,
    setMoveTargetPath,
    setDependentsConfirm,
    setCardsRenamedFile,
    setCardsRefreshNonce,
    setBoardRefreshNonce,
    setDeactivateBoardTarget,
    refreshIndex,
    expandDir,
    snapshotActiveTabView,
    saveTabRecord,
    switchToDesktopTab,
    commitTabsState,
    hydrateEditorFromTab,
    ensureCurrentSaved,
    openKanbanBoard,
    createStandaloneSketch,
    openFile,
    pushScopedRecentFile,
    replaceScopedRecentFile,
    removeScopedRecentFile,
    applyQueueWrite,
    handleUnauthorized,
    showToast,
  } = options;

  const handleCreateFile = useCallback(
    async (dir: string, name: string, content: string) => {
      if (isDesktopApp) {
        const activeId = tabsStateRef.current.activeTabId;
        if (activeId) {
          snapshotActiveTabView();
          await saveTabRecord(activeId);
        }
        const created = await createFile(dir, name, content);
        const format = extractTextFormatMeta(created.content);
        await refreshIndex();
        if (dir) expandDir(dir);
        const nextId = generateTabId();
        let openedTabId = nextId;
        commitTabsState((prev) => {
          const res = openFileInNewTab(
            prev,
            {
              path: created.path,
              name: created.name,
              etag: created.etag,
              mtime: created.mtime,
              birthtime: created.birthtime,
              hasBom: format.hasBom,
              lineEnding: format.lineEnding,
              textFormat: format,
              savedContent: format.normalized,
              content: format.normalized,
            },
            nextId,
          );
          openedTabId = res.tabId;
          return res.state;
        });
        const openedTab = tabsStateRef.current.tabs.find((t) => t.id === openedTabId) ?? null;
        hydrateEditorFromTab(openedTab, { focus: true });
        return;
      }

      const savedOk = await ensureCurrentSaved();
      if (!savedOk) {
        throw new Error(translate('workspace.resolveTheSaveConflictInThe'));
      }
      const created = await createFile(dir, name, content);
      const format = extractTextFormatMeta(created.content);
      await refreshIndex();
      if (dir) expandDir(dir);
      setConflictActive(false);
      setCompareSession(null);
      setMissingOnDisk(false);
      setShowSaveAs(false);
      setEditorError(null);
      setActiveBoardPath(null);
      setActiveTimelinePath(null);
      setActiveCardsPath(null);
      setDoc((prev) => ({
        path: created.path,
        name: created.name,
        etag: created.etag,
        mtime: created.mtime,
        birthtime: created.birthtime,
        hasBom: format.hasBom,
        lineEnding: format.lineEnding,
        textFormat: format,
        savedContent: format.normalized,
        content: format.normalized,
        docVersion: (prev?.docVersion ?? 0) + 1,
        isDraft: false,
      }));
      autosaveRef.current?.resume();
      pushScopedRecentFile(created.path);
      updateFileUrl(created.path, false);
      setTabletDrawerOpen(false);
      setMobileScreen('editor');
    },
    [
      isDesktopApp,
      tabsStateRef,
      autosaveRef,
      ensureCurrentSaved,
      setConflictActive,
      setCompareSession,
      setMissingOnDisk,
      setShowSaveAs,
      setEditorError,
      setActiveBoardPath,
      setActiveTimelinePath,
      setActiveCardsPath,
      setDoc,
      pushScopedRecentFile,
      setTabletDrawerOpen,
      setMobileScreen,
      refreshIndex,
      expandDir,
      snapshotActiveTabView,
      saveTabRecord,
      commitTabsState,
      hydrateEditorFromTab,
    ],
  );

  const handleCreateFolder = useCallback(
    async (dir: string, name: string) => {
      const created = await createFolder(dir, name);
      await refreshIndex();
      if (dir) expandDir(dir);
      return created.path;
    },
    [refreshIndex, expandDir],
  );

  const handleCreateKanbanBoard = useCallback(
    async (dir: string, name: string) => {
      const trimmed = name.trim();
      const targetBoardPath = dir ? `${dir}/${trimmed}` : trimmed;
      const created = await createOrConvertKanbanBoard(targetBoardPath, true);
      await refreshIndex();
      if (dir) expandDir(dir);
      await openKanbanBoard(created.folderPath);
      return created.folderPath;
    },
    [refreshIndex, expandDir, openKanbanBoard],
  );

  const handleCreateItemSubmit = useCallback(
    async (mode: CreateItemMode, targetDir: string, name: string, templatePath: string) => {
      if (modalSubmitLockRef.current) return;
      modalSubmitLockRef.current = true;
      setModalBusy(true);
      setModalError(null);
      try {
        if (mode === 'file') {
          let content = '';
          if (templatePath) {
            const folderAtStart = mainFolderRef.current;
            try {
              const template = await readFile(templatePath);
              if (template.encodingWarning || mainFolderRef.current !== folderAtStart) {
                throw new Error(translate('templates.readError'));
              }
              content = renderTemplate(template.content, name);
            } catch (error) {
              if (error instanceof ApiError && error.status === 401) throw error;
              void refreshIndex();
              setModalError(translate('templates.readError'));
              return;
            }
          }
          await handleCreateFile(targetDir, name, content);
        } else if (mode === 'kanban') {
          await handleCreateKanbanBoard(targetDir, name);
        } else if (mode === 'sketch') {
          await createStandaloneSketch(targetDir, name);
        } else {
          await handleCreateFolder(targetDir, name);
        }
        setCreateModalState(null);
      } catch (err) {
        if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
          setCreateModalState(null);
          setSessionExpired(true);
          return;
        }
        setModalError(translateError(err, translate('workspace.couldNotCreateTheItem')));
      } finally {
        modalSubmitLockRef.current = false;
        setModalBusy(false);
      }
    },
    [
      isDesktopApp,
      modalSubmitLockRef,
      mainFolderRef,
      setModalBusy,
      setModalError,
      setCreateModalState,
      setSessionExpired,
      handleCreateFile,
      handleCreateKanbanBoard,
      createStandaloneSketch,
      handleCreateFolder,
      refreshIndex,
    ],
  );

  const handleCreateSubfolder = useCallback(
    async (parentDir: string, folderName: string): Promise<string> => {
      try {
        return await handleCreateFolder(parentDir, folderName);
      } catch (err) {
        if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
          setSessionExpired(true);
          throw new Error(translate('workspace.yourSessionHasExpiredSignIn2'));
        }
        throw err;
      }
    },
    [isDesktopApp, setSessionExpired, handleCreateFolder],
  );

  const closeRenameModal = () => {
    setShowRenameModal(false);
    setRenameTargetPath(null);
    setRenameSyncHeading(false);
  };

  const handleRenameSubmit = async (newName: string) => {
    if (modalSubmitLockRef.current) return;
    const targetPath =
      renameTargetPath ?? (docRef.current && !docRef.current.isDraft ? docRef.current.path : null);
    if (!targetPath) return;
    const shouldSyncHeading = renameSyncHeading;

    modalSubmitLockRef.current = true;
    setModalBusy(true);
    setModalError(null);
    try {
      if (isDesktopApp) {
        const openTab = findTabByPath(tabsStateRef.current, targetPath);
        if (openTab) {
          const saveRes = await saveTabRecord(openTab.id);
          if (saveRes !== 'ok') {
            closeRenameModal();
            if (tabsStateRef.current.activeTabId !== openTab.id) {
              await switchToDesktopTab(openTab.id);
            }
            showToast(() => translate('workspace.resolveTheFileSSaveConflict'));
            return;
          }
        }
      } else if (docRef.current && samePath(docRef.current.path, targetPath)) {
        const savedOk = await ensureCurrentSaved();
        if (!savedOk) {
          closeRenameModal();
          return;
        }
      }
      const res = await renameFile(targetPath, newName);
      for (const [tabId, snapshot] of cardsSnapshotsRef.current.entries()) {
        if (samePath(snapshot.expandedPath, res.oldPath)) {
          cardsSnapshotsRef.current.set(tabId, { ...snapshot, expandedPath: res.path });
        }
      }
      setCardsRenamedFile({
        oldPath: res.oldPath,
        newPath: res.path,
        nonce: ++cardsRenameNonceRef.current,
      });

      const headingSync = shouldSyncHeading
        ? await syncRenamedCardHeading({ path: res.path, name: res.name })
        : null;
      const syncedDoc =
        headingSync && (headingSync.status === 'updated' || headingSync.status === 'unchanged')
          ? headingSync
          : null;
      const keepExistingEtag = headingSync?.status === 'error';

      if (isDesktopApp) {
        commitTabsState((prev) =>
          applyFileRenamedOrMoved(prev, res.oldPath, {
            path: res.path,
            name: res.name,
            ...(keepExistingEtag ? {} : { etag: syncedDoc?.etag ?? res.etag }),
            mtime: syncedDoc?.mtime ?? res.mtime,
            birthtime: syncedDoc?.birthtime ?? res.birthtime,
            ...(syncedDoc
              ? {
                  size: syncedDoc.size,
                  content: syncedDoc.content,
                  savedContent: syncedDoc.savedContent,
                  hasBom: syncedDoc.hasBom,
                  lineEnding: syncedDoc.lineEnding,
                  textFormat: syncedDoc.textFormat,
                }
              : {}),
          }),
        );
      }
      setDoc((prev) =>
        prev && samePath(prev.path, res.oldPath)
          ? {
              ...prev,
              path: res.path,
              name: res.name,
              etag: keepExistingEtag ? prev.etag : (syncedDoc?.etag ?? res.etag),
              mtime: syncedDoc?.mtime ?? res.mtime ?? prev.mtime,
              birthtime: syncedDoc?.birthtime ?? res.birthtime ?? prev.birthtime,
              ...(syncedDoc
                ? {
                    size: syncedDoc.size ?? prev.size,
                    content: syncedDoc.content,
                    savedContent: syncedDoc.savedContent,
                    hasBom: syncedDoc.hasBom,
                    lineEnding: syncedDoc.lineEnding,
                    textFormat: syncedDoc.textFormat,
                    docVersion:
                      prev.content !== syncedDoc.content ? prev.docVersion + 1 : prev.docVersion,
                  }
                : {}),
            }
          : prev,
      );
      replaceScopedRecentFile(res.oldPath, res.path);
      if (samePath(docRef.current?.path, res.oldPath) || samePath(docRef.current?.path, res.path)) {
        saveLastOpenFile(res.path);
        if (!visibleCardsPathRef.current && !visibleTimelinePathRef.current && !activeBoardPath) {
          updateFileUrl(res.path, true);
        }
      }
      closeRenameModal();
      const failedCardCount = res.kanbanRefUpdates?.failedCards.length ?? 0;
      if (headingSync?.status === 'error') {
        if (
          !isDesktopApp &&
          headingSync.error instanceof ApiError &&
          headingSync.error.status === 401
        ) {
          setSessionExpired(true);
        } else {
          showToast(
            () => {
              const headingMsg = translate('cards.renamedHeadingFailed', { value1: res.name });
              if (failedCardCount > 0) {
                return `${headingMsg} ${translate('workspace.kanbanCardsThatReferenceThisFile', { value1: failedCardCount })}`;
              }
              return headingMsg;
            },
            { durationMs: 6000 },
          );
        }
      } else {
        showToast(() => translate('workspace.renamedTo', { value1: res.name }));
        if (failedCardCount > 0) {
          showToast(
            () =>
              translate('workspace.kanbanCardsThatReferenceThisFile', { value1: failedCardCount }),
            { durationMs: 6000 },
          );
        }
      }
      if (
        shouldSyncHeading ||
        (visibleCardsPathRef.current &&
          (samePath(getParentDir(res.oldPath), visibleCardsPathRef.current) ||
            samePath(getParentDir(res.path), visibleCardsPathRef.current)))
      ) {
        setCardsRefreshNonce((n) => n + 1);
      }
      setBoardRefreshNonce((n) => n + 1);
      void refreshIndex();
    } catch (err) {
      if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
        closeRenameModal();
        setSessionExpired(true);
        return;
      }
      setModalError(translateError(err, translate('workspace.couldNotRenameTheFile')));
    } finally {
      modalSubmitLockRef.current = false;
      setModalBusy(false);
    }
  };

  const performMoveFile = async (targetPath: string, targetDir: string) => {
    if (modalSubmitLockRef.current) return;
    modalSubmitLockRef.current = true;
    setModalBusy(true);
    setModalError(null);
    try {
      if (isDesktopApp) {
        const openTab = findTabByPath(tabsStateRef.current, targetPath);
        if (openTab) {
          const saveRes = await saveTabRecord(openTab.id);
          if (saveRes !== 'ok') {
            setShowMoveModal(false);
            setMoveTargetPath(null);
            if (tabsStateRef.current.activeTabId !== openTab.id) {
              await switchToDesktopTab(openTab.id);
            }
            showToast(() => translate('workspace.resolveTheFileSSaveConflict2'));
            return;
          }
        }
      } else if (docRef.current && docRef.current.path === targetPath) {
        const savedOk = await ensureCurrentSaved();
        if (!savedOk) {
          setModalError(translate('workspace.resolveTheSaveConflictInThe'));
          return;
        }
      }
      const res = await moveFile(targetPath, targetDir);
      if (isDesktopApp) {
        commitTabsState((prev) =>
          applyFileRenamedOrMoved(prev, res.oldPath, {
            path: res.path,
            name: res.name,
            etag: res.etag,
          }),
        );
      }
      setDoc((prev) =>
        prev && prev.path === res.oldPath
          ? { ...prev, path: res.path, name: res.name, etag: res.etag }
          : prev,
      );
      replaceScopedRecentFile(res.oldPath, res.path);
      if (targetDir) expandDir(targetDir);
      if (docRef.current?.path === res.oldPath || docRef.current?.path === res.path) {
        saveLastOpenFile(res.path);
        updateFileUrl(res.path, true);
      }
      setShowMoveModal(false);
      setMoveTargetPath(null);
      const destination =
        targetDir ||
        (isDesktopApp && mainFolderRef.current
          ? getBaseName(mainFolderRef.current.replace(/[/\\]+$/, ''))
          : null);
      showToast(() =>
        translate('workspace.movedTo', {
          value1: destination ?? translate('workspace.mainFolder'),
        }),
      );
      setBoardRefreshNonce((n) => n + 1);
      void refreshIndex();
    } catch (err) {
      if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
        setShowMoveModal(false);
        setMoveTargetPath(null);
        setSessionExpired(true);
        return;
      }
      setModalError(translateError(err, translate('workspace.couldNotMoveTheFile')));
    } finally {
      modalSubmitLockRef.current = false;
      setModalBusy(false);
    }
  };

  const handleMoveSelect = async (targetDir: string) => {
    if (modalSubmitLockRef.current) return;
    const targetPath =
      moveTargetPath ?? (docRef.current && !docRef.current.isDraft ? docRef.current.path : null);
    if (!targetPath) return;

    const currentParent = getParentDir(targetPath);
    if (currentParent !== targetDir && kanbanDirSet.has(currentParent)) {
      try {
        const deps = await getKanbanCardDependents(targetPath);
        if (deps.dependentPaths.length > 0) {
          setShowMoveModal(false);
          setDependentsConfirm({
            action: 'move',
            filePath: targetPath,
            targetDir,
            dependentPaths: deps.dependentPaths,
          });
          return;
        }
      } catch {
        // Proceed if dependent lookup fails
      }
    }

    await performMoveFile(targetPath, targetDir);
  };

  const openSaveAs = () => {
    if (!doc) return;
    setSaveAsDir(getParentDir(doc.path));
    setSaveAsName(doc.name);
    setSaveAsError(null);
    setShowSaveAs(true);
  };

  const handleSaveAsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!doc) return;
    if (!saveAsName.trim()) {
      setSaveAsError(translate('workspace.enterAFilename'));
      return;
    }

    const previousPath = doc.path;
    setSaving(true);
    setSaveAsError(null);
    try {
      const created = await createFile(saveAsDir.trim(), saveAsName.trim(), doc.content);
      setDoc((prev) => ({
        path: created.path,
        name: created.name,
        etag: created.etag,
        mtime: created.mtime,
        birthtime: created.birthtime,
        savedContent: created.content,
        content: created.content,
        docVersion: (prev?.docVersion ?? 0) + 1,
        isDraft: false,
      }));
      if (isDesktopApp && tabsStateRef.current.activeTabId) {
        const activeId = tabsStateRef.current.activeTabId;
        commitTabsState((prev) =>
          updateTab(prev, activeId, (t) => ({
            ...t,
            path: created.path,
            name: created.name,
            etag: created.etag,
            mtime: created.mtime,
            birthtime: created.birthtime,
            savedContent: created.content,
            content: created.content,
            isDraft: false,
            missingOnDisk: false,
            hasConflict: false,
            saveError: null,
          })),
        );
      }
      autosaveRef.current?.resume();
      if (!isDesktopApp && previousPath) {
        applyQueueWrite(removeQueuedFile(previousPath));
      }
      pushScopedRecentFile(created.path);
      saveLastOpenFile(created.path);
      updateFileUrl(created.path, true);
      setMissingOnDisk(false);
      setConflictActive(false);
      setShowSaveAs(false);
      showToast(() => translate('workspace.savedAs', { value1: created.path }));
      await refreshIndex();
    } catch (err) {
      if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
        setSessionExpired(true);
        return;
      }
      setSaveAsError(translateError(err, translate('workspace.couldNotSaveAsANew')));
    } finally {
      setSaving(false);
    }
  };

  const handleTrashFile = useCallback(
    async (filePath: string, skipDependentsCheck = false): Promise<boolean> => {
      if (viewport !== 'desktop') return false;
      if (!skipDependentsCheck && isPathInSet(kanbanDirSet, getParentDir(filePath))) {
        try {
          const deps = await getKanbanCardDependents(filePath);
          if (deps.dependentPaths.length > 0) {
            setDependentsConfirm({
              action: 'trash',
              filePath,
              dependentPaths: deps.dependentPaths,
            });
            return false;
          }
        } catch {
          // Proceed if dependent lookup fails
        }
      }
      const current = docRef.current;
      const isActive = Boolean(current && !current.isDraft && samePath(current.path, filePath));
      const openDesktopTab = isDesktopApp
        ? findTabByPath(tabsStateRef.current, filePath)
        : undefined;

      if (isDesktopApp && openDesktopTab) {
        const saveRes = await saveTabRecord(openDesktopTab.id);
        if (saveRes !== 'ok') {
          if (tabsStateRef.current.activeTabId !== openDesktopTab.id) {
            await switchToDesktopTab(openDesktopTab.id);
          }
          showToast(() => translate('workspace.resolveTheFileSSaveConflict3'));
          return false;
        }
      } else if (isActive && current && !current.readOnly && !current.tooLargeError) {
        if (current.content !== current.savedContent) {
          if (!isDesktopApp && typeof navigator !== 'undefined' && navigator.onLine === false) {
            setEditorError(translate('workspace.reconnectToSaveTheFileAnd'));
            return false;
          }
          setSaving(true);
          setEditorError(null);
          autosaveRef.current?.cancel();
          try {
            const diskPayload = toDiskPayload(current.content, current);
            const saved = await saveFile(current.path, diskPayload, current.etag, false);
            applyQueueWrite(removeQueuedFileIfUnchanged(current.path, diskPayload, saved.etag));
            setDoc((prev) =>
              prev && prev.path === current.path
                ? {
                    ...prev,
                    etag: saved.etag,
                    mtime: saved.mtime,
                    birthtime: saved.birthtime ?? prev.birthtime,
                    size: saved.size ?? prev.size,
                    savedContent: current.content,
                  }
                : prev,
            );
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) {
              setSessionExpired(true);
              autosaveRef.current?.pause();
            } else if (err instanceof ApiError && err.status === 409) {
              setConflictActive(true);
              autosaveRef.current?.pause();
              void openCompareForActiveRef.current?.(err.currentEtag);
            } else if (err instanceof ApiError && err.status === 404) {
              setMissingOnDisk(true);
              setConflictActive(false);
              autosaveRef.current?.pause();
            } else {
              setEditorError(translateError(err, translate('workspace.couldNotSaveTheFile')));
            }
            return false;
          } finally {
            setSaving(false);
          }
        }
      }

      try {
        const res = await trashFile(filePath);
        if (isDesktopApp) {
          const wasActiveTab = Boolean(
            openDesktopTab && tabsStateRef.current.activeTabId === openDesktopTab.id,
          );
          commitTabsState((prev) => applyFileTrashed(prev, filePath));
          if (wasActiveTab) {
            const nextActive = getActiveTab(tabsStateRef.current);
            hydrateEditorFromTab(nextActive);
          }
        } else if (isActive) {
          autosaveRef.current?.cancel();
          setDoc(null);
          setConflictActive(false);
          setCompareSession(null);
          setMissingOnDisk(false);
          setShowSaveAs(false);
          setEditorError(null);
          clearLastOpenFile();
          updateFileUrl(null, true);
        }
        if (!isDesktopApp) {
          applyQueueWrite(removeQueuedFile(filePath));
        }
        removeScopedRecentFile(filePath);
        await refreshIndex();

        showToast(() => translate('workspace.movedToTrash', { value1: getBaseName(filePath) }), {
          durationMs: 8000,
          actionLabel: () => translate('workspace.undo'),
          onAction: async () => {
            try {
              const restored = await restoreTrashFile(res.trashedPath);
              await refreshIndex();
              if (isActive || openDesktopTab) {
                await openFile(restored.restoredPath, {
                  mode: isDesktopApp ? 'new-tab' : 'active',
                });
              }
              if (restored.renamed) {
                showToast(() => translate('workspace.restoredAs', { value1: restored.name }));
              } else {
                showToast(() => translate('workspace.restored', { value1: restored.name }));
              }
            } catch (restoreErr) {
              if (!isDesktopApp && restoreErr instanceof ApiError && restoreErr.status === 401) {
                handleUnauthorized();
                return;
              }
              showToast(() =>
                translateError(restoreErr, translate('workspace.couldNotUndoTheDeletion')),
              );
            }
          },
        });
        return true;
      } catch (err) {
        if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return false;
        }
        showToast(() => translateError(err, translate('workspace.couldNotMoveTheFileTo')));
        return false;
      }
    },
    [
      isDesktopApp,
      viewport,
      kanbanDirSet,
      docRef,
      tabsStateRef,
      autosaveRef,
      openCompareForActiveRef,
      setDependentsConfirm,
      setEditorError,
      setSaving,
      setDoc,
      setSessionExpired,
      setConflictActive,
      setMissingOnDisk,
      setCompareSession,
      setShowSaveAs,
      removeScopedRecentFile,
      applyQueueWrite,
      refreshIndex,
      showToast,
      openFile,
      handleUnauthorized,
      saveTabRecord,
      switchToDesktopTab,
      commitTabsState,
      hydrateEditorFromTab,
    ],
  );

  const handleOpenInDefaultApp = useCallback(
    async (filePath: string) => {
      if (!isDesktopApp || !hasMainFolderRef.current) return;
      try {
        await openInDefaultApp(filePath);
      } catch (err) {
        showToast(
          typeof err === 'string'
            ? err
            : translateError(err, translate('workspace.couldNotOpenTheFileIn')),
        );
      }
    },
    [isDesktopApp, hasMainFolderRef, showToast],
  );

  const handleRevealInFinder = useCallback(
    async (filePath: string) => {
      if (!isDesktopApp || !hasMainFolderRef.current) return;
      try {
        await revealInFinder(filePath);
      } catch (err) {
        showToast(
          typeof err === 'string'
            ? err
            : translateError(
                err,
                translate(
                  IS_WINDOWS
                    ? 'workspace.couldNotRevealTheFileInExplorer'
                    : 'workspace.couldNotRevealTheFileIn',
                ),
              ),
        );
      }
    },
    [isDesktopApp, hasMainFolderRef, showToast],
  );

  const handleDeleteEmptyFolder = useCallback(
    async (dirPath: string) => {
      if (viewport !== 'desktop') return;
      try {
        await deleteEmptyFolder(dirPath);
        await refreshIndex();
        showToast(
          () => translate('workspace.removedEmptyFolder', { value1: getBaseName(dirPath) }),
          {
            durationMs: 8000,
            actionLabel: () => translate('workspace.undo'),
            onAction: async () => {
              try {
                await createFolder(getParentDir(dirPath), getBaseName(dirPath));
                await refreshIndex();
                showToast(() =>
                  translate('workspace.restoredTheFolder', { value1: getBaseName(dirPath) }),
                );
              } catch (restoreErr) {
                if (restoreErr instanceof ApiError && restoreErr.status === 401) {
                  handleUnauthorized();
                  return;
                }
                showToast(() =>
                  translateError(restoreErr, translate('workspace.couldNotRecreateTheFolder')),
                );
              }
            },
          },
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return;
        }
        showToast(() => translateError(err, translate('workspace.couldNotDeleteTheFolder')));
      }
    },
    [viewport, refreshIndex, showToast, handleUnauthorized],
  );

  const handleConvertToKanban = useCallback(
    async (dirPath: string) => {
      if (viewport !== 'desktop') return;
      try {
        await createOrConvertKanbanBoard(dirPath, false);
        await refreshIndex();
        await openKanbanBoard(dirPath);
        showToast(() =>
          translate('workspace.kanbanBoardEnabled', { value1: getBaseName(dirPath) }),
        );
      } catch (err) {
        if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return;
        }
        showToast(() =>
          translateError(err, translate('workspace.couldNotConvertTheFolderTo')),
        );
      }
    },
    [isDesktopApp, viewport, refreshIndex, openKanbanBoard, showToast, handleUnauthorized],
  );

  const handleConfirmDeactivateKanban = useCallback(async () => {
    const dirPath = deactivateBoardTarget;
    if (!dirPath) return;
    setDeactivateBoardTarget(null);
    try {
      await deactivateKanbanBoard(dirPath);
      if (isDesktopApp) {
        const activeTab = getActiveTab(tabsStateRef.current);
        const wasActiveBoard = activeTab?.kind === 'board' && activeTab.path === dirPath;
        commitTabsState((prev) => applyBoardDeactivated(prev, dirPath));
        if (wasActiveBoard) {
          const nextActive = getActiveTab(tabsStateRef.current);
          hydrateEditorFromTab(nextActive);
        }
      } else if (activeBoardPath === dirPath) {
        setActiveBoardPath(null);
        updateBoardUrl(null, true);
      }
      await refreshIndex();
      showToast(() =>
        translate('workspace.kanbanBoardDisabled', { value1: getBaseName(dirPath) }),
      );
    } catch (err) {
      if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
        return;
      }
      showToast(() =>
        translateError(err, translate('workspace.couldNotDisableTheKanbanBoard')),
      );
    }
  }, [
    isDesktopApp,
    deactivateBoardTarget,
    tabsStateRef,
    setDeactivateBoardTarget,
    setActiveBoardPath,
    commitTabsState,
    hydrateEditorFromTab,
    activeBoardPath,
    refreshIndex,
    showToast,
    handleUnauthorized,
  ]);

  return {
    handleCreateFile,
    handleCreateFolder,
    handleCreateKanbanBoard,
    handleCreateItemSubmit,
    handleCreateSubfolder,
    closeRenameModal,
    handleRenameSubmit,
    performMoveFile,
    handleMoveSelect,
    openSaveAs,
    handleSaveAsSubmit,
    handleTrashFile,
    handleOpenInDefaultApp,
    handleRevealInFinder,
    handleDeleteEmptyFolder,
    handleConvertToKanban,
    handleConfirmDeactivateKanban,
  };
}
