import { FormEvent, KeyboardEvent, RefObject, useEffect, useMemo, useState } from 'react';
import { ExternalLink, FilePlus, Folder, FolderPlus } from 'lucide-react';
import {
  type TreeNode,
  buildFileUrl,
  getBaseName,
  getParentDir,
  matchesSearch,
} from '../lib/storage';
import { SimpLogo } from './SimpLogo';

interface DesktopSidebarProps {
  tree: TreeNode[];
  dirs: string[];
  files: string[];
  activeFilePath: string | null;
  expandedDirs: Set<string>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  loading: boolean;
  error: string | null;
  onToggleDir: (dirPath: string) => void;
  onExpandDir: (dirPath: string) => void;
  onOpenFile: (filePath: string) => void;
  onCreateFile: (dir: string, name: string) => Promise<void>;
  onCreateFolder: (dir: string, name: string) => Promise<void>;
}

interface SearchResult {
  type: 'dir' | 'file';
  path: string;
  name: string;
  parent: string;
}

export function DesktopSidebar({
  tree,
  dirs,
  files,
  activeFilePath,
  expandedDirs,
  searchInputRef,
  loading,
  error,
  onToggleDir,
  onExpandDir,
  onOpenFile,
  onCreateFile,
  onCreateFolder,
}: DesktopSidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSearchIdx, setSelectedSearchIdx] = useState(0);

  // Inline create state (file or folder in a specific dir)
  const [createMode, setCreateMode] = useState<{ kind: 'file' | 'folder'; dir: string } | null>(
    null,
  );
  const [createName, setCreateName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const searchResults = useMemo<SearchResult[]>(() => {
    const q = searchQuery.trim();
    if (!q) return [];

    const matchedDirs: SearchResult[] = dirs
      .filter((d) => matchesSearch(d, q))
      .map((d) => ({ type: 'dir', path: d, name: getBaseName(d), parent: getParentDir(d) }));

    const matchedFiles: SearchResult[] = files
      .filter((f) => matchesSearch(f, q))
      .map((f) => ({ type: 'file', path: f, name: getBaseName(f), parent: getParentDir(f) }));

    return [...matchedDirs, ...matchedFiles];
  }, [dirs, files, searchQuery]);

  useEffect(() => {
    setSelectedSearchIdx(0);
  }, [searchQuery]);

  const openCreateForm = (kind: 'file' | 'folder', dir: string) => {
    setCreateMode({ kind, dir });
    setCreateName('');
    setCreateError(null);
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!createMode) return;
    const trimmed = createName.trim();
    if (!trimmed) {
      setCreateError(createMode.kind === 'file' ? 'Ange ett filnamn.' : 'Ange ett mappnamn.');
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      if (createMode.kind === 'file') {
        await onCreateFile(createMode.dir, trimmed);
      } else {
        await onCreateFolder(createMode.dir, trimmed);
        if (createMode.dir) onExpandDir(createMode.dir);
      }
      setCreateMode(null);
      setCreateName('');
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Kunde inte skapa.');
    } finally {
      setCreating(false);
    }
  };

  const handleSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setSearchQuery('');
      e.currentTarget.blur();
      return;
    }
    if (!searchQuery.trim() || searchResults.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedSearchIdx((i) => Math.min(i + 1, searchResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedSearchIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = searchResults[selectedSearchIdx];
      if (!item) return;
      if (item.type === 'file') {
        onOpenFile(item.path);
      } else {
        onExpandDir(item.path);
        setSearchQuery('');
      }
    }
  };

  const renderTreeNodes = (nodes: TreeNode[], depth: number) => {
    return nodes.map((node) => {
      if (node.type === 'dir') {
        const isExpanded = expandedDirs.has(node.path);
        return (
          <li key={`dir:${node.path}`}>
            <div className="tree-row" style={{ paddingLeft: `${8 + depth * 14}px` }}>
              <button
                type="button"
                className="tree-row-main"
                onClick={() => onToggleDir(node.path)}
                aria-expanded={isExpanded}
              >
                <span className="tree-chevron" aria-hidden="true">
                  {isExpanded ? '▾' : '▸'}
                </span>
                <span className="entry-name" title={node.path}>
                  {node.name}
                </span>
              </button>
              <div className="tree-row-actions">
                <button
                  type="button"
                  className="row-icon-btn"
                  title={`Ny fil i ${node.name}`}
                  aria-label={`Ny fil i ${node.name}`}
                  onClick={() => openCreateForm('file', node.path)}
                >
                  <FilePlus size={14} strokeWidth={1.85} />
                </button>
                <button
                  type="button"
                  className="row-icon-btn"
                  title={`Ny mapp i ${node.name}`}
                  aria-label={`Ny mapp i ${node.name}`}
                  onClick={() => openCreateForm('folder', node.path)}
                >
                  <FolderPlus size={14} strokeWidth={1.85} />
                </button>
              </div>
            </div>
            {isExpanded && node.children && node.children.length > 0 && (
              <ul className="tree-list">{renderTreeNodes(node.children, depth + 1)}</ul>
            )}
          </li>
        );
      }

      const isActive = activeFilePath === node.path;
      const fileUrl = buildFileUrl(node.path);

      return (
        <li key={`file:${node.path}`}>
          <div
            className={`tree-row ${isActive ? 'active' : ''}`}
            style={{ paddingLeft: `${22 + depth * 14}px` }}
          >
            <button
              type="button"
              className="tree-row-main"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) {
                  window.open(fileUrl, '_blank', 'noopener');
                  return;
                }
                onOpenFile(node.path);
              }}
              title={node.path}
            >
              <span className="entry-name">{node.name}</span>
            </button>
            <div className="tree-row-actions">
              <a
                href={fileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="row-icon-btn"
                title="Öppna i ny flik"
                aria-label={`Öppna ${node.name} i ny flik`}
              >
                <ExternalLink size={13} strokeWidth={1.85} />
              </a>
            </div>
          </div>
        </li>
      );
    });
  };

  return (
    <aside className="sidebar" aria-label="Filer och mappar">
      <div className="sidebar-header">
        <SimpLogo />
        <div className="sidebar-header-actions">
          <button
            type="button"
            className="icon-btn sidebar-icon-btn"
            title="Ny fil i rotmappen"
            aria-label="Ny fil i rotmappen"
            onClick={() => openCreateForm('file', '')}
          >
            <FilePlus size={16} strokeWidth={1.85} />
          </button>
          <button
            type="button"
            className="icon-btn sidebar-icon-btn"
            title="Ny mapp i rotmappen"
            aria-label="Ny mapp i rotmappen"
            onClick={() => openCreateForm('folder', '')}
          >
            <FolderPlus size={16} strokeWidth={1.85} />
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <input
          ref={searchInputRef}
          type="search"
          className="text-input search-input"
          placeholder="Sök filer och mappar… (⌘K)"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          aria-label="Sök filer och mappar"
        />
      </div>

      {createMode && (
        <form className="new-file-form" onSubmit={(e) => void handleCreateSubmit(e)}>
          <div className="create-context">
            {createMode.kind === 'file' ? 'Ny fil' : 'Ny mapp'} i{' '}
            <strong>{createMode.dir || 'Hem'}</strong>
          </div>
          <div className="new-file-row">
            <input
              type="text"
              className="text-input"
              placeholder={createMode.kind === 'file' ? 'Filnamn…' : 'Mappnamn…'}
              value={createName}
              onChange={(e) => setCreateName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setCreateMode(null);
              }}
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

      <div className="sidebar-scroll">
        {loading && files.length === 0 && dirs.length === 0 ? (
          <div className="empty-state">Laddar…</div>
        ) : searchQuery.trim() ? (
          searchResults.length === 0 ? (
            <div className="empty-state">Inga träffar för ”{searchQuery.trim()}”.</div>
          ) : (
            <ul className="tree-list">
              {searchResults.map((item, idx) => (
                <li key={`${item.type}:${item.path}`}>
                  <div
                    className={`tree-row search-result-row ${
                      idx === selectedSearchIdx ? 'selected' : ''
                    } ${item.type === 'file' && activeFilePath === item.path ? 'active' : ''}`}
                  >
                    <button
                      type="button"
                      className="tree-row-main search-result-main"
                      onClick={() => {
                        if (item.type === 'file') {
                          onOpenFile(item.path);
                        } else {
                          onExpandDir(item.path);
                          setSearchQuery('');
                        }
                      }}
                    >
                      <span className="entry-name search-entry-name">
                        {item.type === 'dir' && <Folder size={13} strokeWidth={1.85} aria-hidden="true" />}
                        <span>{item.name}</span>
                      </span>
                      {item.parent && <span className="search-path">{item.parent}</span>}
                    </button>
                    {item.type === 'file' && (
                      <div className="tree-row-actions">
                        <a
                          href={buildFileUrl(item.path)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="row-icon-btn"
                          title="Öppna i ny flik"
                          aria-label={`Öppna ${item.name} i ny flik`}
                        >
                          <ExternalLink size={13} strokeWidth={1.85} />
                        </a>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : tree.length === 0 ? (
          <div className="empty-state">Tom mapp. Skapa en ny fil för att börja skriva.</div>
        ) : (
          <ul className="tree-list">{renderTreeNodes(tree, 0)}</ul>
        )}
      </div>
    </aside>
  );
}
