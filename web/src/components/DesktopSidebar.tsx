import { translate, translateError } from '../i18n/translations';
import {
  KeyboardEvent,
  RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowSquareOut,
  ArrowsOutSimple,
  CaretDown,
  CaretRight,
  ClockCounterClockwise,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Folders,
  Kanban,
  MagnifyingGlass,
  MagnifyingGlassPlus,
  PencilSimple,
  Plus,
  ScribbleLoop,
  SquaresFour,
  Trash,
} from '@phosphor-icons/react';
import { ApiError, ContentSearchFileHit, searchContent } from '../api';
import type { CreateItemMode } from '../lib/folder-picker';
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
import { canOpenCardsFolder } from '../lib/cards';
import {
  isPathInSet,
  isSameOrInsideDirNormalized,
  samePath,
  stripDirPrefixNormalized,
} from '../lib/path-normalize';
import { canOpenTimelineFolder } from '../lib/timeline';
import { FileTypeIcon } from './FileTypeIcon';
import { IS_WINDOWS } from '../lib/platform';
import { FoveaLogo } from './FoveaLogo';

interface DesktopSidebarProps {
  tree: TreeNode[];
  dirs: string[];
  files: string[];
  kanbanDirs?: Set<string>;
  assetsDir?: string;
  activeTemplatesDir?: string;
  activeFilePath: string | null;
  activeBoardPath?: string | null;
  expandedDirs: Set<string>;
  zoomedDir: string | null;
  enableContextMenu: boolean;
  enableContentSearch?: boolean;
  enableBigSearch?: boolean;
  disabled?: boolean;
  isDesktopApp?: boolean;
  mainFolderName?: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  loading: boolean;
  error: string | null;
  onToggleDir: (dirPath: string) => void;
  onExpandDir: (dirPath: string) => void;
  onZoomDir: (dirPath: string | null) => void;
  onOpenFile: (filePath: string, target?: { line: number; query: string }) => void;
  onOpenFileInNewTab?: (filePath: string, target?: { line: number; query: string }) => void;
  onOpenBigSearch?: (opts?: { bridgeQuery?: string }) => void;
  onOpenCreate: (opts?: { mode?: CreateItemMode; contextDir?: string | null }) => void;
  onCreateSketch?: (contextDir: string | null) => void;
  onRenameFile?: (filePath: string) => void;
  onMoveFile?: (filePath: string) => void;
  onOpenInDefaultApp?: (filePath: string) => void;
  onRevealInFinder?: (filePath: string) => void;
  onTrashFile?: (filePath: string) => void;
  onDeleteEmptyFolder?: (dirPath: string) => void;
  onOpenKanbanBoard?: (dirPath: string) => void;
  onOpenTimelineView?: (dirPath: string) => void;
  onOpenCardsView?: (dirPath: string) => void;
  onConvertToKanban?: (dirPath: string) => void;
  onDeactivateKanban?: (dirPath: string) => void;
}

const IS_MAC_PLATFORM =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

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
  kanbanDirs,
  assetsDir = '',
  activeTemplatesDir = '',
  activeFilePath,
  activeBoardPath = null,
  expandedDirs,
  zoomedDir,
  enableContextMenu,
  enableContentSearch = false,
  enableBigSearch = false,
  disabled = false,
  isDesktopApp = false,
  mainFolderName,
  searchInputRef,
  loading,
  error,
  onToggleDir,
  onExpandDir,
  onZoomDir,
  onOpenFile,
  onOpenFileInNewTab,
  onOpenBigSearch,
  onOpenCreate,
  onCreateSketch,
  onRenameFile,
  onMoveFile,
  onOpenInDefaultApp,
  onRevealInFinder,
  onTrashFile,
  onDeleteEmptyFolder,
  onOpenKanbanBoard,
  onOpenTimelineView,
  onOpenCardsView,
  onConvertToKanban,
  onDeactivateKanban,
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
      zoomedDir ? (stripDirPrefixNormalized(fullPath, zoomedDir) ?? fullPath) : fullPath;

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
            translateError(err, translate('bigSearchModal.couldNotSearchFileContents')),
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
        if (isPathInSet(kanbanDirs, entry.path) && onOpenKanbanBoard) {
          onOpenKanbanBoard(entry.path);
        } else {
          onExpandDir(entry.path);
        }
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
        const isExpanded = isPathInSet(expandedDirs, node.path);
        const isKanban = isPathInSet(kanbanDirs, node.path);
        const isActiveBoard = isKanban && samePath(activeBoardPath, node.path);
        const appearsEmpty = !isKanban && (!node.children || node.children.length === 0);
        return (
          <li key={`dir:${node.path}`}>
            <div
              className={`tree-row ${isExpanded ? 'is-open-dir' : ''} ${isActiveBoard ? 'active' : ''}`}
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
              {isKanban && onOpenKanbanBoard ? (
                <>
                  <button
                    type="button"
                    className="tree-chevron-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleDir(node.path);
                    }}
                    aria-expanded={isExpanded}
                    aria-label={isExpanded ? translate('desktopSidebar.collapse', { value1: node.name }) : translate('desktopSidebar.expand', { value1: node.name })}
                    title={isExpanded ? translate('aiPromptBar.collapse') : translate('desktopSidebar.expand2')}
                  >
                    {isExpanded ? (
                      <CaretDown size={11} weight="bold" />
                    ) : (
                      <CaretRight size={11} weight="bold" />
                    )}
                  </button>
                  <button
                    type="button"
                    className="tree-row-main"
                    onClick={() => onOpenKanbanBoard(node.path)}
                    title={translate('desktopSidebar.openKanbanBoard', { value1: node.path })}
                  >
                    <Kanban
                      size={14}
                      weight={isActiveBoard ? 'duotone' : 'regular'}
                      className="tree-node-icon tree-kanban-icon"
                      aria-hidden="true"
                    />
                    <span className="entry-name">{node.name}</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="tree-row-main"
                  onClick={() => onToggleDir(node.path)}
                  aria-expanded={isExpanded}
                >
                  <span className="tree-chevron" aria-hidden="true">
                    {isExpanded ? (
                      <CaretDown size={11} weight="bold" />
                    ) : (
                      <CaretRight size={11} weight="bold" />
                    )}
                  </span>
                  {isExpanded ? (
                    <FolderOpen size={14} weight="regular" className="tree-node-icon" aria-hidden="true" />
                  ) : (
                    <Folder size={14} weight="regular" className="tree-node-icon" aria-hidden="true" />
                  )}
                  <span className="entry-name" title={node.path}>
                    {node.name}
                  </span>
                </button>
              )}
              <div className="tree-row-actions">
                <button
                  type="button"
                  className="row-icon-btn"
                  title={`Skapa i ${node.name}`}
                  aria-label={`Skapa i ${node.name}`}
                  onClick={() => onOpenCreate({ mode: 'file', contextDir: node.path })}
                >
                  <Plus size={14} weight="regular" />
                </button>
              </div>
            </div>
            {isExpanded && node.children && node.children.length > 0 && (
              <ul className="tree-list">{renderTreeNodes(node.children, depth + 1)}</ul>
            )}
          </li>
        );
      }

      const isActive = samePath(activeFilePath, node.path);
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
              <FileTypeIcon
                fileName={node.name}
                size={14}
                isActive={isActive}
                className="tree-node-icon"
              />
              <span className="entry-name">{node.name}</span>
            </button>
            <div className="tree-row-actions">
              {isDesktopApp && onOpenFileInNewTab ? (
                <button
                  type="button"
                  className="row-icon-btn"
                  title={translate('bigSearchModal.openInNewTab')}
                  aria-label={translate('bigSearchModal.openInANewTab', { value1: node.name })}
                  onClick={() => onOpenFileInNewTab(node.path)}
                >
                  <ArrowSquareOut size={13} weight="regular" />
                </button>
              ) : !isDesktopApp ? (
                <a
                  href={fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="row-icon-btn"
                  title={translate('bigSearchModal.openInNewTab')}
                  aria-label={translate('bigSearchModal.openInANewTab', { value1: node.name })}
                >
                  <ArrowSquareOut size={13} weight="regular" />
                </a>
              ) : null}
            </div>
          </div>
        </li>
      );
    });
  };

  const zoomedName = zoomedDir ? getBaseName(zoomedDir) : '';
  const canOpenTimeline = (path: string) =>
    Boolean(onOpenTimelineView && canOpenTimelineFolder(path, assetsDir, activeTemplatesDir));
  const shortcutLabel = IS_MAC_PLATFORM ? '⌘K' : 'Ctrl K';

  return (
    <aside className="sidebar" aria-label={translate('bigSearchModal.filesAndFolders')}>
      <div className="sidebar-header">
        <div className="sidebar-brand-group">
          <FoveaLogo size="icon" />
          {isDesktopApp && mainFolderName && (
            <span className="sidebar-folder-label" title={mainFolderName}>
              {mainFolderName}
            </span>
          )}
        </div>
        <div className="sidebar-header-actions">
          {enableBigSearch && onOpenBigSearch && (
            <button
              type="button"
              className="sm-icon-btn is-boxed"
              disabled={disabled}
              title={
                disabled
                  ? translate('desktopSidebar.selectAMainFolderFirst')
                  : IS_MAC_PLATFORM
                    ? translate('desktopSidebar.bigSearchF')
                    : translate('desktopSidebar.bigSearchCtrlShiftF')
              }
              aria-label={translate('bigSearchModal.bigSearch')}
              onClick={() => onOpenBigSearch()}
            >
              <MagnifyingGlass size={15} weight="regular" />
            </button>
          )}
          <button
            type="button"
            className="sm-icon-btn is-boxed"
            disabled={disabled}
            title={
              disabled
                ? translate('desktopSidebar.selectAMainFolderFirst')
                : isDesktopApp
                  ? translate('desktopSidebar.createNewN')
                  : translate('desktopSidebar.createNew')
            }
            aria-label={translate('desktopSidebar.createAFileOrFolder')}
            onClick={() => onOpenCreate({ mode: 'file', contextDir: null })}
          >
            <Plus size={15} weight="regular" />
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <div className={`sidebar-search-box ${disabled ? 'is-disabled' : ''}`}>
          <MagnifyingGlass size={13} weight="regular" className="sidebar-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="search-input"
            disabled={disabled}
            placeholder={
              disabled
                ? translate('desktopSidebar.selectAMainFolderToSearch')
                : zoomedDir
                  ? translate('desktopSidebar.searchIn', { value1: zoomedName })
                  : translate('desktopSidebar.searchFilesAndFolders')
            }
            value={disabled ? '' : searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            aria-label={zoomedDir ? translate('desktopSidebar.searchIn2', { value1: zoomedName }) : translate('desktopSidebar.searchFilesAndFolders2')}
          />
          {!disabled && !searchQuery && (
            <kbd className="sidebar-search-kbd" aria-hidden="true">
              {shortcutLabel}
            </kbd>
          )}
        </div>
      </div>

      {enableBigSearch && onOpenBigSearch && !disabled && searchQuery.trim().length > 0 && (
        <div className="sidebar-big-search-bridge-wrap">
          <button
            type="button"
            className="sidebar-big-search-bridge"
            onClick={() => {
              const bridged = searchQuery.trim();
              setSearchQuery('');
              onOpenBigSearch({ bridgeQuery: bridged });
            }}
          >
            <ArrowsOutSimple size={13} weight="regular" aria-hidden="true" />
            <span>{translate('desktopSidebar.openInBigSearch')}</span>
          </button>
        </div>
      )}

      {zoomedDir && (
        <div className="sidebar-zoom-bar" role="group" aria-label={translate('toolbar.folderZoom')}>
          <button
            type="button"
            className="sidebar-zoom-name"
            disabled={!canOpenTimeline(zoomedDir)}
            title={canOpenTimeline(zoomedDir)
              ? translate('desktopSidebar.openTimelineFor', { name: zoomedName })
              : zoomedDir}
            onClick={() => onOpenTimelineView?.(zoomedDir)}
          >
            <FolderOpen size={13} weight="duotone" aria-hidden="true" />
            <span className="sidebar-zoom-name-text">{zoomedName}</span>
          </button>
          <button
            type="button"
            className="sidebar-zoom-reset"
            onClick={() => onZoomDir(null)}
          >
            {translate('desktopSidebar.showAll')}
          </button>
        </div>
      )}

      {error && <div className="error-inline">{error}</div>}

      <div className="sidebar-scroll">
        {disabled ? null : loading && files.length === 0 && dirs.length === 0 ? (
          <div className="empty-state">{translate('workspace.loading')}</div>
        ) : searchQuery.trim() ? (
          (() => {
            const trimmed = searchQuery.trim();
            const showContentSection = enableContentSearch && trimmed.length >= 2;
            const noAnyHits =
              searchResults.length === 0 &&
              (!showContentSection || (!contentLoading && contentHits.length === 0 && !contentError));

            if (noAnyHits) {
              return <div className="empty-state">{translate('desktopSidebar.noMatchesFor')}{trimmed}”.</div>;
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
                          } ${
                            (item.type === 'file' && samePath(activeFilePath, item.path)) ||
                            (item.type === 'dir' && isPathInSet(kanbanDirs, item.path) && samePath(activeBoardPath, item.path))
                              ? 'active'
                              : ''
                          }`}
                          onContextMenu={(e) => {
                            if (!enableContextMenu) return;
                            e.preventDefault();
                            if (item.type === 'dir') {
                              const isKanban = isPathInSet(kanbanDirs, item.path);
                              const appearsEmpty =
                                !isKanban &&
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
                                if (isPathInSet(kanbanDirs, item.path) && onOpenKanbanBoard) {
                                  onOpenKanbanBoard(item.path);
                                } else {
                                  onExpandDir(item.path);
                                }
                                setSearchQuery('');
                              }
                            }}
                          >
                            <span className="entry-name search-entry-name">
                              {item.type === 'dir' ? (
                                isPathInSet(kanbanDirs, item.path) ? (
                                  <Kanban size={13} weight="regular" className="tree-node-icon tree-kanban-icon" aria-hidden="true" />
                                ) : (
                                  <Folder size={13} weight="regular" className="tree-node-icon" aria-hidden="true" />
                                )
                              ) : (
                                <FileTypeIcon
                                  fileName={item.name}
                                  size={13}
                                  isActive={samePath(activeFilePath, item.path)}
                                  className="tree-node-icon"
                                />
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
                                  title={translate('bigSearchModal.openInNewTab')}
                                  aria-label={translate('bigSearchModal.openInANewTab', { value1: item.name })}
                                  onClick={() => onOpenFileInNewTab(item.path)}
                                >
                                  <ArrowSquareOut size={13} weight="regular" />
                                </button>
                              ) : !isDesktopApp ? (
                                <a
                                  href={buildFileUrl(item.path)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="row-icon-btn"
                                  title={translate('bigSearchModal.openInNewTab')}
                                  aria-label={translate('bigSearchModal.openInANewTab', { value1: item.name })}
                                >
                                  <ArrowSquareOut size={13} weight="regular" />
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
                      <span>{translate('bigSearchModal.inContents')}</span>
                      {contentLoading && <span className="content-search-loading">{translate('bigSearchModal.searching')}</span>}
                    </div>

                    {contentError && <div className="error-inline">{contentError}</div>}

                    {!contentLoading && !contentError && contentHits.length === 0 && (
                      <div className="content-search-empty">{translate('desktopSidebar.noMatchesInFileContents')}</div>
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
                                  samePath(activeFilePath, hit.path) ? 'active' : ''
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
                                  <FileTypeIcon
                                    fileName={hit.name}
                                    size={13}
                                    isActive={samePath(activeFilePath, hit.path)}
                                    className="tree-node-icon"
                                  />
                                  <span className="entry-name">{hit.name}</span>
                                  {parent && <span className="search-path">{parent}</span>}
                                </button>
                                <div className="tree-row-actions">
                                  {isDesktopApp && onOpenFileInNewTab ? (
                                    <button
                                      type="button"
                                      className="row-icon-btn"
                                      title={translate('bigSearchModal.openInNewTab')}
                                      aria-label={translate('bigSearchModal.openInANewTab', { value1: hit.name })}
                                      onClick={() =>
                                        onOpenFileInNewTab(hit.path, { line: firstLine, query: trimmed })
                                      }
                                    >
                                      <ArrowSquareOut size={13} weight="regular" />
                                    </button>
                                  ) : !isDesktopApp ? (
                                    <a
                                      href={buildFileUrl(hit.path)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="row-icon-btn"
                                      title={translate('bigSearchModal.openInNewTab')}
                                      aria-label={translate('bigSearchModal.openInANewTab', { value1: hit.name })}
                                    >
                                      <ArrowSquareOut size={13} weight="regular" />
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
                                    + {extraMatches} {translate('bigSearchModal.moreMatches')}</div>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {contentTruncated && (
                      <div className="content-search-truncated">
                        {translate('bigSearchModal.showingTheFirst50FilesKeep')}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()
        ) : visibleTree.length === 0 ? (
          <div className="empty-state">
            {zoomedDir ? translate('desktopSidebar.emptyFolder') : translate('desktopSidebar.emptyFolderCreateAFileTo')}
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
          aria-label={translate('desktopSidebar.optionsFor', { value1: getBaseName(contextMenu.path) })}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
        >
          <div className="sidebar-context-header" title={contextMenu.path}>
            {getBaseName(contextMenu.path)}
          </div>
          <div className="dropdown-separator" />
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
                  <MagnifyingGlassPlus size={15} weight="regular" />
                  <span>{translate('desktopSidebar.zoomIntoFolder')}</span>
                </span>
              </button>
              {canOpenTimeline(contextMenu.path) && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenTimelineView?.(contextMenu.path);
                  }}
                >
                  <span className="dropdown-item-left">
                    <ClockCounterClockwise size={15} aria-hidden="true" />
                    <span>{translate('desktopSidebar.showTimelineView')}</span>
                  </span>
                </button>
              )}
              {onOpenCardsView && canOpenCardsFolder(contextMenu.path, assetsDir, activeTemplatesDir) && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row"
                  onClick={() => {
                    setContextMenu(null);
                    onOpenCardsView(contextMenu.path);
                  }}
                >
                  <span className="dropdown-item-left">
                    <SquaresFour size={15} aria-hidden="true" />
                    <span>{translate('desktopSidebar.showCardsView')}</span>
                  </span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                className="dropdown-item dropdown-item-row"
                onClick={() => {
                  const target = contextMenu.path;
                  setContextMenu(null);
                  onOpenCreate({ mode: 'file', contextDir: target });
                }}
              >
                <span className="dropdown-item-left">
                  <FilePlus size={15} weight="regular" />
                  <span>{translate('createItemModal.newFile')}</span>
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="dropdown-item dropdown-item-row"
                onClick={() => {
                  const target = contextMenu.path;
                  setContextMenu(null);
                  onOpenCreate({ mode: 'folder', contextDir: target });
                }}
              >
                <span className="dropdown-item-left">
                  <FolderPlus size={15} weight="regular" />
                  <span>{translate('createItemModal.newFolder')}</span>
                </span>
              </button>
              {onCreateSketch && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row"
                  onClick={() => {
                    const target = contextMenu.path;
                    setContextMenu(null);
                    onCreateSketch(target);
                  }}
                >
                  <span className="dropdown-item-left">
                    <ScribbleLoop size={15} weight="regular" />
                    <span>{translate('createItemModal.newSketch')}</span>
                  </span>
                </button>
              )}
              {(() => {
                const isKanban = isPathInSet(kanbanDirs, contextMenu.path);
                const normalizedAssets = assetsDir.trim().replace(/^\/+|\/+$/g, '');
                const insideAssets =
                  normalizedAssets.length > 0 &&
                  isSameOrInsideDirNormalized(contextMenu.path, normalizedAssets);

                if (isKanban) {
                  return (
                    <>
                      <div className="dropdown-separator" />
                      {onOpenKanbanBoard && (
                        <button
                          type="button"
                          role="menuitem"
                          className="dropdown-item dropdown-item-row"
                          onClick={() => {
                            const target = contextMenu.path;
                            setContextMenu(null);
                            onOpenKanbanBoard(target);
                          }}
                        >
                          <span className="dropdown-item-left">
                            <Kanban size={15} weight="regular" />
                            <span>{translate('desktopSidebar.openKanbanBoard2')}</span>
                          </span>
                        </button>
                      )}
                      {onDeactivateKanban && (
                        <button
                          type="button"
                          role="menuitem"
                          className="dropdown-item dropdown-item-row dropdown-item-danger"
                          onClick={() => {
                            const target = contextMenu.path;
                            setContextMenu(null);
                            onDeactivateKanban(target);
                          }}
                        >
                          <span className="dropdown-item-left">
                            <Kanban size={15} weight="regular" />
                            <span>{translate('workspace.disableKanbanBoard')}</span>
                          </span>
                        </button>
                      )}
                    </>
                  );
                }

                if (!insideAssets && onConvertToKanban) {
                  return (
                    <>
                      <div className="dropdown-separator" />
                      <button
                        type="button"
                        role="menuitem"
                        className="dropdown-item dropdown-item-row"
                        onClick={() => {
                          const target = contextMenu.path;
                          setContextMenu(null);
                          onConvertToKanban(target);
                        }}
                      >
                        <span className="dropdown-item-left">
                          <Kanban size={15} weight="regular" />
                          <span>{translate('desktopSidebar.convertToKanbanBoard')}</span>
                        </span>
                      </button>
                    </>
                  );
                }
                return null;
              })()}
              {contextMenu.isEmpty && !isPathInSet(kanbanDirs, contextMenu.path) && onDeleteEmptyFolder && (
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
                      <Trash size={15} weight="regular" />
                      <span>{translate('desktopSidebar.deleteEmptyFolder')}</span>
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
                  <ArrowSquareOut size={15} weight="regular" />
                  <span>{translate('bigSearchModal.openInNewTab')}</span>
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
                    <PencilSimple size={15} weight="regular" />
                    <span>{translate('desktopSidebar.rename')}</span>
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
                    <Folders size={15} weight="regular" />
                    <span>{translate('desktopSidebar.moveToFolder')}</span>
                  </span>
                </button>
              )}
              {isDesktopApp && onOpenInDefaultApp && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row"
                  onClick={() => {
                    const target = contextMenu.path;
                    setContextMenu(null);
                    onOpenInDefaultApp(target);
                  }}
                >
                  <span className="dropdown-item-left">
                    <ArrowSquareOut size={15} weight="regular" />
                    <span>{translate('workspace.openInDefaultApp')}</span>
                  </span>
                </button>
              )}
              {isDesktopApp && onRevealInFinder && (
                <button
                  type="button"
                  role="menuitem"
                  className="dropdown-item dropdown-item-row"
                  onClick={() => {
                    const target = contextMenu.path;
                    setContextMenu(null);
                    onRevealInFinder(target);
                  }}
                >
                  <span className="dropdown-item-left">
                    <FolderOpen size={15} weight="regular" />
                    <span>{translate(IS_WINDOWS ? 'desktopSidebar.revealInExplorer' : 'desktopSidebar.revealInFinder')}</span>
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
                      <Trash size={15} weight="regular" />
                      <span>{translate('desktopSidebar.moveToTrash')}</span>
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
