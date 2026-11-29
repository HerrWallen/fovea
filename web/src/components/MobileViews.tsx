import { FormEvent, useMemo, useState } from 'react';
import { CloudSlash, FileText, Folder } from '@phosphor-icons/react';
import { getBaseName, getParentDir, matchesSearch } from '../lib/storage';

interface MobileStartScreenProps {
  recentFiles: string[];
  pendingQueueCount: number;
  onQuickCreate: () => void;
  onOpenBrowser: () => void;
  onOpenFile: (filePath: string) => void;
  onLogout: () => void;
}

export function MobileStartScreen({
  recentFiles,
  pendingQueueCount,
  onQuickCreate,
  onOpenBrowser,
  onOpenFile,
  onLogout,
}: MobileStartScreenProps) {
  return (
    <div className="mobile-start">
      <div className="mobile-start-inner">
        <header className="mobile-start-header">
          <h1 className="mobile-brand">simp-md</h1>
        </header>

        <div className="mobile-start-actions">
          <button type="button" className="btn btn-primary mobile-cta" onClick={onQuickCreate}>
            + Skapa ny
          </button>
          <button type="button" className="btn mobile-cta-secondary" onClick={onOpenBrowser}>
            Öppna fil
          </button>
        </div>

        {pendingQueueCount > 0 && (
          <div className="mobile-queue-status" role="status">
            <CloudSlash size={15} weight="regular" />
            <span>
              {pendingQueueCount === 1
                ? '1 ändring väntar på anslutning'
                : `${pendingQueueCount} ändringar väntar på anslutning`}
            </span>
          </div>
        )}

        <section className="mobile-recent" aria-label="Senast öppnade">
          <h2 className="section-label">Senast öppnade</h2>
          {recentFiles.length === 0 ? (
            <p className="muted-note">Inga öppnade filer ännu.</p>
          ) : (
            <ul className="mobile-list">
              {recentFiles.map((filePath) => {
                const parent = getParentDir(filePath);
                return (
                  <li key={filePath}>
                    <button
                      type="button"
                      className="mobile-list-btn"
                      onClick={() => onOpenFile(filePath)}
                    >
                      <span className="mobile-list-title">{getBaseName(filePath)}</span>
                      {parent && <span className="mobile-list-sub">{parent}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <footer className="mobile-start-footer">
          <button type="button" className="logout-btn" onClick={onLogout}>
            Logga ut
          </button>
        </footer>
      </div>
    </div>
  );
}

interface MobileFileBrowserProps {
  dirs: string[];
  files: string[];
  loading: boolean;
  error: string | null;
  onBackToStart: () => void;
  onOpenFile: (filePath: string) => void;
  onCreateFile: (dir: string, name: string) => Promise<void>;
  onCreateFolder: (dir: string, name: string) => Promise<void>;
}

export function MobileFileBrowser({
  dirs,
  files,
  loading,
  error,
  onBackToStart,
  onOpenFile,
  onCreateFile,
  onCreateFolder,
}: MobileFileBrowserProps) {
  const [currentDir, setCurrentDir] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [createKind, setCreateKind] = useState<'file' | 'folder' | null>(null);
  const [createName, setCreateName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const breadcrumbs = currentDir ? currentDir.split('/') : [];

  // Direct children of currentDir (folders first, then files, sorted A–Ö)
  const currentEntries = useMemo(() => {
    const childDirs = dirs
      .filter((d) => getParentDir(d) === currentDir)
      .map((d) => ({ type: 'dir' as const, path: d, name: getBaseName(d) }));
    const childFiles = files
      .filter((f) => getParentDir(f) === currentDir)
      .map((f) => ({ type: 'file' as const, path: f, name: getBaseName(f) }));
    return [...childDirs, ...childFiles];
  }, [dirs, files, currentDir]);

  // Recursive search across entire vault
  const searchResults = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    const matchedDirs = dirs
      .filter((d) => matchesSearch(d, q))
      .map((d) => ({ type: 'dir' as const, path: d, name: getBaseName(d), parent: getParentDir(d) }));
    const matchedFiles = files
      .filter((f) => matchesSearch(f, q))
      .map((f) => ({ type: 'file' as const, path: f, name: getBaseName(f), parent: getParentDir(f) }));
    return [...matchedDirs, ...matchedFiles];
  }, [dirs, files, searchQuery]);

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!createKind) return;
    const trimmed = createName.trim();
    if (!trimmed) {
      setCreateError(createKind === 'file' ? 'Ange ett filnamn.' : 'Ange ett mappnamn.');
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      if (createKind === 'file') {
        await onCreateFile(currentDir, trimmed);
      } else {
        await onCreateFolder(currentDir, trimmed);
      }
      setCreateKind(null);
      setCreateName('');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Kunde inte skapa.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="mobile-browser">
      <header className="mobile-browser-header">
        <button type="button" className="btn" onClick={onBackToStart}>
          ← Start
        </button>
        <div className="mobile-browser-actions">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setCreateKind((k) => (k === 'file' ? null : 'file'));
              setCreateName('');
              setCreateError(null);
            }}
          >
            + Ny fil här
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setCreateKind((k) => (k === 'folder' ? null : 'folder'));
              setCreateName('');
              setCreateError(null);
            }}
          >
            + Ny mapp
          </button>
        </div>
      </header>

      <div className="mobile-browser-search">
        <input
          type="search"
          className="text-input"
          placeholder="Sök i alla mappar och filer…"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>

      {!searchQuery.trim() && (
        <nav className="breadcrumbs" aria-label="Brödsmulor">
          <button
            type="button"
            className={`crumb-btn ${breadcrumbs.length === 0 ? 'current' : ''}`}
            onClick={() => setCurrentDir('')}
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
                  onClick={() => setCurrentDir(targetPath)}
                >
                  {segment}
                </button>
              </span>
            );
          })}
        </nav>
      )}

      {createKind && (
        <form className="new-file-form" onSubmit={(e) => void handleCreateSubmit(e)}>
          <div className="create-context">
            {createKind === 'file' ? 'Ny fil' : 'Ny mapp'} i{' '}
            <strong>{currentDir || 'Hem'}</strong>
          </div>
          <div className="new-file-row">
            <input
              type="text"
              className="text-input"
              placeholder={createKind === 'file' ? 'Filnamn…' : 'Mappnamn…'}
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              autoFocus
              disabled={creating}
            />
            <button type="submit" className="btn btn-primary" disabled={creating}>
              Skapa
            </button>
          </div>
          {createError && <div className="error-inline">{createError}</div>}
        </form>
      )}

      {error && <div className="error-inline">{error}</div>}

      <div className="mobile-browser-scroll">
        {loading && files.length === 0 && dirs.length === 0 ? (
          <div className="empty-state">Laddar…</div>
        ) : searchQuery.trim() ? (
          searchResults.length === 0 ? (
            <div className="empty-state">Inga träffar för ”{searchQuery.trim()}”.</div>
          ) : (
            <ul className="mobile-list">
              {searchResults.map((item) => (
                <li key={`${item.type}:${item.path}`}>
                  <button
                    type="button"
                    className="mobile-list-btn"
                    onClick={() => {
                      if (item.type === 'dir') {
                        setCurrentDir(item.path);
                        setSearchQuery('');
                      } else {
                        onOpenFile(item.path);
                      }
                    }}
                  >
                    <span className="mobile-list-title">
                      {item.type === 'dir' ? (
                        <Folder size={15} weight="regular" className="tree-node-icon" aria-hidden="true" />
                      ) : (
                        <FileText size={15} weight="regular" className="tree-node-icon" aria-hidden="true" />
                      )}
                      <span>{item.name}</span>
                    </span>
                    {item.parent && <span className="mobile-list-sub">{item.parent}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : currentEntries.length === 0 ? (
          <div className="empty-state">Tom mapp.</div>
        ) : (
          <ul className="mobile-list">
            {currentEntries.map((entry) => (
              <li key={`${entry.type}:${entry.path}`}>
                <button
                  type="button"
                  className="mobile-list-btn"
                  onClick={() => {
                    if (entry.type === 'dir') {
                      setCurrentDir(entry.path);
                    } else {
                      onOpenFile(entry.path);
                    }
                  }}
                >
                  <span className="mobile-list-title">
                    {entry.type === 'dir' ? (
                      <Folder size={15} weight="regular" className="tree-node-icon" aria-hidden="true" />
                    ) : (
                      <FileText size={15} weight="regular" className="tree-node-icon" aria-hidden="true" />
                    )}
                    <span>{entry.name}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
