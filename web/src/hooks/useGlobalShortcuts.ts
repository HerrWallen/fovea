import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { MarkdownEditorHandle } from '../components/MarkdownEditor';
import type { OpenDocument, ViewportMode } from '../App';
import type { BigSearchOpenSource } from '../lib/big-search';
import { IS_WINDOWS, isPrimaryModifier } from '../lib/platform';
import { getAdjacentTabId, getTabIdForShortcut, type TabsState } from '../lib/tabs';
import { saveSidebarOpen } from '../lib/storage';

export interface UseGlobalShortcutsOptions {
  isDesktopApp: boolean;
  authState: 'checking' | 'authenticated' | 'unauthenticated';
  viewport: ViewportMode;
  finePointer: boolean;
  canRead: boolean;
  reading: boolean;
  missingOnDisk: boolean;
  showReloginModal: boolean;
  bigSearchOpenRef: MutableRefObject<boolean>;
  hasMainFolderRef: MutableRefObject<boolean>;
  hasBlockingModalRef: MutableRefObject<boolean>;
  quickOverlayOpenRef: MutableRefObject<boolean>;
  excalidrawModalRef: MutableRefObject<unknown>;
  tabsStateRef: MutableRefObject<TabsState>;
  docRef: MutableRefObject<OpenDocument | null>;
  compareSessionRef: MutableRefObject<unknown>;
  isAiBarEligibleRef: MutableRefObject<boolean>;
  docSearchQueryRef: MutableRefObject<string>;
  searchInputRef: MutableRefObject<HTMLInputElement | null>;
  editorHandleRef: MutableRefObject<MarkdownEditorHandle | null>;
  openBigSearch: (source: BigSearchOpenSource, opts?: { bridgeQuery?: string }) => void;
  openCreateModal: (opts: { mode: 'file' | 'folder' | 'kanban'; contextDir: string | null }) => void;
  switchToDesktopTab: (tabId: string) => Promise<void> | void;
  startQuickInbox: (targetDir?: string) => Promise<void> | void;
  handleCloseDesktopTab: (tabId: string) => Promise<void> | void;
  handleReopenClosedTab: () => Promise<void> | void;
  handleOpenAbout: () => void;
  toggleReading: () => Promise<void> | void;
  handleSave: (force?: boolean) => Promise<boolean> | void;
  toggleSidebar: () => void;
  refreshIndex: () => Promise<unknown>;
  setTabletDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setSidebarOpen: Dispatch<SetStateAction<boolean>>;
  setAiOpenSignal: Dispatch<SetStateAction<number>>;
  setDocSearchOpen: Dispatch<SetStateAction<boolean>>;
  setDocSearchShowReplace: Dispatch<SetStateAction<boolean>>;
  setDocSearchQuery: Dispatch<SetStateAction<string>>;
  setDocSearchFocusTrigger: Dispatch<SetStateAction<number>>;
  setDocSearchTotalMatches: Dispatch<SetStateAction<number>>;
  setDocSearchActiveIndex: Dispatch<SetStateAction<number>>;
}

export function useGlobalShortcuts(options: UseGlobalShortcutsOptions): void {
  const {
    isDesktopApp,
    authState,
    viewport,
    finePointer,
    canRead,
    reading,
    missingOnDisk,
    showReloginModal,
    bigSearchOpenRef,
    hasMainFolderRef,
    hasBlockingModalRef,
    quickOverlayOpenRef,
    excalidrawModalRef,
    tabsStateRef,
    docRef,
    compareSessionRef,
    isAiBarEligibleRef,
    docSearchQueryRef,
    searchInputRef,
    editorHandleRef,
    openBigSearch,
    openCreateModal,
    switchToDesktopTab,
    startQuickInbox,
    handleCloseDesktopTab,
    handleReopenClosedTab,
    handleOpenAbout,
    toggleReading,
    handleSave,
    toggleSidebar,
    refreshIndex,
    setTabletDrawerOpen,
    setSidebarOpen,
    setAiOpenSignal,
    setDocSearchOpen,
    setDocSearchShowReplace,
    setDocSearchQuery,
    setDocSearchFocusTrigger,
    setDocSearchTotalMatches,
    setDocSearchActiveIndex,
  } = options;

  useEffect(() => {
    if (authState !== 'authenticated') return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Block disruptive built-in WebView2 browser shortcuts on Windows desktop
      if (isDesktopApp && IS_WINDOWS) {
        const lowerKey = e.key.toLowerCase();
        if (
          e.key === 'F5' ||
          (e.ctrlKey && !e.metaKey && !e.altKey && ['r', 'p', 'u', 'j'].includes(lowerKey))
        ) {
          e.preventDefault();
          return;
        }
      }

      // While Storsök is open, block all global shortcuts except Cmd/Ctrl+Shift+F (re-focus input)
      if (bigSearchOpenRef.current) {
        const mod = e.metaKey || e.ctrlKey;
        const lower = e.key.toLowerCase();
        if (mod && e.shiftKey && !e.altKey && lower === 'f') {
          e.preventDefault();
          openBigSearch('shortcut');
          return;
        }
        if (
          (mod && ['f', 'k', 'b', 's', 'h'].includes(lower)) ||
          (isDesktopApp &&
            isPrimaryModifier(e) &&
            !e.altKey &&
            (['n', 't', 'w'].includes(lower) || (lower >= '1' && lower <= '9'))) ||
          (isDesktopApp && e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab')
        ) {
          e.preventDefault();
        }
        return;
      }

      // Desktop-only tab navigation & management shortcuts (suppressed while blocking modals or Excalidraw modal are open)
      if (
        isDesktopApp &&
        hasMainFolderRef.current &&
        !hasBlockingModalRef.current &&
        !excalidrawModalRef.current
      ) {
        if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab') {
          e.preventDefault();
          const targetId = getAdjacentTabId(tabsStateRef.current, e.shiftKey ? -1 : 1);
          if (targetId) {
            void switchToDesktopTab(targetId);
          }
          return;
        }
        if (isPrimaryModifier(e) && !e.altKey) {
          const lower = e.key.toLowerCase();
          if (!e.shiftKey && lower === 'n') {
            e.preventDefault();
            openCreateModal({ mode: 'file', contextDir: null });
            return;
          }
          if (!e.shiftKey && lower === 't') {
            e.preventDefault();
            void startQuickInbox();
            return;
          }
          if (e.shiftKey && lower === 't') {
            e.preventDefault();
            void handleReopenClosedTab();
            return;
          }
          if (!e.shiftKey && lower === 'w') {
            e.preventDefault();
            const activeId = tabsStateRef.current.activeTabId;
            if (activeId) {
              void handleCloseDesktopTab(activeId);
            }
            return;
          }
          if (!e.shiftKey && lower >= '1' && lower <= '9') {
            e.preventDefault();
            const targetId = getTabIdForShortcut(tabsStateRef.current, Number(lower));
            if (targetId) {
              void switchToDesktopTab(targetId);
            }
            return;
          }
        }
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (
        key === 'e' && !e.shiftKey && !e.altKey && !e.defaultPrevented && canRead &&
        !hasBlockingModalRef.current && !quickOverlayOpenRef.current
      ) {
        e.preventDefault();
        if (!e.repeat) void toggleReading();
      } else if (key === 's') {
        e.preventDefault();
        if (reading) return;
        if (docRef.current && !missingOnDisk && !showReloginModal && !compareSessionRef.current) {
          void handleSave(false);
        }
      } else if (key === 'b' && viewport !== 'mobile') {
        e.preventDefault();
        toggleSidebar();
      } else if (key === 'k' && viewport !== 'mobile') {
        if (isDesktopApp && !hasMainFolderRef.current) return;
        e.preventDefault();
        if (viewport === 'tablet') {
          setTabletDrawerOpen(true);
        } else {
          setSidebarOpen(true);
          saveSidebarOpen(true);
        }
        void refreshIndex();
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }, 30);
      } else if (mod && e.shiftKey && !e.altKey && key === 'f' && viewport === 'desktop') {
        if (isDesktopApp && !hasMainFolderRef.current) return;
        if (!bigSearchOpenRef.current && hasBlockingModalRef.current) return;
        e.preventDefault();
        openBigSearch('shortcut');
      } else if (mod && !e.altKey && !e.shiftKey && e.key === '.' && viewport === 'desktop') {
        if (isAiBarEligibleRef.current && !hasBlockingModalRef.current) {
          e.preventDefault();
          if (!e.repeat) setAiOpenSignal((n) => n + 1);
        }
      } else if (
        !reading &&
        viewport === 'desktop' &&
        finePointer &&
        docRef.current &&
        !docRef.current.tooLargeError &&
        (docRef.current.fileCategory === undefined ||
          docRef.current.fileCategory === 'markdown' ||
          docRef.current.fileCategory === 'text' ||
          docRef.current.fileCategory === 'log') &&
        !compareSessionRef.current
      ) {
        const isOpenReplaceCombo =
          !docRef.current.readOnly &&
          ((e.metaKey && e.altKey && key === 'f') ||
            (e.ctrlKey && !e.metaKey && !e.altKey && key === 'h'));
        const isOpenFindCombo = mod && !e.altKey && !e.shiftKey && key === 'f';

        if (isOpenFindCombo || isOpenReplaceCombo) {
          e.preventDefault();
          const selectedText = editorHandleRef.current?.getSelectedSingleLineText() ?? null;
          const nextQuery = selectedText ?? docSearchQueryRef.current;
          setDocSearchOpen(true);
          if (isOpenReplaceCombo) {
            setDocSearchShowReplace(true);
          } else if (docRef.current.readOnly) {
            setDocSearchShowReplace(false);
          }
          if (selectedText !== null) {
            setDocSearchQuery(selectedText);
          }
          setDocSearchFocusTrigger((n) => n + 1);
          if (nextQuery) {
            const res = editorHandleRef.current?.setDocSearch(nextQuery, 0, true);
            if (res) {
              setDocSearchTotalMatches(res.total);
              setDocSearchActiveIndex(res.activeIndex);
            }
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isDesktopApp,
    authState,
    handleSave,
    missingOnDisk,
    showReloginModal,
    viewport,
    finePointer,
    toggleSidebar,
    refreshIndex,
    openCreateModal,
    openBigSearch,
    switchToDesktopTab,
    startQuickInbox,
    handleCloseDesktopTab,
    handleReopenClosedTab,
    handleOpenAbout,
    canRead,
    reading,
    toggleReading,
    bigSearchOpenRef,
    hasMainFolderRef,
    hasBlockingModalRef,
    quickOverlayOpenRef,
    excalidrawModalRef,
    tabsStateRef,
    docRef,
    compareSessionRef,
    isAiBarEligibleRef,
    docSearchQueryRef,
    searchInputRef,
    editorHandleRef,
    setTabletDrawerOpen,
    setSidebarOpen,
    setAiOpenSignal,
    setDocSearchOpen,
    setDocSearchShowReplace,
    setDocSearchQuery,
    setDocSearchFocusTrigger,
    setDocSearchTotalMatches,
    setDocSearchActiveIndex,
  ]);
}
