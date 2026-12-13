import {
  type Dispatch,
  type FormEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  Suspense,
  lazy,
} from 'react';
import { CornersIn, FolderOpen, WarningCircle } from '@phosphor-icons/react';
import { type AiConfigResponse, buildAssetUrl, uploadAsset } from '../api';
import { translate } from '../i18n/translations';
import type { AiSelection } from '../lib/ai-prompt';
import type { DesktopSettings } from '../lib/desktop';
import type { DocumentStats } from '../lib/editor-stats';
import type { ExcalidrawOpenMode } from '../lib/excalidraw';
import {
  formatFileSize,
  isCodeFontTextFile,
  isExcalidrawJsonFileName,
  isExcalidrawSvgFileName,
} from '../lib/file-types';
import type { CreateItemMode } from '../lib/folder-picker';
import { IS_WINDOWS } from '../lib/platform';
import type { SaveQueueItem } from '../lib/save-queue';
import {
  type LineWidthMode,
  type ThemeMode,
  type TreeNode,
  getBaseName,
} from '../lib/storage';
import type { TabDocState, TabKind, TabsState } from '../lib/tabs';
import type { CompareSession, OpenDocument, ViewportMode } from '../App';
import { AiPromptBar } from './AiPromptBar';
import { CardsView, type CardsRenamedFile, type CardsViewSnapshot } from './CardsView';
import { ConflictCompareView } from './ConflictCompareView';
import type { AppearanceSettings } from './DesktopSettingsModal';
import { DesktopSidebar } from './DesktopSidebar';
import { DesktopTabBar } from './DesktopTabBar';
import { DocumentSearchBar } from './DocumentSearchBar';
import { EditorToolbar } from './EditorToolbar';
import type { ExcalidrawEditorPanelHandle } from './ExcalidrawEditorPanel';
import { ExcalidrawPreviewViewer } from './ExcalidrawPreviewViewer';
import { FileCard } from './FileCard';
import { FoveaLogo } from './FoveaLogo';
import { ImageViewer } from './ImageViewer';
import { KanbanBoardView, type KanbanBoardViewHandle } from './KanbanBoardView';
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
  type PendingJumpTarget,
  type SketchInsertContext,
  type TemplateInsertion,
} from './MarkdownEditor';
import { MobileFormatBar } from './MobileFormatBar';
import { PdfViewer } from './PdfViewer';
import { ReadingModeView } from './ReadingModeView';
import { StatusBar } from './StatusBar';
import { TimelineView } from './TimelineView';
import { WindowControls } from './WindowControls';
import type { TabExcalidrawState } from './AppModals';
import type { CursorStyle, SmoothCursorMode } from '../editor/smoothCursor';

const LazyExcalidrawEditorPanel = lazy(() => import('./ExcalidrawEditorPanel'));

export interface DesktopWorkspaceShellProps {
  layout: {
    isDesktopApp: boolean;
    viewport: ViewportMode;
    finePointer: boolean;
    fineHover: boolean;
    desktopHelpers: boolean;
    hasMainFolder: boolean;
    focusMode: boolean;
    setFocusMode: Dispatch<SetStateAction<boolean>>;
    sidebarOpen: boolean;
    tabletDrawerOpen: boolean;
    setTabletDrawerOpen: Dispatch<SetStateAction<boolean>>;
    showDesktopSidebar: boolean;
    hasStatusFloor: boolean;
    editorDragActive: boolean;
    setEditorDragActive: Dispatch<SetStateAction<boolean>>;
    dragDepthRef: MutableRefObject<number>;
    paperCardRef: RefObject<HTMLDivElement | null>;
    paperCardMainRef: RefObject<HTMLDivElement | null>;
    language: 'sv' | 'en';
  };
  tabs: {
    state: TabsState;
    onSelectTab: (id: string) => void;
    onCloseTab: (id: string) => void;
    onReorderTabs: (activeId: string, overId: string) => void;
    onNewDraftTab: () => void;
    onReopenClosedTab: (path: string, kind?: TabKind) => void;
  };
  sidebar: {
    tree: TreeNode[];
    dirs: string[];
    files: string[];
    kanbanDirSet: Set<string>;
    assetsDir: string;
    activeTemplatesDir: string;
    activeFilePath: string | null;
    activeBoardPath: string | null;
    expandedDirs: Set<string>;
    zoomedDir: string | null;
    mainFolderName: string | undefined;
    searchInputRef: RefObject<HTMLInputElement | null>;
    loading: boolean;
    error: string | null;
    onToggleDir: (dirPath: string) => void;
    onExpandDir: (dirPath: string) => void;
    onZoomDir: (nextDir: string | null) => void;
    onOpenFile: (path: string, target?: { line: number; query: string }) => void;
    onOpenFileInNewTab?: (path: string, target?: { line: number; query: string }) => void;
    onOpenBigSearch: (opts?: { bridgeQuery?: string }) => void;
    onOpenCreate: (opts?: {
      mode?: CreateItemMode;
      contextDir?: string | null;
      lockFolder?: boolean;
    }) => void;
    onCreateSketch?: (contextDir: string | null) => void;
    onRenameFile?: (path: string) => void;
    onMoveFile?: (path: string) => void;
    onOpenInDefaultApp?: (path: string) => void;
    onRevealInFinder?: (path: string) => void;
    onTrashFile?: (path: string) => void;
    onDeleteEmptyFolder?: (dir: string) => void;
    onOpenKanbanBoard?: (dir: string) => void;
    onOpenTimelineView?: (dir: string) => void;
    onOpenCardsView?: (dir: string) => void;
    onConvertToKanban?: (dir: string) => void;
    onDeactivateKanban?: (dir: string) => void;
  };
  banners: {
    sessionExpired: boolean;
    onOpenRelogin: () => void;
    queueStorageWarning: string | null;
    visibleBlockedItems: Array<Extract<SaveQueueItem, { kind: 'file' }>>;
    onOpenBlockedFile: (path: string) => void;
    missingOnDisk: boolean;
    showSaveAs: boolean;
    saveAsDir: string;
    setSaveAsDir: Dispatch<SetStateAction<string>>;
    saveAsName: string;
    setSaveAsName: Dispatch<SetStateAction<string>>;
    saveAsError: string | null;
    saving: boolean;
    onOpenSaveAs: () => void;
    onCloseMissingDoc: () => void;
    onSaveAsSubmit: (e: FormEvent) => Promise<void>;
    onCancelSaveAs: () => void;
  };
  toolbar: {
    isDirty: boolean;
    saving: boolean;
    isOpenDocQueued: boolean;
    conflictActive: boolean;
    lineWidth: LineWidthMode;
    typewriterMode: boolean;
    reading: boolean;
    canRead: boolean;
    activeAppearance: AppearanceSettings;
    menuOpen: boolean;
    menuRef: RefObject<HTMLDivElement | null>;
    canEditExcalidraw: boolean;
    canInsertTemplate: boolean;
    templateMenuInsertRef: MutableRefObject<TemplateInsertion | null>;
    onToggleReading: () => void;
    onToggleBulletThreads?: () => void;
    onToggleSmoothCursor?: () => void;
    onToggleBlockCursor?: () => void;
    onToggleSidebar: () => void;
    onMobileBack: () => void;
    onInsertNewSketch?: () => void;
    onInsertExistingSketch?: () => void;
    onChangeLineWidth: (mode: LineWidthMode) => void;
    onToggleTypewriter: () => void;
    onToggleFocus: () => void;
    onSaveClick: () => void;
    onOpenTemplateInsertion: (insert: TemplateInsertion) => void;
    onToggleMenu: () => void;
    onCloseMenu: () => void;
    onOpenRename: () => void;
    onOpenMove: () => void;
    onOpenInDefaultApp?: () => void;
    onRevealInFinder?: () => void;
    onTrashFile?: () => void;
    onOpenTrash?: () => void;
    onPickMainFolder?: () => void;
    onOpenDesktopSettings?: () => void;
    onOpenAbout: () => void;
    onChangeTheme: (mode: ThemeMode) => void;
    onLogout: () => void;
  };
  docState: {
    doc: OpenDocument | null;
    draftDir: string;
    reading: boolean;
    readingRef: MutableRefObject<boolean>;
    conflictActive: boolean;
    missingOnDisk: boolean;
    sessionExpired: boolean;
    showReloginModal: boolean;
    editorError: string | null;
    compareSession: CompareSession | null;
    compareLoading: boolean;
    docStats: DocumentStats;
    setDocStats: Dispatch<SetStateAction<DocumentStats>>;
    imageDimensions: { width: number; height: number } | null;
    setImageDimensions: Dispatch<SetStateAction<{ width: number; height: number } | null>>;
    editorFocused: boolean;
    setEditorFocused: Dispatch<SetStateAction<boolean>>;
    pendingJump: PendingJumpTarget | null;
    setPendingJump: Dispatch<SetStateAction<PendingJumpTarget | null>>;
    bulletThreadsEnabled: boolean;
    effectiveSmoothCursorMode: SmoothCursorMode;
    effectiveCursorStyle: CursorStyle;
    lineWidth: LineWidthMode;
    typewriterMode: boolean;
    previewRootKey: string;
    files: string[];
    zoomedDir: string | null;
    rootFolderLabel: string;
    editorHandleRef: MutableRefObject<MarkdownEditorHandle | null>;
    quickOverlayOpenRef: MutableRefObject<boolean>;
    onOpenCompare: () => void;
    onReloadFromDisk: () => void;
    onForceSave: () => void;
    onRefreshCompare: () => void;
    onApplyCompare: (merged: string) => void;
    onCancelCompare: () => void;
    onOpenImage: (src: string, alt: string) => void;
    onOpenMarkdownLink: (href: string, fromPath?: string) => void;
    onOpenWikiLink: (target: string) => void;
    onOpenInDefaultApp: (path: string) => void;
    onEditorChange: (nextContent: string) => void;
    onSaveDoc: () => void;
    onValidateLinkTarget: (sourceFilePath: string, targetFilePath: string) => Promise<boolean>;
    onImageError: (message: string) => void;
    onImageUnauthorized: () => void;
    onDocMutation: () => void;
    onRequestTemplateInsert?: (insert: TemplateInsertion) => void;
    onRequestNewSketchInsert?: (ctx: SketchInsertContext | null) => void;
    onRequestExistingSketchInsert?: (ctx: SketchInsertContext | null) => void;
  };
  docSearch: {
    open: boolean;
    openRef: MutableRefObject<boolean>;
    query: string;
    setQuery: Dispatch<SetStateAction<string>>;
    replacement: string;
    setReplacement: Dispatch<SetStateAction<string>>;
    showReplace: boolean;
    setShowReplace: Dispatch<SetStateAction<boolean>>;
    activeIndex: number;
    setActiveIndex: Dispatch<SetStateAction<number>>;
    totalMatches: number;
    setTotalMatches: Dispatch<SetStateAction<number>>;
    focusTrigger: number;
    setOpen: Dispatch<SetStateAction<boolean>>;
    showToast: (message: string | (() => string), options?: { durationMs?: number }) => void;
  };
  excalidraw: {
    canEdit: boolean;
    resolvedTheme: 'light' | 'dark';
    effectiveOpenMode: ExcalidrawOpenMode;
    versions: Record<string, string>;
    readOnlyReasons: Record<string, string>;
    setReadOnlyReasons: Dispatch<SetStateAction<Record<string, string>>>;
    tabState: TabExcalidrawState;
    setTabState: Dispatch<SetStateAction<TabExcalidrawState>>;
    tabPanelRef: MutableRefObject<ExcalidrawEditorPanelHandle | null>;
    onToggleOpenMode: (nextMode: ExcalidrawOpenMode) => void;
    onTabExportSave: (payload: string) => Promise<boolean>;
    onConvertTabToJson: (jsonContent: string) => Promise<boolean>;
    onOpenPath: (resolvedPath: string) => void;
    showToast: (message: string | (() => string), options?: { durationMs?: number }) => void;
  };
  views: {
    visibleCardsPath: string | null;
    cardsTab: TabDocState | null;
    cardsRefreshNonce: number;
    cardsSnapshotsRef: MutableRefObject<Map<string, CardsViewSnapshot>>;
    tabsStateRef: MutableRefObject<TabsState>;
    cardsRenamedFile: CardsRenamedFile | null;
    onOpenCardsFile: (path: string) => void;
    onCreateCardsDocument: (path: string) => void;
    onRenameCardsFile: (path: string) => void;
    onMissingCardsFolder: (path: string) => void;
    visibleTimelinePath: string | null;
    timelineTab: TabDocState | null;
    timelineRefreshNonce: number;
    onOpenTimelineFile: (path: string) => void;
    onMissingTimelineFolder: () => void;
    activeBoardPath: string | null;
    kanbanBoardRef: RefObject<KanbanBoardViewHandle | null>;
    browserOnline: boolean;
    dirtyTabPaths: Set<string>;
    boardRefreshNonce: number;
    onOpenBoardFile: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
    onOpenBoardConflictCompare: (filePath: string, mineContentOverride?: string) => Promise<void>;
    onBoardCardRenamed: (oldPath: string, newPath: string, newName: string) => void;
    onTrashBoardCardFile: (cardPath: string) => Promise<boolean>;
    onBoardIndexRefresh: () => void;
    onDeactivateBoard: (dirPath: string) => void;
    desktopSettings: DesktopSettings | null;
    desktopSettingsBusy: boolean;
    onPickMainFolder: () => void;
    onStartQuickInbox: () => void;
    onUnauthorized: () => void;
  };
  ai: {
    eligible: boolean;
    config: AiConfigResponse;
    openSignal: number;
    promptOpen: boolean;
    selection: AiSelection;
    docMutationVersion: number;
    getEditorSelection: () => AiSelection | null;
    shouldIgnoreGlobalEscape: () => boolean;
    onFocusEditor: () => void;
    getDocMutationCount: () => number;
    getEditorContext: () => ReturnType<MarkdownEditorHandle['getAiContext']> | null;
    onInsertAnswer: (text: string) => boolean;
    onReplaceTarget: (params: {
      from: number;
      to: number;
      expectedText: string;
      nextText: string;
      expectedMutationCount: number;
    }) => boolean;
    onOpenChange: (open: boolean) => void;
    onSelectionChange: (selection: AiSelection) => void;
    onShowToast: (msg: string) => void;
  };
  children?: ReactNode;
}

export function DesktopWorkspaceShell({
  layout,
  tabs,
  sidebar,
  banners,
  toolbar,
  docState,
  docSearch,
  excalidraw,
  views,
  ai,
  children,
}: DesktopWorkspaceShellProps) {
  const {
    isDesktopApp,
    viewport,
    finePointer,
    fineHover,
    desktopHelpers,
    hasMainFolder,
    focusMode,
    setFocusMode,
    sidebarOpen,
    tabletDrawerOpen,
    setTabletDrawerOpen,
    showDesktopSidebar,
    hasStatusFloor,
    editorDragActive,
    setEditorDragActive,
    dragDepthRef,
    paperCardRef,
    paperCardMainRef,
    language,
  } = layout;

  const { doc, reading, compareSession, missingOnDisk, editorHandleRef } = docState;

  const sidebarElement = (
    <DesktopSidebar
      tree={sidebar.tree}
      dirs={sidebar.dirs}
      files={sidebar.files}
      kanbanDirs={sidebar.kanbanDirSet}
      assetsDir={sidebar.assetsDir}
      activeTemplatesDir={sidebar.activeTemplatesDir}
      activeFilePath={sidebar.activeFilePath}
      activeBoardPath={sidebar.activeBoardPath}
      expandedDirs={sidebar.expandedDirs}
      zoomedDir={viewport === 'desktop' ? sidebar.zoomedDir : null}
      enableContextMenu={viewport === 'desktop' && finePointer && hasMainFolder}
      enableContentSearch={viewport === 'desktop' && hasMainFolder}
      enableBigSearch={viewport === 'desktop'}
      disabled={isDesktopApp && !hasMainFolder}
      isDesktopApp={isDesktopApp}
      mainFolderName={sidebar.mainFolderName}
      searchInputRef={sidebar.searchInputRef}
      loading={sidebar.loading}
      error={sidebar.error}
      onToggleDir={sidebar.onToggleDir}
      onExpandDir={sidebar.onExpandDir}
      onZoomDir={sidebar.onZoomDir}
      onOpenFile={sidebar.onOpenFile}
      onOpenFileInNewTab={sidebar.onOpenFileInNewTab}
      onOpenBigSearch={sidebar.onOpenBigSearch}
      onOpenCreate={sidebar.onOpenCreate}
      onCreateSketch={sidebar.onCreateSketch}
      onRenameFile={sidebar.onRenameFile}
      onMoveFile={sidebar.onMoveFile}
      onOpenInDefaultApp={sidebar.onOpenInDefaultApp}
      onRevealInFinder={sidebar.onRevealInFinder}
      onTrashFile={sidebar.onTrashFile}
      onDeleteEmptyFolder={sidebar.onDeleteEmptyFolder}
      onOpenKanbanBoard={sidebar.onOpenKanbanBoard}
      onOpenTimelineView={sidebar.onOpenTimelineView}
      onOpenCardsView={sidebar.onOpenCardsView}
      onConvertToKanban={sidebar.onConvertToKanban}
      onDeactivateKanban={sidebar.onDeactivateKanban}
    />
  );

  return (
    <div
      className={`app-shell ${showDesktopSidebar ? 'sidebar-visible' : 'sidebar-collapsed'}${
        focusMode ? ' focus-active' : ''
      }`}
    >
      {/* Portrait tablet overlay drawer */}
      {viewport === 'tablet' && tabletDrawerOpen && (
        <div
          className="drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTabletDrawerOpen(false);
          }}
        >
          <div className="drawer-panel">{sidebarElement}</div>
        </div>
      )}

      {/* Main pane: Layer 1 (app frame + titlebar in desktop) -> Layer 2 (chassis card) -> Layer 3 (editor card) */}
      <main className="editor-pane">
        {/* macOS Overlay titlebar med flikrad, snabbnotering och Fliköversikt (bara i Tauri-datorappen) */}
        {isDesktopApp && !focusMode && (
          <DesktopTabBar
            tabs={tabs.state.tabs}
            activeTabId={tabs.state.activeTabId}
            recentlyClosed={tabs.state.recentlyClosed}
            hasMainFolder={hasMainFolder}
            onSelectTab={tabs.onSelectTab}
            onCloseTab={tabs.onCloseTab}
            onReorderTabs={tabs.onReorderTabs}
            onNewDraftTab={tabs.onNewDraftTab}
            onReopenClosedTab={tabs.onReopenClosedTab}
          />
        )}
        {isDesktopApp && focusMode && (
          <div className="desktop-titlebar-focus" data-tauri-drag-region>
            {IS_WINDOWS && <WindowControls className="is-focus" />}
          </div>
        )}

        <div className={`chassis-card${hasStatusFloor ? ' has-status-floor' : ''}`}>
          {/* Utgången session (401) — behåller all text och erbjuder återinloggning */}
          {banners.sessionExpired && doc && (
            <div className="banner banner-auth" role="alert">
              <span>
                <strong>{translate('workspace.yourSessionHasExpired')}</strong>{' '}
                {translate('workspace.yourChangesAreStillInThe')}
              </span>
              <div className="banner-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={banners.onOpenRelogin}
                >
                  {translate('workspace.signInAgain')}
                </button>
              </div>
            </div>
          )}

          {/* Lagringsvarning vid misslyckad lokal kö-sparning (t.ex. QuotaExceededError) */}
          {banners.queueStorageWarning && (
            <div className="banner banner-missing" role="alert">
              <span>{banners.queueStorageWarning}</span>
            </div>
          )}

          {/* Bakgrundsköade filer som blockerats av 409 eller 404 */}
          {banners.visibleBlockedItems.map((item) => (
            <div key={item.path} className="banner banner-conflict" role="alert">
              <span>
                {translate('workspace.couldNotSave')} <strong>{getBaseName(item.path)}</strong> (
                {item.blocked === 'conflict'
                  ? translate('workspace.changedOnDisk')
                  : translate('workspace.fileMissingFromDisk')}
                )
              </span>
              <div className="banner-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => banners.onOpenBlockedFile(item.path)}
                >
                  {translate('workspace.open')}
                </button>
              </div>
            </div>
          ))}

          {/* 404-banner MÅSTE visas ovanför verktygsfältet enligt spec */}
          {banners.missingOnDisk && doc && (
            <div className="banner banner-missing" role="alert">
              <span>
                <strong>{translate('workspace.theFileIsNoLongerOn3')}</strong>{' '}
                {translate('workspace.movedOrDeletedOutsideFoveaChoose')}
              </span>
              <div className="banner-actions">
                {!reading && (
                  <button type="button" className="btn btn-primary" onClick={banners.onOpenSaveAs}>
                    {translate('workspace.saveAs')}
                  </button>
                )}
                <button type="button" className="btn" onClick={banners.onCloseMissingDoc}>
                  {translate('workspace.close')}
                </button>
              </div>
            </div>
          )}

          {!reading && banners.missingOnDisk && banners.showSaveAs && doc && (
            <form className="save-as-box" onSubmit={(e) => void banners.onSaveAsSubmit(e)}>
              <label>
                {translate('workspace.folder')}
                <input
                  type="text"
                  className="text-input"
                  placeholder={translate('workspace.mainFolderPlaceholder')}
                  value={banners.saveAsDir}
                  onChange={(e) => banners.setSaveAsDir(e.target.value)}
                  style={{ marginLeft: 6 }}
                />
              </label>
              <label>
                {translate('workspace.filename')}
                <input
                  type="text"
                  className="text-input"
                  placeholder={translate('workspace.filenameExample')}
                  value={banners.saveAsName}
                  onChange={(e) => banners.setSaveAsName(e.target.value)}
                  style={{ marginLeft: 6 }}
                  autoFocus
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={banners.saving}>
                {translate('workspace.saveNewFile')}
              </button>
              <button
                type="button"
                className="btn"
                onClick={banners.onCancelSaveAs}
                disabled={banners.saving}
              >
                {translate('workspace.cancel')}
              </button>
              {banners.saveAsError && <div className="error-inline">{banners.saveAsError}</div>}
            </form>
          )}

          {!focusMode && (
            <EditorToolbar
              viewport={viewport}
              sidebarOpen={sidebarOpen}
              tabletDrawerOpen={tabletDrawerOpen}
              hasDoc={Boolean(doc)}
              docPath={doc?.path ?? ''}
              docName={doc?.isDraft ? translate('workspace.newNote') : doc?.name ?? ''}
              isDraft={Boolean(doc?.isDraft)}
              fileCategory={doc?.fileCategory ?? 'markdown'}
              isReadOnly={Boolean(doc?.readOnly)}
              tooLarge={Boolean(doc?.tooLargeError || doc?.readError)}
              missingOnDisk={missingOnDisk}
              isDirty={
                doc?.fileCategory === 'excalidraw' ? excalidraw.tabState.dirty : toolbar.isDirty
              }
              saving={
                doc?.fileCategory === 'excalidraw' ? excalidraw.tabState.saving : toolbar.saving
              }
              queuedWaiting={
                toolbar.isOpenDocQueued &&
                !toolbar.conflictActive &&
                !missingOnDisk &&
                !banners.sessionExpired
              }
              hasErrorState={toolbar.conflictActive || banners.sessionExpired || missingOnDisk}
              lineWidth={toolbar.lineWidth}
              typewriterMode={toolbar.typewriterMode}
              focusMode={focusMode}
              reading={toolbar.reading}
              onToggleReading={toolbar.canRead ? toolbar.onToggleReading : undefined}
              themeMode={toolbar.activeAppearance.mode}
              bulletThreads={toolbar.activeAppearance.bulletThreads}
              onToggleBulletThreads={toolbar.onToggleBulletThreads}
              smoothCursor={toolbar.activeAppearance.smoothCursor !== 'off'}
              onToggleSmoothCursor={toolbar.onToggleSmoothCursor}
              blockCursor={toolbar.activeAppearance.cursorStyle === 'block'}
              onToggleBlockCursor={toolbar.onToggleBlockCursor}
              menuOpen={toolbar.menuOpen}
              menuRef={toolbar.menuRef}
              isDesktopApp={isDesktopApp}
              hasMainFolder={hasMainFolder}
              onToggleSidebar={toolbar.onToggleSidebar}
              onMobileBack={toolbar.onMobileBack}
              onFormat={(cmd) => editorHandleRef.current?.runFormat(cmd)}
              onInsertNewSketch={toolbar.onInsertNewSketch}
              onInsertExistingSketch={toolbar.onInsertExistingSketch}
              onChangeLineWidth={toolbar.onChangeLineWidth}
              onToggleTypewriter={toolbar.onToggleTypewriter}
              onToggleFocus={toolbar.onToggleFocus}
              onSaveClick={toolbar.onSaveClick}
              onCaptureTemplatePosition={
                toolbar.canInsertTemplate
                  ? () => {
                      toolbar.templateMenuInsertRef.current =
                        editorHandleRef.current?.captureTemplateInsertion() ?? null;
                    }
                  : undefined
              }
              onInsertTemplate={
                toolbar.canInsertTemplate
                  ? () => {
                      const insert =
                        toolbar.templateMenuInsertRef.current ??
                        editorHandleRef.current?.captureTemplateInsertion() ??
                        null;
                      toolbar.templateMenuInsertRef.current = null;
                      toolbar.onCloseMenu();
                      if (insert) toolbar.onOpenTemplateInsertion(insert);
                    }
                  : undefined
              }
              onToggleMenu={toolbar.onToggleMenu}
              onOpenRename={toolbar.onOpenRename}
              onOpenMove={toolbar.onOpenMove}
              onOpenInDefaultApp={toolbar.onOpenInDefaultApp}
              onRevealInFinder={toolbar.onRevealInFinder}
              onTrashFile={toolbar.onTrashFile}
              onOpenTrash={toolbar.onOpenTrash}
              onPickMainFolder={toolbar.onPickMainFolder}
              onOpenDesktopSettings={toolbar.onOpenDesktopSettings}
              onOpenAbout={toolbar.onOpenAbout}
              onChangeTheme={toolbar.onChangeTheme}
              onLogout={toolbar.onLogout}
            />
          )}

          <div className="paper-stage">
            <div
              ref={paperCardRef}
              className={
                editorDragActive &&
                doc &&
                (doc.fileCategory ?? 'markdown') === 'markdown' &&
                !doc.readOnly &&
                desktopHelpers &&
                !compareSession
                  ? 'paper-card is-drop-active'
                  : 'paper-card'
              }
            >
              {/* Diskret fokus-avslutsknapp integrerad i kortets övre högra hörn (visas bara i fokusläge) */}
              {focusMode && (
                <button
                  type="button"
                  className="focus-exit-btn"
                  title={translate('workspace.exitFocusModeEsc')}
                  aria-label={translate('workspace.exitFocusMode')}
                  onClick={() => setFocusMode(false)}
                >
                  <CornersIn size={16} weight="regular" />
                </button>
              )}
              {showDesktopSidebar && sidebarElement}
              <div
                ref={paperCardMainRef}
                className="paper-card-main"
                onDragEnter={(e) => {
                  if (
                    reading ||
                    !doc ||
                    (doc.fileCategory ?? 'markdown') !== 'markdown' ||
                    doc.readOnly ||
                    !desktopHelpers ||
                    compareSession
                  )
                    return;
                  if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
                  dragDepthRef.current += 1;
                  setEditorDragActive(true);
                }}
                onDragOver={(e) => {
                  if (reading && Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'none';
                    return;
                  }
                  if (
                    !doc ||
                    (doc.fileCategory ?? 'markdown') !== 'markdown' ||
                    doc.readOnly ||
                    !desktopHelpers ||
                    compareSession
                  )
                    return;
                  if (!Array.from(e.dataTransfer?.types ?? []).includes('Files')) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                }}
                onDragLeave={() => {
                  if (!editorDragActive && dragDepthRef.current === 0) return;
                  dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
                  if (dragDepthRef.current === 0) {
                    setEditorDragActive(false);
                  }
                }}
                onDrop={(e) => {
                  if (reading) {
                    e.preventDefault();
                    return;
                  }
                  dragDepthRef.current = 0;
                  setEditorDragActive(false);
                  if (
                    !doc ||
                    (doc.fileCategory ?? 'markdown') !== 'markdown' ||
                    doc.readOnly ||
                    !desktopHelpers ||
                    compareSession
                  )
                    return;
                  if (e.defaultPrevented) return;
                  const droppedFiles = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
                  if (droppedFiles.length === 0) return;
                  e.preventDefault();
                  editorHandleRef.current?.uploadImageFiles(droppedFiles, {
                    x: e.clientX,
                    y: e.clientY,
                  });
                }}
              >
                {doc ? (
                  <>
                    {docState.conflictActive && !missingOnDisk && !compareSession && (
                      <div className="banner banner-conflict" role="alert">
                        <span>
                          <strong>{translate('errors.conflict')}</strong>{' '}
                          {translate('workspace.yourLocalChangesAreStillIntact')}
                        </span>
                        <div className="banner-actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={docState.onOpenCompare}
                            disabled={docState.compareLoading}
                          >
                            {docState.compareLoading
                              ? translate('workspace.loading2')
                              : translate('workspace.compareChanges')}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={docState.onReloadFromDisk}
                          >
                            {translate('workspace.reloadFromDisk')}
                          </button>
                          {!reading && (
                            <button
                              type="button"
                              className="btn btn-danger"
                              onClick={docState.onForceSave}
                            >
                              {translate('workspace.overwriteAnyway')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {docState.editorError && (
                      <div className="error-inline">{docState.editorError}</div>
                    )}

                    {doc.readOnly &&
                      !doc.tooLargeError &&
                      !doc.readError &&
                      (doc.fileCategory === 'log' || doc.encodingWarning) && (
                        <div className="readonly-notice-banner" role="status">
                          <WarningCircle size={15} weight="regular" aria-hidden="true" />
                          <span>
                            {doc.encodingWarning
                              ? translate('workspace.theFileCouldNotBeDecoded')
                              : translate('workspace.logFilesLogOpenInReading')}
                          </span>
                        </div>
                      )}

                    {!reading &&
                      docSearch.open &&
                      viewport === 'desktop' &&
                      finePointer &&
                      !doc.tooLargeError &&
                      !doc.readError &&
                      (doc.fileCategory === undefined ||
                        doc.fileCategory === 'markdown' ||
                        doc.fileCategory === 'text' ||
                        doc.fileCategory === 'log') &&
                      !compareSession && (
                        <DocumentSearchBar
                          query={docSearch.query}
                          replacement={docSearch.replacement}
                          showReplace={docSearch.showReplace}
                          allowReplace={!doc.readOnly}
                          activeIndex={docSearch.activeIndex}
                          totalMatches={docSearch.totalMatches}
                          focusTrigger={docSearch.focusTrigger}
                          onQueryChange={(nextQuery) => {
                            docSearch.setQuery(nextQuery);
                            const res = editorHandleRef.current?.setDocSearch(nextQuery, 0, true);
                            docSearch.setTotalMatches(res?.total ?? 0);
                            docSearch.setActiveIndex(res?.activeIndex ?? -1);
                          }}
                          onReplacementChange={docSearch.setReplacement}
                          onToggleReplace={() => docSearch.setShowReplace((v) => !v)}
                          onStepMatch={(delta) => {
                            if (docSearch.totalMatches <= 0) return;
                            const nextIdx =
                              (docSearch.activeIndex + delta + docSearch.totalMatches) %
                              docSearch.totalMatches;
                            const res = editorHandleRef.current?.setDocSearch(
                              docSearch.query,
                              nextIdx,
                              true,
                            );
                            if (res) {
                              docSearch.setTotalMatches(res.total);
                              docSearch.setActiveIndex(res.activeIndex);
                            }
                          }}
                          onReplaceCurrent={() => {
                            const res = editorHandleRef.current?.replaceDocSearchCurrent(
                              docSearch.query,
                              docSearch.replacement,
                              docSearch.activeIndex,
                            );
                            if (res) {
                              docSearch.setTotalMatches(res.total);
                              docSearch.setActiveIndex(res.activeIndex);
                            }
                          }}
                          onReplaceAll={() => {
                            const count =
                              editorHandleRef.current?.replaceDocSearchAll(
                                docSearch.query,
                                docSearch.replacement,
                              ) ?? 0;
                            docSearch.setTotalMatches(0);
                            docSearch.setActiveIndex(-1);
                            if (count > 0) {
                              docSearch.showToast(() =>
                                translate(
                                  count === 1 ? 'workspace.replacedOne' : 'workspace.replacedMany',
                                  { count },
                                ),
                              );
                            }
                          }}
                          onClose={() => {
                            docSearch.setOpen(false);
                            editorHandleRef.current?.setDocSearch('', -1, false);
                            editorHandleRef.current?.focus();
                          }}
                        />
                      )}

                    {compareSession?.filePath === doc.path && (
                      <ConflictCompareView
                        fileName={doc.name}
                        mineContent={doc.content}
                        diskContent={compareSession.diskContent}
                        diskChangedAgain={compareSession.diskChangedAgain}
                        busy={compareSession.busy}
                        error={compareSession.error?.() ?? null}
                        onRefreshDisk={docState.onRefreshCompare}
                        onApply={docState.onApplyCompare}
                        onCancel={docState.onCancelCompare}
                      />
                    )}

                    {reading && !compareSession && (
                      <ReadingModeView
                        key={doc.path}
                        filePath={doc.path}
                        rootKey={docState.previewRootKey}
                        knownFiles={docState.files}
                        content={doc.content}
                        lineWidth={docState.lineWidth}
                        excalidrawVersions={excalidraw.versions}
                        onOpenImage={docState.onOpenImage}
                        onOpenLink={docState.onOpenMarkdownLink}
                        onOpenWikiLink={docState.onOpenWikiLink}
                      />
                    )}

                    {doc.tooLargeError || doc.readError ? (
                      <FileCard
                        fileName={doc.name}
                        filePath={doc.path}
                        size={doc.tooLargeError?.size ?? doc.size}
                        reason={
                          doc.tooLargeError
                            ? translate('workspace.theFileExceedsTheInApp', {
                                value1: formatFileSize(doc.tooLargeError.maxBytes, language) ?? '',
                              })
                            : doc.readError ?? translate('workspace.couldNotOpenTheFileIn2')
                        }
                        isError
                        primaryLabel={
                          isDesktopApp
                            ? translate('workspace.openInDefaultApp')
                            : translate('workspace.download')
                        }
                        primaryKind={isDesktopApp ? 'open' : 'download'}
                        primaryHref={
                          isDesktopApp
                            ? undefined
                            : buildAssetUrl(doc.path, '', { download: true })
                        }
                        onPrimaryAction={
                          isDesktopApp ? () => docState.onOpenInDefaultApp(doc.path) : undefined
                        }
                      />
                    ) : doc.fileCategory === 'excalidraw' &&
                      isExcalidrawJsonFileName(doc.path) &&
                      !excalidraw.canEdit ? (
                      <ExcalidrawPreviewViewer
                        key={`${doc.path}:${doc.docVersion}`}
                        rootKey={docState.previewRootKey}
                        filePath={doc.path}
                        fileName={doc.name}
                        size={doc.size}
                        cacheKey={doc.etag || excalidraw.versions[doc.path] || doc.mtime}
                        isDesktopApp={isDesktopApp}
                        onDimensionsChange={docState.setImageDimensions}
                        onOpenInDefaultApp={
                          isDesktopApp ? () => docState.onOpenInDefaultApp(doc.path) : undefined
                        }
                      />
                    ) : doc.fileCategory === 'image' ||
                      (doc.fileCategory === 'excalidraw' &&
                        (!excalidraw.canEdit || Boolean(excalidraw.readOnlyReasons[doc.path]))) ? (
                      <>
                        {doc.fileCategory === 'excalidraw' &&
                          excalidraw.readOnlyReasons[doc.path] && (
                            <div className="banner excalidraw-readonly-banner" role="status">
                              <span>{excalidraw.readOnlyReasons[doc.path]}</span>
                            </div>
                          )}
                        <ImageViewer
                          key={`${doc.path}:${doc.docVersion}`}
                          filePath={doc.path}
                          fileName={doc.name}
                          size={doc.size}
                          cacheKey={doc.etag || excalidraw.versions[doc.path] || doc.mtime}
                          isDesktopApp={isDesktopApp}
                          onDimensionsChange={docState.setImageDimensions}
                          onOpenInDefaultApp={
                            isDesktopApp ? () => docState.onOpenInDefaultApp(doc.path) : undefined
                          }
                        />
                      </>
                    ) : doc.fileCategory === 'excalidraw' ? (
                      <div className="excalidraw-tab-view">
                        <Suspense
                          fallback={
                            <div className="empty-state">
                              {translate('workspace.loadingSketchEditor')}
                            </div>
                          }
                        >
                          <LazyExcalidrawEditorPanel
                            key={`${doc.path}:${doc.docVersion}`}
                            panelRef={excalidraw.tabPanelRef}
                            filePath={doc.path}
                            fileName={doc.name}
                            initialContent={doc.content}
                            theme={excalidraw.resolvedTheme}
                            openMode={excalidraw.effectiveOpenMode}
                            isDesktopApp={isDesktopApp}
                            isTabView
                            conflictActive={Boolean(excalidraw.tabState.conflict)}
                            externalVersion={excalidraw.tabState.externalVersion}
                            readOnly={Boolean(doc.readOnly)}
                            saving={excalidraw.tabState.saving}
                            saveError={excalidraw.tabState.saveError}
                            onToggleOpenMode={excalidraw.onToggleOpenMode}
                            onExportSave={excalidraw.onTabExportSave}
                            onConvertToExcalidrawJson={
                              isExcalidrawSvgFileName(doc.path)
                                ? excalidraw.onConvertTabToJson
                                : undefined
                            }
                            onSceneParseError={(reason) => {
                              excalidraw.setReadOnlyReasons((prev) => ({
                                ...prev,
                                [doc.path]: reason,
                              }));
                              excalidraw.showToast(reason, { durationMs: 5000 });
                            }}
                            onDirtyChange={(dirty) =>
                              excalidraw.setTabState((prev) =>
                                prev.dirty === dirty ? prev : { ...prev, dirty },
                              )
                            }
                          />
                        </Suspense>
                      </div>
                    ) : doc.fileCategory === 'pdf' ? (
                      <PdfViewer
                        key={`${doc.path}:${doc.docVersion}`}
                        filePath={doc.path}
                        fileName={doc.name}
                        size={doc.size}
                        cacheKey={doc.mtime || doc.etag}
                        finePointer={finePointer}
                        isDesktopApp={isDesktopApp}
                        onOpenInDefaultApp={
                          isDesktopApp ? () => docState.onOpenInDefaultApp(doc.path) : undefined
                        }
                      />
                    ) : (
                      <div
                        inert={reading || undefined}
                        className={
                          reading
                            ? 'reading-hidden-editor'
                            : compareSession
                              ? 'editor-cm-hidden'
                              : 'editor-cm-wrapper'
                        }
                      >
                        <MarkdownEditor
                          filePath={
                            doc.isDraft
                              ? [docState.draftDir, '__draft__.md'].filter(Boolean).join('/')
                              : doc.path
                          }
                          isDraft={doc.isDraft}
                          inboxDir={docState.draftDir}
                          docVersion={doc.docVersion}
                          initialContent={doc.content}
                          mode={
                            (doc.fileCategory ?? 'markdown') === 'markdown'
                              ? 'markdown'
                              : 'plain-text'
                          }
                          readOnly={Boolean(doc.readOnly)}
                          isCodeFont={!doc.isDraft && isCodeFontTextFile(doc.name)}
                          bulletThreadsEnabled={!reading && docState.bulletThreadsEnabled}
                          bulletThreadsHover={fineHover}
                          smoothCursorMode={docState.effectiveSmoothCursorMode}
                          cursorStyle={docState.effectiveCursorStyle}
                          lineWidth={docState.lineWidth}
                          focusMode={focusMode}
                          typewriterMode={docState.typewriterMode}
                          aiPromptOpen={ai.eligible && ai.promptOpen}
                          onAiSelectionChange={
                            viewport === 'desktop' ? ai.onSelectionChange : undefined
                          }
                          desktopHelpers={desktopHelpers}
                          quickCommandsEnabled={!reading && viewport === 'desktop'}
                          onRequestTemplateInsert={docState.onRequestTemplateInsert}
                          missingOnDisk={missingOnDisk}
                          pendingJump={docState.pendingJump}
                          onJumpHandled={() => docState.setPendingJump(null)}
                          onDocSearchMatchesChange={(total, activeIdx) => {
                            if (docSearch.openRef.current) {
                              docSearch.setTotalMatches(total);
                              docSearch.setActiveIndex(activeIdx);
                            }
                          }}
                          onChange={docState.onEditorChange}
                          onSave={() => {
                            if (
                              !docState.readingRef.current &&
                              !missingOnDisk &&
                              !docState.showReloginModal &&
                              !compareSession &&
                              !doc.readOnly &&
                              !doc.tooLargeError &&
                              !doc.readError
                            ) {
                              docState.onSaveDoc();
                            }
                          }}
                          onStatsChange={docState.setDocStats}
                          onOpenWikiLink={docState.onOpenWikiLink}
                          onOpenMarkdownLink={
                            viewport === 'desktop' ? docState.onOpenMarkdownLink : undefined
                          }
                          onOpenExcalidrawPath={
                            excalidraw.canEdit ? excalidraw.onOpenPath : undefined
                          }
                          onValidateLinkTarget={docState.onValidateLinkTarget}
                          onOpenImage={docState.onOpenImage}
                          onImageError={docState.onImageError}
                          onUnauthorized={docState.onImageUnauthorized}
                          onUploadAsset={uploadAsset}
                          onFocusChange={docState.setEditorFocused}
                          onQuickOverlayOpenChange={(open) => {
                            docState.quickOverlayOpenRef.current = open;
                          }}
                          onDocMutation={docState.onDocMutation}
                          onRequestNewSketchInsert={docState.onRequestNewSketchInsert}
                          onRequestExistingSketchInsert={docState.onRequestExistingSketchInsert}
                          excalidrawVersions={excalidraw.versions}
                          rootKey={docState.previewRootKey}
                          files={docState.files}
                          zoomedDir={docState.zoomedDir}
                          rootLabel={docState.rootFolderLabel}
                          editorHandleRef={editorHandleRef}
                        />
                      </div>
                    )}
                  </>
                ) : views.visibleCardsPath ? (
                  <CardsView
                    key={views.cardsTab?.id ?? views.visibleCardsPath}
                    folderPath={views.visibleCardsPath}
                    refreshNonce={views.cardsRefreshNonce}
                    restoredView={
                      views.cardsTab
                        ? views.cardsSnapshotsRef.current.get(views.cardsTab.id)
                        : undefined
                    }
                    onRememberView={
                      views.cardsTab
                        ? (snapshot) => {
                            if (
                              views.tabsStateRef.current.tabs.some(
                                (tab) => tab.id === views.cardsTab!.id,
                              )
                            ) {
                              views.cardsSnapshotsRef.current.set(views.cardsTab!.id, snapshot);
                            }
                          }
                        : undefined
                    }
                    rootKey={docState.previewRootKey}
                    knownFiles={docState.files}
                    excalidrawVersions={excalidraw.versions}
                    onOpenFile={views.onOpenCardsFile}
                    onCreateDocument={views.onCreateCardsDocument}
                    onRenameFile={views.onRenameCardsFile}
                    renamedFile={views.cardsRenamedFile}
                    onMissingFolder={views.onMissingCardsFolder}
                    onUnauthorized={views.onUnauthorized}
                    onOpenImage={docState.onOpenImage}
                    onOpenLink={(path, href) => docState.onOpenMarkdownLink(href, path)}
                    onOpenWikiLink={docState.onOpenWikiLink}
                  />
                ) : views.visibleTimelinePath ? (
                  <TimelineView
                    key={`${views.timelineTab?.id ?? 'web'}:${views.visibleTimelinePath}`}
                    folderPath={views.visibleTimelinePath}
                    tabId={views.timelineTab?.id}
                    isActive
                    refreshNonce={views.timelineRefreshNonce}
                    onOpenFile={views.onOpenTimelineFile}
                    onMissingFolder={views.onMissingTimelineFolder}
                    onUnauthorized={views.onUnauthorized}
                  />
                ) : viewport === 'desktop' && views.activeBoardPath ? (
                  <KanbanBoardView
                    ref={views.kanbanBoardRef}
                    folderPath={views.activeBoardPath}
                    isOnline={isDesktopApp || views.browserOnline}
                    dirtyTabPaths={views.dirtyTabPaths}
                    externalRefreshNonce={views.boardRefreshNonce}
                    onOpenFileInEditor={views.onOpenBoardFile}
                    onOpenConflictCompare={views.onOpenBoardConflictCompare}
                    onCardRenamed={views.onBoardCardRenamed}
                    onTrashCardFile={views.onTrashBoardCardFile}
                    onBoardIndexRefresh={views.onBoardIndexRefresh}
                    onDeactivateBoard={views.onDeactivateBoard}
                  />
                ) : isDesktopApp && !hasMainFolder ? (
                  <div className="editor-placeholder desktop-empty-folder">
                    <strong>
                      {views.desktopSettings?.mainFolderStatus === 'missing'
                        ? translate('workspace.mainFolderNotFound')
                        : translate('workspace.selectAMainFolder')}
                    </strong>
                    <span>
                      {views.desktopSettings?.mainFolderStatus === 'missing' &&
                      views.desktopSettings.mainFolderError
                        ? translate('errors.invalid_main_folder')
                        : translate('workspace.chooseTheLocalFolderContainingThe')}
                    </span>
                    <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary desktop-pick-folder-btn"
                        disabled={views.desktopSettingsBusy}
                        onClick={views.onPickMainFolder}
                      >
                        <FolderOpen size={15} weight="regular" />
                        <span>{translate('workspace.chooseMainFolder')}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="editor-placeholder">
                    <FoveaLogo />
                    <strong>{translate('workspace.noFileOpen')}</strong>
                    <span>{translate('workspace.chooseAMarkdownFileInThe')}</span>
                    <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={views.onStartQuickInbox}
                      >
                        {translate('workspace.createNew')}
                      </button>
                    </div>
                  </div>
                )}
                {ai.eligible && doc && (
                  <AiPromptBar
                    docKey={
                      isDesktopApp && tabs.state.activeTabId
                        ? `${tabs.state.activeTabId}:${doc.path}`
                        : doc.isDraft
                          ? '__draft__'
                          : doc.path
                    }
                    aiConfig={ai.config}
                    readOnly={Boolean(doc.readOnly)}
                    focusMode={focusMode}
                    openSignal={ai.openSignal}
                    aiSelection={ai.selection}
                    getEditorSelection={ai.getEditorSelection}
                    shouldIgnoreGlobalEscape={ai.shouldIgnoreGlobalEscape}
                    onFocusEditor={ai.onFocusEditor}
                    docMutationVersion={ai.docMutationVersion}
                    getDocMutationCount={ai.getDocMutationCount}
                    getEditorContext={ai.getEditorContext}
                    onInsertAnswer={ai.onInsertAnswer}
                    onReplaceTarget={ai.onReplaceTarget}
                    onOpenChange={ai.onOpenChange}
                    onShowToast={ai.onShowToast}
                  />
                )}
              </div>
            </div>
          </div>

          {hasStatusFloor && doc && !doc.tooLargeError && !doc.readError && (
            <StatusBar
              stats={docState.docStats}
              mtime={doc.mtime}
              birthtime={doc.birthtime}
              size={doc.size}
              fileCategory={doc.fileCategory ?? 'markdown'}
              readOnly={reading || Boolean(doc.readOnly)}
              imageDimensions={doc.fileCategory === 'image' ? docState.imageDimensions : null}
            />
          )}
        </div>

        {!reading &&
          doc &&
          (doc.fileCategory ?? 'markdown') === 'markdown' &&
          !doc.readOnly &&
          !doc.tooLargeError &&
          !doc.readError &&
          viewport === 'tablet' && (
            <MobileFormatBar
              visible={docState.editorFocused}
              onFormat={(cmd) => editorHandleRef.current?.runFormat(cmd)}
              onIndent={(dir) => editorHandleRef.current?.indentList(dir)}
              onUndo={() => editorHandleRef.current?.undo()}
              onDismissKeyboard={() => editorHandleRef.current?.blur()}
            />
          )}
      </main>

      {children}
    </div>
  );
}
