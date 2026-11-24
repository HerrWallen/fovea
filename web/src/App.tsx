import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  createFile,
  createFolder,
  createInboxFile,
  getAuthMe,
  getFileMeta,
  getIndex,
  logout,
  moveFile,
  readFile,
  renameFile,
  saveFile,
} from './api';
import { DesktopSidebar } from './components/DesktopSidebar';
import { FolderPickerModal } from './components/FolderPickerModal';
import { LoginForm } from './components/LoginForm';
import { MarkdownEditor } from './components/MarkdownEditor';
import { MobileFileBrowser, MobileStartScreen } from './components/MobileViews';
import { RenameModal } from './components/RenameModal';
import {
  buildFileTree,
  getFileFromUrl,
  getParentDir,
  loadExpandedDirs,
  loadRecentFiles,
  loadSidebarOpen,
  pruneRecentFiles,
  pushRecentFile,
  replaceRecentFile,
  saveExpandedDirs,
  saveSidebarOpen,
  updateFileUrl,
} from './lib/storage';

const POLL_INTERVAL_MS = 4000;

type ViewportMode = 'mobile' | 'tablet' | 'desktop';

function getViewportMode(): ViewportMode {
  if (typeof window === 'undefined') return 'desktop';
  if (window.innerWidth < 768) return 'mobile';
  if (window.innerWidth < 1024) return 'tablet';
  return 'desktop';
}

interface OpenDocument {
  path: string;
  name: string;
  etag: string;
  savedContent: string;
  content: string;
  docVersion: number;
  isDraft?: boolean;
}

export function App() {
  // Auth state
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(() =>
    window.location.pathname === '/login' ? 'unauthenticated' : 'checking',
  );
  const [sessionExpired, setSessionExpired] = useState(false);
  const [showReloginModal, setShowReloginModal] = useState(false);

  // Viewport & layout state
  const [viewport, setViewport] = useState<ViewportMode>(getViewportMode);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(loadSidebarOpen);
  const [tabletDrawerOpen, setTabletDrawerOpen] = useState(false);
  const [mobileScreen, setMobileScreen] = useState<'start' | 'browser' | 'editor'>(() =>
    getFileFromUrl() ? 'editor' : 'start',
  );

  // Recursive vault index & tree state
  const [dirs, setDirs] = useState<string[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [indexLoading, setIndexLoading] = useState(true);
  const [indexError, setIndexError] = useState<string | null>(null);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(loadExpandedDirs);
  const [recentFiles, setRecentFiles] = useState<string[]>(loadRecentFiles);

  // Open document & editor state
  const [doc, setDoc] = useState<OpenDocument | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [conflictActive, setConflictActive] = useState(false);
  const [missingOnDisk, setMissingOnDisk] = useState(false);

  // Save As state (for 404 deleted/moved file recovery)
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [saveAsDir, setSaveAsDir] = useState('');
  const [saveAsName, setSaveAsName] = useState('');
  const [saveAsError, setSaveAsError] = useState<string | null>(null);

  // File menu (⋯) + Rename / Move modals
  const [menuOpen, setMenuOpen] = useState(false);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Subtle notice
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const creatingDraftRef = useRef(false);

  const isDirty = doc !== null && !doc.isDraft && doc.content !== doc.savedContent;

  const docRef = useRef<OpenDocument | null>(doc);
  const isDirtyRef = useRef<boolean>(isDirty);
  const savingRef = useRef<boolean>(saving);
  docRef.current = doc;
  isDirtyRef.current = isDirty;
  savingRef.current = saving;

  const tree = useMemo(() => buildFileTree(dirs, files), [dirs, files]);

  // Listen to window resize for responsive breakpoints
  useEffect(() => {
    const onResize = () => setViewport(getViewportMode());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Close ⋯ menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  const handleUnauthorized = useCallback(() => {
    if (docRef.current) {
      setSessionExpired(true);
      return;
    }
    if (window.location.pathname !== '/login') {
      window.history.replaceState(null, '', '/login');
    }
    setAuthState('unauthenticated');
  }, []);

  const refreshIndex = useCallback(async () => {
    setIndexError(null);
    try {
      const data = await getIndex();
      setDirs(data.dirs);
      setFiles(data.files);
      const fileSet = new Set(data.files);
      setRecentFiles((prev) => pruneRecentFiles(prev, fileSet));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
        return;
      }
      setIndexError(err instanceof Error ? err.message : 'Kunde inte läsa filindex.');
    } finally {
      setIndexLoading(false);
    }
  }, [handleUnauthorized]);

  const toggleDir = useCallback((dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      saveExpandedDirs(next);
      return next;
    });
  }, []);

  const expandDir = useCallback((dirPath: string) => {
    if (!dirPath) return;
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      const parts = dirPath.split('/');
      for (let i = 0; i < parts.length; i++) {
        next.add(parts.slice(0, i + 1).join('/'));
      }
      saveExpandedDirs(next);
      return next;
    });
  }, []);

  const toggleSidebar = useCallback(() => {
    if (viewport === 'tablet') {
      setTabletDrawerOpen((prev) => {
        const next = !prev;
        if (next) void refreshIndex();
        return next;
      });
    } else if (viewport === 'desktop') {
      setSidebarOpen((prev) => {
        const next = !prev;
        saveSidebarOpen(next);
        if (next) void refreshIndex();
        return next;
      });
    }
  }, [viewport, refreshIndex]);

  const handleSave = useCallback(
    async (force = false): Promise<boolean> => {
      const current = docRef.current;
      if (!current || savingRef.current) return true;

      if (current.isDraft) {
        if (!current.content) return true;
        if (creatingDraftRef.current) return false;
        creatingDraftRef.current = true;
        setSaving(true);
        try {
          const contentToSave = current.content;
          const created = await createInboxFile(contentToSave);
          setDoc((prev) =>
            prev && prev.isDraft
              ? {
                  ...prev,
                  path: created.path,
                  name: created.name,
                  etag: created.etag,
                  savedContent: contentToSave,
                  isDraft: false,
                }
              : prev,
          );
          updateFileUrl(created.path, true);
          setRecentFiles((prev) => pushRecentFile(prev, created.path));
          void refreshIndex();
          return true;
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            setSessionExpired(true);
          } else {
            setEditorError(err instanceof Error ? err.message : 'Kunde inte spara i inbox.');
          }
          return false;
        } finally {
          creatingDraftRef.current = false;
          setSaving(false);
        }
      }

      setSaving(true);
      setEditorError(null);
      try {
        const contentToSave = current.content;
        const result = await saveFile(current.path, contentToSave, current.etag, force);
        setDoc((prev) =>
          prev && prev.path === current.path
            ? {
                ...prev,
                etag: result.etag,
                savedContent: contentToSave,
              }
            : prev,
        );
        setConflictActive(false);
        setMissingOnDisk(false);
        setSessionExpired(false);
        if (force) {
          showToast('Sparad (skrev över ändringar på disk)');
        }
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setSessionExpired(true);
        } else if (err instanceof ApiError && err.status === 409) {
          setConflictActive(true);
        } else if (err instanceof ApiError && err.status === 404) {
          setMissingOnDisk(true);
          setConflictActive(false);
        } else {
          setEditorError(err instanceof Error ? err.message : 'Kunde inte spara filen.');
        }
        return false;
      } finally {
        setSaving(false);
      }
    },
    [showToast, refreshIndex],
  );

  // Auto-save current file before switching/renaming/moving; returns false if aborted (e.g. 409 conflict)
  const ensureCurrentSaved = useCallback(async (): Promise<boolean> => {
    const current = docRef.current;
    if (!current) return true;
    if (current.isDraft) {
      if (current.content.length > 0) {
        return handleSave(false);
      }
      return true;
    }
    if (current.content === current.savedContent) return true;
    return handleSave(false);
  }, [handleSave]);

  const openFile = useCallback(
    async (filePath: string, options: { updateHistory?: boolean } = {}) => {
      const { updateHistory = true } = options;

      if (docRef.current && docRef.current.path !== filePath) {
        const savedOk = await ensureCurrentSaved();
        if (!savedOk) return;
      }

      setEditorError(null);
      setConflictActive(false);
      setMissingOnDisk(false);
      setShowSaveAs(false);
      setMenuOpen(false);

      try {
        const file = await readFile(filePath);
        setDoc((prev) => ({
          path: file.path,
          name: file.name,
          etag: file.etag,
          savedContent: file.content,
          content: file.content,
          docVersion: (prev?.docVersion ?? 0) + 1,
          isDraft: false,
        }));
        setRecentFiles((prev) => pushRecentFile(prev, file.path));
        const parent = getParentDir(file.path);
        if (parent) expandDir(parent);
        if (updateHistory) {
          updateFileUrl(file.path, false);
        }
        setTabletDrawerOpen(false);
        setMobileScreen('editor');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return;
        }
        if (err instanceof ApiError && err.status === 404) {
          setRecentFiles((prev) => {
            const next = prev.filter((p) => p !== filePath);
            return next;
          });
          void refreshIndex();
          showToast('Filen hittades inte längre på disk.');
          return;
        }
        setEditorError(err instanceof Error ? err.message : 'Kunde inte öppna filen.');
      }
    },
    [ensureCurrentSaved, expandDir, handleUnauthorized, refreshIndex, showToast],
  );

  // Open quick-inbox empty draft (file is NOT created on disk until >= 1 character is typed!)
  const startQuickInbox = useCallback(async () => {
    const savedOk = await ensureCurrentSaved();
    if (!savedOk) return;

    setEditorError(null);
    setConflictActive(false);
    setMissingOnDisk(false);
    setShowSaveAs(false);
    setMenuOpen(false);
    setDoc((prev) => ({
      path: '',
      name: 'Ny anteckning',
      etag: '',
      savedContent: '',
      content: '',
      docVersion: (prev?.docVersion ?? 0) + 1,
      isDraft: true,
    }));
    updateFileUrl(null, false);
    setMobileScreen('editor');
  }, [ensureCurrentSaved]);

  // Verify session on initial load & open ?file=... if present
  useEffect(() => {
    if (authState !== 'checking') return;
    let cancelled = false;
    getAuthMe()
      .then(async () => {
        if (cancelled) return;
        setAuthState('authenticated');
        await refreshIndex();
        const urlFile = getFileFromUrl();
        if (urlFile && !cancelled) {
          await openFile(urlFile, { updateHistory: false });
        }
      })
      .catch(() => {
        if (cancelled) return;
        if (window.location.pathname !== '/login') {
          window.history.replaceState(null, '', '/login');
        }
        setAuthState('unauthenticated');
      });
    return () => {
      cancelled = true;
    };
  }, [authState, refreshIndex, openFile]);

  // Handle browser Back / Forward buttons
  useEffect(() => {
    if (authState !== 'authenticated') return;
    const onPopState = () => {
      const urlFile = getFileFromUrl();
      if (urlFile) {
        void openFile(urlFile, { updateHistory: false });
      } else {
        setDoc(null);
        setMobileScreen('start');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [authState, openFile]);

  // Refresh index when tab regains focus so external Obsidian/agent files appear automatically
  useEffect(() => {
    if (authState !== 'authenticated') return;
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshIndex();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [authState, refreshIndex]);

  // Warn before closing tab with unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirtyRef.current) {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const reloadFromDisk = useCallback(
    async (silentNotice?: string) => {
      const current = docRef.current;
      if (!current || current.isDraft) return;
      try {
        const file = await readFile(current.path);
        setDoc((prev) =>
          prev && prev.path === file.path
            ? {
                ...prev,
                etag: file.etag,
                savedContent: file.content,
                content: file.content,
                docVersion: prev.docVersion + 1,
              }
            : prev,
        );
        setConflictActive(false);
        setMissingOnDisk(false);
        setShowSaveAs(false);
        setEditorError(null);
        if (silentNotice) {
          showToast(silentNotice);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        } else if (err instanceof ApiError && err.status === 404) {
          setMissingOnDisk(true);
          setConflictActive(false);
        } else {
          setEditorError(err instanceof Error ? err.message : 'Kunde inte ladda om filen.');
        }
      }
    },
    [showToast, handleUnauthorized],
  );

  // Poll for external changes while tab is visible and a saved file is open
  const checkExternalChanges = useCallback(async () => {
    const current = docRef.current;
    if (!current || current.isDraft || savingRef.current || sessionExpired) return;
    if (document.visibilityState !== 'visible') return;

    try {
      const meta = await getFileMeta(current.path);
      if (docRef.current?.path !== current.path) return;

      if (meta.etag !== current.etag) {
        if (!isDirtyRef.current) {
          await reloadFromDisk('Uppdaterad från disk');
        } else {
          setConflictActive(true);
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
      } else if (err instanceof ApiError && err.status === 404) {
        if (docRef.current?.path === current.path) {
          setMissingOnDisk(true);
          setConflictActive(false);
        }
      }
    }
  }, [reloadFromDisk, handleUnauthorized, sessionExpired]);

  useEffect(() => {
    if (!doc || doc.isDraft || authState !== 'authenticated') return;

    const timer = window.setInterval(() => {
      void checkExternalChanges();
    }, POLL_INTERVAL_MS);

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
  }, [doc?.path, doc?.isDraft, authState, checkExternalChanges]);

  // Global keyboard shortcuts: Cmd/Ctrl+S, Cmd/Ctrl+B (toggle panel), Cmd/Ctrl+K (quick search)
  useEffect(() => {
    if (authState !== 'authenticated') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === 's') {
        e.preventDefault();
        if (docRef.current && !missingOnDisk && !showReloginModal) {
          void handleSave(false);
        }
      } else if (key === 'b' && viewport !== 'mobile') {
        e.preventDefault();
        toggleSidebar();
      } else if (key === 'k' && viewport !== 'mobile') {
        e.preventDefault();
        if (viewport === 'tablet') {
          setTabletDrawerOpen(true);
        } else {
          setSidebarOpen(true);
          saveSidebarOpen(true);
        }
        void refreshIndex();
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 30);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authState, handleSave, missingOnDisk, showReloginModal, viewport, toggleSidebar, refreshIndex]);

  const handleEditorChange = useCallback(
    (nextContent: string) => {
      setDoc((prev) => (prev ? { ...prev, content: nextContent } : prev));

      // Materialize quick-inbox draft on first typed character!
      const current = docRef.current;
      if (current?.isDraft && nextContent.length > 0 && !creatingDraftRef.current) {
        creatingDraftRef.current = true;
        setSaving(true);
        createInboxFile(nextContent)
          .then((created) => {
            setDoc((prev) =>
              prev && prev.isDraft
                ? {
                    ...prev,
                    path: created.path,
                    name: created.name,
                    etag: created.etag,
                    savedContent: nextContent,
                    isDraft: false,
                  }
                : prev,
            );
            updateFileUrl(created.path, true);
            setRecentFiles((prev) => pushRecentFile(prev, created.path));
            void refreshIndex();
          })
          .catch((err) => {
            if (err instanceof ApiError && err.status === 401) {
              setSessionExpired(true);
            } else {
              setEditorError(err instanceof Error ? err.message : 'Kunde inte skapa snabbfil.');
            }
          })
          .finally(() => {
            creatingDraftRef.current = false;
            setSaving(false);
          });
      }
    },
    [refreshIndex],
  );

  const handleCreateFile = useCallback(
    async (dir: string, name: string) => {
      const savedOk = await ensureCurrentSaved();
      if (!savedOk) {
        throw new Error('Lös sparningskonflikten i nuvarande fil först.');
      }
      const created = await createFile(dir, name, '');
      await refreshIndex();
      if (dir) expandDir(dir);
      setConflictActive(false);
      setMissingOnDisk(false);
      setShowSaveAs(false);
      setEditorError(null);
      setDoc((prev) => ({
        path: created.path,
        name: created.name,
        etag: created.etag,
        savedContent: created.content,
        content: created.content,
        docVersion: (prev?.docVersion ?? 0) + 1,
        isDraft: false,
      }));
      setRecentFiles((prev) => pushRecentFile(prev, created.path));
      updateFileUrl(created.path, false);
      setTabletDrawerOpen(false);
      setMobileScreen('editor');
    },
    [ensureCurrentSaved, refreshIndex, expandDir],
  );

  const handleCreateFolder = useCallback(
    async (dir: string, name: string) => {
      await createFolder(dir, name);
      await refreshIndex();
      if (dir) expandDir(dir);
    },
    [refreshIndex, expandDir],
  );

  const handleRenameSubmit = async (newName: string) => {
    const current = docRef.current;
    if (!current || current.isDraft) return;

    setModalBusy(true);
    setModalError(null);
    try {
      const savedOk = await ensureCurrentSaved();
      if (!savedOk) {
        setShowRenameModal(false);
        return;
      }
      const res = await renameFile(current.path, newName);
      setDoc((prev) =>
        prev && prev.path === res.oldPath
          ? { ...prev, path: res.path, name: res.name, etag: res.etag }
          : prev,
      );
      setRecentFiles((prev) => replaceRecentFile(prev, res.oldPath, res.path));
      updateFileUrl(res.path, true);
      setShowRenameModal(false);
      showToast(`Omdöpt till ${res.name}`);
      void refreshIndex();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setShowRenameModal(false);
        setSessionExpired(true);
        return;
      }
      setModalError(err instanceof Error ? err.message : 'Kunde inte döpa om filen.');
    } finally {
      setModalBusy(false);
    }
  };

  const handleMoveSelect = async (targetDir: string) => {
    const current = docRef.current;
    if (!current || current.isDraft) return;

    setModalBusy(true);
    setModalError(null);
    try {
      const savedOk = await ensureCurrentSaved();
      if (!savedOk) {
        setShowMoveModal(false);
        return;
      }
      const res = await moveFile(current.path, targetDir);
      setDoc((prev) =>
        prev && prev.path === res.oldPath
          ? { ...prev, path: res.path, name: res.name, etag: res.etag }
          : prev,
      );
      setRecentFiles((prev) => replaceRecentFile(prev, res.oldPath, res.path));
      if (targetDir) expandDir(targetDir);
      updateFileUrl(res.path, true);
      setShowMoveModal(false);
      showToast(targetDir ? `Flyttad till ${targetDir}` : 'Flyttad till Hem');
      void refreshIndex();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setShowMoveModal(false);
        setSessionExpired(true);
        return;
      }
      setModalError(err instanceof Error ? err.message : 'Kunde inte flytta filen.');
    } finally {
      setModalBusy(false);
    }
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
      setSaveAsError('Ange ett filnamn.');
      return;
    }

    setSaving(true);
    setSaveAsError(null);
    try {
      const created = await createFile(saveAsDir.trim(), saveAsName.trim(), doc.content);
      setDoc((prev) => ({
        path: created.path,
        name: created.name,
        etag: created.etag,
        savedContent: created.content,
        content: created.content,
        docVersion: (prev?.docVersion ?? 0) + 1,
        isDraft: false,
      }));
      setRecentFiles((prev) => pushRecentFile(prev, created.path));
      updateFileUrl(created.path, true);
      setMissingOnDisk(false);
      setConflictActive(false);
      setShowSaveAs(false);
      showToast(`Sparad som ${created.path}`);
      await refreshIndex();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSessionExpired(true);
        return;
      }
      setSaveAsError(err instanceof Error ? err.message : 'Kunde inte spara som ny fil.');
    } finally {
      setSaving(false);
    }
  };

  const handleCloseMissingDoc = () => {
    setDoc(null);
    setMissingOnDisk(false);
    setConflictActive(false);
    setShowSaveAs(false);
    setEditorError(null);
    updateFileUrl(null, true);
    setMobileScreen('browser');
    void refreshIndex();
  };

  const handleMobileBackToFiles = async () => {
    const savedOk = await ensureCurrentSaved();
    if (!savedOk) return;
    if (docRef.current?.isDraft && !docRef.current.content) {
      setDoc(null);
    }
    updateFileUrl(null, false);
    setMobileScreen('browser');
    void refreshIndex();
  };

  const handleLogout = async () => {
    if (
      isDirtyRef.current &&
      !window.confirm('Du har osparade ändringar. Vill du verkligen logga ut?')
    ) {
      return;
    }
    try {
      await logout();
    } catch {
      // Ignore network error on logout
    }
    setDoc(null);
    setSessionExpired(false);
    setShowReloginModal(false);
    setConflictActive(false);
    setMissingOnDisk(false);
    window.history.replaceState(null, '', '/login');
    setAuthState('unauthenticated');
  };

  if (authState === 'checking') {
    return (
      <div className="login-page">
        <div className="empty-state">Laddar…</div>
      </div>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <div className="login-page">
        <LoginForm
          onSuccess={async () => {
            window.history.replaceState(null, '', '/');
            setSessionExpired(false);
            setAuthState('authenticated');
            await refreshIndex();
            const urlFile = getFileFromUrl();
            if (urlFile) {
              await openFile(urlFile, { updateHistory: false });
            }
          }}
        />
      </div>
    );
  }

  const sidebarElement = (
    <DesktopSidebar
      tree={tree}
      dirs={dirs}
      files={files}
      activeFilePath={doc && !doc.isDraft ? doc.path : null}
      expandedDirs={expandedDirs}
      searchInputRef={searchInputRef}
      loading={indexLoading}
      error={indexError}
      onToggleDir={toggleDir}
      onExpandDir={expandDir}
      onOpenFile={(p) => void openFile(p)}
      onCreateFile={handleCreateFile}
      onCreateFolder={handleCreateFolder}
      onLogout={() => void handleLogout()}
    />
  );

  // Mobile Start or File Browser full-screen views
  if (viewport === 'mobile' && mobileScreen === 'start') {
    return (
      <>
        <MobileStartScreen
          recentFiles={recentFiles}
          onQuickCreate={() => void startQuickInbox()}
          onOpenBrowser={() => {
            setMobileScreen('browser');
            void refreshIndex();
          }}
          onOpenFile={(p) => void openFile(p)}
          onLogout={() => void handleLogout()}
        />
        {toast && (
          <div className="toast" role="status" aria-live="polite">
            {toast}
          </div>
        )}
      </>
    );
  }

  if (viewport === 'mobile' && mobileScreen === 'browser') {
    return (
      <>
        <MobileFileBrowser
          dirs={dirs}
          files={files}
          loading={indexLoading}
          error={indexError}
          onBackToStart={() => setMobileScreen('start')}
          onOpenFile={(p) => void openFile(p)}
          onCreateFile={handleCreateFile}
          onCreateFolder={handleCreateFolder}
        />
        {toast && (
          <div className="toast" role="status" aria-live="polite">
            {toast}
          </div>
        )}
      </>
    );
  }

  return (
    <div
      className={`app-shell ${
        viewport === 'desktop' && sidebarOpen ? 'sidebar-visible' : 'sidebar-collapsed'
      }`}
    >
      {/* Desktop collapsible sidebar */}
      {viewport === 'desktop' && sidebarOpen && sidebarElement}

      {/* Portrait tablet overlay drawer */}
      {viewport === 'tablet' && tabletDrawerOpen && (
        <div
          className="drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTabletDrawerOpen(false);
          }}
        >
          <div className="drawer-panel">{sidebarElement}</div>
        </div>
      )}

      {/* Main pane: editor */}
      <main className="editor-pane">
        {/* Utgången session (401) — behåller all text och erbjuder återinloggning */}
        {sessionExpired && doc && (
          <div className="banner banner-auth" role="alert">
            <span>
              <strong>Din session har gått ut.</strong> Dina ändringar finns kvar i editorn — logga
              in igen för att spara.
            </span>
            <div className="banner-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setShowReloginModal(true)}
              >
                Logga in igen
              </button>
            </div>
          </div>
        )}

        {/* 404-banner MÅSTE visas ovanför verktygsfältet enligt spec */}
        {missingOnDisk && doc && (
          <div className="banner banner-missing" role="alert">
            <span>
              <strong>Filen finns inte längre på disk</strong> (flyttad eller borttagen utifrån).
              Välj hur du vill göra med texten i editorn:
            </span>
            <div className="banner-actions">
              <button type="button" className="btn btn-primary" onClick={openSaveAs}>
                Spara som…
              </button>
              <button type="button" className="btn" onClick={handleCloseMissingDoc}>
                Stäng
              </button>
            </div>
          </div>
        )}

        {missingOnDisk && showSaveAs && doc && (
          <form className="save-as-box" onSubmit={(e) => void handleSaveAsSubmit(e)}>
            <label>
              Mapp:
              <input
                type="text"
                className="text-input"
                placeholder="(rotmapp)"
                value={saveAsDir}
                onChange={(e) => setSaveAsDir(e.target.value)}
                style={{ marginLeft: 6 }}
              />
            </label>
            <label>
              Filnamn:
              <input
                type="text"
                className="text-input"
                placeholder="ny-fil.md"
                value={saveAsName}
                onChange={(e) => setSaveAsName(e.target.value)}
                style={{ marginLeft: 6 }}
                autoFocus
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              Spara ny fil
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setShowSaveAs(false)}
              disabled={saving}
            >
              Avbryt
            </button>
            {saveAsError && <div className="error-inline">{saveAsError}</div>}
          </form>
        )}

        <header className="editor-toolbar">
          <div className="toolbar-left">
            {viewport === 'mobile' ? (
              <button
                type="button"
                className="btn"
                onClick={() => void handleMobileBackToFiles()}
              >
                ← Filer
              </button>
            ) : (
              <button
                type="button"
                className="icon-btn sidebar-toggle-btn"
                onClick={toggleSidebar}
                title="Visa/dölj filpanel (⌘B)"
                aria-label="Visa eller dölj filpanel"
                aria-pressed={viewport === 'desktop' ? sidebarOpen : tabletDrawerOpen}
              >
                ☰
              </button>
            )}
            <span className="file-title" title={doc ? doc.path || doc.name : 'simp-md'}>
              {doc ? (doc.isDraft ? 'Ny anteckning (utkast)' : doc.path) : 'simp-md'}
            </span>
          </div>

          {doc && (
            <div className="toolbar-right">
              <span
                className={`save-status ${
                  saving ? '' : doc.isDraft ? '' : isDirty ? 'dirty' : 'saved'
                }`}
              >
                {saving
                  ? 'Sparar…'
                  : doc.isDraft
                    ? 'Börja skriv för att spara'
                    : isDirty
                      ? 'Osparade ändringar'
                      : 'Sparad'}
              </span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  saving ||
                  missingOnDisk ||
                  (doc.isDraft ? !doc.content : !isDirty && !conflictActive)
                }
                onClick={() => void handleSave(false)}
              >
                Spara
              </button>

              {!doc.isDraft && !missingOnDisk && (
                <div className="menu-wrapper" ref={menuRef}>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Filmeny"
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((o) => !o)}
                  >
                    ⋯
                  </button>
                  {menuOpen && (
                    <div className="dropdown-menu" role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="dropdown-item"
                        onClick={() => {
                          setMenuOpen(false);
                          setModalError(null);
                          setShowRenameModal(true);
                        }}
                      >
                        Döp om…
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="dropdown-item"
                        onClick={() => {
                          setMenuOpen(false);
                          setModalError(null);
                          void refreshIndex();
                          setShowMoveModal(true);
                        }}
                      >
                        Flytta till mapp…
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </header>

        {doc ? (
          <>
            {conflictActive && !missingOnDisk && (
              <div className="banner banner-conflict" role="alert">
                <span>
                  <strong>Filen har ändrats på disk.</strong> Dina lokala ändringar har inte
                  skrivits över.
                </span>
                <div className="banner-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void reloadFromDisk('Omladdad från disk')}
                  >
                    Ladda om från disk
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void handleSave(true)}
                  >
                    Skriv över ändå
                  </button>
                </div>
              </div>
            )}

            {editorError && <div className="error-inline">{editorError}</div>}

            <MarkdownEditor
              filePath={doc.isDraft ? '__draft__' : doc.path}
              docVersion={doc.docVersion}
              initialContent={doc.content}
              onChange={handleEditorChange}
              onSave={() => {
                if (!missingOnDisk && !showReloginModal) {
                  void handleSave(false);
                }
              }}
            />
          </>
        ) : (
          <div className="editor-placeholder">
            <strong>Ingen fil öppen</strong>
            <span>Välj en Markdown-fil i panelen eller skapa en ny anteckning.</span>
            <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void startQuickInbox()}
              >
                + Skapa ny
              </button>
            </div>
          </div>
        )}
      </main>

      {showRenameModal && doc && !doc.isDraft && (
        <RenameModal
          currentName={doc.name}
          busy={modalBusy}
          error={modalError}
          onSubmit={(newName) => void handleRenameSubmit(newName)}
          onCancel={() => setShowRenameModal(false)}
        />
      )}

      {showMoveModal && doc && !doc.isDraft && (
        <FolderPickerModal
          fileName={doc.name}
          currentDir={getParentDir(doc.path)}
          dirs={dirs}
          busy={modalBusy}
          error={modalError}
          onSelect={(targetDir) => void handleMoveSelect(targetDir)}
          onCancel={() => setShowMoveModal(false)}
        />
      )}

      {showReloginModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Logga in igen">
          <LoginForm
            title="Logga in igen"
            subtitle="Dina osparade ändringar ligger kvar i editorn."
            onSuccess={() => {
              setSessionExpired(false);
              setShowReloginModal(false);
              showToast('Inloggad igen — nu kan du spara');
            }}
            onCancel={() => setShowReloginModal(false)}
          />
        </div>
      )}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
