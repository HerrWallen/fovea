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
import { ExternalLink, FilePlus, Folder, FolderInput, FolderPlus, Pencil, Trash2, ZoomIn } from 'lucide-react';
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
  disabled?: boolean;
  isDesktopApp?: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  loading: boolean;
  error: string | null;
  onToggleDir: (dirPath: string) => void;
  onExpandDir: (dirPath: string) => void;
  onZoomDir: (dirPath: string | null) => void;
  onOpenFile: (filePath: string, target?: { line: number; query: string }) => void;
  onOpenFileInNewTab?: (filePath: string, target?: { line: number; query: string }) => void;
  onCreateFile: (dir: string, name: string) => Promise<void>;
  onCreateFolder: (dir: string, name: string) => Promise<void>;
  onRenameFile?: (filePath: string) => void;
  onMoveFile?: (filePath: string) => void;
  onTrashFile?: (filePath: string) => void;
  onDeleteEmptyFolder?: (dirPath: string) => void;
}

function NewDocumentBadgeIcon() {
  return (
    <svg className="sidebar-action-svg" viewBox="0 0 44 44" aria-hidden="true">
      <g transform="matrix(1,0,0,1,-2750,-96)">
        <g transform="matrix(0.655738,0,0,0.655738,1015.606557,33.737705)">
          <circle
            className="sidebar-action-badge-circle"
            cx="2678.5"
            cy="128.5"
            r="30.5"
            strokeWidth="4.07"
          />
        </g>
        <g transform="matrix(1.05,0,0,1.05,-176,-7.45)">
          <g transform="matrix(1.142857,0,0,1.25,2206.857143,-269.75)">
            <path
              className="sidebar-action-badge-stroke"
              d="M528.624,303L533,307.034L533,316.933C533,318.074 531.987,319 530.739,319L521.261,319C520.013,319 519,318.074 519,316.933L519,305.067C519,303.926 520.013,303 521.261,303L528.624,303Z"
              fill="none"
              strokeWidth="1.59"
              strokeLinejoin="miter"
              strokeMiterlimit="1"
            />
          </g>
          <g>
            <g transform="matrix(1,0,0,1,2242,-193)">
              <path
                className="sidebar-action-badge-stroke"
                d="M566.108,317.78L566.108,312.189"
                fill="none"
                strokeWidth="1.9"
                strokeLinecap="square"
                strokeLinejoin="miter"
                strokeMiterlimit="1"
              />
            </g>
            <g transform="matrix(1,0,0,1,2242,-193)">
              <path
                className="sidebar-action-badge-stroke"
                d="M563.039,315.022L568.913,315.022"
                fill="none"
                strokeWidth="1.9"
                strokeLinecap="square"
                strokeLinejoin="miter"
                strokeMiterlimit="1"
              />
            </g>
          </g>
          <g transform="matrix(1,0,0,1,2242,-193)">
            <path
              className="sidebar-action-badge-stroke"
              d="M574,308L568.969,308C568.434,308 568,307.566 568,307.031L568,302"
              fill="none"
              strokeWidth="1.9"
              strokeLinejoin="miter"
              strokeMiterlimit="1"
            />
          </g>
        </g>
      </g>
    </svg>
  );
}

function NewFolderBadgeIcon() {
  return (
    <svg className="sidebar-action-svg" viewBox="0 0 44 44" aria-hidden="true">
      <g transform="matrix(1,0,0,1,-604,-290)">
        <g transform="matrix(0.655738,0,0,0.655738,-1130.393443,227.737705)">
          <circle
            className="sidebar-action-badge-circle"
            cx="2678.5"
            cy="128.5"
            r="30.5"
            strokeWidth="4.07"
          />
        </g>
        <g transform="matrix(1.05,0,0,1,-30.8,0)">
          <path
            className="sidebar-action-badge-stroke"
            d="M616,316.5L616,303.75C616,303.336 616.336,303 616.75,303L623.25,303C623.664,303 624,303.336 624,303.75L624,306L632.5,306C634.432,306 636,307.568 636,309.5L636,316.5C636,318.432 634.432,320 632.5,320L619.5,320C617.568,320 616,318.432 616,316.5Z"
            fill="none"
            strokeWidth="1.95"
            strokeLinecap="square"
            strokeMiterlimit="1"
          />
        </g>
        <g>
          <g transform="matrix(1.05,0,0,1.05,32.1,-18.1)">
            <path
              className="sidebar-action-badge-stroke"
              d="M565.64,318.17L565.607,312.485"
              fill="none"
              strokeWidth="1.9"
              strokeLinecap="square"
              strokeLinejoin="miter"
              strokeMiterlimit="1"
            />
          </g>
          <g transform="matrix(1.05,0,0,1.05,32.1,-18.1)">
            <path
              className="sidebar-action-badge-stroke"
              d="M562.76,315.337L568.475,315.332"
              fill="none"
              strokeWidth="1.9"
              strokeLinecap="square"
              strokeLinejoin="miter"
              strokeMiterlimit="1"
            />
          </g>
        </g>
      </g>
    </svg>
  );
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
  disabled = false,
  isDesktopApp = false,
  searchInputRef,
  loading,
  error,
  onToggleDir,
  onExpandDir,
  onZoomDir,
  onOpenFile,
  onOpenFileInNewTab,
  onCreateFile,
  onCreateFolder,
  onRenameFile,
  onMoveFile,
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
    if (disabled || !enableContentSearch || trimmed.length < 2) {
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
  }, [searchQuery, zoomedDir, enableContentSearch, disabled]);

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
              onMouseDown={(e) => {
                if (isDesktopApp && onOpenFileInNewTab && e.button === 1) {
                  e.preventDefault();
                }
              }}
              onAuxClick={(e) => {
                if (isDesktopApp && onOpenFileInNewTab && e.button === 1) {
                  e.preventDefault();
                  onOpenFileInNewTab(node.path);
                }
              }}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) {
                  if (isDesktopApp && onOpenFileInNewTab) {
                    onOpenFileInNewTab(node.path);
                  } else if (!isDesktopApp) {
                    window.open(fileUrl, '_blank', 'noopener');
                  }
                  return;
                }
                onOpenFile(node.path);
              }}
              title={node.path}
            >
              <span className="entry-name">{node.name}</span>
            </button>
            <div className="tree-row-actions">
              {isDesktopApp && onOpenFileInNewTab ? (
                <button
                  type="button"
                  className="row-icon-btn"
                  title="Öppna i ny flik"
                  aria-label={`Öppna ${node.name} i ny flik`}
                  onClick={() => onOpenFileInNewTab(node.path)}
                >
                  <ExternalLink size={13} strokeWidth={1.85} />
                </button>
              ) : !isDesktopApp ? (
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
              ) : null}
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
            className="sidebar-action-btn"
            disabled={disabled}
            title={
              disabled
                ? 'Välj en huvudmapp först'
                : zoomedDir
                  ? `Ny fil i ${zoomedName}`
                  : 'Ny fil i rotmappen'
            }
            aria-label={zoomedDir ? `Ny fil i ${zoomedName}` : 'Ny fil i rotmappen'}
            onClick={() => openCreateForm('file', rootCreateDir)}
          >
            <NewDocumentBadgeIcon />
          </button>
          <button
            type="button"
            className="sidebar-action-btn"
            disabled={disabled}
            title={
              disabled
                ? 'Välj en huvudmapp först'
                : zoomedDir
                  ? `Ny mapp i ${zoomedName}`
                  : 'Ny mapp i rotmappen'
            }
            aria-label={zoomedDir ? `Ny mapp i ${zoomedName}` : 'Ny mapp i rotmappen'}
            onClick={() => openCreateForm('folder', rootCreateDir)}
          >
            <NewFolderBadgeIcon />
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <input
          ref={searchInputRef}
          type="search"
          className="text-input search-input"
          disabled={disabled}
          placeholder={
            disabled
              ? 'Välj huvudmapp för att söka…'
              : zoomedDir
                ? `Sök i ${zoomedName}… (⌘K)`
                : 'Sök filer och mappar… (⌘K)'
          }
          value={disabled ? '' : searchQuery}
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

      {!disabled && createMode && (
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
        {disabled ? null : loading && files.length === 0 && dirs.length === 0 ? (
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
                            onMouseDown={(e) => {
                              if (item.type === 'file' && isDesktopApp && onOpenFileInNewTab && e.button === 1) {
                                e.preventDefault();
                              }
                            }}
                            onAuxClick={(e) => {
                              if (item.type === 'file' && isDesktopApp && onOpenFileInNewTab && e.button === 1) {
                                e.preventDefault();
                                onOpenFileInNewTab(item.path);
                              }
                            }}
                            onClick={(e) => {
                              if (item.type === 'file') {
                                if ((e.metaKey || e.ctrlKey) && isDesktopApp && onOpenFileInNewTab) {
                                  onOpenFileInNewTab(item.path);
                                } else {
                                  onOpenFile(item.path);
                                }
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
                              {isDesktopApp && onOpenFileInNewTab ? (
                                <button
                                  type="button"
                                  className="row-icon-btn"
                                  title="Öppna i ny flik"
                                  aria-label={`Öppna ${item.name} i ny flik`}
                                  onClick={() => onOpenFileInNewTab(item.path)}
                                >
                                  <ExternalLink size={13} strokeWidth={1.85} />
                                </button>
                              ) : !isDesktopApp ? (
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
                              ) : null}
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
                                  onMouseDown={(e) => {
                                    if (isDesktopApp && onOpenFileInNewTab && e.button === 1) {
                                      e.preventDefault();
                                    }
                                  }}
                                  onAuxClick={(e) => {
                                    if (isDesktopApp && onOpenFileInNewTab && e.button === 1) {
                                      e.preventDefault();
                                      onOpenFileInNewTab(hit.path, { line: firstLine, query: trimmed });
                                    }
                                  }}
                                  onClick={(e) => {
                                    if ((e.metaKey || e.ctrlKey) && isDesktopApp && onOpenFileInNewTab) {
                                      onOpenFileInNewTab(hit.path, { line: firstLine, query: trimmed });
                                    } else {
                                      onOpenFile(hit.path, { line: firstLine, query: trimmed });
                                    }
                                  }}
                                  title={hit.path}
                                >
                                  <span className="entry-name">{hit.name}</span>
                                  {parent && <span className="search-path">{parent}</span>}
                                </button>
                                <div className="tree-row-actions">
                                  {isDesktopApp && onOpenFileInNewTab ? (
                                    <button
                                      type="button"
                                      className="row-icon-btn"
                                      title="Öppna i ny flik"
                                      aria-label={`Öppna ${hit.name} i ny flik`}
                                      onClick={() =>
                                        onOpenFileInNewTab(hit.path, { line: firstLine, query: trimmed })
                                      }
                                    >
                                      <ExternalLink size={13} strokeWidth={1.85} />
                                    </button>
                                  ) : !isDesktopApp ? (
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
                                  ) : null}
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
                  const target = contextMenu.path;
                  setContextMenu(null);
                  if (isDesktopApp && onOpenFileInNewTab) {
                    onOpenFileInNewTab(target);
                  } else {
                    window.open(buildFileUrl(target), '_blank', 'noopener');
                  }
                }}
              >
                <span className="dropdown-item-left">
                  <ExternalLink size={14} strokeWidth={1.85} />
                  <span>Öppna i ny flik</span>
                </span>
              </button>
              {onRenameFile && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row"
                  onClick={() => {
                    const target = contextMenu.path;
                    setContextMenu(null);
                    onRenameFile(target);
                  }}
                >
                  <span className="dropdown-item-left">
                    <Pencil size={14} strokeWidth={1.85} />
                    <span>Döp om…</span>
                  </span>
                </button>
              )}
              {onMoveFile && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row"
                  onClick={() => {
                    const target = contextMenu.path;
                    setContextMenu(null);
                    onMoveFile(target);
                  }}
                >
                  <span className="dropdown-item-left">
                    <FolderInput size={14} strokeWidth={1.85} />
                    <span>Flytta till mapp…</span>
                  </span>
                </button>
              )}
              {onTrashFile && (
                <>
                  <div className="dropdown-separator" />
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
                </>
              )}
            </>
          )}
        </div>
      )}
    </aside>
  );
}
