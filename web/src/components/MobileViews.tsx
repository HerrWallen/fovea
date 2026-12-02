import { useEffect, useMemo, useState } from 'react';
import { CloudSlash, Folder, Plus } from '@phosphor-icons/react';
import { isMarkdownFileName } from '../lib/file-types';
import { getBaseName, getParentDir, matchesSearch } from '../lib/storage';
import { FileTypeIcon } from './FileTypeIcon';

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
  initialDir?: string;
  loading: boolean;
  error: string | null;
  onBackToStart: () => void;
  onOpenFile: (filePath: string) => void;
  onOpenCreate: (contextDir: string) => void;
}

export function MobileFileBrowser({
  dirs,
  files,
  initialDir = '',
  loading,
  error,
  onBackToStart,
  onOpenFile,
  onOpenCreate,
}: MobileFileBrowserProps) {
  const [currentDir, setCurrentDir] = useState(initialDir);
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    setCurrentDir(initialDir);
  }, [initialDir]);

  const breadcrumbs = currentDir ? currentDir.split('/') : [];

  // Direct children of currentDir (folders A–Ö, then .md A–Ö, then other allowed files A–Ö)
  const currentEntries = useMemo(() => {
    const cmp = (a: string, b: string) =>
      a.localeCompare(b, 'sv', { numeric: true, sensitivity: 'base' });
    const childDirs = dirs
      .filter((d) => getParentDir(d) === currentDir)
      .map((d) => ({ type: 'dir' as const, path: d, name: getBaseName(d) }))
      .sort((a, b) => cmp(a.name, b.name));
    const childFiles = files
      .filter((f) => getParentDir(f) === currentDir)
      .map((f) => ({ type: 'file' as const, path: f, name: getBaseName(f) }))
      .sort((a, b) => {
        const aMd = isMarkdownFileName(a.name);
        const bMd = isMarkdownFileName(b.name);
        if (aMd !== bMd) return aMd ? -1 : 1;
        return cmp(a.name, b.name);
      });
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
            aria-label="Skapa ny fil eller mapp här"
            title="Skapa ny fil eller mapp"
            onClick={() => onOpenCreate(currentDir)}
          >
            <Plus size={16} weight="regular" />
            <span>Skapa</span>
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
            Huvudmapp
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
                        <FileTypeIcon fileName={item.name} size={15} className="tree-node-icon" />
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
                      <FileTypeIcon fileName={entry.name} size={15} className="tree-node-icon" />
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
