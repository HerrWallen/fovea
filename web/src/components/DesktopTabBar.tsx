import { useEffect, useRef, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { getParentDir } from '../lib/storage';
import {
  getTabTitle,
  isTabAttentionNeeded,
  RecentlyClosedTab,
  TabDocState,
} from '../lib/tabs';

interface DesktopTabBarProps {
  tabs: TabDocState[];
  activeTabId: string | null;
  recentlyClosed: RecentlyClosedTab[];
  hasMainFolder: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewDraftTab: () => void;
  onReopenClosedTab: (filePath: string) => void;
}

function MarkdownDocBadgeIcon() {
  return (
    <svg className="desktop-tab-icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="1.5"
        y="2.2"
        width="13"
        height="11.6"
        rx="2.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path
        d="M4.6 10.6V5.4L8 8.4L11.4 5.4V10.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function TabOverviewIcon() {
  return (
    <svg className="tab-overview-svg" viewBox="0 0 44 44" aria-hidden="true">
      <g transform="matrix(0.655738,0,0,0.655738,-1734.393443,-62.262295)">
        <circle
          className="tab-overview-circle"
          cx="2678.5"
          cy="128.5"
          r="30.5"
          strokeWidth="4.07"
        />
      </g>
      <g transform="matrix(0.690476,0,0,0.690476,-1846.083328,-51.690476)">
        <g transform="matrix(0.931034,0,0,0.666667,183.275862,27.666667)">
          <path
            className="tab-overview-stroke"
            d="M2696.111,115.25C2696.111,110.697 2698.758,107 2702.019,107L2716.093,107C2719.353,107 2722,110.697 2722,115.25L2722,117.575"
            fill="none"
            strokeWidth="4.77"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <g transform="matrix(1,0,0,1,-38.551724,-16)">
          <path
            className="tab-overview-stroke"
            d="M2732,120.5L2732,124.5C2732,126.984 2729.984,129 2727.5,129L2723.052,129"
            fill="none"
            strokeWidth="3.86"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <g transform="matrix(1,0,0,1,39.551724,-16)">
          <path
            className="tab-overview-stroke"
            d="M2686.948,129L2682.5,129C2680.016,129 2678,126.984 2678,124.5L2678,122.05"
            fill="none"
            strokeWidth="3.86"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </g>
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
  const activeTabElRef = useRef<HTMLDivElement | null>(null);

  // Scroll active tab into view when tabs overflow horizontally
  useEffect(() => {
    activeTabElRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
      <div className="desktop-tabstrip" role="tablist" aria-label="Öppna flikar">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const needsAttention = isTabAttentionNeeded(tab);
          const title = getTabTitle(tab);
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
                <MarkdownDocBadgeIcon />
                <span className="desktop-tab-title">{title}</span>
                {needsAttention && (
                  <span
                    className="desktop-tab-dot"
                    title={
                      tab.hasConflict
                        ? 'Osparat – konflikt mot fil på disk'
                        : tab.missingOnDisk
                          ? 'Filen saknas på disk'
                          : tab.saveError ?? 'Kunde inte spara'
                    }
                    aria-label="Sparningskonflikt eller fel"
                  />
                )}
              </button>
              <button
                type="button"
                className="desktop-tab-close"
                aria-label={`Stäng ${title}`}
                title="Stäng flik (⌘W)"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(tab.id);
                }}
              >
                <X size={12} strokeWidth={2.1} />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="desktop-tab-add-btn"
        disabled={!hasMainFolder}
        title={hasMainFolder ? 'Ny anteckning i inkorgen (⌘T)' : 'Välj huvudmapp först'}
        aria-label="Ny anteckning i inkorgen"
        onClick={onNewDraftTab}
      >
        <Plus size={15} strokeWidth={2} />
      </button>

      {/* Guaranteed draggable window strip even with 12+ open tabs */}
      <div className="desktop-titlebar-drag-spacer" data-tauri-drag-region />

      <div className="tab-overview-wrapper" ref={overviewRef}>
        <button
          type="button"
          className={`tab-overview-btn ${overviewOpen ? 'is-open' : ''}`}
          disabled={!hasMainFolder}
          title={hasMainFolder ? 'Fliköversikt' : 'Välj huvudmapp först'}
          aria-label="Fliköversikt"
          aria-expanded={overviewOpen}
          onClick={() => setOverviewOpen((v) => !v)}
        >
          <TabOverviewIcon />
        </button>

        {overviewOpen && (
          <div className="tab-overview-popover" role="menu" aria-label="Fliköversikt">
            <div className="tab-overview-section">
              <div className="dropdown-section-label">Öppna flikar</div>
              {tabs.length === 0 ? (
                <div className="tab-overview-empty">Inga öppna flikar</div>
              ) : (
                <ul className="tab-overview-list">
                  {tabs.map((tab) => {
                    const isActive = tab.id === activeTabId;
                    const needsAttention = isTabAttentionNeeded(tab);
                    const title = getTabTitle(tab);
                    const parent = tab.isDraft ? '' : getParentDir(tab.path);
                    return (
                      <li key={tab.id} className="tab-overview-item-row">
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
                                  aria-label="Konflikt eller fel"
                                />
                              )}
                              <span>{title}</span>
                            </span>
                            {parent && <span className="tab-overview-item-path">{parent}</span>}
                          </span>
                          {isActive && <Check size={13} strokeWidth={2.2} />}
                        </button>
                        <button
                          type="button"
                          className="tab-overview-close-btn"
                          title={`Stäng ${title}`}
                          aria-label={`Stäng ${title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCloseTab(tab.id);
                          }}
                        >
                          <X size={12} strokeWidth={2} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="dropdown-separator" />

            <div className="tab-overview-section">
              <div className="dropdown-section-label">Nyligen stängda</div>
              {recentlyClosed.length === 0 ? (
                <div className="tab-overview-empty">Inga nyligen stängda flikar</div>
              ) : (
                <ul className="tab-overview-list">
                  {recentlyClosed.map((item) => {
                    const title = item.name.replace(/\.md$/i, '') || item.name;
                    const parent = getParentDir(item.path);
                    return (
                      <li key={item.path} className="tab-overview-item-row">
                        <button
                          type="button"
                          role="menuitem"
                          className="dropdown-item tab-overview-item-main"
                          onClick={() => {
                            onReopenClosedTab(item.path);
                            setOverviewOpen(false);
                          }}
                        >
                          <span className="tab-overview-item-text">
                            <span className="tab-overview-item-title">{title}</span>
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
    </div>
  );
}
