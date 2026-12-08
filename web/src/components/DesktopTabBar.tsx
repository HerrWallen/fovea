import { translate } from '../i18n/translations';
import { useEffect, useRef, useState } from 'react';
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
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewDraftTab: () => void;
  onReopenClosedTab: (targetPath: string, kind?: TabKind) => void;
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
  onSelectTab,
  onCloseTab,
  onNewDraftTab,
  onReopenClosedTab,
}: DesktopTabBarProps) {
  const [overviewOpen, setOverviewOpen] = useState(false);
  const overviewRef = useRef<HTMLDivElement | null>(null);
  const tabstripRef = useRef<HTMLDivElement | null>(null);
  const activeTabElRef = useRef<HTMLDivElement | null>(null);

  // Scroll active tab into view when tabs overflow horizontally (keeping 7px room for concave flares)
  useEffect(() => {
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
  }, [activeTabId, tabs.length]);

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

  return (
    <div className="desktop-titlebar" data-tauri-drag-region>
      <div className="desktop-tabstrip" ref={tabstripRef} role="tablist" aria-label={translate('desktopTabBar.openTabs')}>
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const needsAttention = isTabAttentionNeeded(tab);
          const title = getTabTitle(tab);
          const FolderViewIcon = getFolderViewIcon(tab.kind);
          return (
            <div
              key={tab.id}
              ref={isActive ? activeTabElRef : null}
              role="tab"
              aria-selected={isActive}
              className={`desktop-tab ${isActive ? 'is-active' : ''} ${
                needsAttention ? 'has-attention' : ''
              }`}
              title={tab.isDraft ? title : tab.path || title}
              onMouseDown={(e) => {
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
                onClick={() => onSelectTab(tab.id)}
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
        })}
      </div>

      {/* Guaranteed draggable window strip even with 12+ open tabs */}
      <div className="desktop-titlebar-drag-spacer" data-tauri-drag-region />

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
      {IS_WINDOWS && <WindowControls />}
    </div>
  );
}
