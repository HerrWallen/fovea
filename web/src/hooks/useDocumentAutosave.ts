import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import {
  ApiError,
  createInboxFile,
  getFileMeta,
  readFile,
  saveFile,
  saveFileKeepalive,
} from '../api';
import type { ExcalidrawEditorPanelHandle } from '../components/ExcalidrawEditorPanel';
import type { MarkdownEditorHandle } from '../components/MarkdownEditor';
import type { CompareSession, OpenDocument } from '../App';
import { loadDocumentForTab, toDiskPayload } from '../App';
import { translate, translateError } from '../i18n/translations';
import { AutosaveController } from '../lib/autosave';
import { triggerBackgroundSave } from '../lib/background-save';
import { extractTextFormatMeta } from '../lib/file-types';
import {
  enqueueFileSave,
  enqueueInboxSave,
  flushSaveQueue,
  getPendingQueueItems,
  loadSaveQueue,
  removeQueuedFile,
  removeQueuedFileIfUnchanged,
  RETRY_DELAYS_MS,
  type QueueWriteResult,
  type SaveQueueItem,
} from '../lib/save-queue';
import { saveLastOpenFile, updateFileUrl } from '../lib/storage';
import { findTabByPath, updateTab, type TabsState } from '../lib/tabs';

export interface UseDocumentAutosaveOptions {
  isDesktopApp: boolean;
  pollIntervalMs: number;
  autosaveDelayMs: number;
  authState: 'checking' | 'authenticated' | 'unauthenticated';
  sessionExpired: boolean;
  doc: OpenDocument | null;
  compareLoading: boolean;
  pendingQueueLength: number;
  docRef: MutableRefObject<OpenDocument | null>;
  isDirtyRef: MutableRefObject<boolean>;
  savingRef: MutableRefObject<boolean>;
  readingRef: MutableRefObject<boolean>;
  compareSessionRef: MutableRefObject<CompareSession | null>;
  saveQueueRef: MutableRefObject<SaveQueueItem[]>;
  tabsStateRef: MutableRefObject<TabsState>;
  tabExcalidrawDirtyRef: MutableRefObject<boolean>;
  editorHandleRef: MutableRefObject<MarkdownEditorHandle | null>;
  excalidrawTabPanelRef: MutableRefObject<ExcalidrawEditorPanelHandle | null>;
  autosaveRef: MutableRefObject<AutosaveController | null>;
  flushingQueueRef: MutableRefObject<boolean>;
  retryStepRef: MutableRefObject<number>;
  retryTimerRef: MutableRefObject<number | null>;
  openCompareForActiveRef: MutableRefObject<((currentEtag?: string) => Promise<void>) | null>;
  setDoc: Dispatch<SetStateAction<OpenDocument | null>>;
  setExcalidrawVersions: Dispatch<SetStateAction<Record<string, string>>>;
  setConflictActive: Dispatch<SetStateAction<boolean>>;
  setCompareSession: Dispatch<SetStateAction<CompareSession | null>>;
  setCompareLoading: Dispatch<SetStateAction<boolean>>;
  setMissingOnDisk: Dispatch<SetStateAction<boolean>>;
  setShowSaveAs: Dispatch<SetStateAction<boolean>>;
  setEditorError: Dispatch<SetStateAction<string | null>>;
  setSessionExpired: Dispatch<SetStateAction<boolean>>;
  setFocusMode: Dispatch<SetStateAction<boolean>>;
  setSaveQueue: Dispatch<SetStateAction<SaveQueueItem[]>>;
  setQueueStorageWarning: Dispatch<SetStateAction<string | null>>;
  setBrowserOnline: Dispatch<SetStateAction<boolean>>;
  handleSave: (force?: boolean) => Promise<boolean>;
  handleUnauthorized: () => void;
  applyQueueWrite: (res: QueueWriteResult) => void;
  commitTabsState: (updater: (prev: TabsState) => TabsState) => TabsState;
  showToast: (
    message: string | (() => string),
    options?: {
      durationMs?: number;
      actionLabel?: () => string;
      onAction?: () => void | Promise<void>;
    },
  ) => void;
  pushScopedRecentFile: (filePath: string) => void;
  refreshIndex: () => Promise<unknown>;
}

export function useDocumentAutosave(options: UseDocumentAutosaveOptions) {
  const {
    isDesktopApp,
    pollIntervalMs,
    autosaveDelayMs,
    authState,
    sessionExpired,
    doc,
    compareLoading,
    pendingQueueLength,
    docRef,
    isDirtyRef,
    savingRef,
    readingRef,
    compareSessionRef,
    saveQueueRef,
    tabsStateRef,
    tabExcalidrawDirtyRef,
    editorHandleRef,
    excalidrawTabPanelRef,
    autosaveRef,
    flushingQueueRef,
    retryStepRef,
    retryTimerRef,
    openCompareForActiveRef,
    setDoc,
    setExcalidrawVersions,
    setConflictActive,
    setCompareSession,
    setCompareLoading,
    setMissingOnDisk,
    setShowSaveAs,
    setEditorError,
    setSessionExpired,
    setFocusMode,
    setSaveQueue,
    setQueueStorageWarning,
    setBrowserOnline,
    handleSave,
    handleUnauthorized,
    applyQueueWrite,
    commitTabsState,
    showToast,
    pushScopedRecentFile,
    refreshIndex,
  } = options;

  const reloadFromDisk = useCallback(
    async (silentNotice?: string, opts: { preserveView?: boolean } = {}) => {
      const current = docRef.current;
      if (!current || current.isDraft) return;
      try {
        const fresh = await loadDocumentForTab(current.path);
        if (docRef.current?.path !== current.path) return;
        if (
          opts.preserveView &&
          !current.readOnly &&
          !current.tooLargeError &&
          docRef.current &&
          docRef.current.content !== docRef.current.savedContent
        ) {
          setConflictActive(true);
          if (isDesktopApp) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({ ...t, hasConflict: true })),
              );
            }
          }
          return;
        }
        const canPreserveView = Boolean(
          opts.preserveView &&
            editorHandleRef.current &&
            !fresh.tooLargeError &&
            !fresh.readError &&
            fresh.readOnly === current.readOnly &&
            (fresh.fileCategory === 'markdown' ||
              fresh.fileCategory === 'text' ||
              fresh.fileCategory === 'log'),
        );
        if (canPreserveView) {
          editorHandleRef.current!.replaceContentPreserveView(fresh.content, {
            addToHistory: false,
            emitChange: false,
          });
        }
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
                docVersion: canPreserveView ? prev.docVersion : prev.docVersion + 1,
              }
            : prev,
        );
        if (fresh.fileCategory === 'excalidraw' && fresh.etag) {
          setExcalidrawVersions((prev) =>
            prev[fresh.path] === fresh.etag ? prev : { ...prev, [fresh.path]: fresh.etag },
          );
        }
        if (isDesktopApp) {
          const matchingTab = findTabByPath(tabsStateRef.current, fresh.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({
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
          }
        }
        if (fresh.readOnly || fresh.tooLargeError || fresh.readError) {
          autosaveRef.current?.pause();
        } else {
          autosaveRef.current?.resume();
        }
        if (!isDesktopApp) {
          applyQueueWrite(removeQueuedFile(current.path));
        }
        setConflictActive(false);
        setCompareSession(null);
        setMissingOnDisk(false);
        setShowSaveAs(false);
        setEditorError(null);
        if (silentNotice) {
          showToast(silentNotice);
        }
      } catch (err) {
        if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        } else if (err instanceof ApiError && err.status === 404) {
          setMissingOnDisk(true);
          setConflictActive(false);
          setCompareSession(null);
          if (isDesktopApp) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({
                  ...t,
                  missingOnDisk: true,
                  hasConflict: false,
                })),
              );
            }
          }
        } else {
          setEditorError(translateError(err, translate('workspace.couldNotReloadTheFile')));
        }
      }
    },
    [
      isDesktopApp,
      docRef,
      tabsStateRef,
      editorHandleRef,
      autosaveRef,
      setDoc,
      setExcalidrawVersions,
      setConflictActive,
      setCompareSession,
      setMissingOnDisk,
      setShowSaveAs,
      setEditorError,
      showToast,
      handleUnauthorized,
      applyQueueWrite,
      commitTabsState,
    ],
  );

  // Poll for external changes while tab is visible and a saved file is open
  const checkExternalChanges = useCallback(async () => {
    const current = docRef.current;
    if (!current || current.isDraft || savingRef.current || sessionExpired) return;
    if (document.visibilityState !== 'visible') return;

    try {
      const meta = await getFileMeta(current.path);
      if (docRef.current?.path !== current.path) return;

      const currentCompare = compareSessionRef.current;
      if (currentCompare && currentCompare.filePath === current.path) {
        if (meta.etag !== currentCompare.diskEtag) {
          setCompareSession((prev) =>
            prev && prev.filePath === current.path && prev.diskEtag === currentCompare.diskEtag
              ? { ...prev, diskChangedAgain: true }
              : prev,
          );
        }
        return;
      }

      if (meta.etag !== current.etag) {
        if (current.fileCategory === 'excalidraw') {
          if (!tabExcalidrawDirtyRef.current || current.readOnly || current.tooLargeError) {
            await reloadFromDisk(translate('workspace.updatedFromDisk'), { preserveView: true });
          } else {
            void excalidrawTabPanelRef.current?.saveNow();
          }
          return;
        }
        if (!isDirtyRef.current || current.readOnly || current.tooLargeError) {
          await reloadFromDisk(translate('workspace.updatedFromDisk'), { preserveView: true });
        } else {
          setConflictActive(true);
          if (isDesktopApp) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({ ...t, hasConflict: true })),
              );
            }
          }
        }
      }
    } catch (err) {
      if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      } else if (err instanceof ApiError && err.status === 404) {
        if (docRef.current?.path === current.path) {
          setMissingOnDisk(true);
          setConflictActive(false);
          setCompareSession(null);
          if (isDesktopApp) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({
                  ...t,
                  missingOnDisk: true,
                  hasConflict: false,
                })),
              );
            }
          }
        }
      }
    }
  }, [
    isDesktopApp,
    docRef,
    savingRef,
    compareSessionRef,
    tabExcalidrawDirtyRef,
    excalidrawTabPanelRef,
    isDirtyRef,
    tabsStateRef,
    setCompareSession,
    setConflictActive,
    setMissingOnDisk,
    reloadFromDisk,
    handleUnauthorized,
    sessionExpired,
    commitTabsState,
  ]);

  const handleOpenCompare = useCallback(
    async (currentEtag?: string) => {
      const current = docRef.current;
      if (!current || current.isDraft || current.readOnly || compareLoading) return;
      setCompareLoading(true);
      setEditorError(null);
      try {
        const file = await readFile(current.path);
        if (docRef.current?.path !== current.path) return;
        const diskMeta = extractTextFormatMeta(file.content);
        if (diskMeta.normalized === docRef.current.content) {
          setDoc((prev) =>
            prev && prev.path === file.path
              ? {
                  ...prev,
                  etag: file.etag,
                  mtime: file.mtime,
                  birthtime: file.birthtime ?? prev.birthtime,
                  size: file.size ?? prev.size,
                  hasBom: diskMeta.hasBom,
                  lineEnding: diskMeta.lineEnding,
                  textFormat: diskMeta,
                  savedContent: diskMeta.normalized,
                }
              : prev,
          );
          if (isDesktopApp) {
            const matchingTab = findTabByPath(tabsStateRef.current, file.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({
                  ...t,
                  etag: file.etag,
                  mtime: file.mtime,
                  birthtime: file.birthtime ?? t.birthtime,
                  size: file.size ?? t.size,
                  hasBom: diskMeta.hasBom,
                  lineEnding: diskMeta.lineEnding,
                  textFormat: diskMeta,
                  savedContent: diskMeta.normalized,
                  content: diskMeta.normalized,
                  hasConflict: false,
                  missingOnDisk: false,
                  saveError: null,
                })),
              );
            }
          }
          setConflictActive(false);
          setMissingOnDisk(false);
          setCompareSession(null);
          autosaveRef.current?.resume();
          showToast(() => translate('workspace.theTextMatchesTheFileOn'));
          return;
        }
        setFocusMode(false);
        setCompareSession({
          filePath: file.path,
          diskContent: diskMeta.normalized,
          // The read can be newer than the conflicting write response.
          diskEtag: file.etag || currentEtag || current.etag,
          diskMtime: file.mtime,
          diskBirthtime: file.birthtime,
          diskChangedAgain: false,
          busy: false,
          error: null,
        });
      } catch (err) {
        if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
          setSessionExpired(true);
          autosaveRef.current?.pause();
        } else if (err instanceof ApiError && err.status === 404) {
          setMissingOnDisk(true);
          setConflictActive(false);
          setCompareSession(null);
          if (isDesktopApp) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({
                  ...t,
                  missingOnDisk: true,
                  hasConflict: false,
                })),
              );
            }
          }
        } else {
          setEditorError(translateError(err, translate('workspace.couldNotLoadTheVersionOn')));
        }
      } finally {
        setCompareLoading(false);
      }
    },
    [
      isDesktopApp,
      docRef,
      tabsStateRef,
      autosaveRef,
      compareLoading,
      setCompareLoading,
      setEditorError,
      setDoc,
      setConflictActive,
      setMissingOnDisk,
      setCompareSession,
      setFocusMode,
      setSessionExpired,
      showToast,
      commitTabsState,
    ],
  );
  openCompareForActiveRef.current = handleOpenCompare;

  const handleRefreshCompare = useCallback(async () => {
    const current = docRef.current;
    const session = compareSessionRef.current;
    if (!current || !session || current.path !== session.filePath) return;
    setCompareSession((prev) => (prev ? { ...prev, busy: true, error: null } : prev));
    try {
      const file = await readFile(current.path);
      if (docRef.current?.path !== current.path) return;
      const diskMeta = extractTextFormatMeta(file.content);
      if (diskMeta.normalized === docRef.current.content) {
        setDoc((prev) =>
          prev && prev.path === file.path
            ? {
                ...prev,
                etag: file.etag,
                mtime: file.mtime,
                birthtime: file.birthtime ?? prev.birthtime,
                size: file.size ?? prev.size,
                hasBom: diskMeta.hasBom,
                lineEnding: diskMeta.lineEnding,
                textFormat: diskMeta,
                savedContent: diskMeta.normalized,
              }
            : prev,
        );
        if (isDesktopApp) {
          const matchingTab = findTabByPath(tabsStateRef.current, file.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({
                ...t,
                etag: file.etag,
                mtime: file.mtime,
                birthtime: file.birthtime ?? t.birthtime,
                size: file.size ?? t.size,
                hasBom: diskMeta.hasBom,
                lineEnding: diskMeta.lineEnding,
                textFormat: diskMeta,
                savedContent: diskMeta.normalized,
                content: diskMeta.normalized,
                hasConflict: false,
                missingOnDisk: false,
                saveError: null,
              })),
            );
          }
        }
        setConflictActive(false);
        setMissingOnDisk(false);
        setCompareSession(null);
        autosaveRef.current?.resume();
        showToast(() => translate('workspace.theTextMatchesTheFileOn'));
        return;
      }
      setCompareSession({
        filePath: file.path,
        diskContent: diskMeta.normalized,
        diskEtag: file.etag,
        diskMtime: file.mtime,
        diskBirthtime: file.birthtime,
        diskChangedAgain: false,
        busy: false,
        error: null,
      });
    } catch (err) {
      if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
        setSessionExpired(true);
        autosaveRef.current?.pause();
        setCompareSession((prev) => (prev ? { ...prev, busy: false } : prev));
      } else if (err instanceof ApiError && err.status === 404) {
        setMissingOnDisk(true);
        setConflictActive(false);
        setCompareSession(null);
        if (isDesktopApp) {
          const matchingTab = findTabByPath(tabsStateRef.current, current.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({
                ...t,
                missingOnDisk: true,
                hasConflict: false,
              })),
            );
          }
        }
      } else {
        setCompareSession((prev) =>
          prev
            ? {
                ...prev,
                busy: false,
                error: () => translateError(err, translate('workspace.couldNotRefreshTheComparison')),
              }
            : prev,
        );
      }
    }
  }, [
    isDesktopApp,
    docRef,
    compareSessionRef,
    tabsStateRef,
    autosaveRef,
    setCompareSession,
    setDoc,
    setConflictActive,
    setMissingOnDisk,
    setSessionExpired,
    showToast,
    commitTabsState,
  ]);

  const handleApplyCompare = useCallback(
    async (mergedContent: string) => {
      const current = docRef.current;
      const session = compareSessionRef.current;
      if (!current || !session || current.path !== session.filePath) return;

      setCompareSession((prev) => (prev ? { ...prev, busy: true, error: null } : prev));
      autosaveRef.current?.cancel();
      try {
        const diskPayload = toDiskPayload(mergedContent, current);
        const savedFormat = extractTextFormatMeta(diskPayload);
        const result = await saveFile(current.path, diskPayload, session.diskEtag, false);
        if (docRef.current?.path !== current.path) return;
        editorHandleRef.current?.replaceContentPreserveView(mergedContent, {
          addToHistory: true,
          emitChange: false,
        });
        setDoc((prev) =>
          prev && prev.path === current.path
            ? {
                ...prev,
                etag: result.etag,
                mtime: result.mtime,
                birthtime: result.birthtime ?? prev.birthtime,
                size: result.size ?? prev.size,
                hasBom: savedFormat.hasBom,
                lineEnding: savedFormat.lineEnding,
                textFormat: savedFormat,
                savedContent: mergedContent,
                content: mergedContent,
              }
            : prev,
        );
        if (isDesktopApp) {
          const matchingTab = findTabByPath(tabsStateRef.current, current.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({
                ...t,
                etag: result.etag,
                mtime: result.mtime,
                birthtime: result.birthtime ?? t.birthtime,
                size: result.size ?? t.size,
                hasBom: savedFormat.hasBom,
                lineEnding: savedFormat.lineEnding,
                textFormat: savedFormat,
                savedContent: mergedContent,
                content: mergedContent,
                hasConflict: false,
                missingOnDisk: false,
                saveError: null,
              })),
            );
          }
        }
        setCompareSession(null);
        setConflictActive(false);
        setMissingOnDisk(false);
        setSessionExpired(false);
        if (!isDesktopApp) {
          applyQueueWrite(removeQueuedFileIfUnchanged(current.path, diskPayload, result.etag));
        }
        autosaveRef.current?.resume();
        showToast(() => translate('workspace.conflictResolvedAndSaved'));
      } catch (err) {
        if (!isDesktopApp && err instanceof ApiError && err.status === 401) {
          setSessionExpired(true);
          autosaveRef.current?.pause();
          setCompareSession((prev) => (prev ? { ...prev, busy: false } : prev));
        } else if (err instanceof ApiError && err.status === 409) {
          try {
            const latest = await readFile(current.path);
            if (docRef.current?.path !== current.path) return;
            if (latest.content === docRef.current.content) {
              setDoc((prev) =>
                prev && prev.path === latest.path
                  ? {
                      ...prev,
                      etag: latest.etag,
                      mtime: latest.mtime,
                      birthtime: latest.birthtime ?? prev.birthtime,
                      savedContent: latest.content,
                    }
                  : prev,
              );
              if (isDesktopApp) {
                const matchingTab = findTabByPath(tabsStateRef.current, latest.path);
                if (matchingTab) {
                  commitTabsState((prev) =>
                    updateTab(prev, matchingTab.id, (t) => ({
                      ...t,
                      etag: latest.etag,
                      mtime: latest.mtime,
                      birthtime: latest.birthtime ?? t.birthtime,
                      savedContent: latest.content,
                      content: latest.content,
                      hasConflict: false,
                      missingOnDisk: false,
                      saveError: null,
                    })),
                  );
                }
              }
              setCompareSession(null);
              setConflictActive(false);
              autosaveRef.current?.resume();
              showToast(() => translate('workspace.theTextMatchesTheFileOn'));
              return;
            }
            setCompareSession({
              filePath: latest.path,
              diskContent: latest.content,
              diskEtag: latest.etag,
              diskMtime: latest.mtime,
              diskBirthtime: latest.birthtime,
              diskChangedAgain: false,
              busy: false,
              error: () => translate('workspace.theFileChangedOnDiskAgain'),
            });
          } catch (reloadErr) {
            if (reloadErr instanceof ApiError && reloadErr.status === 404) {
              setMissingOnDisk(true);
              setConflictActive(false);
              setCompareSession(null);
              if (isDesktopApp) {
                const matchingTab = findTabByPath(tabsStateRef.current, current.path);
                if (matchingTab) {
                  commitTabsState((prev) =>
                    updateTab(prev, matchingTab.id, (t) => ({
                      ...t,
                      missingOnDisk: true,
                      hasConflict: false,
                    })),
                  );
                }
              }
            } else {
              setCompareSession((prev) =>
                prev
                  ? {
                      ...prev,
                      busy: false,
                      error: () => translate('workspace.theFileChangedOnDiskAgain2'),
                    }
                  : prev,
              );
            }
          }
        } else if (err instanceof ApiError && err.status === 404) {
          setMissingOnDisk(true);
          setConflictActive(false);
          setCompareSession(null);
          if (isDesktopApp) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({
                  ...t,
                  missingOnDisk: true,
                  hasConflict: false,
                })),
              );
            }
          }
        } else {
          setCompareSession((prev) =>
            prev
              ? {
                  ...prev,
                  busy: false,
                  error: () =>
                    translateError(err, translate('workspace.couldNotSaveTheConflictResolution')),
                }
              : prev,
          );
        }
      }
    },
    [
      isDesktopApp,
      docRef,
      compareSessionRef,
      autosaveRef,
      editorHandleRef,
      tabsStateRef,
      setCompareSession,
      setDoc,
      setConflictActive,
      setMissingOnDisk,
      setSessionExpired,
      showToast,
      applyQueueWrite,
      commitTabsState,
    ],
  );

  const flushSaveQueueRunner = useCallback(
    async (opts: { showEmptyNotice?: boolean } = {}) => {
      if (isDesktopApp) return;
      if (authState !== 'authenticated' || sessionExpired) return;
      if (flushingQueueRef.current) return;
      const pending = getPendingQueueItems(loadSaveQueue());
      if (pending.length === 0) return;

      flushingQueueRef.current = true;
      try {
        const summary = await flushSaveQueue({
          saveFile: (path, content, baseEtag) => saveFile(path, content, baseEtag, false),
          readFile: (path) => readFile(path),
          createInboxFile: (content) => createInboxFile(content),
          onQueueUpdated: (items) => {
            setSaveQueue(items);
            setQueueStorageWarning(null);
          },
          onStorageError: (message) => setQueueStorageWarning(message),
          onFileSynced: (item, result, contentSynced) => {
            const current = docRef.current;
            if (current && !current.isDraft && current.path === item.path) {
              setDoc((prev) =>
                prev && prev.path === item.path
                  ? {
                      ...prev,
                      etag: result.etag,
                      mtime: result.mtime,
                      birthtime: result.birthtime ?? prev.birthtime,
                      savedContent: contentSynced,
                    }
                  : prev,
              );
              setConflictActive(false);
              setMissingOnDisk(false);
              setEditorError(null);
              autosaveRef.current?.resume();
            }
          },
          onInboxSynced: (item, created) => {
            const current = docRef.current;
            if (current?.isDraft && current.draftQueueId === item.id) {
              setDoc((prev) =>
                prev && prev.isDraft && prev.draftQueueId === item.id
                  ? {
                      ...prev,
                      path: created.path,
                      name: created.name,
                      etag: created.etag,
                      mtime: created.mtime,
                      birthtime: created.birthtime,
                      savedContent: item.content,
                      isDraft: false,
                      draftQueueId: undefined,
                    }
                  : prev,
              );
              updateFileUrl(created.path, true);
              pushScopedRecentFile(created.path);
              saveLastOpenFile(created.path);
              if (docRef.current && docRef.current.content !== item.content) {
                autosaveRef.current?.schedule();
              }
            } else {
              pushScopedRecentFile(created.path);
            }
            void refreshIndex();
          },
          onFileBlocked: (item, reason) => {
            const current = docRef.current;
            if (current && !current.isDraft && current.path === item.path) {
              if (reason === 'conflict') {
                setConflictActive(true);
              } else {
                setMissingOnDisk(true);
                setConflictActive(false);
              }
              autosaveRef.current?.pause();
            }
          },
          onUnauthorized: () => {
            handleUnauthorized();
            autosaveRef.current?.pause();
          },
        });

        if (summary.syncedCount > 0) {
          retryStepRef.current = 0;
          showToast(() => translate('workspace.queuedChangesSaved'));
        } else if (opts.showEmptyNotice && summary.stoppedByNetwork) {
          showToast(() => translate('workspace.stillOfflineTheChangeRemainsQueued'));
        }
      } finally {
        flushingQueueRef.current = false;
      }
    },
    [
      isDesktopApp,
      authState,
      sessionExpired,
      flushingQueueRef,
      docRef,
      autosaveRef,
      retryStepRef,
      setSaveQueue,
      setQueueStorageWarning,
      setDoc,
      setConflictActive,
      setMissingOnDisk,
      setEditorError,
      pushScopedRecentFile,
      handleUnauthorized,
      refreshIndex,
      showToast,
    ],
  );

  // Flush queued saves on app start (once authenticated) and after relogin
  useEffect(() => {
    if (isDesktopApp) return;
    if (authState !== 'authenticated' || sessionExpired) return;
    void flushSaveQueueRunner();
  }, [isDesktopApp, authState, sessionExpired, flushSaveQueueRunner]);

  // Flush queued saves on online, focus, and visibilitychange
  useEffect(() => {
    if (isDesktopApp) return;
    if (authState !== 'authenticated') return;

    const onOnline = () => {
      setBrowserOnline(true);
      retryStepRef.current = 0;
      void refreshIndex();
      void flushSaveQueueRunner();
    };
    const onOffline = () => {
      setBrowserOnline(false);
    };

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible' && !sessionExpired) {
        void flushSaveQueueRunner();
      }
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [
    isDesktopApp,
    authState,
    sessionExpired,
    setBrowserOnline,
    retryStepRef,
    flushSaveQueueRunner,
    refreshIndex,
  ]);

  // Mild backoff timer (5s -> 15s -> 30s) while tab is visible and non-blocked items await sync
  useEffect(() => {
    if (isDesktopApp) return;
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (authState !== 'authenticated' || sessionExpired || pendingQueueLength === 0) {
      retryStepRef.current = 0;
      return;
    }

    const scheduleNext = () => {
      const delay = RETRY_DELAYS_MS[Math.min(retryStepRef.current, RETRY_DELAYS_MS.length - 1)];
      retryTimerRef.current = window.setTimeout(() => {
        retryTimerRef.current = null;
        if (document.visibilityState === 'visible') {
          retryStepRef.current = Math.min(retryStepRef.current + 1, RETRY_DELAYS_MS.length - 1);
          void flushSaveQueueRunner().then(() => {
            if (getPendingQueueItems(saveQueueRef.current).length > 0 && !sessionExpired) {
              scheduleNext();
            }
          });
        } else {
          scheduleNext();
        }
      }, delay);
    };

    scheduleNext();
    return () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };
  }, [
    isDesktopApp,
    authState,
    sessionExpired,
    pendingQueueLength,
    retryTimerRef,
    retryStepRef,
    saveQueueRef,
    flushSaveQueueRunner,
  ]);

  useEffect(() => {
    if (!doc || doc.isDraft || authState !== 'authenticated') return;

    const timer = window.setInterval(() => {
      void checkExternalChanges();
    }, pollIntervalMs);

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkExternalChanges();
      }
    };

    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [doc?.path, doc?.isDraft, authState, pollIntervalMs, checkExternalChanges]);

  // Debounced autosave controller + flush on tab switch / window blur
  useEffect(() => {
    const controller = new AutosaveController({
      delayMs: autosaveDelayMs,
      onSave: async () => {
        const current = docRef.current;
        if (readingRef.current || !current || current.isDraft || savingRef.current) return 'noop';
        if (current.content === current.savedContent) return 'noop';
        const ok = await handleSave(false);
        return ok ? 'saved' : 'pause';
      },
    });
    autosaveRef.current = controller;

    const persistPendingToLocalQueue = () => {
      if (isDesktopApp || readingRef.current) return;
      const current = docRef.current;
      if (!current) return;
      if (current.isDraft) {
        if (current.content.length > 0) {
          const res = enqueueInboxSave({
            id: current.draftQueueId,
            content: current.content,
          });
          applyQueueWrite(res);
          setDoc((prev) => (prev && prev.isDraft ? { ...prev, draftQueueId: res.id } : prev));
        }
        return;
      }
      if (current.readOnly || current.tooLargeError || current.readError) {
        return;
      }
      if (current.content !== current.savedContent && !controller.isPaused) {
        const diskPayload = toDiskPayload(current.content, current);
        applyQueueWrite(
          enqueueFileSave({
            path: current.path,
            content: diskPayload,
            baseEtag: current.etag,
          }),
        );
      }
    };

    const sendBackgroundKeepalive = () => {
      if (readingRef.current) return;
      const current = docRef.current;
      if (!current || current.readOnly || current.tooLargeError || current.readError) return;
      persistPendingToLocalQueue();
      const diskPayload = toDiskPayload(current.content, current);
      triggerBackgroundSave(
        {
          path: current.path,
          content: diskPayload,
          savedContent: toDiskPayload(current.savedContent, current),
          etag: current.etag,
          isDraft: current.isDraft,
          blocked: controller.isPaused,
        },
        (path, content, etag) =>
          saveFileKeepalive(path, content, etag).then((res) => {
            if (res.ok) {
              applyQueueWrite(removeQueuedFileIfUnchanged(path, content));
            }
            return res;
          }),
      );
    };

    const onVisibilityChange = () => {
      if (
        document.visibilityState === 'hidden' &&
        (isDirtyRef.current || (docRef.current?.isDraft && docRef.current.content.length > 0))
      ) {
        sendBackgroundKeepalive();
        void controller.flush();
      }
    };
    const onPageHide = () => {
      if (
        isDirtyRef.current ||
        (docRef.current?.isDraft && docRef.current.content.length > 0)
      ) {
        sendBackgroundKeepalive();
      }
    };
    const onBlur = () => {
      if (isDirtyRef.current) {
        void controller.flush();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('blur', onBlur);
      controller.cancel();
      autosaveRef.current = null;
    };
  }, [
    isDesktopApp,
    autosaveDelayMs,
    docRef,
    readingRef,
    savingRef,
    isDirtyRef,
    autosaveRef,
    setDoc,
    handleSave,
    applyQueueWrite,
  ]);

  return {
    reloadFromDisk,
    checkExternalChanges,
    handleOpenCompare,
    handleRefreshCompare,
    handleApplyCompare,
    flushSaveQueueRunner,
  };
}
