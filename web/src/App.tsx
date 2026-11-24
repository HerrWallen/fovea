import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  type TreeEntry,
  createFile,
  getAuthMe,
  getFileMeta,
  listTree,
  logout,
  readFile,
  saveFile,
} from './api';
import { LoginForm } from './components/LoginForm';
import { MarkdownEditor } from './components/MarkdownEditor';

const POLL_INTERVAL_MS = 4000;

interface OpenDocument {
  path: string;
  name: string;
  etag: string;
  savedContent: string;
  content: string;
  docVersion: number;
}

function getParentDir(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

export function App() {
  // Auth state
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(() =>
    window.location.pathname === '/login' ? 'unauthenticated' : 'checking',
  );
  const [sessionExpired, setSessionExpired] = useState(false);
  const [showReloginModal, setShowReloginModal] = useState(false);

  // File browser state
  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<TreeEntry[]>([]);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState<string | null>(null);

  // New file state
  const [showNewFile, setShowNewFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [newFileError, setNewFileError] = useState<string | null>(null);
  const [creatingFile, setCreatingFile] = useState(false);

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

  // Subtle notice (e.g. "Uppdaterad från disk")
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Mobile view switch: 'files' or 'editor'
  const [mobileView, setMobileView] = useState<'files' | 'editor'>('files');

  const isDirty = doc !== null && doc.content !== doc.savedContent;

  // Keep refs for polling & keyboard shortcuts without restarting intervals on every keystroke
  const docRef = useRef<OpenDocument | null>(doc);
  const isDirtyRef = useRef<boolean>(isDirty);
  const savingRef = useRef<boolean>(saving);
  docRef.current = doc;
  isDirtyRef.current = isDirty;
  savingRef.current = saving;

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
    // If a file is open (especially with unsaved changes), NEVER discard editor content!
    if (docRef.current) {
      setSessionExpired(true);
      return;
    }
    if (window.location.pathname !== '/login') {
      window.history.replaceState(null, '', '/login');
    }
    setAuthState('unauthenticated');
  }, []);

  const loadDirectory = useCallback(
    async (dirPath: string) => {
      setTreeLoading(true);
      setTreeError(null);
      try {
        const data = await listTree(dirPath);
        setCurrentDir(data.path);
        setEntries(data.entries);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return;
        }
        setTreeError(err instanceof Error ? err.message : 'Kunde inte läsa mappen.');
      } finally {
        setTreeLoading(false);
      }
    },
    [handleUnauthorized],
  );

  // Verify session on initial load
  useEffect(() => {
    if (authState !== 'checking') return;
    let cancelled = false;
    getAuthMe()
      .then(() => {
        if (cancelled) return;
        setAuthState('authenticated');
        void loadDirectory('');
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
  }, [authState, loadDirectory]);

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

  const openFile = useCallback(
    async (filePath: string) => {
      if (
        docRef.current &&
        docRef.current.path !== filePath &&
        isDirtyRef.current &&
        !window.confirm('Du har osparade ändringar. Vill du lämna filen utan att spara?')
      ) {
        return;
      }

      setEditorError(null);
      setConflictActive(false);
      setMissingOnDisk(false);
      setShowSaveAs(false);

      try {
        const file = await readFile(filePath);
        setDoc((prev) => ({
          path: file.path,
          name: file.name,
          etag: file.etag,
          savedContent: file.content,
          content: file.content,
          docVersion: (prev?.docVersion ?? 0) + 1,
        }));
        setMobileView('editor');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return;
        }
        setEditorError(err instanceof Error ? err.message : 'Kunde inte öppna filen.');
      }
    },
    [handleUnauthorized],
  );

  const reloadFromDisk = useCallback(
    async (silentNotice?: string) => {
      const current = docRef.current;
      if (!current) return;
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

  // Poll for external changes while tab is visible and a file is open
  const checkExternalChanges = useCallback(async () => {
    const current = docRef.current;
    if (!current || savingRef.current || sessionExpired) return;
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
    if (!doc || authState !== 'authenticated') return;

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
  }, [doc?.path, authState, checkExternalChanges]);

  const handleSave = useCallback(
    async (force = false) => {
      const current = docRef.current;
      if (!current || savingRef.current) return;

      setSaving(true);
      setEditorError(null);
      try {
        const result = await saveFile(current.path, current.content, current.etag, force);
        setDoc((prev) =>
          prev && prev.path === current.path
            ? {
                ...prev,
                etag: result.etag,
                savedContent: current.content,
              }
            : prev,
        );
        setConflictActive(false);
        setMissingOnDisk(false);
        setSessionExpired(false);
        if (force) {
          showToast('Sparad (skrev över ändringar på disk)');
        }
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
      } finally {
        setSaving(false);
      }
    },
    [showToast],
  );

  // Global Cmd/Ctrl+S fallback when focus is outside CodeMirror
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (docRef.current && !missingOnDisk && !showReloginModal) {
          void handleSave(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSave, missingOnDisk, showReloginModal]);

  const handleCreateFile = async (e: FormEvent) => {
    e.preventDefault();
    if (!newFileName.trim()) {
      setNewFileError('Ange ett filnamn.');
      return;
    }

    setCreatingFile(true);
    setNewFileError(null);
    try {
      const created = await createFile(currentDir, newFileName.trim(), '');
      setNewFileName('');
      setShowNewFile(false);
      await loadDirectory(currentDir);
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
      }));
      setMobileView('editor');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        handleUnauthorized();
        return;
      }
      setNewFileError(err instanceof Error ? err.message : 'Kunde inte skapa filen.');
    } finally {
      setCreatingFile(false);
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
      }));
      setMissingOnDisk(false);
      setConflictActive(false);
      setShowSaveAs(false);
      showToast(`Sparad som ${created.path}`);
      await loadDirectory(currentDir);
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
    setMobileView('files');
    void loadDirectory(currentDir);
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
      // Ignore network error on logout; clear local state anyway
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
          onSuccess={() => {
            window.history.replaceState(null, '', '/');
            setSessionExpired(false);
            setAuthState('authenticated');
            void loadDirectory('');
          }}
        />
      </div>
    );
  }

  const breadcrumbs = currentDir ? currentDir.split('/') : [];

  return (
    <div
      className={`app-shell ${
        mobileView === 'editor' && doc ? 'mobile-show-editor' : 'mobile-show-files'
      }`}
    >
      {/* Sidebar: mapp- och fillista */}
      <aside className="sidebar" aria-label="Filer och mappar">
        <div className="sidebar-header">
          <span className="brand">simp-md</span>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setShowNewFile((v) => !v);
              setNewFileError(null);
            }}
          >
            + Ny fil
          </button>
        </div>

        <nav className="breadcrumbs" aria-label="Brödsmulor">
          <button
            type="button"
            className={`crumb-btn ${breadcrumbs.length === 0 ? 'current' : ''}`}
            onClick={() => void loadDirectory('')}
          >
            Hem
          </button>
          {breadcrumbs.map((segment, index) => {
            const targetPath = breadcrumbs.slice(0, index + 1).join('/');
            const isLast = index === breadcrumbs.length - 1;
            return (
              <span
                key={targetPath}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
              >
                <span>/</span>
                <button
                  type="button"
                  className={`crumb-btn ${isLast ? 'current' : ''}`}
                  onClick={() => void loadDirectory(targetPath)}
                >
                  {segment}
                </button>
              </span>
            );
          })}
        </nav>

        {showNewFile && (
          <form className="new-file-form" onSubmit={(e) => void handleCreateFile(e)}>
            <div className="new-file-row">
              <input
                type="text"
                className="text-input"
                placeholder="Filnamn (t.ex. anteckning)"
                value={newFileName}
                onChange={(e) => setNewFileName(e.target.value)}
                autoFocus
                disabled={creatingFile}
              />
              <button type="submit" className="btn btn-primary" disabled={creatingFile}>
                Skapa
              </button>
            </div>
            {newFileError && <div className="error-inline">{newFileError}</div>}
          </form>
        )}

        {treeError && <div className="error-inline">{treeError}</div>}

        {treeLoading ? (
          <div className="empty-state">Laddar…</div>
        ) : entries.length === 0 ? (
          <div className="empty-state">Tom mapp. Klicka ”+ Ny fil” för att börja skriva.</div>
        ) : (
          <ul className="file-list">
            {entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  className={`file-item-btn ${
                    entry.type === 'file' && doc?.path === entry.path ? 'active' : ''
                  }`}
                  onClick={() => {
                    if (entry.type === 'dir') {
                      void loadDirectory(entry.path);
                    } else {
                      void openFile(entry.path);
                    }
                  }}
                >
                  <span className="entry-icon" aria-hidden="true">
                    {entry.type === 'dir' ? '📁' : '📄'}
                  </span>
                  <span className="entry-name">{entry.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="sidebar-footer">
          <button
            type="button"
            className="logout-btn"
            onClick={() => void handleLogout()}
          >
            Logga ut
          </button>
        </div>
      </aside>

      {/* Main pane: editor */}
      <main className="editor-pane">
        {doc ? (
          <>
            {/* Utgången session (401) — behåller all text och erbjuder återinloggning */}
            {sessionExpired && (
              <div className="banner banner-auth" role="alert">
                <span>
                  <strong>Din session har gått ut.</strong> Dina ändringar finns kvar i editorn —
                  logga in igen för att spara.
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
            {missingOnDisk && (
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

            {missingOnDisk && showSaveAs && (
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
                <button
                  type="button"
                  className="btn mobile-back-btn"
                  onClick={() => setMobileView('files')}
                >
                  ← Filer
                </button>
                <span className="file-title" title={doc.path}>
                  {doc.path}
                </span>
              </div>
              <div className="toolbar-right">
                <span
                  className={`save-status ${
                    saving ? '' : isDirty ? 'dirty' : 'saved'
                  }`}
                >
                  {saving ? 'Sparar…' : isDirty ? 'Osparade ändringar' : 'Sparad'}
                </span>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={saving || missingOnDisk || (!isDirty && !conflictActive)}
                  onClick={() => void handleSave(false)}
                >
                  Spara
                </button>
              </div>
            </header>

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
              filePath={doc.path}
              docVersion={doc.docVersion}
              initialContent={doc.content}
              onChange={(nextContent) => {
                setDoc((prev) => (prev ? { ...prev, content: nextContent } : prev));
              }}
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
            <span>Välj en Markdown-fil i listan till vänster eller skapa en ny fil.</span>
          </div>
        )}
      </main>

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
