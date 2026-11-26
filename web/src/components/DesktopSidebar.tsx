import {
  FormEvent,
  KeyboardEvent,
  RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ExternalLink, FilePlus, Folder, FolderPlus, Trash2, ZoomIn } from 'lucide-react';
import { ApiError, ContentSearchFileHit, searchContent } from '../api';
import {
  type TreeNode,
  buildFileUrl,
  filterDirsForZoom,
  filterFilesForZoom,
  formatZoomSearchParent,
  getBaseName,
  getSubtreeForZoom,
  isPathInsideDir,
  matchesSearch,
} from '../lib/storage';
import { SimpLogo } from './SimpLogo';

interface DesktopSidebarProps {
  tree: TreeNode[];
  dirs: string[];
  files: string[];
  activeFilePath: string | null;
  expandedDirs: Set<string>;
  zoomedDir: string | null;
  enableContextMenu: boolean;
  enableContentSearch?: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  loading: boolean;
  error: string | null;
  onToggleDir: (dirPath: string) => void;
  onExpandDir: (dirPath: string) => void;
  onZoomDir: (dirPath: string | null) => void;
  onOpenFile: (filePath: string, target?: { line: number; query: string }) => void;
  onCreateFile: (dir: string, name: string) => Promise<void>;
  onCreateFolder: (dir: string, name: string) => Promise<void>;
  onTrashFile?: (filePath: string) => void;
  onDeleteEmptyFolder?: (dirPath: string) => void;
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
  zoomedDir,
  enableContextMenu,
  enableContentSearch = false,
  searchInputRef,
  loading,
  error,
  onToggleDir,
  onExpandDir,
  onZoomDir,
  onOpenFile,
  onCreateFile,
  onCreateFolder,
  onTrashFile,
  onDeleteEmptyFolder,
}: DesktopSidebarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSearchIdx, setSelectedSearchIdx] = useState(0);
  const [contentHits, setContentHits] = useState<ContentSearchFileHit[]>([]);
  const [contentTruncated, setContentTruncated] = useState(false);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);

  // Right-click context menu state (desktop only)
  const [contextMenu, setContextMenu] = useState<
    | { kind: 'dir'; path: string; isEmpty: boolean; x: number; y: number }
    | { kind: 'file'; path: string; x: number; y: number }
    | null
  >(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  // Inline create state (file or folder in a specific dir)
  const [createMode, setCreateMode] = useState<{ kind: 'file' | 'folder'; dir: string } | null>(
    null,
  );
  const [createName, setCreateName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const visibleTree = useMemo(
    () => getSubtreeForZoom(tree, zoomedDir),
    [tree, zoomedDir],
  );
  const visibleDirs = useMemo(
    () => filterDirsForZoom(dirs, zoomedDir),
    [dirs, zoomedDir],
  );
  const visibleFiles = useMemo(
    () => filterFilesForZoom(files, zoomedDir),
    [files, zoomedDir],
  );

  const searchResults = useMemo<SearchResult[]>(() => {
    const q = searchQuery.trim();
    if (!q) return [];

    const matchTarget = (fullPath: string) =>
      zoomedDir ? fullPath.slice(zoomedDir.length + 1) : fullPath;

    const matchedDirs: SearchResult[] = visibleDirs
      .filter((d) => matchesSearch(matchTarget(d), q))
      .map((d) => ({
        type: 'dir',
        path: d,
        name: getBaseName(d),
        parent: formatZoomSearchParent(d, zoomedDir),
      }));

    const matchedFiles: SearchResult[] = visibleFiles
      .filter((f) => matchesSearch(matchTarget(f), q))
      .map((f) => ({
        type: 'file',
        path: f,
        name: getBaseName(f),
        parent: formatZoomSearchParent(f, zoomedDir),
      }));

    return [...matchedDirs, ...matchedFiles];
  }, [visibleDirs, visibleFiles, zoomedDir, searchQuery]);

  useEffect(() => {
    setSelectedSearchIdx(0);
  }, [searchQuery, zoomedDir]);

  // Debounced server content search (>= 2 chars, desktop only)
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!enableContentSearch || trimmed.length < 2) {
      setContentHits([]);
      setContentTruncated(false);
      setContentLoading(false);
      setContentError(null);
      return;
    }

    const controller = new AbortController();
    setContentLoading(true);
    setContentError(null);

    const timer = window.setTimeout(() => {
      searchContent(trimmed, zoomedDir ?? undefined, controller.signal)
        .then((res) => {
          if (controller.signal.aborted) return;
          setContentHits(res.hits);
          setContentTruncated(res.truncated);
          setContentLoading(false);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setContentHits([]);
          setContentTruncated(false);
          setContentLoading(false);
          setContentError(
            err instanceof ApiError ? err.message : 'Kunde inte söka i innehåll.',
          );
        });
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery, zoomedDir, enableContentSearch]);

  type NavigableEntry =
    | { kind: 'dir'; path: string }
    | { kind: 'file'; path: string }
    | { kind: 'snippet'; path: string; line: number; query: string };

  const navigableEntries = useMemo<NavigableEntry[]>(() => {
    const entries: NavigableEntry[] = searchResults.map((item) => ({
      kind: item.type,
      path: item.path,
    }));
    const trimmed = searchQuery.trim();
    if (enableContentSearch && trimmed.length >= 2) {
      for (const hit of contentHits) {
        for (const snippet of hit.snippets) {
          entries.push({
            kind: 'snippet',
            path: hit.path,
            line: snippet.line,
            query: trimmed,
          });
        }
      }
    }
    return entries;
  }, [searchResults, contentHits, searchQuery, enableContentSearch]);

  useEffect(() => {
    if (!enableContextMenu && contextMenu) {
      setContextMenu(null);
    }
  }, [enableContextMenu, contextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onMouseDown = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || !contextMenuRef.current) return;
    const rect = contextMenuRef.current.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    const nextX = Math.max(8, Math.min(contextMenu.x, maxX));
    const nextY = Math.max(8, Math.min(contextMenu.y, maxY));
    if (nextX !== contextMenu.x || nextY !== contextMenu.y) {
      setContextMenu((prev) => (prev ? { ...prev, x: nextX, y: nextY } : prev));
    }
  }, [contextMenu]);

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
    if (!searchQuery.trim() || navigableEntries.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedSearchIdx((i) => Math.min(i + 1, navigableEntries.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedSearchIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = navigableEntries[selectedSearchIdx];
      if (!entry) return;
      if (entry.kind === 'dir') {
        onExpandDir(entry.path);
        setSearchQuery('');
      } else if (entry.kind === 'file') {
        onOpenFile(entry.path);
      } else {
        onOpenFile(entry.path, { line: entry.line, query: entry.query });
      }
    }
  };

  const renderTreeNodes = (nodes: TreeNode[], depth: number) => {
    return nodes.map((node) => {
      if (node.type === 'dir') {
        const isExpanded = expandedDirs.has(node.path);
        const appearsEmpty = !node.children || node.children.length === 0;
        return (
          <li key={`dir:${node.path}`}>
            <div
              className="tree-row"
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              onContextMenu={(e) => {
                if (!enableContextMenu) return;
                e.preventDefault();
                setContextMenu({
                  kind: 'dir',
                  path: node.path,
                  isEmpty: appearsEmpty,
                  x: e.clientX,
                  y: e.clientY,
                });
              }}
            >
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
            onContextMenu={(e) => {
              if (!enableContextMenu) return;
              e.preventDefault();
              setContextMenu({
                kind: 'file',
                path: node.path,
                x: e.clientX,
                y: e.clientY,
              });
            }}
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

  const zoomedName = zoomedDir ? getBaseName(zoomedDir) : '';
  const rootCreateDir = zoomedDir ?? '';

  return (
    <aside className="sidebar" aria-label="Filer och mappar">
      <div className="sidebar-header">
        <SimpLogo />
        <div className="sidebar-header-actions">
          <button
            type="button"
            className="icon-btn sidebar-icon-btn"
            title={zoomedDir ? `Ny fil i ${zoomedName}` : 'Ny fil i rotmappen'}
            aria-label={zoomedDir ? `Ny fil i ${zoomedName}` : 'Ny fil i rotmappen'}
            onClick={() => openCreateForm('file', rootCreateDir)}
          >
            <FilePlus size={16} strokeWidth={1.85} />
          </button>
          <button
            type="button"
            className="icon-btn sidebar-icon-btn"
            title={zoomedDir ? `Ny mapp i ${zoomedName}` : 'Ny mapp i rotmappen'}
            aria-label={zoomedDir ? `Ny mapp i ${zoomedName}` : 'Ny mapp i rotmappen'}
            onClick={() => openCreateForm('folder', rootCreateDir)}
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
          placeholder={
            zoomedDir ? `Sök i ${zoomedName}… (⌘K)` : 'Sök filer och mappar… (⌘K)'
          }
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          aria-label={zoomedDir ? `Sök i ${zoomedName}` : 'Sök filer och mappar'}
        />
      </div>

      {zoomedDir && (
        <div className="sidebar-zoom-bar">
          <span className="sidebar-zoom-name" title={zoomedDir}>
            <Folder size={13} strokeWidth={1.9} aria-hidden="true" />
            <span className="sidebar-zoom-name-text">{zoomedName}</span>
          </span>
          <button
            type="button"
            className="sidebar-zoom-reset"
            onClick={() => onZoomDir(null)}
          >
            Visa alla
          </button>
        </div>
      )}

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
          (() => {
            const trimmed = searchQuery.trim();
            const showContentSection = enableContentSearch && trimmed.length >= 2;
            const noAnyHits =
              searchResults.length === 0 &&
              (!showContentSection || (!contentLoading && contentHits.length === 0 && !contentError));

            if (noAnyHits) {
              return <div className="empty-state">Inga träffar för ”{trimmed}”.</div>;
            }

            let snippetNavCursor = searchResults.length;

            return (
              <div className="sidebar-search-results">
                {searchResults.length > 0 && (
                  <ul className="tree-list">
                    {searchResults.map((item, idx) => (
                      <li key={`${item.type}:${item.path}`}>
                        <div
                          className={`tree-row search-result-row ${
                            idx === selectedSearchIdx ? 'selected' : ''
                          } ${item.type === 'file' && activeFilePath === item.path ? 'active' : ''}`}
                          onContextMenu={(e) => {
                            if (!enableContextMenu) return;
                            e.preventDefault();
                            if (item.type === 'dir') {
                              const appearsEmpty =
                                !dirs.some((d) => isPathInsideDir(d, item.path)) &&
                                !files.some((f) => isPathInsideDir(f, item.path));
                              setContextMenu({
                                kind: 'dir',
                                path: item.path,
                                isEmpty: appearsEmpty,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            } else {
                              setContextMenu({
                                kind: 'file',
                                path: item.path,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }
                          }}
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
                              {item.type === 'dir' && (
                                <Folder size={13} strokeWidth={1.85} aria-hidden="true" />
                              )}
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
                )}

                {showContentSection && (
                  <div className="content-search-section">
                    <div className="content-search-heading">
                      <span>I innehåll</span>
                      {contentLoading && <span className="content-search-loading">Söker…</span>}
                    </div>

                    {contentError && <div className="error-inline">{contentError}</div>}

                    {!contentLoading && !contentError && contentHits.length === 0 && (
                      <div className="content-search-empty">Inga träffar i filinnehåll.</div>
                    )}

                    {contentHits.length > 0 && (
                      <ul className="content-hit-list">
                        {contentHits.map((hit) => {
                          const parent = formatZoomSearchParent(hit.path, zoomedDir);
                          const extraMatches = hit.totalMatches - hit.snippets.length;
                          const firstLine = hit.snippets[0]?.line ?? 1;

                          return (
                            <li key={`content:${hit.path}`} className="content-hit-group">
                              <div
                                className={`tree-row content-hit-header ${
                                  activeFilePath === hit.path ? 'active' : ''
                                }`}
                                onContextMenu={(e) => {
                                  if (!enableContextMenu) return;
                                  e.preventDefault();
                                  setContextMenu({
                                    kind: 'file',
                                    path: hit.path,
                                    x: e.clientX,
                                    y: e.clientY,
                                  });
                                }}
                              >
                                <button
                                  type="button"
                                  className="tree-row-main search-result-main"
                                  onClick={() =>
                                    onOpenFile(hit.path, { line: firstLine, query: trimmed })
                                  }
                                  title={hit.path}
                                >
                                  <span className="entry-name">{hit.name}</span>
                                  {parent && <span className="search-path">{parent}</span>}
                                </button>
                                <div className="tree-row-actions">
                                  <a
                                    href={buildFileUrl(hit.path)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="row-icon-btn"
                                    title="Öppna i ny flik"
                                    aria-label={`Öppna ${hit.name} i ny flik`}
                                  >
                                    <ExternalLink size={13} strokeWidth={1.85} />
                                  </a>
                                </div>
                              </div>

                              <div className="content-hit-snippets">
                                {hit.snippets.map((snippet, sIdx) => {
                                  const navIdx = snippetNavCursor++;
                                  const before = snippet.text.slice(0, snippet.matchStart);
                                  const match = snippet.text.slice(
                                    snippet.matchStart,
                                    snippet.matchStart + snippet.matchLength,
                                  );
                                  const after = snippet.text.slice(
                                    snippet.matchStart + snippet.matchLength,
                                  );

                                  return (
                                    <button
                                      key={`${hit.path}:${snippet.line}:${sIdx}`}
                                      type="button"
                                      className={`content-snippet-btn ${
                                        navIdx === selectedSearchIdx ? 'selected' : ''
                                      }`}
                                      onClick={() =>
                                        onOpenFile(hit.path, {
                                          line: snippet.line,
                                          query: trimmed,
                                        })
                                      }
                                    >
                                      <span className="content-snippet-line">{snippet.line}</span>
                                      <span className="content-snippet-text">
                                        {before}
                                        <mark className="search-snippet-highlight">{match}</mark>
                                        {after}
                                      </span>
                                    </button>
                                  );
                                })}
                                {extraMatches > 0 && (
                                  <div className="content-hit-more">
                                    + {extraMatches} fler träffar
                                  </div>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {contentTruncated && (
                      <div className="content-search-truncated">
                        Visar första 50 filerna — skriv mer för att smalna av
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()
        ) : visibleTree.length === 0 ? (
          <div className="empty-state">
            {zoomedDir ? 'Tom mapp.' : 'Tom mapp. Skapa en ny fil för att börja skriva.'}
          </div>
        ) : (
          <ul className="tree-list">{renderTreeNodes(visibleTree, 0)}</ul>
        )}
      </div>

      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="sidebar-context-menu"
          role="menu"
          aria-label={`Val för ${getBaseName(contextMenu.path)}`}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
        >
          {contextMenu.kind === 'dir' ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item dropdown-item-row"
                onClick={() => {
                  onZoomDir(contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <span className="dropdown-item-left">
                  <ZoomIn size={14} strokeWidth={1.85} />
                  <span>Zooma in</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item dropdown-item-row"
                onClick={() => {
                  openCreateForm('file', contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <span className="dropdown-item-left">
                  <FilePlus size={14} strokeWidth={1.85} />
                  <span>Ny fil</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item dropdown-item-row"
                onClick={() => {
                  openCreateForm('folder', contextMenu.path);
                  setContextMenu(null);
                }}
              >
                <span className="dropdown-item-left">
                  <FolderPlus size={14} strokeWidth={1.85} />
                  <span>Ny mapp</span>
                </span>
              </button>
              {contextMenu.isEmpty && onDeleteEmptyFolder && (
                <>
                  <div className="dropdown-separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="dropdown-item dropdown-item-row dropdown-item-danger"
                    onClick={() => {
                      const target = contextMenu.path;
                      setContextMenu(null);
                      onDeleteEmptyFolder(target);
                    }}
                  >
                    <span className="dropdown-item-left">
                      <Trash2 size={14} strokeWidth={1.85} />
                      <span>Ta bort tom mapp</span>
                    </span>
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item dropdown-item-row"
                onClick={() => {
                  window.open(buildFileUrl(contextMenu.path), '_blank', 'noopener');
                  setContextMenu(null);
                }}
              >
                <span className="dropdown-item-left">
                  <ExternalLink size={14} strokeWidth={1.85} />
                  <span>Öppna i ny flik</span>
                </span>
              </button>
              {onTrashFile && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row dropdown-item-danger"
                  onClick={() => {
                    const target = contextMenu.path;
                    setContextMenu(null);
                    onTrashFile(target);
                  }}
                >
                  <span className="dropdown-item-left">
                    <Trash2 size={14} strokeWidth={1.85} />
                    <span>Flytta till papperskorg</span>
                  </span>
                </button>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
