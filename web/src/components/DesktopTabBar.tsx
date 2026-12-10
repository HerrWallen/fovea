import { translate } from '../i18n/translations';
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Check, ClockCounterClockwise, Kanban, Plus, SquaresFour, Tabs, X } from '@phosphor-icons/react';
import { isMarkdownFileName } from '../lib/file-types';
import { getParentDir } from '../lib/storage';
import {
  getTabTitle,
  isTabAttentionNeeded,
  RecentlyClosedTab,
  TabDocState,
  type TabKind,
} from '../lib/tabs';
import { FileTypeIcon } from './FileTypeIcon';
import { WindowControls } from './WindowControls';
import { IS_WINDOWS } from '../lib/platform';

interface DesktopTabBarProps {
  tabs: TabDocState[];
  activeTabId: string | null;
  recentlyClosed: RecentlyClosedTab[];
  hasMainFolder: boolean;
  isWindows?: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onReorderTabs?: (activeId: string, overId: string) => void;
  onNewDraftTab: () => void;
  onReopenClosedTab: (targetPath: string, kind?: TabKind) => void;
}

class TabPointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent }: ReactPointerEvent) => {
        if (!nativeEvent.isPrimary || nativeEvent.button !== 0) {
          return false;
        }
        const target = nativeEvent.target as Element | null;
        if (target?.closest('.desktop-tab-close')) {
          return false;
        }
        return true;
      },
    },
  ];
}

const restrictToHorizontalAxis: Modifier = ({ transform }) => ({
  ...transform,
  y: 0,
});

interface SortableDesktopTabProps {
  tab: TabDocState;
  isActive: boolean;
  disableDrag: boolean;
  activeTabElRef: MutableRefObject<HTMLDivElement | null>;
  suppressClickRef: MutableRefObject<boolean>;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
}

function SortableDesktopTab({
  tab,
  isActive,
  disableDrag,
  activeTabElRef,
  suppressClickRef,
  onSelectTab,
  onCloseTab,
}: SortableDesktopTabProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: tab.id, disabled: disableDrag });

  const setCombinedRef = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node);
      if (isActive) {
        activeTabElRef.current = node;
      }
    },
    [setNodeRef, isActive, activeTabElRef],
  );

  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  const needsAttention = isTabAttentionNeeded(tab);
  const title = getTabTitle(tab);
  const FolderViewIcon = getFolderViewIcon(tab.kind);

  return (
    <div
      ref={setCombinedRef}
      style={style}
      {...attributes}
      {...listeners}
      role="tab"
      aria-selected={isActive}
      className={`desktop-tab ${isActive ? 'is-active' : ''} ${
        needsAttention ? 'has-attention' : ''
      } ${isDragging ? 'is-dragging' : ''}`}
      title={tab.isDraft ? title : tab.path || title}
      onMouseDown={(e) => {
        e.stopPropagation();
        if (e.button === 1) {
          e.preventDefault();
        }
      }}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onCloseTab(tab.id);
        }
      }}
    >
      <button
        type="button"
        className="desktop-tab-main"
        onClick={() => {
          if (suppressClickRef.current) return;
          onSelectTab(tab.id);
        }}
      >
        {FolderViewIcon ? (
          <FolderViewIcon
            size={13}
            weight={isActive ? 'duotone' : 'regular'}
            className="desktop-tab-icon"
            aria-hidden="true"
          />
        ) : tab.isDraft || isMarkdownFileName(tab.name) ? (
          <MarkdownDocBadgeIcon isActive={isActive} />
        ) : (
          <FileTypeIcon
            fileName={tab.name}
            size={13}
            isActive={isActive}
            className="desktop-tab-icon"
          />
        )}
        <span className="desktop-tab-title">{title}</span>
        {needsAttention && (
          <span
            className="desktop-tab-dot"
            title={
              tab.hasConflict
                ? translate('desktopTabBar.unsavedConflictWithFileOnDisk')
                : tab.missingOnDisk
                  ? translate('desktopTabBar.fileMissingFromDisk')
                  : tab.saveError ?? translate('workspace.couldNotSave')
            }
            aria-label={translate('desktopTabBar.saveConflictOrError')}
          />
        )}
      </button>
      <button
        type="button"
        className="desktop-tab-close"
        aria-label={translate('desktopTabBar.close', { value1: title })}
        title={translate('desktopTabBar.closeTabW')}
        onClick={(e) => {
          e.stopPropagation();
          onCloseTab(tab.id);
        }}
      >
        <X size={11} weight="bold" />
      </button>
      {isActive && (
        <>
          <ActiveTabFlare side="left" />
          <ActiveTabFlare side="right" />
        </>
      )}
    </div>
  );
}

function getFolderViewIcon(kind: TabKind | undefined) {
  if (kind === 'timeline') return ClockCounterClockwise;
  if (kind === 'board') return Kanban;
  if (kind === 'cards') return SquaresFour;
  return null;
}

function ActiveTabFlare({ side }: { side: 'left' | 'right' }) {
  return (
    <svg
      className={`desktop-tab-flare desktop-tab-flare-${side}`}
      viewBox="0 0 8 8"
      aria-hidden="true"
    >
      <path d="M 8,0 L 8,8 L 0,8 L 0,7.5 A 7.5,7.5 0 0 0 7.5,0 Z" fill="var(--sm-chassis)" />
      <path
        d="M 7.5,0 A 7.5,7.5 0 0 1 0,7.5"
        fill="none"
        stroke="var(--sm-chassis-border)"
        strokeWidth="1"
      />
    </svg>
  );
}

function MarkdownDocBadgeIcon({ isActive }: { isActive: boolean }) {
  return (
    <svg className="desktop-tab-icon" viewBox="0 0 256 256" fill="none" aria-hidden="true">
      <rect
        x="28"
        y="48"
        width="200"
        height="160"
        rx="22"
        fill={isActive ? 'var(--sm-accent-duo)' : 'none'}
        stroke="currentColor"
        strokeWidth="18"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <polyline
        points="68 164 68 92 128 136 188 92 188 164"
        fill="none"
        stroke="currentColor"
        strokeWidth="18"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function DesktopTabBar({
  tabs,
  activeTabId,
  recentlyClosed,
  hasMainFolder,
  isWindows = IS_WINDOWS,
  onSelectTab,
  onCloseTab,
  onReorderTabs,
  onNewDraftTab,
  onReopenClosedTab,
}: DesktopTabBarProps) {
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const overviewRef = useRef<HTMLDivElement | null>(null);
  const tabstripRef = useRef<HTMLDivElement | null>(null);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const dragInvalidatedRef = useRef(false);
  const cancelPointerCleanupRef = useRef<(() => void) | null>(null);

  const sensors = useSensors(
    useSensor(TabPointerSensor, {
      activationConstraint: { distance: 6 },
    }),
  );

  const tabIds = useMemo(() => tabs.map((tab) => tab.id), [tabs]);

  const clearCancelPointerListeners = useCallback(() => {
    cancelPointerCleanupRef.current?.();
    cancelPointerCleanupRef.current = null;
  }, []);

  const clearSuppressedClickSoon = useCallback(() => {
    if (suppressClickTimerRef.current !== null) {
      window.clearTimeout(suppressClickTimerRef.current);
    }
    suppressClickTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressClickTimerRef.current = null;
    }, 0);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      dragInvalidatedRef.current = true;
      clearCancelPointerListeners();
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    };
  }, [clearCancelPointerListeners]);

  // Invalidate active drag cleanly if dragged tab disappears or Huvudmapp changes
  useEffect(() => {
    if (activeDragId && (!hasMainFolder || !tabs.some((t) => t.id === activeDragId))) {
      dragInvalidatedRef.current = true;
      setActiveDragId(null);
      clearSuppressedClickSoon();
    }
  }, [activeDragId, hasMainFolder, tabs, clearSuppressedClickSoon]);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      clearCancelPointerListeners();
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      dragInvalidatedRef.current = false;
      suppressClickRef.current = true;
      setActiveDragId(String(event.active.id));
      setOverviewOpen(false);
    },
    [clearCancelPointerListeners],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const wasInvalidated = dragInvalidatedRef.current || !mountedRef.current;
      dragInvalidatedRef.current = false;
      clearCancelPointerListeners();
      setActiveDragId(null);
      clearSuppressedClickSoon();
      if (wasInvalidated || !hasMainFolder) return;
      const { active, over } = event;
      const activeId = String(active.id);
      if (over && active.id !== over.id && tabs.some((t) => t.id === activeId)) {
        onReorderTabs?.(activeId, String(over.id));
      }
    },
    [onReorderTabs, clearSuppressedClickSoon, clearCancelPointerListeners, hasMainFolder, tabs],
  );

  const handleDragCancel = useCallback(() => {
    dragInvalidatedRef.current = true;
    setActiveDragId(null);
    clearCancelPointerListeners();
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.desktop-tab')) {
      document.activeElement.blur();
    }

    // Keep click suppressed until the ongoing pointer gesture finishes (e.g. Esc while mouse button is still held)
    const releaseSuppression = () => {
      clearCancelPointerListeners();
      clearSuppressedClickSoon();
    };
    const clearBeforeNextGesture = () => {
      clearCancelPointerListeners();
      suppressClickRef.current = false;
    };
    window.addEventListener('pointerup', releaseSuppression, { capture: true, once: true });
    window.addEventListener('pointercancel', releaseSuppression, { capture: true, once: true });
    window.addEventListener('pointerdown', clearBeforeNextGesture, { capture: true, once: true });
    window.addEventListener('blur', clearBeforeNextGesture, { once: true });
    cancelPointerCleanupRef.current = () => {
      window.removeEventListener('pointerup', releaseSuppression, true);
      window.removeEventListener('pointercancel', releaseSuppression, true);
      window.removeEventListener('pointerdown', clearBeforeNextGesture, true);
      window.removeEventListener('blur', clearBeforeNextGesture);
    };
  }, [clearCancelPointerListeners, clearSuppressedClickSoon]);

  // Scroll active tab into view when tabs overflow horizontally (keeping 7px room for concave flares)
  useEffect(() => {
    if (activeDragId !== null) return;
    const strip = tabstripRef.current;
    const el = activeTabElRef.current;
    if (!strip || !el) return;
    const flareMargin = 7;
    const stripRect = strip.getBoundingClientRect();
    if (stripRect.width === 0) return;
    const elRect = el.getBoundingClientRect();
    if (elRect.left < stripRect.left + flareMargin) {
      strip.scrollLeft -= stripRect.left + flareMargin - elRect.left;
    } else if (elRect.right > stripRect.right - flareMargin) {
      strip.scrollLeft += elRect.right - (stripRect.right - flareMargin);
    }
  }, [activeTabId, tabs.length, activeDragId]);

  // Close Fliköversikt on outside click or Escape
  useEffect(() => {
    if (!overviewOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (overviewRef.current && !overviewRef.current.contains(e.target as Node)) {
        setOverviewOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOverviewOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [overviewOpen]);

  // Close Fliköversikt if Huvudmapp becomes unavailable
  useEffect(() => {
    if (!hasMainFolder && overviewOpen) {
      setOverviewOpen(false);
    }
  }, [hasMainFolder, overviewOpen]);

  const disableDrag = tabs.length <= 1 || !onReorderTabs;

  const tabstripElement = (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToHorizontalAxis]}
      autoScroll={{
        layoutShiftCompensation: false,
        threshold: { x: 0.15, y: 0 },
        acceleration: 6,
      }}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <SortableContext items={tabIds} strategy={horizontalListSortingStrategy}>
        <div
          className={activeDragId ? 'desktop-tabstrip is-dragging' : 'desktop-tabstrip'}
          ref={tabstripRef}
          role="tablist"
          aria-label={translate('desktopTabBar.openTabs')}
          onMouseDown={(e) => {
            if ((e.target as Element | null)?.closest('.desktop-tab')) {
              e.stopPropagation();
            }
          }}
        >
          {tabs.map((tab) => (
            <SortableDesktopTab
              key={tab.id}
              tab={tab}
              isActive={tab.id === activeTabId}
              disableDrag={disableDrag}
              activeTabElRef={activeTabElRef}
              suppressClickRef={suppressClickRef}
              onSelectTab={onSelectTab}
              onCloseTab={onCloseTab}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );

  /* Guaranteed draggable window strip even with 12+ open tabs */
  const dragSpacerElement = <div className="desktop-titlebar-drag-spacer" data-tauri-drag-region />;

  const newDraftButton = (
    <button
      type="button"
      className="sm-icon-btn"
      disabled={!hasMainFolder}
      title={hasMainFolder ? translate('desktopTabBar.newNoteInInboxT') : translate('desktopTabBar.selectMainFolderFirst')}
      aria-label={translate('desktopTabBar.newNoteInInbox')}
      onClick={onNewDraftTab}
    >
      <Plus size={15} weight="regular" />
    </button>
  );

  const tabOverviewElement = (
    <div className="tab-overview-wrapper" ref={overviewRef}>
      <button
        type="button"
        className={`sm-icon-btn is-boxed ${overviewOpen ? 'is-active' : ''}`}
        disabled={!hasMainFolder}
        title={hasMainFolder ? translate('desktopTabBar.tabOverview') : translate('desktopTabBar.selectMainFolderFirst')}
        aria-label={translate('desktopTabBar.tabOverview')}
        aria-expanded={overviewOpen}
        onClick={() => setOverviewOpen((v) => !v)}
      >
        <Tabs size={15} weight={overviewOpen ? 'duotone' : 'regular'} />
      </button>

      {overviewOpen && (
        <div className="tab-overview-popover" role="menu" aria-label={translate('desktopTabBar.tabOverview')}>
          <div className="tab-overview-section">
            <div className="dropdown-section-label">{translate('desktopTabBar.openTabs')}</div>
            {tabs.length === 0 ? (
              <div className="tab-overview-empty">{translate('desktopTabBar.noOpenTabs')}</div>
            ) : (
              <ul className="tab-overview-list">
                {tabs.map((tab) => {
                  const isActive = tab.id === activeTabId;
                  const needsAttention = isTabAttentionNeeded(tab);
                  const title = getTabTitle(tab);
                  const FolderViewIcon = getFolderViewIcon(tab.kind);
                  const parent = tab.isDraft ? '' : getParentDir(tab.path);
                  return (
                    <li
                      key={tab.id}
                      className={`tab-overview-item-row ${isActive ? 'is-active' : ''}`}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        className={`dropdown-item tab-overview-item-main ${
                          isActive ? 'active' : ''
                        }`}
                        onClick={() => {
                          onSelectTab(tab.id);
                          setOverviewOpen(false);
                        }}
                      >
                        <span className="tab-overview-item-text">
                          <span className="tab-overview-item-title">
                            {needsAttention && (
                              <span
                                className="desktop-tab-dot"
                                aria-label={translate('desktopTabBar.conflictOrError')}
                              />
                            )}
                            {FolderViewIcon && <FolderViewIcon size={12} aria-hidden="true" />}
                            <span>{title}</span>
                          </span>
                          {parent && <span className="tab-overview-item-path">{parent}</span>}
                        </span>
                        {isActive && <Check size={14} weight="bold" />}
                      </button>
                      <button
                        type="button"
                        className="tab-overview-close-btn"
                        title={translate('desktopTabBar.close', { value1: title })}
                        aria-label={translate('desktopTabBar.close', { value1: title })}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseTab(tab.id);
                        }}
                      >
                        <X size={12} weight="bold" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <div className="dropdown-separator" />

          <div className="tab-overview-section">
            <div className="dropdown-section-label">{translate('desktopTabBar.recentlyClosed')}</div>
            {recentlyClosed.length === 0 ? (
              <div className="tab-overview-empty">{translate('desktopTabBar.noRecentlyClosedTabs')}</div>
            ) : (
              <ul className="tab-overview-list">
                {recentlyClosed.map((item) => {
                  const FolderViewIcon = getFolderViewIcon(item.kind);
                  const title = getTabTitle({ ...item, isDraft: false });
                  const parent = getParentDir(item.path);
                  return (
                    <li key={`${item.kind ?? 'doc'}:${item.path}`} className="tab-overview-item-row">
                      <button
                        type="button"
                        role="menuitem"
                        className="dropdown-item tab-overview-item-main"
                        onClick={() => {
                          onReopenClosedTab(item.path, item.kind ?? 'doc');
                          setOverviewOpen(false);
                        }}
                      >
                        <span className="tab-overview-item-text">
                          <span className="tab-overview-item-title">
                            {FolderViewIcon && (
                              <FolderViewIcon size={12} weight="regular" aria-hidden="true" />
                            )}
                            <span>{title}</span>
                          </span>
                          {parent && <span className="tab-overview-item-path">{parent}</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="desktop-titlebar" data-tauri-drag-region>
      {isWindows ? (
        <>
          <div className="desktop-titlebar-left-actions">
            {tabOverviewElement}
            {newDraftButton}
          </div>
          {tabstripElement}
          {dragSpacerElement}
          <WindowControls />
        </>
      ) : (
        <>
          {tabstripElement}
          {dragSpacerElement}
          {newDraftButton}
          {tabOverviewElement}
        </>
      )}
    </div>
  );
}
