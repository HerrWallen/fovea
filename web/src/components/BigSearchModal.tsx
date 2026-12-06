import { translate, translateError } from '../i18n/translations';
import {
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowSquareOut,
  ClockCounterClockwise,
  Folder,
  FolderOpen,
  MagnifyingGlass,
  X,
} from '@phosphor-icons/react';
import { ApiError, ContentSearchFileHit, searchContent } from '../api';
import { FileTypeIcon } from './FileTypeIcon';
import {
  BIG_SEARCH_CONTEXT_CHARS,
  BIG_SEARCH_DEBOUNCE_MS,
  BIG_SEARCH_MAX_SNIPPETS,
  type BigSearchScopeMode,
  type BigSearchSelection,
  buildBigSearchLeftItems,
  createInitialBigSearchSelection,
  flattenContentHits,
  getEffectiveSearchDir,
  isZoomDirAvailable,
  reconcileBigSearchSelection,
  resolveBigSearchEnterTarget,
  stepBigSearchSelection,
  switchBigSearchColumn,
} from '../lib/big-search';
import {
  buildFileUrl,
  formatZoomSearchParent,
  getBaseName,
} from '../lib/storage';

export interface BigSearchOpenResult {
  ok: boolean;
  error?: string;
}

export interface BigSearchModalProps {
  initialQuery: string;
  initialSelectAll: boolean;
  initialScopeMode: BigSearchScopeMode;
  focusTrigger: number;
  dirs: string[];
  files: string[];
  recentFiles: string[];
  activeFilePath: string | null;
  zoomedDir: string | null;
  isDesktopApp: boolean;
  mainFolderName?: string;
  onSessionChange: (query: string, scopeMode: BigSearchScopeMode) => void;
  onOpenFile: (
    filePath: string,
    target?: { line: number; query: string },
  ) => Promise<BigSearchOpenResult>;
  onOpenFileInNewTab: (
    filePath: string,
    target?: { line: number; query: string },
  ) => Promise<BigSearchOpenResult>;
  onOpenFolder: (dirPath: string) => void;
  onClose: (reason?: 'dismiss' | 'opened') => void;
}

const IS_MAC_PLATFORM =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

/**
 * Suppresses any trailing keypress / beforeinput / key-repeat events from the same
 * Enter keystroke that just closed Storsök and focused the editor, until keyup.
 */
function suppressStrayEnterUntilKeyUp(): void {
  if (typeof window === 'undefined') return;
  let cleaned = false;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keypress', onKeyPress, true);
    window.removeEventListener('beforeinput', onBeforeInput, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', cleanup);
    window.clearTimeout(fallbackTimer);
  };

  const onKeyDown = (ev: globalThis.KeyboardEvent) => {
    if (ev.key === 'Enter' && ev.repeat) {
      ev.preventDefault();
      ev.stopPropagation();
    } else if (ev.key !== 'Enter') {
      cleanup();
    }
  };

  const onKeyPress = (ev: globalThis.KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.charCode === 13) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  const onBeforeInput = (ev: Event) => {
    const inputEv = ev as InputEvent;
    if (
      inputEv.inputType === 'insertParagraph' ||
      inputEv.inputType === 'insertLineBreak'
    ) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };

  const onKeyUp = (ev: globalThis.KeyboardEvent) => {
    if (ev.key === 'Enter') {
      cleanup();
    }
  };

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keypress', onKeyPress, true);
  window.addEventListener('beforeinput', onBeforeInput, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', cleanup);
  const fallbackTimer = window.setTimeout(cleanup, 350);
}

export function BigSearchModal({
  initialQuery,
  initialSelectAll,
  initialScopeMode,
  focusTrigger,
  dirs,
  files,
  recentFiles,
  activeFilePath,
  zoomedDir,
  isDesktopApp,
  mainFolderName,
  onSessionChange,
  onOpenFile,
  onOpenFileInNewTab,
  onOpenFolder,
  onClose,
}: BigSearchModalProps) {
  const [query, setQuery] = useState(initialQuery);
  const [scopeMode, setScopeMode] = useState<BigSearchScopeMode>(initialScopeMode);
  const [contentHits, setContentHits] = useState<ContentSearchFileHit[]>([]);
  const [contentLoadedKey, setContentLoadedKey] = useState<string>('');
  const [contentTruncated, setContentTruncated] = useState(false);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const openLockRef = useRef(false);
  const pendingOpenTimerRef = useRef<number | null>(null);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const isFirstSearchRunRef = useRef(true);
  const prevScopeRef = useRef<BigSearchScopeMode>(initialScopeMode);

  const zoomAvailable = useMemo(
    () => isZoomDirAvailable(zoomedDir, dirs),
    [zoomedDir, dirs],
  );

  const activeDir = useMemo(
    () => getEffectiveSearchDir(zoomedDir, scopeMode, dirs),
    [zoomedDir, scopeMode, dirs],
  );

  const zoomedName = zoomedDir ? getBaseName(zoomedDir) : '';
  const allScopeLabel =
    isDesktopApp && mainFolderName ? translate('bigSearchModal.entireFolder', { folder: mainFolderName }) : translate('bigSearchModal.entireMainFolder');

  const trimmedQuery = query.trim();
  const currentSearchKey = `${activeDir ?? ''}::${trimmedQuery}`;
  const isContentFresh = contentLoadedKey === currentSearchKey;

  const leftItems = useMemo(
    () =>
      buildBigSearchLeftItems({
        query,
        dirs,
        files,
        recentFiles,
        activeDir,
      }),
    [query, dirs, files, recentFiles, activeDir],
  );

  const visibleContentHits = isContentFresh ? contentHits : [];

  const rightItems = useMemo(
    () => flattenContentHits(visibleContentHits, activeDir, trimmedQuery),
    [visibleContentHits, activeDir, trimmedQuery],
  );

  const [selection, setSelection] = useState<BigSearchSelection>(() =>
    createInitialBigSearchSelection(leftItems.length, 0),
  );

  // Sync latest query & scope back to parent session memory
  useEffect(() => {
    onSessionChange(query, scopeMode);
  }, [query, scopeMode, onSessionChange]);

  // Autofocus input on mount (selecting text when prefilled from editor selection or session memory)
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (initialSelectAll && initialQuery) {
      input.select();
    } else {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      if (pendingOpenTimerRef.current !== null) {
        window.clearTimeout(pendingOpenTimerRef.current);
        pendingOpenTimerRef.current = null;
      }
    };
  }, []);

  // Re-focus and select input when Cmd/Ctrl+Shift+F is pressed while already open
  useEffect(() => {
    if (focusTrigger === 0) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusTrigger]);

  // If zoomedDir disappears on disk while open, silently fall back to 'all'
  useEffect(() => {
    if (scopeMode === 'zoom' && !zoomAvailable) {
      setScopeMode('all');
    }
  }, [scopeMode, zoomAvailable]);

  // Reset userNavigated & pointer tracking when query or activeDir changes so fresh search auto-picks cleanly
  useEffect(() => {
    lastPointerPosRef.current = null;
    setSelection(createInitialBigSearchSelection(leftItems.length, 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimmedQuery, activeDir]);

  // Reconcile selection when leftItems or async rightItems update
  useEffect(() => {
    setSelection((prev) => reconcileBigSearchSelection(prev, leftItems.length, rightItems.length));
  }, [leftItems.length, rightItems.length]);

  // Debounced content search against /api/search with AbortController
  useEffect(() => {
    if (trimmedQuery.length < 2) {
      setContentHits([]);
      setContentLoadedKey('');
      setContentTruncated(false);
      setContentLoading(false);
      setContentError(null);
      isFirstSearchRunRef.current = false;
      prevScopeRef.current = scopeMode;
      return;
    }

    const controller = new AbortController();
    const scopeChanged = prevScopeRef.current !== scopeMode;
    const isImmediate = isFirstSearchRunRef.current || scopeChanged;
    isFirstSearchRunRef.current = false;
    prevScopeRef.current = scopeMode;

    if (scopeChanged) {
      setContentHits([]);
      setContentLoadedKey('');
      setContentTruncated(false);
    }

    setContentLoading(true);
    setContentError(null);
    const requestKey = `${activeDir ?? ''}::${trimmedQuery}`;

    const run = () => {
      searchContent(trimmedQuery, activeDir ?? undefined, controller.signal, {
        maxSnippets: BIG_SEARCH_MAX_SNIPPETS,
        contextChars: BIG_SEARCH_CONTEXT_CHARS,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setContentHits(res.hits);
          setContentLoadedKey(requestKey);
          setContentTruncated(res.truncated);
          setContentLoading(false);
        })
        .catch((err) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setContentHits([]);
          setContentLoadedKey(requestKey);
          setContentTruncated(false);
          setContentLoading(false);
          setContentError(
            translateError(err, translate('bigSearchModal.couldNotSearchFileContents')),
          );
        });
    };

    if (isImmediate) {
      run();
      return () => {
        controller.abort();
      };
    }

    const timer = window.setTimeout(run, BIG_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmedQuery, activeDir, scopeMode]);

  const activeDescendantId = useMemo(() => {
    if (selection.index < 0) return undefined;
    if (selection.column === 'left' && selection.index < leftItems.length) {
      return `big-search-left-${selection.index}`;
    }
    if (selection.column === 'right' && selection.index < rightItems.length) {
      return `big-search-right-${selection.index}`;
    }
    return undefined;
  }, [selection, leftItems.length, rightItems.length]);

  // Keep active virtual item scrolled into view inside its own column
  useEffect(() => {
    if (!activeDescendantId) return;
    const el = document.getElementById(activeDescendantId);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeDescendantId]);

  const executeOpenFile = useCallback(
    async (
      filePath: string,
      target: { line: number; query: string } | undefined,
      inNewTab: boolean,
    ) => {
      if (openLockRef.current) return;
      openLockRef.current = true;
      setActionError(null);
      try {
        const result = inNewTab
          ? await onOpenFileInNewTab(filePath, target)
          : await onOpenFile(filePath, target);
        if (result.ok) {
          onClose('opened');
        } else {
          setActionError(result.error || translate('workspace.couldNotOpenTheFile'));
          inputRef.current?.focus();
        }
      } catch (err) {
        setActionError(translateError(err, translate('workspace.couldNotOpenTheFile')));
        inputRef.current?.focus();
      } finally {
        openLockRef.current = false;
      }
    },
    [onOpenFile, onOpenFileInNewTab, onClose],
  );

  const executeOpenFolder = useCallback(
    (dirPath: string) => {
      if (openLockRef.current) return;
      openLockRef.current = true;
      setActionError(null);
      try {
        onOpenFolder(dirPath);
      } finally {
        openLockRef.current = false;
      }
    },
    [onOpenFolder],
  );

  const handleScopeSelect = useCallback((next: BigSearchScopeMode) => {
    setScopeMode(next);
    setActionError(null);
    inputRef.current?.focus();
  }, []);

  const handleRowPointerMove = useCallback(
    (column: 'left' | 'right', index: number, clientX: number, clientY: number) => {
      const prevPos = lastPointerPosRef.current;
      lastPointerPosRef.current = { x: clientX, y: clientY };
      if (!prevPos || (prevPos.x === clientX && prevPos.y === clientY)) {
        return;
      }
      setSelection((prev) =>
        prev.column === column && prev.index === index
          ? prev
          : { column, index, userNavigated: true },
      );
    },
    [],
  );

  const handleModalKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose('dismiss');
        return;
      }

      if (e.altKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyZ' && zoomAvailable) {
        e.preventDefault();
        e.stopPropagation();
        handleScopeSelect(scopeMode === 'zoom' ? 'all' : 'zoom');
        return;
      }

      if (e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        setSelection((prev) =>
          switchBigSearchColumn(prev, leftItems.length, rightItems.length),
        );
        inputRef.current?.focus();
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelection((prev) =>
          stepBigSearchSelection(prev, 1, leftItems.length, rightItems.length),
        );
        inputRef.current?.focus();
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelection((prev) =>
          stepBigSearchSelection(prev, -1, leftItems.length, rightItems.length),
        );
        inputRef.current?.focus();
        return;
      }

      if (e.key === 'Enter') {
        // Allow clicking explicit buttons (clear/close/scope toggle) with Enter when focused on them
        if (
          document.activeElement &&
          document.activeElement !== inputRef.current &&
          document.activeElement.tagName === 'BUTTON'
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat || openLockRef.current || pendingOpenTimerRef.current !== null) return;
        const target = resolveBigSearchEnterTarget(selection, leftItems, rightItems);
        if (!target) return;

        const openInNew = e.metaKey || e.ctrlKey;
        const runAction = () => {
          pendingOpenTimerRef.current = null;
          if (target.side === 'left') {
            if (target.item.kind === 'dir') {
              executeOpenFolder(target.item.path);
            } else {
              void executeOpenFile(target.item.path, undefined, openInNew);
            }
          } else {
            void executeOpenFile(
              target.item.path,
              { line: target.item.line, query: target.item.query },
              openInNew,
            );
          }
        };

        // For web Cmd/Ctrl+Enter opening a new browser tab, run synchronously inside the
        // user gesture so popup blockers allow it; otherwise suppress any trailing Enter
        // keypress/beforeinput until keyup and defer past the current event dispatch.
        if (openInNew && !isDesktopApp) {
          runAction();
        } else {
          suppressStrayEnterUntilKeyUp();
          inputRef.current?.blur();
          pendingOpenTimerRef.current = window.setTimeout(runAction, 0);
        }
      }
    },
    [
      isDesktopApp,
      zoomAvailable,
      scopeMode,
      handleScopeSelect,
      onClose,
      leftItems,
      rightItems,
      selection,
      executeOpenFile,
      executeOpenFolder,
    ],
  );

  const newTabModifierHint = IS_MAC_PLATFORM ? '⌘-klick' : 'Ctrl-klick';
  const scopeToggleShortcutHint = IS_MAC_PLATFORM ? '⌥Z' : 'Alt+Z';

  let rightSnippetCursor = 0;

  return (
    <div
      className="modal-backdrop big-search-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('bigSearchModal.bigSearch')}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose('dismiss');
        }
      }}
      onKeyDown={handleModalKeyDown}
    >
      <div className="modal-card big-search-card">
        <div className="big-search-header">
          <div className="big-search-input-row">
            <MagnifyingGlass
              size={17}
              weight="regular"
              className="big-search-input-icon"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="text"
              className="big-search-input"
              role="combobox"
              aria-expanded="true"
              aria-controls="big-search-results"
              aria-activedescendant={activeDescendantId}
              aria-label={activeDir ? translate('bigSearchModal.bigSearchIn', { value1: zoomedName }) : translate('bigSearchModal.bigSearch')}
              placeholder={
                activeDir
                  ? translate('bigSearchModal.searchFilesFoldersAndContentsIn', { value1: zoomedName })
                  : translate('bigSearchModal.searchFilesFoldersAndContents')
              }
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActionError(null);
              }}
              spellCheck={false}
              autoComplete="off"
            />
            {query.length > 0 && (
              <button
                type="button"
                className="big-search-clear-btn"
                title={translate('bigSearchModal.clearSearch')}
                aria-label={translate('bigSearchModal.clearSearch')}
                onClick={() => {
                  setQuery('');
                  setActionError(null);
                  inputRef.current?.focus();
                }}
              >
                {translate('aiPromptBar.clear')}
              </button>
            )}
            <span className="big-search-header-divider" aria-hidden="true" />
            <button
              type="button"
              className="big-search-close-btn"
              title={translate('aiPromptBar.closeEsc')}
              aria-label={translate('bigSearchModal.closeBigSearch')}
              onClick={() => onClose('dismiss')}
            >
              <X size={16} weight="regular" />
            </button>
          </div>

          {zoomAvailable && zoomedDir && (
            <div className="big-search-scope-bar">
              <span className="big-search-scope-label">{translate('bigSearchModal.searchScope')}</span>
              <div
                className="big-search-scope-toggle"
                role="group"
                aria-label={translate('bigSearchModal.chooseSearchScope')}
              >
                <button
                  type="button"
                  className={`big-search-scope-btn ${scopeMode === 'zoom' ? 'is-active' : ''}`}
                  aria-pressed={scopeMode === 'zoom'}
                  title={translate('bigSearchModal.searchIn', { value1: zoomedDir, value2: scopeToggleShortcutHint })}
                  onClick={() => handleScopeSelect('zoom')}
                >
                  <FolderOpen size={13} weight="duotone" aria-hidden="true" />
                  <span>{zoomedName}</span>
                </button>
                <button
                  type="button"
                  className={`big-search-scope-btn ${scopeMode === 'all' ? 'is-active' : ''}`}
                  aria-pressed={scopeMode === 'all'}
                  title={translate('bigSearchModal.switchSearchScope', { value1: scopeToggleShortcutHint })}
                  onClick={() => handleScopeSelect('all')}
                >
                  <span>{allScopeLabel}</span>
                </button>
              </div>
              <kbd className="big-search-scope-kbd" aria-hidden="true">
                {scopeToggleShortcutHint}
              </kbd>
            </div>
          )}

          {actionError && (
            <div className="big-search-action-error" role="alert">
              {actionError}
            </div>
          )}
        </div>

        <div id="big-search-results" className="big-search-columns">
          {/* Left column: Files & folders (or Recently opened when query is empty) */}
          <section
            className={`big-search-col big-search-col-left ${
              selection.column === 'left' ? 'is-active-col' : ''
            }`}
            aria-label={trimmedQuery ? translate('bigSearchModal.filesAndFolders') : translate('bigSearchModal.recentlyOpenedFiles')}
          >
            <div className="big-search-col-header">
              <span className="big-search-col-title">
                {trimmedQuery ? (
                  translate('bigSearchModal.filesAndFolders')
                ) : (
                  <>
                    <ClockCounterClockwise size={13} weight="regular" aria-hidden="true" />
                    <span>{translate('bigSearchModal.recentlyOpenedFiles')}</span>
                  </>
                )}
              </span>
              {leftItems.length > 0 && (
                <span className="big-search-col-count">{leftItems.length}</span>
              )}
            </div>

            <div className="big-search-col-scroll" role="listbox" aria-label={translate('bigSearchModal.filesAndFolders')}>
              {leftItems.length === 0 ? (
                <div className="big-search-empty">
                  {trimmedQuery
                    ? translate('bigSearchModal.noFilesOrFoldersMatch', { value1: trimmedQuery })
                    : activeDir
                      ? translate('bigSearchModal.noRecentlyOpenedFilesIn', { value1: zoomedName })
                      : translate('bigSearchModal.noRecentlyOpenedFilesYet')}
                </div>
              ) : (
                <ul className="big-search-list">
                  {leftItems.map((item, idx) => {
                    const isSelected =
                      selection.column === 'left' && selection.index === idx;
                    const isActiveDoc =
                      item.kind !== 'dir' && activeFilePath === item.path;

                    return (
                      <li key={`${item.kind}:${item.path}`}>
                        <div
                          id={`big-search-left-${idx}`}
                          role="option"
                          aria-selected={isSelected}
                          className={`big-search-row ${isSelected ? 'is-selected' : ''} ${
                            isActiveDoc ? 'is-active-doc' : ''
                          }`}
                          onMouseMove={(e) =>
                            handleRowPointerMove('left', idx, e.clientX, e.clientY)
                          }
                        >
                          <button
                            type="button"
                            className="big-search-row-main"
                            tabIndex={-1}
                            title={item.path}
                            onMouseDown={(e) => {
                              if (item.kind !== 'dir' && e.button === 1) {
                                e.preventDefault();
                              }
                            }}
                            onAuxClick={(e) => {
                              if (item.kind !== 'dir' && e.button === 1) {
                                e.preventDefault();
                                void executeOpenFile(item.path, undefined, true);
                              }
                            }}
                            onClick={(e) => {
                              if (item.kind === 'dir') {
                                executeOpenFolder(item.path);
                              } else {
                                void executeOpenFile(
                                  item.path,
                                  undefined,
                                  e.metaKey || e.ctrlKey,
                                );
                              }
                            }}
                          >
                            <span className="big-search-row-icon" aria-hidden="true">
                              {item.kind === 'dir' ? (
                                <Folder size={15} weight="regular" />
                              ) : (
                                <FileTypeIcon
                                  fileName={item.name}
                                  size={15}
                                  isActive={isActiveDoc}
                                />
                              )}
                            </span>
                            <span className="big-search-row-text">
                              <span className="big-search-row-name">{item.name}</span>
                              {item.parent && (
                                <span className="big-search-row-parent">{item.parent}</span>
                              )}
                            </span>
                          </button>

                          {item.kind !== 'dir' && (
                            <div className="big-search-row-actions">
                              {isDesktopApp ? (
                                <button
                                  type="button"
                                  className="row-icon-btn"
                                  tabIndex={-1}
                                  title={translate('bigSearchModal.openInNewTab')}
                                  aria-label={translate('bigSearchModal.openInANewTab', { value1: item.name })}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void executeOpenFile(item.path, undefined, true);
                                  }}
                                >
                                  <ArrowSquareOut size={14} weight="regular" />
                                </button>
                              ) : (
                                <a
                                  href={buildFileUrl(item.path)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="row-icon-btn"
                                  tabIndex={-1}
                                  title={translate('bigSearchModal.openInNewTab')}
                                  aria-label={translate('bigSearchModal.openInANewTab', { value1: item.name })}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onClose('opened');
                                  }}
                                >
                                  <ArrowSquareOut size={14} weight="regular" />
                                </a>
                              )}
                            </div>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          {/* Right column: Content search hits */}
          <section
            className={`big-search-col big-search-col-right ${
              selection.column === 'right' ? 'is-active-col' : ''
            }`}
            aria-label={translate('bigSearchModal.inContents')}
          >
            <div className="big-search-col-header">
              <span className="big-search-col-title">{translate('bigSearchModal.inContents')}</span>
              {trimmedQuery.length >= 2 && (
                <span className="big-search-col-count">
                  {contentLoading || !isContentFresh
                    ? translate('bigSearchModal.searching')
                    : visibleContentHits.length > 0
                      ? `${visibleContentHits.length} ${visibleContentHits.length === 1 ? 'fil' : 'filer'}`
                      : ''}
                </span>
              )}
            </div>

            <div className="big-search-col-scroll" role="listbox" aria-label={translate('bigSearchModal.contentMatches')}>
              {trimmedQuery.length < 2 ? (
                <div className="big-search-empty">
                  {translate('bigSearchModal.enterAtLeast2CharactersTo')}
                </div>
              ) : contentError && isContentFresh ? (
                <div className="big-search-error" role="alert">
                  {contentError}
                </div>
              ) : (contentLoading || !isContentFresh) && visibleContentHits.length === 0 ? (
                <div className="big-search-empty">{translate('bigSearchModal.searchingFileContents')}</div>
              ) : visibleContentHits.length === 0 ? (
                <div className="big-search-empty">
                  {translate('bigSearchModal.noContentMatchesFor')}{trimmedQuery}”.
                </div>
              ) : (
                <div className="big-search-content-groups">
                  {visibleContentHits.map((hit) => {
                    const parent = formatZoomSearchParent(hit.path, activeDir);
                    const extraMatches = hit.totalMatches - hit.snippets.length;
                    const firstLine = hit.snippets[0]?.line ?? 1;
                    const isActiveDoc = activeFilePath === hit.path;

                    return (
                      <div key={`hit:${hit.path}`} className="big-search-hit-group">
                        <div
                          className={`big-search-hit-header ${isActiveDoc ? 'is-active-doc' : ''}`}
                        >
                          <button
                            type="button"
                            className="big-search-hit-file-btn"
                            tabIndex={-1}
                            title={hit.path}
                            onMouseDown={(e) => {
                              if (e.button === 1) e.preventDefault();
                            }}
                            onAuxClick={(e) => {
                              if (e.button === 1) {
                                e.preventDefault();
                                void executeOpenFile(
                                  hit.path,
                                  { line: firstLine, query: trimmedQuery },
                                  true,
                                );
                              }
                            }}
                            onClick={(e) =>
                              void executeOpenFile(
                                hit.path,
                                { line: firstLine, query: trimmedQuery },
                                e.metaKey || e.ctrlKey,
                              )
                            }
                          >
                            <FileTypeIcon
                              fileName={hit.name}
                              size={14}
                              isActive={isActiveDoc}
                              className="big-search-row-icon"
                            />
                            <span className="big-search-hit-filename">{hit.name}</span>
                            {parent && (
                              <span className="big-search-hit-parent">{parent}</span>
                            )}
                          </button>
                          <div className="big-search-row-actions">
                            {isDesktopApp ? (
                              <button
                                type="button"
                                className="row-icon-btn"
                                tabIndex={-1}
                                title={translate('bigSearchModal.openInNewTab')}
                                aria-label={translate('bigSearchModal.openInANewTab', { value1: hit.name })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void executeOpenFile(
                                    hit.path,
                                    { line: firstLine, query: trimmedQuery },
                                    true,
                                  );
                                }}
                              >
                                <ArrowSquareOut size={14} weight="regular" />
                              </button>
                            ) : (
                              <a
                                href={buildFileUrl(hit.path)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="row-icon-btn"
                                tabIndex={-1}
                                title={translate('bigSearchModal.openInNewTab')}
                                aria-label={translate('bigSearchModal.openInANewTab', { value1: hit.name })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onClose('opened');
                                }}
                              >
                                <ArrowSquareOut size={14} weight="regular" />
                              </a>
                            )}
                          </div>
                        </div>

                        <div className="big-search-snippets">
                          {hit.snippets.map((snippet, sIdx) => {
                            const flatIdx = rightSnippetCursor++;
                            const isSelected =
                              selection.column === 'right' && selection.index === flatIdx;
                            const before = snippet.text.slice(0, snippet.matchStart);
                            const match = snippet.text.slice(
                              snippet.matchStart,
                              snippet.matchStart + snippet.matchLength,
                            );
                            const after = snippet.text.slice(
                              snippet.matchStart + snippet.matchLength,
                            );

                            return (
                              <div
                                key={`${hit.path}:${snippet.line}:${sIdx}`}
                                id={`big-search-right-${flatIdx}`}
                                role="option"
                                aria-selected={isSelected}
                                className={`big-search-snippet-row ${
                                  isSelected ? 'is-selected' : ''
                                }`}
                                onMouseMove={(e) =>
                                  handleRowPointerMove('right', flatIdx, e.clientX, e.clientY)
                                }
                              >
                                <button
                                  type="button"
                                  className="big-search-snippet-btn"
                                  tabIndex={-1}
                                  onMouseDown={(e) => {
                                    if (e.button === 1) e.preventDefault();
                                  }}
                                  onAuxClick={(e) => {
                                    if (e.button === 1) {
                                      e.preventDefault();
                                      void executeOpenFile(
                                        hit.path,
                                        { line: snippet.line, query: trimmedQuery },
                                        true,
                                      );
                                    }
                                  }}
                                  onClick={(e) =>
                                    void executeOpenFile(
                                      hit.path,
                                      { line: snippet.line, query: trimmedQuery },
                                      e.metaKey || e.ctrlKey,
                                    )
                                  }
                                >
                                  <span className="big-search-line-num">{snippet.line}</span>
                                  <span className="big-search-snippet-text">
                                    {before}
                                    <mark className="search-snippet-highlight">{match}</mark>
                                    {after}
                                  </span>
                                </button>
                                <div className="big-search-row-actions">
                                  {isDesktopApp ? (
                                    <button
                                      type="button"
                                      className="row-icon-btn"
                                      tabIndex={-1}
                                      title={translate('bigSearchModal.openInNewTab')}
                                      aria-label={translate('bigSearchModal.openAtLineInANew', { value1: hit.name, value2: snippet.line })}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void executeOpenFile(
                                          hit.path,
                                          { line: snippet.line, query: trimmedQuery },
                                          true,
                                        );
                                      }}
                                    >
                                      <ArrowSquareOut size={13} weight="regular" />
                                    </button>
                                  ) : (
                                    <a
                                      href={buildFileUrl(hit.path)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="row-icon-btn"
                                      tabIndex={-1}
                                      title={translate('bigSearchModal.openInNewTab')}
                                      aria-label={translate('bigSearchModal.openInANewTab', { value1: hit.name })}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onClose('opened');
                                      }}
                                    >
                                      <ArrowSquareOut size={13} weight="regular" />
                                    </a>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                          {extraMatches > 0 && (
                            <div className="big-search-hit-more">
                              + {extraMatches} {translate('bigSearchModal.moreMatches')}</div>
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {contentTruncated && (
                    <div className="big-search-truncated">
                      {translate('bigSearchModal.showingTheFirst50FilesKeep')}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        <div className="big-search-footer">
          <span className="big-search-hint">
            <kbd>↑</kbd>
            <kbd>↓</kbd> {translate('bigSearchModal.navigate')}</span>
          <span className="big-search-hint">
            <kbd>Tab</kbd> {translate('bigSearchModal.switchColumns')}</span>
          <span className="big-search-hint">
            <kbd>↵</kbd> {translate('workspace.open')}</span>
          <span className="big-search-hint">
            <kbd>{newTabModifierHint}</kbd> {translate('bigSearchModal.newTab')}</span>
          <span className="big-search-hint big-search-hint-right">
            <kbd>Esc</kbd> {translate('workspace.close')}</span>
        </div>
      </div>
    </div>
  );
}
