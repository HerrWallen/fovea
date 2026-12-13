import { WebAppearanceMenu } from './components/WebAppearanceMenu';
import { useDocumentAutosave } from './hooks/useDocumentAutosave';
import { useFileOperations } from './hooks/useFileOperations';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { useWorkspaceTabs, type WorkspaceTabOpeners } from './hooks/useWorkspaceTabs';
import { translate, translateError } from './i18n/translations';
import { useI18n } from './i18n';
import { FoveaLogo } from './components/FoveaLogo';
import { FormEvent, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CornersIn, FolderOpen, WarningCircle } from '@phosphor-icons/react';
import {
  type AiConfigResponse,
  ApiError,
  buildAssetUrl,
  configureApiClient,
  createExcalidraw,
  createFile,
  createFolder,
  createInboxFile,
  createOrConvertKanbanBoard,
  deactivateKanbanBoard,
  deleteEmptyFolder,
  getAiConfig,
  getAuthMe,
  getFileMeta,
  getIndex,
  getKanbanCardDependents,
  type IndexResponse,
  logout,
  moveFile,
  readFile,
  renameFile,
  restoreTrashFile,
  saveFile,
  saveFileKeepalive,
  subscribeToFileChanges,
  trashFile,
  uploadAsset,
} from './api';
import { AboutModal } from './components/AboutModal';
import { resolveSidePanelTransition } from './lib/side-panel';
import { AiPromptBar } from './components/AiPromptBar';
import { BigSearchModal, type BigSearchOpenResult } from './components/BigSearchModal';
import {
  type AppearanceSettings,
  DesktopSettingsModal,
} from './components/DesktopSettingsModal';
import { DesktopSidebar } from './components/DesktopSidebar';
import { DesktopTabBar } from './components/DesktopTabBar';
import { WindowControls } from './components/WindowControls';
import { DESKTOP_PLATFORM, IS_WINDOWS, isPrimaryModifier } from './lib/platform';
import { ConflictCompareView } from './components/ConflictCompareView';
import { CreateItemModal } from './components/CreateItemModal';
import { InsertTemplateDialog } from './components/TemplatePicker';
import { renderTemplate, type TemplateIndex } from './lib/templates';
import { DocumentSearchBar } from './components/DocumentSearchBar';
import { ReadingModeView } from './components/ReadingModeView';
import { useReadingMode } from './lib/use-reading-mode';
import { EditorToolbar } from './components/EditorToolbar';
import { ExcalidrawConflictModal } from './components/ExcalidrawConflictModal';
import type { ExcalidrawEditorPanelHandle } from './components/ExcalidrawEditorPanel';
import { ExcalidrawModal } from './components/ExcalidrawModal';
import { ExcalidrawPreviewViewer } from './components/ExcalidrawPreviewViewer';
import { FileCard } from './components/FileCard';
import { FolderPickerModal } from './components/FolderPickerModal';
import { ImageLightbox } from './components/ImageLightbox';
import { ImageViewer } from './components/ImageViewer';
import { KanbanBoardView, type KanbanBoardViewHandle } from './components/KanbanBoardView';
import { CardsView, type CardsRenamedFile, type CardsViewSnapshot } from './components/CardsView';
import { TimelineView } from './components/TimelineView';
import { LoginForm } from './components/LoginForm';
import {
  MarkdownEditor,
  MarkdownEditorHandle,
  PendingJumpTarget,
  type SketchInsertContext,
  type TemplateInsertion,
} from './components/MarkdownEditor';
import { MobileFormatBar } from './components/MobileFormatBar';
import { MobileFileBrowser, MobileStartScreen } from './components/MobileViews';
import { PdfViewer } from './components/PdfViewer';
import { RenameModal } from './components/RenameModal';
import { SketchLinkPickerModal } from './components/SketchLinkPickerModal';
import { StatusBar } from './components/StatusBar';
import { TrashModal } from './components/TrashModal';
import type { AiSelection } from './lib/ai-prompt';
import { AutosaveController } from './lib/autosave';
import { triggerBackgroundSave } from './lib/background-save';
import { syncRenamedCardHeading } from './lib/card-heading';
import {
  type BigSearchOpenSource,
  type BigSearchScopeMode,
  type BigSearchSessionMemory,
  resolveBigSearchOpenState,
  shouldExitZoomForFolder,
} from './lib/big-search';
import {
  type ExcalidrawOpenMode,
  formatNowSketchBaseName,
  formatSketchCopyBaseName,
  formatSketchCopyFileName,
  getExcalidrawFileExtension,
  inspectExcalidrawSvg,
  loadWebExcalidrawOpenMode,
  resolveExactExcalidrawTarget,
  resolveWikiSketchTarget,
  saveWebExcalidrawOpenMode,
  stripExcalidrawExtension,
} from './lib/excalidraw';
import { clearExcalidrawPreviewCache } from './lib/excalidraw-preview';
import { useEmbeddedSketchWatcher } from './lib/use-embedded-sketch-watcher';
import type { CreateItemMode } from './lib/folder-picker';
import {
  confirmDesktopClose,
  changeChatGptAccount,
  clearDesktopChatGptModelPreference,
  getDesktopAiConfig,
  type ChatGptAccountAction,
  DesktopSettings,
  getDesktopBackendConfig,
  getDesktopSettings,
  isTauriDesktop,
  listenDesktopCloseRequested,
  listenDesktopMenuAction,
  openInDefaultApp,
  pickMainFolder,
  revealInFinder,
  setDesktopWindowTheme,
  updateDesktopAiSettings,
  updateDesktopSettings,
  type UpdateAiSettingsInput,
  type UpdateDesktopSettingsInput,
} from './lib/desktop';
import { resolveRelativeMarkdownLink } from './lib/markdown-link';
import { DEFAULT_PALETTE_ID, normalizePaletteId } from './lib/palettes';
import { useFocusMode } from './lib/useFocusMode';
import {
  applyBoardDeactivated,
  applyFileRenamedOrMoved,
  applyFileTrashed,
  clearPersistedTabs,
  closeTab,
  createEmptyTabsState,
  filterPersistedSnapshot,
  findTabByBoardPath,
  findTabByPath,
  findTabByTimelinePath,
  findTabByCardsPath,
  generateTabId,
  getActiveTab,
  getAdjacentTabId,
  getTabIdForShortcut,
  getTabTitle,
  isTabAttentionNeeded,
  isTabDirty,
  loadPersistedTabs,
  NewTabDocInput,
  openBoardInTab,
  openDraftTab,
  openFileInActiveTab,
  openFileInNewTab,
  openTimelineInTab,
  openCardsInTab,
  promoteDraftTab,
  pruneMissingTimelineTabs,
  pruneMissingCardsTabs,
  reconcileTabPathsWithIndex,
  removeRecentlyClosed,
  reorderTabs,
  savePersistedTabs,
  serializeTabsState,
  switchTab,
  type TabKind,
  TabDocState,
  TabsState,
  updateTab,
} from './lib/tabs';
import { canOpenCardsFolder } from './lib/cards';
import {
  buildNormalizedPathMap,
  findMatchingPath,
  isPathInSet,
  normalizePathKey,
  samePath,
} from './lib/path-normalize';
import { canOpenTimelineFolder } from './lib/timeline';
import { DocumentStats } from './lib/editor-stats';
import {
  extractTextFormatMeta,
  FileCategory,
  formatFileSize,
  getFileCategory,
  isCodeFontTextFile,
  isExcalidrawJsonFileName,
  isExcalidrawSvgFileName,
  isMarkdownFileName,
  MAX_IMAGE_FILE_BYTES,
  MAX_PDF_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  restoreTextFormat,
  type TextFormatMeta,
} from './lib/file-types';
import { isDraftOnlyPlaceholders } from './lib/image-paste';
import {
  clearSaveQueue,
  enqueueFileSave,
  enqueueInboxSave,
  findQueuedFile,
  flushSaveQueue,
  getBlockedQueueItems,
  getPendingQueueItems,
  isRetryableNetworkError,
  loadSaveQueue,
  markQueuedFileBlocked,
  QueueWriteResult,
  removeQueuedFile,
  removeQueuedFileIfUnchanged,
  removeQueuedInbox,
  RETRY_DELAYS_MS,
  SaveQueueItem,
} from './lib/save-queue';
import {
  normalizeCursorStyle,
  normalizeSmoothCursorMode,
  resolveEffectiveCursorStyle,
  resolveEffectiveSmoothCursorMode,
} from './editor/smoothCursor';
import {
  buildFileTree,
  buildFileUrl,
  buildTimelineUrl,
  buildCardsUrl,
  clearLastOpenFile,
  clearZoomedDir,
  getBaseName,
  getBoardFromUrl,
  getFileFromUrl,
  getParentDir,
  getTimelineFromUrl,
  getCardsFromUrl,
  isPathInsideDir,
  LineWidthMode,
  loadBulletThreads,
  loadCursorStyle,
  loadExpandedDirs,
  loadLastOpenFile,
  loadLineWidth,
  loadPaletteId,
  loadRawThemeMode,
  loadRecentFiles,
  loadSidebarOpen,
  loadSmoothCursor,
  loadThemeMode,
  loadZoomedDir,
  pruneRecentFiles,
  pushRecentFile,
  replaceRecentFile,
  saveBulletThreads,
  saveExpandedDirs,
  saveLastOpenFile,
  saveLineWidth,
  saveCursorStyle,
  saveSmoothCursor,
  savePaletteId,
  saveRecentFiles,
  saveSidebarOpen,
  saveThemeMode,
  saveZoomedDir,
  ThemeMode,
  updateBoardUrl,
  updateFileUrl,
  updateTimelineUrl,
  updateCardsUrl,
  validateZoomedDir,
} from './lib/storage';

const POLL_INTERVAL_MS = 4000;
const AUTOSAVE_DELAY_MS = 1700;
const FOLDER_VIEW_FOCUS_REFRESH_COOLDOWN_MS = 15_000;
const IS_DESKTOP_APP = isTauriDesktop();
const FINE_POINTER_QUERY = '(any-pointer: fine)';
const FINE_HOVER_QUERY = '(hover: hover) and (pointer: fine)';

export type ViewportMode = 'mobile' | 'tablet' | 'desktop';

function getActiveTemplatesDir({ templatesDir, templatesDirStatus }: Omit<TemplateIndex, 'files'>): string {
  return templatesDirStatus === 'configured' || templatesDirStatus === 'autodetected' ? templatesDir : '';
}

function replaceWithLoginUrl(): void {
  if (window.location.pathname === '/login') return;
  const cards = getCardsFromUrl();
  const timeline = getTimelineFromUrl();
  const bookmark = cards ? buildCardsUrl(cards) : timeline ? buildTimelineUrl(timeline) : '/';
  window.history.replaceState(null, '', `/login${bookmark.slice(1)}`);
}

function getViewportMode(): ViewportMode {
  if (IS_DESKTOP_APP) return 'desktop';
  if (typeof window === 'undefined') return 'desktop';
  if (window.innerWidth < 768) return 'mobile';
  if (window.innerWidth < 1024) return 'tablet';
  return 'desktop';
}

function hasFinePointer(): boolean {
  if (IS_DESKTOP_APP) return true;
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  return window.matchMedia(FINE_POINTER_QUERY).matches;
}

function hasFineHover(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia(FINE_HOVER_QUERY).matches;
}

export interface OpenDocument {
  path: string;
  name: string;
  etag: string;
  mtime?: string;
  birthtime?: string;
  size?: number;
  fileCategory?: FileCategory;
  readOnly?: boolean;
  encodingWarning?: boolean;
  hasBom?: boolean;
  lineEnding?: '\r\n' | '\n';
  textFormat?: TextFormatMeta;
  tooLargeError?: { size: number; maxBytes: number } | null;
  readError?: string | null;
  savedContent: string;
  content: string;
  docVersion: number;
  isDraft?: boolean;
  targetDir?: string;
  draftQueueId?: string;
}

export function toDiskPayload(
  content: string,
  target?: { textFormat?: TextFormatMeta; hasBom?: boolean; lineEnding?: '\r\n' | '\n' } | null,
): string {
  return restoreTextFormat(
    content,
    target?.textFormat ?? { hasBom: target?.hasBom, lineEnding: target?.lineEnding },
  );
}

const LazyExcalidrawEditorPanel = lazy(() => import('./components/ExcalidrawEditorPanel'));

export async function loadDocumentForTab(filePath: string): Promise<NewTabDocInput> {
  const category = getFileCategory(filePath) ?? 'markdown';
  if (category === 'image' || category === 'pdf') {
    try {
      const meta = await getFileMeta(filePath);
      const maxBytes = category === 'image' ? MAX_IMAGE_FILE_BYTES : MAX_PDF_FILE_BYTES;
      const tooLargeError =
        typeof meta.size === 'number' && meta.size > maxBytes
          ? { size: meta.size, maxBytes }
          : null;
      return {
        path: meta.path,
        name: getBaseName(meta.path),
        etag: meta.etag,
        mtime: meta.mtime,
        birthtime: meta.birthtime,
        size: meta.size,
        fileCategory: category,
        readOnly: true,
        tooLargeError,
        readError: null,
        savedContent: '',
        content: '',
      };
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
        throw err;
      }
      return {
        path: filePath,
        name: getBaseName(filePath),
        etag: '',
        fileCategory: category,
        readOnly: true,
        tooLargeError: null,
        readError: translateError(err, translate('workspace.theFileCouldNotBeRead')),
        savedContent: '',
        content: '',
      };
    }
  }

  try {
    const file = await readFile(filePath);
    const formatMeta = extractTextFormatMeta(file.content);
    return {
      path: file.path,
      name: file.name,
      etag: file.etag,
      mtime: file.mtime,
      birthtime: file.birthtime,
      size: file.size,
      fileCategory: getFileCategory(file.name) ?? category,
      readOnly: Boolean(file.readOnly),
      encodingWarning: Boolean(file.encodingWarning),
      hasBom: formatMeta.hasBom,
      lineEnding: formatMeta.lineEnding,
      textFormat: formatMeta,
      tooLargeError: null,
      readError: null,
      savedContent: formatMeta.normalized,
      content: formatMeta.normalized,
    };
  } catch (err) {
    if (err instanceof ApiError && err.code === 'file_too_large') {
      return {
        path: filePath,
        name: getBaseName(filePath),
        etag: '',
        size: err.size,
        fileCategory: category,
        readOnly: true,
        tooLargeError: {
          size: err.size ?? 0,
          maxBytes: err.maxBytes ?? MAX_TEXT_FILE_BYTES,
        },
        readError: null,
        savedContent: '',
        content: '',
      };
    }
    if (err instanceof ApiError && (err.status === 401 || err.status === 404)) {
      throw err;
    }
    return {
      path: filePath,
      name: getBaseName(filePath),
      etag: '',
      fileCategory: category,
      readOnly: true,
      tooLargeError: null,
      readError: translateError(err, translate('workspace.theFileCouldNotBeRead')),
      savedContent: '',
      content: '',
    };
  }
}

export interface CompareSession {
  filePath: string;
  diskContent: string;
  diskEtag: string;
  diskMtime?: string;
  diskBirthtime?: string;
  diskChangedAgain: boolean;
  busy: boolean;
  error: (() => string) | null;
}

export function App() {
  const { applyLanguage, language } = useI18n();
  // Auth state (skipped in Tauri desktop app, which bootstraps local backend config instead)
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'unauthenticated'>(() =>
    IS_DESKTOP_APP
      ? 'checking'
      : window.location.pathname === '/login'
        ? 'unauthenticated'
        : 'checking',
  );
  const [sessionExpired, setSessionExpired] = useState(false);
  const [showReloginModal, setShowReloginModal] = useState(false);

  // Desktop app (Tauri) local settings & tab engine state
  const [desktopSettings, setDesktopSettings] = useState<DesktopSettings | null>(null);
  const desktopSettingsRef = useRef<DesktopSettings | null>(null);
  desktopSettingsRef.current = desktopSettings;
  const [showDesktopSettings, setShowDesktopSettings] = useState(false);
  const showDesktopSettingsRef = useRef(false);
  showDesktopSettingsRef.current = showDesktopSettings;
  const [showAbout, setShowAbout] = useState(false);
  const showAboutRef = useRef(false);
  showAboutRef.current = showAbout;
  const [skipSettingsExit, setSkipSettingsExit] = useState(false);
  const [skipAboutExit, setSkipAboutExit] = useState(false);
  const paperCardRef = useRef<HTMLDivElement | null>(null);
  const aboutReturnFocusRef = useRef<HTMLElement | null>(null);

  const handleOpenAbout = useCallback(() => {
    if (showAboutRef.current) return;
    const transition = resolveSidePanelTransition(
      showDesktopSettingsRef.current ? 'settings' : 'none',
      'about',
      { settingsBusy: desktopSettingsBusyRef.current },
    );
    if (transition.blocked) return;
    let returnTarget: HTMLElement | null = null;
    if (transition.skipExitAnimation) {
      returnTarget = settingsReturnFocusRef.current;
      settingsReturnFocusRef.current = null;
      setSkipSettingsExit(true);
      setShowDesktopSettings(false);
    } else {
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement) {
        const wrapper = activeEl.closest('.menu-wrapper');
        const triggerBtn = wrapper?.querySelector<HTMLElement>('button');
        returnTarget =
          triggerBtn && activeEl.closest('.dropdown-menu') ? triggerBtn : activeEl;
      }
    }
    if (transition.shouldResetSettingsPreview) {
      setPreviewAppearance(null);
      setDesktopSettingsError(null);
    }
    aboutReturnFocusRef.current = returnTarget;
    setSkipAboutExit(false);
    setMenuOpen(false);
    setShowAbout(true);
  }, []);

  const handleCloseAbout = useCallback(() => {
    setSkipAboutExit(false);
    setShowAbout(false);
    const returnEl = aboutReturnFocusRef.current;
    aboutReturnFocusRef.current = null;
    if (returnEl) {
      requestAnimationFrame(() => {
        if (returnEl.isConnected) returnEl.focus();
      });
    }
  }, []);

  const handleOpenDesktopSettings = useCallback(() => {
    if (showDesktopSettingsRef.current || !desktopSettingsRef.current) return;
    if (hasSettingsBlockingModalRef.current) return;
    const transition = resolveSidePanelTransition(
      showAboutRef.current ? 'about' : 'none',
      'settings',
    );
    let returnTarget: HTMLElement | null = null;
    if (transition.skipExitAnimation) {
      returnTarget = aboutReturnFocusRef.current;
      aboutReturnFocusRef.current = null;
      setSkipAboutExit(true);
      setShowAbout(false);
    } else {
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement) {
        const wrapper = activeEl.closest('.menu-wrapper');
        const triggerBtn = wrapper?.querySelector<HTMLElement>('button');
        returnTarget =
          triggerBtn && activeEl.closest('.dropdown-menu') ? triggerBtn : activeEl;
      }
    }
    settingsReturnFocusRef.current = returnTarget;
    setSkipSettingsExit(false);
    setMenuOpen(false);
    setDesktopSettingsError(null);
    setPreviewAppearance(null);
    setShowDesktopSettings(true);
  }, []);
  const [desktopSettingsBusy, setDesktopSettingsBusy] = useState(false);
  const desktopSettingsBusyRef = useRef(false);
  desktopSettingsBusyRef.current = desktopSettingsBusy;
  const [desktopSettingsError, setDesktopSettingsError] = useState<string | null>(null);
  const [aiConfig, setAiConfig] = useState<AiConfigResponse>({ enabled: false, providers: [] });
  const aiConfigGeneration = useRef(0);
  const [aiOpenSignal, setAiOpenSignal] = useState(0);
  const [aiPromptOpen, setAiPromptOpen] = useState(false);
  const [aiSelection, setAiSelection] = useState<AiSelection>({ from: 0, to: 0, hasSelection: false });
  const [docMutationVersion, setDocMutationVersion] = useState(0);
  const hasMainFolder = !IS_DESKTOP_APP || desktopSettings?.mainFolderStatus === 'ok';
  const [tabsState, setTabsState] = useState<TabsState>(createEmptyTabsState);
  const [renameTargetPath, setRenameTargetPath] = useState<string | null>(null);
  const [renameSyncHeading, setRenameSyncHeading] = useState(false);
  const [moveTargetPath, setMoveTargetPath] = useState<string | null>(null);
  const [pendingCloseGuard, setPendingCloseGuard] = useState<
    | { kind: 'tab'; tabId: string; fileNames: string[] }
    | { kind: 'app'; fileNames: string[] }
    | null
  >(null);

  // Viewport & layout state
  const [viewport, setViewport] = useState<ViewportMode>(getViewportMode);
  const [finePointer, setFinePointer] = useState<boolean>(hasFinePointer);
  const canEditExcalidraw = viewport === 'desktop' && finePointer;
  const canEditExcalidrawRef = useRef<boolean>(canEditExcalidraw);
  canEditExcalidrawRef.current = canEditExcalidraw;
  const [fineHover, setFineHover] = useState<boolean>(hasFineHover);
  const desktopHelpers = viewport !== 'mobile' && finePointer;
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(loadSidebarOpen);
  const [tabletDrawerOpen, setTabletDrawerOpen] = useState(false);
  const [mobileScreen, setMobileScreen] = useState<'start' | 'browser' | 'editor'>(() =>
    getFileFromUrl() ? 'editor' : getBoardFromUrl() ? 'browser' : 'start',
  );
  const [mobileBrowserInitialDir, setMobileBrowserInitialDir] = useState<string>(() =>
    IS_DESKTOP_APP ? '' : getBoardFromUrl() ?? '',
  );

  // Recursive file index and tree state
  const [dirs, setDirs] = useState<string[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [kanbanDirs, setKanbanDirs] = useState<string[]>([]);
  const kanbanDirsRef = useRef<string[]>([]);
  const kanbanDirSet = useMemo(() => new Set(kanbanDirs), [kanbanDirs]);
  const [assetsDir, setAssetsDir] = useState<string>('');
  const [templateFolder, setTemplateFolder] = useState<Omit<TemplateIndex, 'files'>>({
    templatesDir: '',
    templatesDirStatus: 'none',
  });
  const templateIndex = useMemo(() => ({ ...templateFolder, files }), [templateFolder, files]);
  const activeTemplatesDir = getActiveTemplatesDir(templateFolder);
  const [templateInsertion, setTemplateInsertion] = useState<TemplateInsertion | null>(null);
  const templateMenuInsertRef = useRef<TemplateInsertion | null>(null);
  const [inboxDir, setInboxDir] = useState<string>('');
  const [activeBoardPath, setActiveBoardPath] = useState<string | null>(() =>
    !IS_DESKTOP_APP ? getBoardFromUrl() : null,
  );
  const [activeTimelinePath, setTimelinePath] = useState<string | null>(null);
  const activeTimelinePathRef = useRef<string | null>(null);
  const setActiveTimelinePath = useCallback((path: string | null) => {
    activeTimelinePathRef.current = path;
    setTimelinePath(path);
  }, []);
  const [activeCardsPath, setCardsPath] = useState<string | null>(null);
  const activeCardsPathRef = useRef<string | null>(null);
  const setActiveCardsPath = useCallback((path: string | null) => {
    activeCardsPathRef.current = path;
    setCardsPath(path);
  }, []);
  const [cardsRefreshNonce, setCardsRefreshNonce] = useState(0);
  const [cardsRenamedFile, setCardsRenamedFile] = useState<CardsRenamedFile | null>(null);
  const cardsRenameNonceRef = useRef(0);
  const lastCardsFocusRefreshRef = useRef(-Infinity);
  const [timelineRefreshNonce, setTimelineRefreshNonce] = useState(0);
  const lastTimelineFocusRefreshRef = useRef(-Infinity);
  const activeTab = IS_DESKTOP_APP ? getActiveTab(tabsState) : null;
  const timelineTab = activeTab?.kind === 'timeline' ? activeTab : null;
  const visibleTimelinePath = viewport === 'desktop' && hasMainFolder
    ? timelineTab?.path ?? activeTimelinePath
    : null;
  const cardsSnapshotsRef = useRef(new Map<string, CardsViewSnapshot>());
  const cardsTab = activeTab?.kind === 'cards' ? activeTab : null;
  const visibleCardsPath = viewport === 'desktop' && hasMainFolder
    ? cardsTab?.path ?? activeCardsPath
    : null;
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  );
  const [boardRefreshNonce, setBoardRefreshNonce] = useState(0);
  const [deactivateBoardTarget, setDeactivateBoardTarget] = useState<string | null>(null);
  const [dependentsConfirm, setDependentsConfirm] = useState<{
    action: 'trash' | 'move';
    filePath: string;
    targetDir?: string;
    dependentPaths: string[];
  } | null>(null);
  const [indexLoading, setIndexLoading] = useState(true);
  const [indexError, setIndexError] = useState<string | null>(null);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(loadExpandedDirs);
  const [zoomedDir, setZoomedDir] = useState<string | null>(loadZoomedDir);
  const [recentFiles, setRecentFiles] = useState<string[]>(() =>
    IS_DESKTOP_APP ? [] : loadRecentFiles(),
  );
  const [editorDragActive, setEditorDragActive] = useState(false);

  // Open document & editor state
  const [doc, setDoc] = useState<OpenDocument | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [conflictActive, setConflictActive] = useState(false);
  const [compareSession, setCompareSession] = useState<CompareSession | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [missingOnDisk, setMissingOnDisk] = useState(false);

  const dirtyTabPaths = useMemo(() => {
    const set = new Set<string>();
    if (IS_DESKTOP_APP) {
      for (const tab of tabsState.tabs) {
        if (!tab.isDraft && tab.path && isTabDirty(tab)) {
          set.add(tab.path);
        }
      }
    }
    if (doc && !doc.isDraft && doc.path && doc.content !== doc.savedContent) {
      set.add(doc.path);
    }
    return set;
  }, [tabsState.tabs, doc]);

  // Save As state (for 404 deleted/moved file recovery)
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [saveAsDir, setSaveAsDir] = useState('');
  const [saveAsName, setSaveAsName] = useState('');
  const [saveAsError, setSaveAsError] = useState<string | null>(null);

  // File menu (⋯) + Create / Rename / Move / Trash modals
  const [menuOpen, setMenuOpen] = useState(false);
  const [createModalState, setCreateModalState] = useState<{
    initialMode: CreateItemMode;
    contextDir: string | null;
    lockFolder?: boolean;
  } | null>(null);
  const [showRenameModal, setShowRenameModal] = useState(false);
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [showTrashModal, setShowTrashModal] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Theme, writing modes & status bar state
  const [committedAppearance, setCommittedAppearance] = useState<AppearanceSettings>(() => ({
    mode: loadThemeMode(),
    paletteId: IS_DESKTOP_APP ? loadPaletteId() : DEFAULT_PALETTE_ID,
    bulletThreads: loadBulletThreads(),
    smoothCursor: IS_DESKTOP_APP ? 'normal' : loadSmoothCursor() ? 'normal' : 'off',
    cursorStyle: IS_DESKTOP_APP ? 'line' : loadCursorStyle(),
  }));
  const [previewAppearance, setPreviewAppearance] = useState<AppearanceSettings | null>(null);
  const activeAppearance = previewAppearance ?? committedAppearance;
  const bulletThreadsEnabled = !IS_DESKTOP_APP && !fineHover ? true : activeAppearance.bulletThreads;
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const effectiveSmoothCursorMode = resolveEffectiveSmoothCursorMode({
    isDesktopViewport: viewport === 'desktop' && finePointer,
    reducedMotion: prefersReducedMotion,
    mode: activeAppearance.smoothCursor,
  });
  const effectiveCursorStyle = resolveEffectiveCursorStyle({
    isDesktopViewport: viewport === 'desktop' && finePointer,
    style: activeAppearance.cursorStyle,
  });
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );
  const resolvedTheme: 'light' | 'dark' =
    activeAppearance.mode === 'system' ? (systemDark ? 'dark' : 'light') : activeAppearance.mode;
  const userChangedAppearanceRef = useRef<boolean>(false);
  const appearancePersistSeqRef = useRef<number>(0);
  const appearancePersistChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastConfirmedAppearanceRef = useRef<AppearanceSettings>(committedAppearance);
  const lastWindowThemeModeRef = useRef<ThemeMode | null>(null);
  const windowThemeSeqRef = useRef<number>(0);
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null);
  const [lineWidth, setLineWidth] = useState<LineWidthMode>(loadLineWidth);
  const { focusMode, setFocusMode, typewriterMode, setTypewriterMode } = useFocusMode({
    autoTypewriterInFocus: Boolean(IS_DESKTOP_APP && desktopSettings?.focusWithTypewriter),
  });
  const { canRead, reading, setReading, resetWebReading } = useReadingMode(doc, IS_DESKTOP_APP ? tabsState : null);
  const readingRef = useRef(reading);
  readingRef.current = reading;
  useEffect(() => {
    if (reading && focusMode) setFocusMode(false);
  }, [reading, focusMode, setFocusMode]);
  const [editorFocused, setEditorFocused] = useState(false);
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);
  const [docStats, setDocStats] = useState<DocumentStats>({
    line: 1,
    column: 1,
    selectedChars: 0,
    words: 0,
    chars: 0,
  });

  // Offline save queue state (disabled in Tauri desktop app where all writes go to local disk)
  const [saveQueue, setSaveQueue] = useState<SaveQueueItem[]>(() =>
    IS_DESKTOP_APP ? [] : loadSaveQueue(),
  );
  const [queueStorageWarning, setQueueStorageWarning] = useState<string | null>(null);

  // Desktop document search & replace (Cmd/Ctrl+F) + jump-to-line from content search
  const [docSearchOpen, setDocSearchOpen] = useState(false);
  const [docSearchQuery, setDocSearchQuery] = useState('');
  const [docSearchReplacement, setDocSearchReplacement] = useState('');
  const [docSearchShowReplace, setDocSearchShowReplace] = useState(false);
  const [docSearchActiveIndex, setDocSearchActiveIndex] = useState(-1);
  const [docSearchTotalMatches, setDocSearchTotalMatches] = useState(0);
  const [docSearchFocusTrigger, setDocSearchFocusTrigger] = useState(0);
  const [pendingJump, setPendingJump] = useState<PendingJumpTarget | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const [bigSearchState, setBigSearchState] = useState<{
    openId: number;
    initialQuery: string;
    initialSelectAll: boolean;
    initialScopeMode: BigSearchScopeMode;
  } | null>(null);
  const [bigSearchFocusTrigger, setBigSearchFocusTrigger] = useState(0);

  // Excalidraw integration state (modal + conflict + deferred insertion + cache-busting versions)
  const [webExcalidrawOpenMode, setWebExcalidrawOpenMode] = useState<ExcalidrawOpenMode>(() =>
    loadWebExcalidrawOpenMode(),
  );
  const [excalidrawVersions, setExcalidrawVersions] = useState<Record<string, string>>({});
  const [excalidrawReadOnlyReasons, setExcalidrawReadOnlyReasons] = useState<Record<string, string>>({});
  const [sketchPickerContext, setSketchPickerContext] = useState<SketchInsertContext | null>(null);
  const [excalidrawModal, setExcalidrawModal] = useState<{
    filePath: string | null;
    fileName: string;
    targetDir: string;
    insertContext: SketchInsertContext | null;
    svg: string | null;
    etag: string | null;
    externalVersion: number;
    saving: boolean;
    dirty: boolean;
    brokenJson?: boolean;
    saveError: string | null;
    conflict: { localSvg: string; copyName: string; busy: boolean; error: string | null } | null;
    savedCursorState: { scrollTop: number; anchor: number; head: number } | null;
  } | null>(null);
  const [tabExcalidrawState, setTabExcalidrawState] = useState<{
    saving: boolean;
    dirty: boolean;
    saveError: string | null;
    externalVersion: number;
    conflict: { filePath: string; fileName: string; localSvg: string; copyName: string; busy: boolean; error: string | null } | null;
  }>({
    saving: false,
    dirty: false,
    saveError: null,
    externalVersion: 0,
    conflict: null,
  });

  useEffect(() => {
    setTabExcalidrawState((prev) => ({
      ...prev,
      saving: false,
      dirty: false,
      saveError: null,
      conflict: null,
    }));
  }, [doc?.path, doc?.docVersion]);

  const isAiBarEligible = Boolean(
    !reading && aiConfig.enabled &&
      viewport === 'desktop' &&
      doc &&
      !doc.tooLargeError &&
      !doc.readError &&
      (doc.fileCategory === undefined ||
        doc.fileCategory === 'markdown' ||
        doc.fileCategory === 'text' ||
        doc.fileCategory === 'log') &&
      !compareSession,
  );
  const isAiBarEligibleRef = useRef(isAiBarEligible);
  isAiBarEligibleRef.current = isAiBarEligible;

  useEffect(() => {
    if (authState !== 'authenticated') return;
    let cancelled = false;
    const generation = aiConfigGeneration.current;
    getAiConfig()
      .then((cfg) => {
        if (!cancelled && aiConfigGeneration.current === generation) setAiConfig(cfg);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authState]);

  // Subtle notice (with optional action button such as Undo)
  const [toast, setToast] = useState<{
    message: string | (() => string);
    actionLabel?: () => string;
    onAction?: () => void | Promise<void>;
  } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const editorHandleRef = useRef<MarkdownEditorHandle | null>(null);
  const kanbanBoardRef = useRef<KanbanBoardViewHandle | null>(null);
  const paperCardMainRef = useRef<HTMLDivElement | null>(null);
  const excalidrawModalPanelRef = useRef<ExcalidrawEditorPanelHandle | null>(null);
  const excalidrawTabPanelRef = useRef<ExcalidrawEditorPanelHandle | null>(null);
  const excalidrawModalRef = useRef(excalidrawModal);
  excalidrawModalRef.current = excalidrawModal;
  const tabExcalidrawDirtyRef = useRef(tabExcalidrawState.dirty);
  tabExcalidrawDirtyRef.current = tabExcalidrawState.dirty;
  const tabExcalidrawConflictRef = useRef(tabExcalidrawState.conflict);
  tabExcalidrawConflictRef.current = tabExcalidrawState.conflict;
  const autosaveRef = useRef<AutosaveController | null>(null);
  const creatingDraftRef = useRef(false);
  const bootstrappedAuthRef = useRef(false);
  const dragDepthRef = useRef(0);
  const flushingQueueRef = useRef(false);
  const retryStepRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!doc || !desktopHelpers || compareSession || reading) {
      dragDepthRef.current = 0;
      setEditorDragActive(false);
    }
  }, [doc, desktopHelpers, compareSession, viewport, reading]);

  useEffect(() => {
    if (!editorDragActive) return;
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setEditorDragActive(false);
    };
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('drop', clearDrag);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('drop', clearDrag);
      window.removeEventListener('blur', clearDrag);
    };
  }, [editorDragActive]);

  const openQueuedFile = useMemo(
    () => (doc && !doc.isDraft ? findQueuedFile(saveQueue, doc.path) : undefined),
    [doc, saveQueue],
  );
  const isOpenDraftQueued = Boolean(
    doc?.isDraft &&
      doc.draftQueueId &&
      saveQueue.some((item) => item.kind === 'inbox' && item.id === doc.draftQueueId),
  );
  const isOpenDocQueued = Boolean(openQueuedFile || isOpenDraftQueued);
  const pendingQueueItems = useMemo(() => getPendingQueueItems(saveQueue), [saveQueue]);
  const blockedQueueItems = useMemo(() => getBlockedQueueItems(saveQueue), [saveQueue]);
  const visibleBlockedItems = useMemo(
    () =>
      blockedQueueItems.filter(
        (item) => !(doc && !doc.isDraft && doc.path === item.path && (conflictActive || missingOnDisk)),
      ),
    [blockedQueueItems, doc, conflictActive, missingOnDisk],
  );

  const isDirty =
    doc !== null &&
    ((!doc.isDraft && (doc.content !== doc.savedContent || Boolean(openQueuedFile))) ||
      Boolean(doc.isDraft && doc.draftQueueId));

  const docRef = useRef<OpenDocument | null>(doc);
  const isDirtyRef = useRef<boolean>(isDirty);
  const savingRef = useRef<boolean>(saving);
  const dirsRef = useRef<string[]>(dirs);
  const filesRef = useRef<string[]>(files);
  const viewportRef = useRef<ViewportMode>(viewport);
  const visibleTimelinePathRef = useRef(visibleTimelinePath);
  const visibleCardsPathRef = useRef(visibleCardsPath);
  const zoomedDirRef = useRef<string | null>(zoomedDir);
  const compareSessionRef = useRef<CompareSession | null>(compareSession);
  const saveQueueRef = useRef<SaveQueueItem[]>(saveQueue);
  const docSearchOpenRef = useRef<boolean>(docSearchOpen);
  const docSearchQueryRef = useRef<string>(docSearchQuery);
  const lightboxImageRef = useRef<{ src: string; alt: string } | null>(lightboxImage);
  const bigSearchOpenRef = useRef<boolean>(Boolean(bigSearchState));
  const quickOverlayOpenRef = useRef<boolean>(false);
  const aiPromptOpenRef = useRef<boolean>(false);
  const missingOnDiskRef = useRef<boolean>(missingOnDisk);
  const bigSearchMemoryRef = useRef<BigSearchSessionMemory | null>(null);
  const bigSearchReturnFocusRef = useRef<HTMLElement | null>(null);
  const hasMainFolderRef = useRef<boolean>(hasMainFolder);
  const tabsStateRef = useRef<TabsState>(tabsState);
  const mainFolderRef = useRef<string | null>(desktopSettings?.mainFolder ?? null);
  const tabsHydratedRef = useRef<boolean>(false);
  const openRequestIdRef = useRef<number>(0);
  const lastPersistedTabsJsonRef = useRef<string>('');
  const openCompareForActiveRef = useRef<((currentEtag?: string) => Promise<void>) | null>(null);
  const refreshIndexRef = useRef<(() => Promise<unknown>) | null>(null);
  const indexRequestIdRef = useRef(0);
  const indexInFlightRef = useRef<{
    requestId: number;
    folder: string | null;
    promise: Promise<Awaited<ReturnType<typeof getIndex>> | null>;
  } | null>(null);
  const indexPendingRef = useRef(false);
  const prevShowDesktopSidebarRef = useRef<boolean | null>(null);
  const latestIndexRef = useRef<{ id: number; data: IndexResponse } | null>(null);
  const hydrateEditorFromTabRef = useRef<((tab: TabDocState | null) => void) | null>(null);
  const modalSubmitLockRef = useRef<boolean>(false);
  const hasSettingsBlockingModalRef = useRef<boolean>(false);
  hasSettingsBlockingModalRef.current = Boolean(
    createModalState ||
      templateInsertion ||
      showRenameModal ||
      showMoveModal ||
      showTrashModal ||
      showReloginModal ||
      pendingCloseGuard ||
      lightboxImage ||
      bigSearchState ||
      excalidrawModal ||
      sketchPickerContext ||
      tabExcalidrawState.conflict ||
      deactivateBoardTarget ||
      dependentsConfirm,
  );
  const hasBlockingModalRef = useRef<boolean>(false);
  hasBlockingModalRef.current = Boolean(
    hasSettingsBlockingModalRef.current ||
      showDesktopSettings ||
      showAbout ||
      compareSession,
  );
  const openCreateModal = useCallback(
    (opts?: { mode?: CreateItemMode; contextDir?: string | null; lockFolder?: boolean }) => {
      if (IS_DESKTOP_APP && !hasMainFolderRef.current) return;
      if (hasBlockingModalRef.current) return;
      setMenuOpen(false);
      setModalError(null);
      setCreateModalState({
        initialMode: opts?.mode ?? 'file',
        contextDir: opts?.contextDir ?? null,
        lockFolder: opts?.lockFolder,
      });
      void refreshIndexRef.current?.();
    },
    [],
  );
  const openBigSearch = useCallback(
    (source: BigSearchOpenSource, opts?: { bridgeQuery?: string }) => {
      if (viewportRef.current !== 'desktop') return;
      if (IS_DESKTOP_APP && !hasMainFolderRef.current) return;
      if (bigSearchOpenRef.current) {
        setBigSearchFocusTrigger((n) => n + 1);
        return;
      }
      if (hasBlockingModalRef.current) return;

      const editorSelection =
        source === 'shortcut'
          ? editorHandleRef.current?.getSelectedSingleLineText() ?? null
          : null;
      bigSearchReturnFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const resolved = resolveBigSearchOpenState({
        source,
        bridgeQuery: opts?.bridgeQuery,
        editorSelection,
        memory: bigSearchMemoryRef.current,
        zoomedDir: zoomedDirRef.current,
        dirs: dirsRef.current,
      });
      setMenuOpen(false);
      setBigSearchState({
        openId: Date.now() + Math.random(),
        initialQuery: resolved.query,
        initialSelectAll: resolved.selectAll,
        initialScopeMode: resolved.scopeMode,
      });
      void refreshIndexRef.current?.();
    },
    [],
  );
  const closeBigSearch = useCallback((reason: 'dismiss' | 'opened' = 'dismiss') => {
    setBigSearchState(null);
    const returnEl = bigSearchReturnFocusRef.current;
    bigSearchReturnFocusRef.current = null;
    if (reason === 'dismiss' && returnEl && returnEl.isConnected) {
      requestAnimationFrame(() => {
        if (returnEl.isConnected) {
          returnEl.focus();
        }
      });
    }
  }, []);
  const handleBigSearchSessionChange = useCallback(
    (query: string, scopeMode: BigSearchScopeMode) => {
      bigSearchMemoryRef.current = {
        query,
        zoomedDir: zoomedDirRef.current,
        scopeMode,
      };
    },
    [],
  );
  const pushScopedRecentFile = useCallback((filePath: string) => {
    if (IS_DESKTOP_APP && !mainFolderRef.current) return;
    const scope = IS_DESKTOP_APP ? mainFolderRef.current : null;
    setRecentFiles((prev) => pushRecentFile(prev, filePath, scope));
  }, []);
  const replaceScopedRecentFile = useCallback((oldPath: string, newPath: string) => {
    if (IS_DESKTOP_APP && !mainFolderRef.current) return;
    const scope = IS_DESKTOP_APP ? mainFolderRef.current : null;
    setRecentFiles((prev) => replaceRecentFile(prev, oldPath, newPath, scope));
  }, []);
  const removeScopedRecentFile = useCallback((filePath: string) => {
    if (IS_DESKTOP_APP && !mainFolderRef.current) return;
    const scope = IS_DESKTOP_APP ? mainFolderRef.current : null;
    setRecentFiles((prev) => saveRecentFiles(prev.filter((p) => !samePath(p, filePath)), scope));
  }, []);
  const pruneScopedRecentFiles = useCallback((fileSet: Set<string>) => {
    if (IS_DESKTOP_APP && !mainFolderRef.current) return;
    const scope = IS_DESKTOP_APP ? mainFolderRef.current : null;
    setRecentFiles((prev) => pruneRecentFiles(prev, fileSet, scope));
  }, []);
  docRef.current = doc;
  isDirtyRef.current = isDirty;
  savingRef.current = saving;
  dirsRef.current = dirs;
  filesRef.current = files;
  viewportRef.current = viewport;
  visibleTimelinePathRef.current = visibleTimelinePath;
  visibleCardsPathRef.current = visibleCardsPath;
  zoomedDirRef.current = zoomedDir;
  compareSessionRef.current = compareSession;
  saveQueueRef.current = saveQueue;
  docSearchOpenRef.current = docSearchOpen;
  docSearchQueryRef.current = docSearchQuery;
  lightboxImageRef.current = lightboxImage;
  bigSearchOpenRef.current = Boolean(bigSearchState);
  missingOnDiskRef.current = missingOnDisk;
  hasMainFolderRef.current = hasMainFolder;
  mainFolderRef.current = desktopSettings?.mainFolder ?? null;

  // Update tabsStateRef synchronously before queuing React state update so async
  // callers (create/open/close/switch tab) never read stale tab state under React 18 batching.
  const commitTabsState = useCallback((updater: (prev: TabsState) => TabsState): TabsState => {
    const next = updater(tabsStateRef.current);
    tabsStateRef.current = next;
    setTabsState(next);
    return next;
  }, []);

  useEffect(() => {
    const snapshots = cardsSnapshotsRef.current;
    for (const id of snapshots.keys()) {
      if (!tabsState.tabs.some((tab) => tab.id === id)) snapshots.delete(id);
    }
  }, [tabsState.tabs]);

  // Persist open tabs & recently closed tabs per Huvudmapp in Tauri desktop mode
  useEffect(() => {
    if (!IS_DESKTOP_APP || !tabsHydratedRef.current || !hasMainFolder || !desktopSettings?.mainFolder) {
      return;
    }
    const snapshotJson = JSON.stringify(serializeTabsState(tabsState));
    const cacheKey = `${desktopSettings.mainFolder}::${snapshotJson}`;
    if (lastPersistedTabsJsonRef.current === cacheKey) return;
    lastPersistedTabsJsonRef.current = cacheKey;
    savePersistedTabs(desktopSettings.mainFolder, tabsState);
  }, [tabsState, hasMainFolder, desktopSettings?.mainFolder]);

  // Mark root element in Tauri desktop mode so desktop-only frosted chrome CSS applies cleanly
  useEffect(() => {
    if (!IS_DESKTOP_APP) return;
    document.documentElement.setAttribute('data-desktop', 'true');
    document.documentElement.setAttribute('data-desktop-platform', DESKTOP_PLATFORM);
    return () => {
      document.documentElement.removeAttribute('data-desktop');
      document.documentElement.removeAttribute('data-desktop-platform');
    };
  }, []);

  const tree = useMemo(() => buildFileTree(dirs, files), [dirs, files]);

  // Keep system color scheme listener active so switching back to "system" always resolves cleanly
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Apply light/dark theme + desktop palette to <html> and <meta name="theme-color"> for PWA
  useEffect(() => {
    const resolved =
      activeAppearance.mode === 'system' ? (systemDark ? 'dark' : 'light') : activeAppearance.mode;
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.style.colorScheme = resolved;
    if (IS_DESKTOP_APP) {
      document.documentElement.setAttribute('data-desktop', 'true');
      document.documentElement.setAttribute('data-palette', activeAppearance.paletteId);
      if (lastWindowThemeModeRef.current !== activeAppearance.mode) {
        lastWindowThemeModeRef.current = activeAppearance.mode;
        const seq = ++windowThemeSeqRef.current;
        void setDesktopWindowTheme(activeAppearance.mode)
          .catch(() => {
            if (windowThemeSeqRef.current === seq) {
              lastWindowThemeModeRef.current = null;
            }
          });
      }
    } else {
      document.documentElement.removeAttribute('data-palette');
      const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.content = resolved === 'dark' ? '#1A1A1D' : '#FCFCFB';
      }
    }
  }, [activeAppearance.mode, activeAppearance.paletteId, systemDark]);

  // Update browser tab title to show current document name (+ unsaved dot)
  useEffect(() => {
    if (
      authState !== 'authenticated' ||
      !doc ||
      (viewport === 'mobile' && mobileScreen !== 'editor')
    ) {
      document.title = translate('app.name');
      return;
    }
    const displayName = doc.isDraft ? translate('workspace.newNote') : doc.name.replace(/\.md$/i, '') || translate('app.name');
    const hasUnsaved = isDirty || (Boolean(doc.isDraft) && doc.content.length > 0);
    document.title = hasUnsaved ? `• ${displayName}` : displayName;
  }, [authState, doc?.name, doc?.isDraft, doc?.content, isDirty, viewport, mobileScreen, language]);

  const handleChangeLineWidth = useCallback((mode: LineWidthMode) => {
    setLineWidth(mode);
    saveLineWidth(mode);
  }, []);

  // Exit focus mode on Escape or if viewport shrinks below desktop
  useEffect(() => {
    if (viewport !== 'desktop' && compareSession) {
      setCompareSession(null);
    }
    if (viewport !== 'desktop' && bigSearchState) {
      setBigSearchState(null);
    }
    if ((viewport !== 'desktop' || !finePointer) && docSearchOpen) {
      setDocSearchOpen(false);
    }
  }, [viewport, finePointer, compareSession, bigSearchState, docSearchOpen]);

  useEffect(() => {
    setDocSearchOpen(false);
    setDocSearchTotalMatches(0);
    setDocSearchActiveIndex(-1);
    setLightboxImage(null);
  }, [doc?.docVersion, doc === null]);

  useEffect(() => {
    if (!focusMode) return;
    if (viewport !== 'desktop') {
      setFocusMode(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          hasBlockingModalRef.current ||
          lightboxImageRef.current ||
          docSearchOpenRef.current ||
          bigSearchOpenRef.current ||
          quickOverlayOpenRef.current ||
          aiPromptOpenRef.current ||
          Boolean(excalidrawModalRef.current)
        ) {
          return;
        }
        e.preventDefault();
        setFocusMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusMode, viewport]);

  // Listen for responsive breakpoint and input capability changes.
  useEffect(() => {
    const pointerQuery = window.matchMedia?.(FINE_POINTER_QUERY);
    const hoverQuery = window.matchMedia?.(FINE_HOVER_QUERY);
    const reducedMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const onPointerChange = () => setFinePointer(hasFinePointer());
    const onHoverChange = () => setFineHover(hasFineHover());
    const onReducedMotionChange = () =>
      setPrefersReducedMotion(Boolean(reducedMotionQuery?.matches));
    const onResize = () => {
      setViewport(getViewportMode());
      onPointerChange();
    };
    window.addEventListener('resize', onResize);
    pointerQuery?.addEventListener('change', onPointerChange);
    hoverQuery?.addEventListener('change', onHoverChange);
    reducedMotionQuery?.addEventListener('change', onReducedMotionChange);
    onPointerChange();
    onHoverChange();
    onReducedMotionChange();
    return () => {
      window.removeEventListener('resize', onResize);
      pointerQuery?.removeEventListener('change', onPointerChange);
      hoverQuery?.removeEventListener('change', onHoverChange);
      reducedMotionQuery?.removeEventListener('change', onReducedMotionChange);
    };
  }, []);

  // Close ⋯ menu on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const showToast = useCallback(
    (
      message: string | (() => string),
      options?: {
        durationMs?: number;
        actionLabel?: () => string;
        onAction?: () => void | Promise<void>;
      },
    ) => {
      setToast({
        message,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
      });
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, options?.durationMs ?? 3000);
    },
    [],
  );

  const handleChangeTheme = useCallback(
    (mode: ThemeMode) => {
      userChangedAppearanceRef.current = true;
      if (!IS_DESKTOP_APP) {
        setCommittedAppearance((prev) => ({ ...prev, mode }));
        saveThemeMode(mode);
        return;
      }

      const seq = ++appearancePersistSeqRef.current;
      setCommittedAppearance((prev) => ({ ...prev, mode }));

      appearancePersistChainRef.current = appearancePersistChainRef.current
        .then(async () => {
          const updated = await updateDesktopSettings({ themeMode: mode });
          const nextAppearance: AppearanceSettings = {
            mode: updated.themeMode,
            paletteId: normalizePaletteId(updated.paletteId),
            bulletThreads: updated.bulletThreads,
            smoothCursor: normalizeSmoothCursorMode(updated.smoothCursor),
            cursorStyle: normalizeCursorStyle(updated.cursorStyle),
          };
          lastConfirmedAppearanceRef.current = nextAppearance;
          saveThemeMode(nextAppearance.mode);
          savePaletteId(nextAppearance.paletteId);
          saveBulletThreads(nextAppearance.bulletThreads);
          setDesktopSettings(updated);
          if (appearancePersistSeqRef.current === seq) {
            setCommittedAppearance(nextAppearance);
          }
        })
        .catch((err) => {
          if (appearancePersistSeqRef.current !== seq) return;
          const rollback = lastConfirmedAppearanceRef.current;
          setCommittedAppearance(rollback);
          saveThemeMode(rollback.mode);
          savePaletteId(rollback.paletteId);
          showToast(() => translateError(err, translate('workspace.couldNotSaveLightDarkMode')),
            { durationMs: 5000 },
          );
        });
    },
    [showToast],
  );

  const handleToggleBulletThreads = useCallback(() => {
    if (IS_DESKTOP_APP) return;
    const next = !committedAppearance.bulletThreads;
    setCommittedAppearance((prev) => ({ ...prev, bulletThreads: next }));
    saveBulletThreads(next);
  }, [committedAppearance.bulletThreads]);

  const handleToggleSmoothCursor = useCallback(() => {
    if (IS_DESKTOP_APP) return;
    const nextEnabled = committedAppearance.smoothCursor === 'off';
    setCommittedAppearance((prev) => ({
      ...prev,
      smoothCursor: nextEnabled ? 'normal' : 'off',
    }));
    saveSmoothCursor(nextEnabled);
  }, [committedAppearance.smoothCursor]);

  const handleToggleBlockCursor = useCallback(() => {
    if (IS_DESKTOP_APP) return;
    const nextStyle = committedAppearance.cursorStyle === 'block' ? 'line' : 'block';
    setCommittedAppearance((prev) => ({
      ...prev,
      cursorStyle: nextStyle,
    }));
    saveCursorStyle(nextStyle);
  }, [committedAppearance.cursorStyle]);

  const getAiDocMutationCount = useCallback(
    () => editorHandleRef.current?.getDocMutationCount() ?? 0,
    [],
  );
  const getAiEditorContext = useCallback(
    () => editorHandleRef.current?.getAiContext() ?? null,
    [],
  );
  const getAiEditorSelection = useCallback(
    () => editorHandleRef.current?.getAiSelection() ?? null,
    [],
  );
  const shouldIgnoreAiGlobalEscape = useCallback(() => {
    if (
      hasBlockingModalRef.current ||
      lightboxImageRef.current ||
      docSearchOpenRef.current ||
      bigSearchOpenRef.current ||
      quickOverlayOpenRef.current ||
      excalidrawModalRef.current
    ) {
      return true;
    }
    return Boolean(document.activeElement?.closest(
      '.editor-cm-wrapper .cm-table-cell, ' +
      '.editor-cm-wrapper .cm-editor :is(input, textarea, select, [contenteditable="true"]:not(.cm-content))',
    ));
  }, []);
  const handleAiInsertAnswer = useCallback(
    (text: string) => !readingRef.current && (editorHandleRef.current?.applyAiInsert(text) ?? false),
    [],
  );
  const handleAiReplaceTarget = useCallback(
    (params: {
      from: number;
      to: number;
      expectedText: string;
      nextText: string;
      expectedMutationCount: number;
    }) => !readingRef.current && (editorHandleRef.current?.applyAiReplace(params) ?? false),
    [],
  );
  const handleAiOpenChange = useCallback((open: boolean) => {
    aiPromptOpenRef.current = open;
    setAiPromptOpen(open);
  }, []);
  const handleAiSelectionChange = useCallback((selection: AiSelection) => {
    setAiSelection((previous) =>
      previous.from === selection.from && previous.to === selection.to &&
      previous.hasSelection === selection.hasSelection ? previous : selection,
    );
  }, []);
  const handleAiFocusEditor = useCallback(() => editorHandleRef.current?.focus(), []);
  const handleAiShowToast = useCallback(
    (msg: string) => showToast(msg),
    [showToast],
  );

  const applyQueueWrite = useCallback((res: QueueWriteResult) => {
    setSaveQueue(res.items);
    if (!res.ok && res.error) {
      setQueueStorageWarning(res.error);
    } else {
      setQueueStorageWarning(null);
    }
  }, []);

  const handleUnauthorized = useCallback(() => {
    try {
      localStorage.removeItem('fovea:has-session');
    } catch {
      // Ignore
    }
    if (docRef.current) {
      setSessionExpired(true);
      return;
    }
    bigSearchMemoryRef.current = null;
    bigSearchReturnFocusRef.current = null;
    setBigSearchState(null);
    setActiveTimelinePath(null);
    setActiveCardsPath(null);
    replaceWithLoginUrl();
    setAuthState('unauthenticated');
  }, [setActiveTimelinePath, setActiveCardsPath]);

  const handleImageUploadUnauthorized = useCallback(() => {
    handleUnauthorized();
    if (docRef.current) {
      setShowReloginModal(true);
    }
  }, [handleUnauthorized]);

  const handleZoomDir = useCallback((nextDir: string | null) => {
    if (nextDir !== zoomedDirRef.current) {
      bigSearchMemoryRef.current = null;
    }
    setZoomedDir(nextDir);
    saveZoomedDir(nextDir);
  }, []);

  const refreshIndex = useCallback(async (): Promise<Awaited<ReturnType<typeof getIndex>> | null> => {
    if (IS_DESKTOP_APP && !hasMainFolderRef.current) {
      indexInFlightRef.current = null;
      indexPendingRef.current = false;
      setDirs([]);
      setFiles([]);
      kanbanDirsRef.current = [];
      setKanbanDirs([]);
      setAssetsDir('');
      setTemplateFolder({ templatesDir: '', templatesDirStatus: 'none' });
      setIndexError(null);
      setIndexLoading(false);
      return null;
    }
    const folderAtStart = mainFolderRef.current;
    const inFlight = indexInFlightRef.current;
    if (inFlight && (!IS_DESKTOP_APP || inFlight.folder === folderAtStart)) {
      indexPendingRef.current = true;
      return inFlight.promise;
    }
    const requestId = ++indexRequestIdRef.current;
    setIndexError(null);
    const run = (async () => {
      try {
        const data = await getIndex();
        if (IS_DESKTOP_APP && mainFolderRef.current !== folderAtStart) {
          return null;
        }
        const latest = latestIndexRef.current;
        if (latest && latest.id > requestId) return latest.data;
        latestIndexRef.current = { id: requestId, data };
        setDirs((prev) =>
          prev.length === data.dirs.length && prev.every((v, i) => v === data.dirs[i])
            ? prev
            : data.dirs,
        );
        setFiles((prev) =>
          prev.length === data.files.length && prev.every((v, i) => v === data.files[i])
            ? prev
            : data.files,
        );
        const nextKanbanDirs = data.kanbanDirs ?? [];
        kanbanDirsRef.current = nextKanbanDirs;
        setKanbanDirs((prev) =>
          prev.length === nextKanbanDirs.length && prev.every((v, i) => v === nextKanbanDirs[i])
            ? prev
            : nextKanbanDirs,
        );
        setAssetsDir(data.assetsDir ?? '');
        const templatesDir = data.templatesDir ?? '';
        const templatesDirStatus = data.templatesDirStatus ?? 'none';
        setTemplateFolder((previous) =>
          previous.templatesDir === templatesDir && previous.templatesDirStatus === templatesDirStatus
            ? previous
            : { templatesDir, templatesDirStatus },
        );
        setInboxDir(data.inboxDir ?? '');
        setZoomedDir((prev) => {
          const validated = validateZoomedDir(prev, data.dirs);
          if (validated !== prev) {
            saveZoomedDir(validated);
            bigSearchMemoryRef.current = null;
          }
          return validated;
        });
        const fileSet = new Set(data.files);
        pruneScopedRecentFiles(fileSet);
        const existingDirs = new Set(data.dirs);
        const dirMap = buildNormalizedPathMap(data.dirs);
        const fileMap = buildNormalizedPathMap(data.files);
        setExpandedDirs((prev) => {
          let changed = false;
          const next = new Set<string>();
          for (const d of prev) {
            const canonical = dirMap.get(normalizePathKey(d)) ?? d;
            if (canonical !== d) changed = true;
            next.add(canonical);
          }
          if (changed) {
            saveExpandedDirs(next);
            return next;
          }
          return prev;
        });
        setDoc((prev) => {
          if (!prev || prev.isDraft || !prev.path) return prev;
          const canonical = fileMap.get(normalizePathKey(prev.path));
          if (canonical && canonical !== prev.path) {
            return { ...prev, path: canonical, name: getBaseName(canonical) || prev.name };
          }
          return prev;
        });
        if (IS_DESKTOP_APP) {
          const previousActiveId = tabsStateRef.current.activeTabId;
          const next = commitTabsState((prev) =>
            reconcileTabPathsWithIndex(
              pruneMissingCardsTabs(pruneMissingTimelineTabs(prev, existingDirs), existingDirs),
              { files: data.files, dirs: data.dirs, kanbanDirs: nextKanbanDirs },
            ),
          );
          if (next.activeTabId !== previousActiveId) {
            hydrateEditorFromTabRef.current?.(getActiveTab(next));
          }
        } else {
          const timelinePath = activeTimelinePathRef.current;
          if (timelinePath) {
            const canonicalTimeline = dirMap.get(normalizePathKey(timelinePath));
            if (!canonicalTimeline) {
              setActiveTimelinePath(null);
              if (samePath(getTimelineFromUrl(), timelinePath)) updateTimelineUrl(null, true);
            } else if (canonicalTimeline !== timelinePath) {
              setActiveTimelinePath(canonicalTimeline);
            }
          }
          const cardsPath = activeCardsPathRef.current;
          if (cardsPath) {
            const canonicalCards = dirMap.get(normalizePathKey(cardsPath));
            if (!canonicalCards) {
              setActiveCardsPath(null);
              if (samePath(getCardsFromUrl(), cardsPath)) updateCardsUrl(null, true);
              showToast(() => translate('cards.missingFolder'));
            } else if (canonicalCards !== cardsPath) {
              setActiveCardsPath(canonicalCards);
            }
          }
        }
        return data;
      } catch (err) {
        if (IS_DESKTOP_APP && mainFolderRef.current !== folderAtStart) {
          return null;
        }
        if (err instanceof ApiError && err.status === 401) {
          if (!IS_DESKTOP_APP) {
            handleUnauthorized();
          }
          return null;
        }
        setIndexError(translateError(err, translate('workspace.couldNotLoadTheFileIndex')));
        return null;
      } finally {
        if (indexInFlightRef.current?.requestId === requestId) {
          indexInFlightRef.current = null;
        }
        if (!IS_DESKTOP_APP || mainFolderRef.current === folderAtStart) {
          setIndexLoading(false);
        }
        if (indexPendingRef.current && (!IS_DESKTOP_APP || hasMainFolderRef.current)) {
          indexPendingRef.current = false;
          void refreshIndexRef.current?.();
        }
      }
    })();
    indexInFlightRef.current = { requestId, folder: folderAtStart, promise: run };
    return run;
  }, [handleUnauthorized, pruneScopedRecentFiles, commitTabsState, setActiveTimelinePath, setActiveCardsPath, showToast]);
  refreshIndexRef.current = refreshIndex;

  const toggleDir = useCallback((dirPath: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      const existing = findMatchingPath(next, dirPath);
      if (existing) {
        next.delete(existing);
      } else {
        next.add(dirPath);
      }
      saveExpandedDirs(next);
      return next;
    });
  }, []);

  const expandDir = useCallback((dirPath: string) => {
    if (!dirPath) return;
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      const parts = dirPath.split('/');
      for (let i = 0; i < parts.length; i++) {
        next.add(parts.slice(0, i + 1).join('/'));
      }
      saveExpandedDirs(next);
      return next;
    });
  }, []);

  const toggleSidebar = useCallback(() => {
    if (viewport === 'tablet') {
      setTabletDrawerOpen((prev) => {
        const next = !prev;
        if (next) void refreshIndex();
        return next;
      });
    } else if (viewport === 'desktop') {
      setSidebarOpen((prev) => {
        const next = !prev;
        saveSidebarOpen(next);
        if (next) void refreshIndex();
        return next;
      });
    }
  }, [viewport, refreshIndex]);

  const desktopDraftCreatesRef = useRef(new Map<string, Promise<boolean>>());
  const promoteDesktopDraft = useCallback((tabId: string, content: string): Promise<boolean> => {
    const pending = desktopDraftCreatesRef.current.get(tabId);
    if (pending) return pending;
    const tab = tabsStateRef.current.tabs.find((item) => item.id === tabId);
    if (!tab?.isDraft || isDraftOnlyPlaceholders(content)) return Promise.resolve(true);

    const draftIsActive = () => tabsStateRef.current.activeTabId === tabId;
    if (draftIsActive()) setSaving(true);
    const creation = createInboxFile(content, tab.targetDir).then((created) => {
      const next = commitTabsState((prev) => promoteDraftTab(prev, tabId, { ...created, savedContent: content }));
      const savedTab = next.tabs.find((item) => item.id === tabId);
      if (!savedTab) return true;
      if (draftIsActive()) {
        setDoc((prev) => prev?.isDraft ? {
          ...prev,
          path: created.path,
          name: created.name,
          etag: created.etag,
          mtime: created.mtime,
          birthtime: created.birthtime,
          savedContent: content,
          isDraft: false,
          targetDir: undefined,
        } : prev);
        setEditorError(null);
        updateFileUrl(created.path, true);
        saveLastOpenFile(created.path);
        if (savedTab.content !== content) autosaveRef.current?.schedule();
      }
      pushScopedRecentFile(created.path);
      void refreshIndex();
      return true;
    }, (err: unknown) => {
      const msg = translateError(err, translate('workspace.couldNotCreateTheQuickNote'));
      commitTabsState((prev) => updateTab(prev, tabId, (item) => ({ ...item, saveError: msg })));
      if (draftIsActive()) setEditorError(msg);
      return false;
    }).finally(() => {
      desktopDraftCreatesRef.current.delete(tabId);
      if (draftIsActive()) setSaving(false);
    });
    desktopDraftCreatesRef.current.set(tabId, creation);
    return creation;
  }, [commitTabsState, pushScopedRecentFile, refreshIndex]);

  const handleSave = useCallback(
    async (force = false): Promise<boolean> => {
      const current = docRef.current;
      if (!current) return true;
      if (IS_DESKTOP_APP && current.isDraft) {
        const tabId = tabsStateRef.current.activeTabId;
        return tabId ? promoteDesktopDraft(tabId, current.content) : true;
      }
      if (savingRef.current) return true;
      if (
        current.readOnly ||
        current.tooLargeError ||
        current.readError ||
        current.fileCategory === 'image' ||
        current.fileCategory === 'pdf'
      ) {
        return true;
      }

      if (current.isDraft) {
        if (!current.content) return true;
        if (creatingDraftRef.current) return false;
        if (!IS_DESKTOP_APP && typeof navigator !== 'undefined' && navigator.onLine === false) {
          const res = enqueueInboxSave({
            id: current.draftQueueId,
            content: current.content,
          });
          applyQueueWrite(res);
          setDoc((prev) =>
            prev && prev.isDraft ? { ...prev, draftQueueId: res.id } : prev,
          );
          retryStepRef.current = 0;
          setEditorError(null);
          return true;
        }
        creatingDraftRef.current = true;
        setSaving(true);
        try {
          const contentToSave = current.content;
          const created = await createInboxFile(contentToSave);
          if (current.draftQueueId) {
            applyQueueWrite(removeQueuedInbox(current.draftQueueId));
          }
          setDoc((prev) =>
            prev && prev.isDraft
              ? {
                  ...prev,
                  path: created.path,
                  name: created.name,
                  etag: created.etag,
                  mtime: created.mtime,
                  birthtime: created.birthtime,
                  savedContent: contentToSave,
                  isDraft: false,
                  draftQueueId: undefined,
                }
              : prev,
          );
          updateFileUrl(created.path, true);
          pushScopedRecentFile(created.path);
          saveLastOpenFile(created.path);
          void refreshIndex();
          return true;
        } catch (err) {
          if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
            setSessionExpired(true);
            return false;
          }
          if (!IS_DESKTOP_APP && isRetryableNetworkError(err)) {
            const latestContent = docRef.current?.isDraft
              ? docRef.current.content
              : current.content;
            const res = enqueueInboxSave({
              id: current.draftQueueId,
              content: latestContent,
            });
            applyQueueWrite(res);
            setDoc((prev) =>
              prev && prev.isDraft ? { ...prev, draftQueueId: res.id } : prev,
            );
            retryStepRef.current = 0;
            setEditorError(null);
            return true;
          }
          setEditorError(translateError(err, translate('workspace.couldNotSaveToTheInbox')));
          return false;
        } finally {
          creatingDraftRef.current = false;
          setSaving(false);
        }
      }

      if (!IS_DESKTOP_APP && !force && typeof navigator !== 'undefined' && navigator.onLine === false) {
        const diskPayload = toDiskPayload(current.content, current);
        const res = enqueueFileSave({
          path: current.path,
          content: diskPayload,
          baseEtag: current.etag,
        });
        applyQueueWrite(res);
        retryStepRef.current = 0;
        setEditorError(null);
        return true;
      }

      setSaving(true);
      setEditorError(null);
      autosaveRef.current?.cancel();
      try {
        const contentToSave = current.content;
        const diskPayload = toDiskPayload(contentToSave, current);
        const savedFormat = extractTextFormatMeta(diskPayload);
        const result = await saveFile(current.path, diskPayload, current.etag, force);
        if (!IS_DESKTOP_APP) {
          applyQueueWrite(
            removeQueuedFileIfUnchanged(current.path, diskPayload, result.etag),
          );
        }
        setDoc((prev) =>
          prev && prev.path === current.path
            ? {
                ...prev,
                etag: result.etag,
                mtime: result.mtime,
                birthtime: result.birthtime ?? prev.birthtime,
                size: result.size ?? prev.size,
                hasBom: savedFormat.hasBom,
                lineEnding: savedFormat.lineEnding,
                textFormat: savedFormat,
                savedContent: contentToSave,
              }
            : prev,
        );
        if (IS_DESKTOP_APP) {
          const matchingTab = findTabByPath(tabsStateRef.current, current.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({
                ...t,
                etag: result.etag,
                mtime: result.mtime,
                birthtime: result.birthtime ?? t.birthtime,
                size: result.size ?? t.size,
                hasBom: savedFormat.hasBom,
                lineEnding: savedFormat.lineEnding,
                textFormat: savedFormat,
                savedContent: contentToSave,
                hasConflict: false,
                missingOnDisk: false,
                saveError: null,
              })),
            );
          }
        }
        setConflictActive(false);
        setMissingOnDisk(false);
        setSessionExpired(false);
        autosaveRef.current?.resume();
        if (force) {
          showToast(() => translate('workspace.savedAndOverwroteChangesOnDisk'));
        }
        return true;
      } catch (err) {
        if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
          setSessionExpired(true);
          autosaveRef.current?.pause();
        } else if (err instanceof ApiError && err.status === 409) {
          setConflictActive(true);
          autosaveRef.current?.pause();
          void openCompareForActiveRef.current?.(err.currentEtag);
          if (IS_DESKTOP_APP) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({ ...t, hasConflict: true })),
              );
            }
          }
          if (!IS_DESKTOP_APP && findQueuedFile(saveQueueRef.current, current.path)) {
            applyQueueWrite(markQueuedFileBlocked(current.path, 'conflict'));
          }
        } else if (err instanceof ApiError && err.status === 404) {
          setMissingOnDisk(true);
          setConflictActive(false);
          autosaveRef.current?.pause();
          if (IS_DESKTOP_APP) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({
                  ...t,
                  missingOnDisk: true,
                  hasConflict: false,
                })),
              );
            }
          }
          if (!IS_DESKTOP_APP && findQueuedFile(saveQueueRef.current, current.path)) {
            applyQueueWrite(markQueuedFileBlocked(current.path, 'missing'));
          }
        } else if (!IS_DESKTOP_APP && isRetryableNetworkError(err)) {
          const latestContent =
            docRef.current && docRef.current.path === current.path
              ? docRef.current.content
              : current.content;
          const diskPayload = toDiskPayload(latestContent, current);
          applyQueueWrite(
            enqueueFileSave({
              path: current.path,
              content: diskPayload,
              baseEtag: current.etag,
            }),
          );
          retryStepRef.current = 0;
          setEditorError(null);
          return !force;
        } else {
          const msg = translateError(err, translate('workspace.couldNotSaveTheFile'));
          setEditorError(msg);
          if (IS_DESKTOP_APP) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({ ...t, saveError: msg })),
              );
            }
          }
        }
        return false;
      } finally {
        setSaving(false);
      }
    },
    [showToast, refreshIndex, applyQueueWrite, commitTabsState, promoteDesktopDraft],
  );

  const tabOpenersRef = useRef<WorkspaceTabOpeners | null>(null);
  const {
    hydrateEditorFromTab,
    snapshotActiveTabView,
    saveTabRecord,
    ensureCurrentSaved,
    switchToDesktopTab,
    handleReorderDesktopTabs,
    handleCloseDesktopTab,
    handleReopenClosedTab,
    handleDesktopAppCloseRequested,
  } = useWorkspaceTabs({
    isDesktopApp: IS_DESKTOP_APP,
    tabsStateRef,
    docRef,
    saveQueueRef,
    hasMainFolderRef,
    openRequestIdRef,
    autosaveRef,
    editorHandleRef,
    kanbanBoardRef,
    excalidrawTabPanelRef,
    excalidrawModalPanelRef,
    excalidrawModalRef,
    tabExcalidrawConflictRef,
    desktopDraftCreatesRef,
    openCompareForActiveRef,
    hydrateEditorFromTabRef,
    tabOpenersRef,
    setDoc,
    setActiveBoardPath,
    setCompareSession,
    setDocSearchOpen,
    setDocSearchTotalMatches,
    setDocSearchActiveIndex,
    setShowSaveAs,
    setMenuOpen,
    setConflictActive,
    setMissingOnDisk,
    setEditorError,
    setPendingJump,
    setPendingCloseGuard,
    commitTabsState,
    promoteDesktopDraft,
    handleSave,
    expandDir,
    pushScopedRecentFile,
    showToast,
  });

  const clearWebDocument = useCallback(() => {
    autosaveRef.current?.pause();
    setDoc(null);
    setActiveBoardPath(null);
    setActiveTimelinePath(null);
    setActiveCardsPath(null);
    setCompareSession(null);
    setConflictActive(false);
    setMissingOnDisk(false);
    setShowSaveAs(false);
    setEditorError(null);
    setMenuOpen(false);
  }, [setActiveTimelinePath, setActiveCardsPath]);

  const openKanbanBoard = useCallback(
    async (dirPath: string) => {
      if (viewportRef.current !== 'desktop') return;
      if (kanbanBoardRef.current) {
        const ok = await kanbanBoardRef.current.flushPendingSaves();
        if (!ok) return;
      }
      const requestId = ++openRequestIdRef.current;
      if (IS_DESKTOP_APP) {
        if (!hasMainFolderRef.current) return;
        const existing = findTabByBoardPath(tabsStateRef.current, dirPath);
        if (existing) {
          await switchToDesktopTab(existing.id);
          return;
        }
        const activeId = tabsStateRef.current.activeTabId;
        if (activeId) {
          snapshotActiveTabView();
          await saveTabRecord(activeId);
        }
        if (requestId !== openRequestIdRef.current) return;
        const nextId = generateTabId();
        let openedTabId = nextId;
        commitTabsState((prev) => {
          const res = openBoardInTab(prev, dirPath, getBaseName(dirPath), nextId);
          openedTabId = res.tabId;
          return res.state;
        });
        const openedTab = tabsStateRef.current.tabs.find((t) => t.id === openedTabId) ?? null;
        hydrateEditorFromTab(openedTab);
        return;
      }

      const savedOk = await ensureCurrentSaved();
      if (!savedOk || requestId !== openRequestIdRef.current) return;
      clearWebDocument();
      setActiveBoardPath(dirPath);
      updateBoardUrl(dirPath, false);
    },
    [switchToDesktopTab, snapshotActiveTabView, saveTabRecord, commitTabsState, hydrateEditorFromTab, ensureCurrentSaved, clearWebDocument],
  );

  const openFolderView = useCallback(
    async (kind: 'timeline' | 'cards', dirPath: string) => {
      const isCards = kind === 'cards';
      const canOpen = isCards ? canOpenCardsFolder : canOpenTimelineFolder;
      const index = latestIndexRef.current?.data;
      if (viewportRef.current !== 'desktop' ||
          !canOpen(dirPath, index?.assetsDir ?? '', index ? getActiveTemplatesDir(index) : '')) return;
      const requestId = ++openRequestIdRef.current;
      if (IS_DESKTOP_APP) {
        if (!hasMainFolderRef.current) return;
        const findTab = isCards ? findTabByCardsPath : findTabByTimelinePath;
        const existing = findTab(tabsStateRef.current, dirPath);
        if (existing) {
          await switchToDesktopTab(existing.id);
          return;
        }
        const activeId = tabsStateRef.current.activeTabId;
        if (activeId) {
          snapshotActiveTabView();
          await saveTabRecord(activeId);
        }
        if (requestId !== openRequestIdRef.current) return;
        const nextId = generateTabId();
        const openTab = isCards ? openCardsInTab : openTimelineInTab;
        const next = commitTabsState((prev) => openTab(prev, dirPath, getBaseName(dirPath), nextId).state);
        hydrateEditorFromTab(getActiveTab(next));
        return;
      }

      const savedOk = await ensureCurrentSaved();
      if (!savedOk || requestId !== openRequestIdRef.current || viewportRef.current !== 'desktop') return;
      clearWebDocument();
      if (isCards) {
        setActiveCardsPath(dirPath);
        updateCardsUrl(dirPath, false);
      } else {
        setActiveTimelinePath(dirPath);
        updateTimelineUrl(dirPath, false);
      }
    },
    [
      switchToDesktopTab, snapshotActiveTabView, saveTabRecord,
      commitTabsState, hydrateEditorFromTab, ensureCurrentSaved, clearWebDocument, setActiveTimelinePath, setActiveCardsPath,
    ],
  );

  const openTimelineView = useCallback((path: string) => openFolderView('timeline', path), [openFolderView]);
  const openCardsView = useCallback((path: string) => openFolderView('cards', path), [openFolderView]);
  tabOpenersRef.current = { openKanbanBoard, openTimelineView, openCardsView };

  const handleMissingCardsFolder = useCallback((path: string) => {
    if (IS_DESKTOP_APP) {
      const existingDirs = new Set(dirsRef.current);
      existingDirs.delete(path);
      const previousActiveId = tabsStateRef.current.activeTabId;
      const next = commitTabsState((prev) => pruneMissingCardsTabs(prev, existingDirs));
      if (next.activeTabId !== previousActiveId) hydrateEditorFromTab(getActiveTab(next));
    } else if (activeCardsPathRef.current === path) {
      setActiveCardsPath(null);
      if (getCardsFromUrl() === path) updateCardsUrl(null, true);
      showToast(() => translate('cards.missingFolder'));
    }
    void refreshIndex();
  }, [commitTabsState, hydrateEditorFromTab, refreshIndex, setActiveCardsPath, showToast]);

  const openFile = useCallback(
    async (
      filePath: string,
      options: {
        updateHistory?: boolean;
        target?: { line: number; query: string };
        mode?: 'active' | 'new-tab';
        skipKanbanFlush?: boolean;
      } = {},
    ): Promise<BigSearchOpenResult> => {
      const { updateHistory = true, target, mode = 'active', skipKanbanFlush = false } = options;
      const refreshFolderViewForMissingFile = () => {
        const timelinePath = visibleTimelinePathRef.current;
        if (timelinePath && isPathInsideDir(filePath, timelinePath)) {
          setTimelineRefreshNonce((n) => n + 1);
        }
        if (samePath(getParentDir(filePath), visibleCardsPathRef.current)) {
          setCardsRefreshNonce((n) => n + 1);
        }
      };

      if (!skipKanbanFlush && kanbanBoardRef.current) {
        const ok = await kanbanBoardRef.current.flushPendingSaves();
        if (!ok) return { ok: false };
      }

      if (IS_DESKTOP_APP) {
        if (!hasMainFolderRef.current) {
          return { ok: false, error: translate('workspace.noMainFolderSelected') };
        }

        // Deduplicate: if file is already open in any tab, switch to it instead
        const existingTab = findTabByPath(tabsStateRef.current, filePath);
        if (existingTab) {
          await switchToDesktopTab(existingTab.id, { target });
          return { ok: true };
        }

        const requestId = ++openRequestIdRef.current;
        const active = getActiveTab(tabsStateRef.current);
        const activeId = active?.id;
        // Keep the folder view when the document is opened from it.
        let effectiveMode = active?.kind === 'timeline' || active?.kind === 'cards' ? 'new-tab' : mode;
        if (activeId) {
          snapshotActiveTabView();
          const saveRes = await saveTabRecord(activeId);
          if (requestId !== openRequestIdRef.current) {
            return { ok: true };
          }
          // If active tab has an unresolved conflict/error, preserve its buffer in its tab and open clicked file in a new tab
          if (saveRes !== 'ok' && effectiveMode === 'active') {
            effectiveMode = 'new-tab';
          }
        }

        try {
          const docInput = await loadDocumentForTab(filePath);
          if (requestId !== openRequestIdRef.current) {
            return { ok: true };
          }
          const nextId = generateTabId();
          let openedTabId = nextId;
          commitTabsState((prev) => {
            const res =
              effectiveMode === 'new-tab'
                ? openFileInNewTab(prev, docInput, nextId)
                : openFileInActiveTab(prev, docInput, nextId);
            openedTabId = res.tabId;
            return res.state;
          });
          const openedTab = tabsStateRef.current.tabs.find((t) => t.id === openedTabId) ?? null;
          hydrateEditorFromTab(openedTab, { target });
          return { ok: true };
        } catch (err) {
          if (requestId !== openRequestIdRef.current) {
            return { ok: true };
          }
          if (err instanceof ApiError && err.status === 404) {
            refreshFolderViewForMissingFile();
            commitTabsState((prev) => removeRecentlyClosed(prev, filePath));
            removeScopedRecentFile(filePath);
            if (loadLastOpenFile() === filePath) {
              clearLastOpenFile();
            }
            void refreshIndex();
            const message = translate('workspace.theFileIsNoLongerOn');
            showToast(message);
            return { ok: false, error: message };
          }
          const message = translateError(err, translate('workspace.couldNotOpenTheFile'));
          setEditorError(message);
          return { ok: false, error: message };
        }
      }

      if (docRef.current && !docRef.current.isDraft && docRef.current.path === filePath && target) {
        setCompareSession(null);
        setPendingJump({ line: target.line, query: target.query, key: Date.now() + Math.random() });
        setMobileScreen('editor');
        return { ok: true };
      }

      const requestId = ++openRequestIdRef.current;
      if (docRef.current && docRef.current.path !== filePath) {
        const savedOk = await ensureCurrentSaved();
        if (requestId !== openRequestIdRef.current) {
          return { ok: true };
        }
        if (!savedOk) {
          return {
            ok: false,
            error: translate('workspace.saveTheCurrentFileOrResolve'),
          };
        }
      }

      setEditorError(null);
      setConflictActive(false);
      setCompareSession(null);
      setDocSearchOpen(false);
      setDocSearchTotalMatches(0);
      setDocSearchActiveIndex(-1);
      setMissingOnDisk(false);
      setShowSaveAs(false);
      setMenuOpen(false);

      const finishOpen = (
        nextDoc: Omit<OpenDocument, 'docVersion'>,
        blockedReason?: 'conflict' | 'missing',
      ) => {
        resetWebReading();
        autosaveRef.current?.cancel();
        if (
          blockedReason ||
          nextDoc.readOnly ||
          nextDoc.tooLargeError ||
          nextDoc.readError ||
          nextDoc.fileCategory === 'excalidraw'
        ) {
          autosaveRef.current?.pause();
        } else {
          autosaveRef.current?.resume();
        }
        setDoc((prev) => ({
          ...nextDoc,
          docVersion: (prev?.docVersion ?? 0) + 1,
        }));
        setActiveBoardPath(null);
        setActiveTimelinePath(null);
        setActiveCardsPath(null);
        setPendingJump(
          target
            ? { line: target.line, query: target.query, key: Date.now() + Math.random() }
            : null,
        );
        setConflictActive(blockedReason === 'conflict');
        setMissingOnDisk(blockedReason === 'missing');
        pushScopedRecentFile(nextDoc.path);
        saveLastOpenFile(nextDoc.path);
        const parent = getParentDir(nextDoc.path);
        if (parent) expandDir(parent);
        if (updateHistory) {
          updateFileUrl(nextDoc.path, false);
        }
        setTabletDrawerOpen(false);
        setMobileScreen('editor');
      };

      const queuedItem = IS_DESKTOP_APP ? undefined : findQueuedFile(loadSaveQueue(), filePath);
      if (queuedItem) {
        const queuedName = getBaseName(filePath);
        const queuedCategory = getFileCategory(queuedName) ?? 'markdown';
        const queuedFormat = extractTextFormatMeta(queuedItem.content);
        const queuedOfflineDoc = {
          path: filePath,
          name: queuedName,
          etag: queuedItem.baseEtag,
          fileCategory: queuedCategory,
          readOnly: queuedCategory === 'log',
          encodingWarning: false,
          hasBom: queuedFormat.hasBom,
          lineEnding: queuedFormat.lineEnding,
          textFormat: queuedFormat,
          savedContent: '',
          content: queuedFormat.normalized,
          isDraft: false,
        };

        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          finishOpen(queuedOfflineDoc, queuedItem.blocked);
          return { ok: true };
        }

        try {
          const file = await readFile(filePath);
          if (requestId !== openRequestIdRef.current) {
            return { ok: true };
          }
          const diskMeta = extractTextFormatMeta(file.content);
          const queuedMeta = extractTextFormatMeta(queuedItem.content);
          if (file.content === queuedItem.content) {
            applyQueueWrite(removeQueuedFile(filePath));
            finishOpen({
              path: file.path,
              name: file.name,
              etag: file.etag,
              mtime: file.mtime,
              birthtime: file.birthtime,
              size: file.size,
              fileCategory: getFileCategory(file.name) ?? 'markdown',
              readOnly: Boolean(file.readOnly),
              encodingWarning: Boolean(file.encodingWarning),
              hasBom: diskMeta.hasBom,
              lineEnding: diskMeta.lineEnding,
              textFormat: diskMeta,
              savedContent: diskMeta.normalized,
              content: diskMeta.normalized,
              isDraft: false,
            });
            return { ok: true };
          }
          if (file.etag !== queuedItem.baseEtag) {
            applyQueueWrite(markQueuedFileBlocked(filePath, 'conflict'));
            finishOpen(
              {
                path: file.path,
                name: file.name,
                etag: queuedItem.baseEtag,
                mtime: file.mtime,
                birthtime: file.birthtime,
                size: file.size,
                fileCategory: getFileCategory(file.name) ?? 'markdown',
                readOnly: Boolean(file.readOnly),
                encodingWarning: Boolean(file.encodingWarning),
                hasBom: diskMeta.hasBom,
                lineEnding: diskMeta.lineEnding,
                textFormat: diskMeta,
                savedContent: diskMeta.normalized,
                content: queuedMeta.normalized,
                isDraft: false,
              },
              'conflict',
            );
            return { ok: true };
          }
          finishOpen({
            path: file.path,
            name: file.name,
            etag: queuedItem.baseEtag,
            mtime: file.mtime,
            birthtime: file.birthtime,
            size: file.size,
            fileCategory: getFileCategory(file.name) ?? 'markdown',
            readOnly: Boolean(file.readOnly),
            encodingWarning: Boolean(file.encodingWarning),
            hasBom: diskMeta.hasBom,
            lineEnding: diskMeta.lineEnding,
            textFormat: diskMeta,
            savedContent: diskMeta.normalized,
            content: queuedMeta.normalized,
            isDraft: false,
          });
          return { ok: true };
        } catch (err) {
          if (requestId !== openRequestIdRef.current) {
            return { ok: true };
          }
          if (err instanceof ApiError && err.status === 401) {
            handleUnauthorized();
            return { ok: false, error: translate('workspace.yourSessionHasExpiredSignIn') };
          }
          if (err instanceof ApiError && err.status === 404) {
            refreshFolderViewForMissingFile();
            applyQueueWrite(markQueuedFileBlocked(filePath, 'missing'));
            finishOpen(queuedOfflineDoc, 'missing');
            return { ok: true };
          }
          if (isRetryableNetworkError(err)) {
            finishOpen(queuedOfflineDoc, queuedItem.blocked);
            return { ok: true };
          }
          const message = translateError(err, translate('workspace.couldNotOpenTheFile'));
          setEditorError(message);
          return { ok: false, error: message };
        }
      }

      try {
        const loaded = await loadDocumentForTab(filePath);
        if (requestId !== openRequestIdRef.current) {
          return { ok: true };
        }
        finishOpen({
          ...loaded,
          isDraft: false,
        });
        return { ok: true };
      } catch (err) {
        if (requestId !== openRequestIdRef.current) {
          return { ok: true };
        }
        if (err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return { ok: false, error: translate('workspace.yourSessionHasExpiredSignIn') };
        }
        if (err instanceof ApiError && err.status === 404) {
          refreshFolderViewForMissingFile();
          removeScopedRecentFile(filePath);
          if (loadLastOpenFile() === filePath) {
            clearLastOpenFile();
          }
          void refreshIndex();
          const message = translate('workspace.theFileIsNoLongerOn');
          showToast(message);
          return { ok: false, error: message };
        }
        const message = translateError(err, translate('workspace.couldNotOpenTheFile'));
        setEditorError(message);
        return { ok: false, error: message };
      }
    },
    [
      ensureCurrentSaved,
      expandDir,
      handleUnauthorized,
      refreshIndex,
      showToast,
      applyQueueWrite,
      setActiveTimelinePath,
      setActiveCardsPath,
      switchToDesktopTab,
      snapshotActiveTabView,
      saveTabRecord,
      commitTabsState,
      hydrateEditorFromTab,
      pushScopedRecentFile,
      removeScopedRecentFile,
      resetWebReading,
    ],
  );

  const handleBigSearchOpenFile = useCallback(
    (filePath: string, target?: { line: number; query: string }): Promise<BigSearchOpenResult> => {
      return openFile(filePath, { target });
    },
    [openFile],
  );

  const handleBigSearchOpenFileInNewTab = useCallback(
    async (
      filePath: string,
      target?: { line: number; query: string },
    ): Promise<BigSearchOpenResult> => {
      if (IS_DESKTOP_APP) {
        return openFile(filePath, { target, mode: 'new-tab' });
      }
      window.open(buildFileUrl(filePath), '_blank', 'noopener');
      return { ok: true };
    },
    [openFile],
  );

  const handleBigSearchOpenFolder = useCallback(
    (dirPath: string) => {
      bigSearchReturnFocusRef.current = null;
      setBigSearchState(null);
      setFocusMode(false);
      setSidebarOpen(true);
      saveSidebarOpen(true);
      if (shouldExitZoomForFolder(dirPath, zoomedDirRef.current)) {
        handleZoomDir(null);
      }
      expandDir(dirPath);
    },
    [expandDir, handleZoomDir],
  );

  // Open quick-inbox empty draft (file is NOT created on disk until >= 1 character is typed!)
  const startQuickInbox = useCallback(async (targetDir?: string) => {
    const requestId = ++openRequestIdRef.current;
    if (IS_DESKTOP_APP) {
      if (!hasMainFolderRef.current) return;
      const active = getActiveTab(tabsStateRef.current);
      if (active?.isDraft && active.content.length === 0 && active.targetDir === targetDir) {
        editorHandleRef.current?.focus();
        return;
      }
      if (active) {
        snapshotActiveTabView();
        await saveTabRecord(active.id);
      }
      if (requestId !== openRequestIdRef.current) return;
      const nextId = generateTabId();
      const next = commitTabsState((prev) => openDraftTab(prev, nextId, { targetDir }).state);
      hydrateEditorFromTab(getActiveTab(next), { focus: true });
      return;
    }

    const savedOk = await ensureCurrentSaved();
    if (!savedOk || requestId !== openRequestIdRef.current) return;

    setEditorError(null);
    setConflictActive(false);
    setCompareSession(null);
    setMissingOnDisk(false);
    setShowSaveAs(false);
    setMenuOpen(false);
    setActiveBoardPath(null);
    setActiveTimelinePath(null);
    setActiveCardsPath(null);
    autosaveRef.current?.resume();
    setDoc((prev) => ({
      path: '',
      name: '',
      etag: '',
      savedContent: '',
      content: '',
      docVersion: (prev?.docVersion ?? 0) + 1,
      isDraft: true,
    }));
    updateFileUrl(null, false);
    setMobileScreen('editor');
  }, [
    ensureCurrentSaved,
    setActiveTimelinePath,
    setActiveCardsPath,
    snapshotActiveTabView,
    saveTabRecord,
    commitTabsState,
    hydrateEditorFromTab,
  ]);

  const createCardsDocument = (path: string) => {
    if (IS_DESKTOP_APP) void startQuickInbox(path);
    else openCreateModal({ mode: 'file', contextDir: path, lockFolder: true });
  };

  // Verify session on initial load (or initialize local Tauri backend & settings in desktop mode)
  useEffect(() => {
    if (authState !== 'checking') return;
    let cancelled = false;

    if (IS_DESKTOP_APP) {
      void (async () => {
        try {
          const [cfg, settings] = await Promise.all([
            getDesktopBackendConfig(),
            getDesktopSettings(),
          ]);
          if (cancelled) return;
          configureApiClient(cfg.baseUrl, cfg.token);
          if (settings.language === 'en' || settings.language === 'sv') applyLanguage(settings.language);
          setDesktopSettings(settings);
          if (!userChangedAppearanceRef.current) {
            const filePalette = normalizePaletteId(settings.paletteId);
            const rawLocalMode = loadRawThemeMode();
            saveBulletThreads(settings.bulletThreads);
            if (!settings.themeModePresent && !settings.corruptReset && rawLocalMode) {
              const migratedDraft: AppearanceSettings = {
                mode: rawLocalMode,
                paletteId: filePalette,
                bulletThreads: settings.bulletThreads,
                smoothCursor: normalizeSmoothCursorMode(settings.smoothCursor),
                cursorStyle: normalizeCursorStyle(settings.cursorStyle),
              };
              lastConfirmedAppearanceRef.current = migratedDraft;
              setCommittedAppearance(migratedDraft);
              savePaletteId(filePalette);
              appearancePersistChainRef.current = updateDesktopSettings({ themeMode: rawLocalMode })
                .then((migrated) => {
                  if (userChangedAppearanceRef.current) return;
                  const confirmed: AppearanceSettings = {
                    mode: migrated.themeMode,
                    paletteId: normalizePaletteId(migrated.paletteId),
                    bulletThreads: migrated.bulletThreads,
                    smoothCursor: normalizeSmoothCursorMode(migrated.smoothCursor),
                    cursorStyle: normalizeCursorStyle(migrated.cursorStyle),
                  };
                  lastConfirmedAppearanceRef.current = confirmed;
                  saveThemeMode(confirmed.mode);
                  savePaletteId(confirmed.paletteId);
                  saveBulletThreads(confirmed.bulletThreads);
                  setDesktopSettings(migrated);
                  setCommittedAppearance(confirmed);
                })
                .catch(() => {});
            } else {
              const confirmed: AppearanceSettings = {
                mode: settings.themeMode,
                paletteId: filePalette,
                bulletThreads: settings.bulletThreads,
                smoothCursor: normalizeSmoothCursorMode(settings.smoothCursor),
                cursorStyle: normalizeCursorStyle(settings.cursorStyle),
              };
              lastConfirmedAppearanceRef.current = confirmed;
              setCommittedAppearance(confirmed);
              saveThemeMode(confirmed.mode);
              savePaletteId(confirmed.paletteId);
            }
          }
          mainFolderRef.current = settings.mainFolder ?? null;
          hasMainFolderRef.current = settings.mainFolderStatus === 'ok';
          setRecentFiles(
            settings.mainFolderStatus === 'ok' && settings.mainFolder
              ? loadRecentFiles(settings.mainFolder)
              : [],
          );
          if (settings.mainFolderStatus !== 'ok') {
            setIndexLoading(false);
          }
          setAuthState('authenticated');
        } catch (err) {
          if (cancelled) return;
          setIndexError(
            translateError(err, translate('workspace.couldNotStartTheLocalBackground')),
          );
          setIndexLoading(false);
          setAuthState('authenticated');
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    getAuthMe()
      .then(() => {
        if (cancelled) return;
        try {
          localStorage.setItem('fovea:has-session', 'true');
        } catch {
          // Ignore
        }
        setAuthState('authenticated');
      })
      .catch((err) => {
        if (cancelled) return;
        let hasSessionHint = false;
        try {
          hasSessionHint = localStorage.getItem('fovea:has-session') === 'true';
        } catch {
          // Ignore
        }
        const hasOfflineWork =
          hasSessionHint || loadSaveQueue().length > 0 || loadLastOpenFile() !== null;
        if (isRetryableNetworkError(err) && hasOfflineWork) {
          setAuthState('authenticated');
          return;
        }
        try {
          localStorage.removeItem('fovea:has-session');
        } catch {
          // Ignore
        }
        replaceWithLoginUrl();
        setAuthState('unauthenticated');
      });
    return () => {
      cancelled = true;
    };
  }, [authState]);

  const restoreTimelineRoute = useCallback((dirPath: string, index: IndexResponse | null) => {
    const canonicalDir = index ? findMatchingPath(index.dirs, dirPath) : dirPath;
    if (
      !canOpenTimelineFolder(dirPath, index?.assetsDir ?? '', index ? getActiveTemplatesDir(index) : '') ||
      (index && !canonicalDir)
    ) {
      updateTimelineUrl(null, true);
      return;
    }
    const targetDir = canonicalDir ?? dirPath;

    if (viewportRef.current === 'mobile') {
      setMobileBrowserInitialDir(targetDir);
      setMobileScreen('browser');
    } else if (viewportRef.current === 'tablet') {
      expandDir(targetDir);
      setTabletDrawerOpen(true);
    } else {
      setActiveTimelinePath(targetDir);
    }
  }, [expandDir, setActiveTimelinePath]);

  const restoreCardsRoute = useCallback((dirPath: string, index: IndexResponse | null) => {
    if (!canOpenCardsFolder(dirPath, index?.assetsDir ?? '', index ? getActiveTemplatesDir(index) : '')) {
      updateCardsUrl(null, true);
      return;
    }
    const canonicalDir = index ? findMatchingPath(index.dirs, dirPath) : dirPath;
    if (index && !canonicalDir) {
      updateCardsUrl(null, true);
      showToast(() => translate('cards.missingFolder'));
      return;
    }
    const targetDir = canonicalDir ?? dirPath;

    if (viewportRef.current === 'mobile') {
      setMobileBrowserInitialDir(targetDir);
      setMobileScreen('browser');
    } else if (viewportRef.current === 'tablet') {
      expandDir(targetDir);
      setTabletDrawerOpen(true);
    } else {
      setActiveCardsPath(targetDir);
    }
  }, [expandDir, setActiveCardsPath, showToast]);

  // Bootstrap the file index and restore the location or desktop tabs once authenticated
  useEffect(() => {
    if (authState !== 'authenticated') {
      bootstrappedAuthRef.current = false;
      return;
    }
    if (IS_DESKTOP_APP && !hasMainFolder) {
      setDirs([]);
      setFiles([]);
      setIndexLoading(false);
      return;
    }
    if (bootstrappedAuthRef.current) return;
    bootstrappedAuthRef.current = true;

    let cancelled = false;
    void (async () => {
      const data = await refreshIndex();
      if (cancelled) return;

      if (IS_DESKTOP_APP) {
        const folder = mainFolderRef.current;
        const persisted = folder ? loadPersistedTabs(folder) : null;
        const existingSet = new Set(data?.files);
        const existingBoardsSet = new Set(data?.kanbanDirs);
        const existingDirs = data ? new Set(data.dirs) : undefined;
        const filtered = persisted
          ? filterPersistedSnapshot(persisted, existingSet, existingBoardsSet, existingDirs)
          : { openPaths: [], activePath: null, openEntries: [], activeEntry: null, recentlyClosed: [] };

        const entriesToRestore =
          filtered.openEntries && filtered.openEntries.length > 0
            ? filtered.openEntries
            : filtered.openPaths.map((p) => ({ kind: 'doc' as const, path: p }));

        if (entriesToRestore.length > 0) {
          const settledDocs = await Promise.allSettled(
            entriesToRestore
              .filter((e) => e.kind === 'doc')
              .map(async (e) => ({ path: e.path, docInput: await loadDocumentForTab(e.path) })),
          );
          if (cancelled) return;
          const docMap = new Map<string, NewTabDocInput>();
          for (const item of settledDocs) {
            if (item.status === 'fulfilled') {
              docMap.set(item.value.path, item.value.docInput);
            }
          }

          const restoredTabs: TabDocState[] = [];
          for (const entry of entriesToRestore) {
            if (entry.kind !== 'doc') {
              restoredTabs.push({
                id: generateTabId(),
                kind: entry.kind,
                path: entry.path,
                name: getBaseName(entry.path),
                etag: '',
                savedContent: '',
                content: '',
                isDraft: false,
                hasConflict: false,
                missingOnDisk: false,
                saveError: null,
              });
            } else {
              const docInput = docMap.get(entry.path);
              if (docInput) {
                restoredTabs.push({
                  id: generateTabId(),
                  kind: 'doc',
                  ...docInput,
                  isDraft: false,
                  hasConflict: false,
                  missingOnDisk: false,
                  saveError: null,
                });
              }
            }
          }

          if (restoredTabs.length > 0) {
            const activeTarget = filtered.activeEntry;
            const activeTab =
              (activeTarget &&
                restoredTabs.find(
                  (t) =>
                    (t.kind ?? 'doc') === activeTarget.kind && samePath(t.path, activeTarget.path),
                )) ??
              restoredTabs.find((t) => samePath(t.path, filtered.activePath)) ??
              restoredTabs[0];
            commitTabsState(() => ({
              tabs: restoredTabs,
              activeTabId: activeTab.id,
              recentlyClosed: filtered.recentlyClosed,
            }));
            tabsHydratedRef.current = true;
            hydrateEditorFromTab(activeTab);
            return;
          }
        }

        commitTabsState(() => ({
          tabs: [],
          activeTabId: null,
          recentlyClosed: filtered.recentlyClosed,
        }));
        tabsHydratedRef.current = true;

        // First upgrade from single-document mode (no tab snapshot saved yet): restore last open file
        if (persisted === null) {
          const lastOpen = loadLastOpenFile();
          const canonicalLastOpen = lastOpen ? findMatchingPath(existingSet, lastOpen) : undefined;
          if (canonicalLastOpen && !cancelled) {
            await openFile(canonicalLastOpen, { updateHistory: false });
          }
        }
        return;
      }

      const urlFile = getFileFromUrl();
      const urlBoard = getBoardFromUrl();
      const urlCards = getCardsFromUrl();
      if (urlCards && !urlFile) {
        clearWebDocument();
        restoreCardsRoute(urlCards, data);
        return;
      }
      const urlTimeline = getTimelineFromUrl();
      if (urlTimeline && !urlFile) {
        clearWebDocument();
        restoreTimelineRoute(urlTimeline, data);
        return;
      }
      if (urlBoard && !urlFile) {
        const canonicalBoard = findMatchingPath(kanbanDirsRef.current, urlBoard);
        if (viewportRef.current === 'mobile') {
          setMobileBrowserInitialDir(canonicalBoard ?? urlBoard);
          setMobileScreen('browser');
        } else if (viewportRef.current === 'tablet') {
          setActiveBoardPath(null);
          expandDir(canonicalBoard ?? urlBoard);
          setTabletDrawerOpen(true);
        } else if (canonicalBoard) {
          setActiveBoardPath(canonicalBoard);
        } else {
          showToast(() => translate('workspace.theKanbanBoardWasNotFound'));
          updateBoardUrl(null, true);
        }
        return;
      }
      const fileToRestore = urlFile ?? loadLastOpenFile();
      if (fileToRestore && !cancelled) {
        await openFile(fileToRestore, { updateHistory: !urlFile });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    authState, hasMainFolder, refreshIndex, openFile, commitTabsState, hydrateEditorFromTab,
    clearWebDocument, restoreCardsRoute, restoreTimelineRoute, expandDir, showToast,
  ]);

  // Listen to native macOS window close / Cmd+Q and File menu tab actions in Tauri desktop app
  useEffect(() => {
    if (!IS_DESKTOP_APP) return;
    let cancelled = false;
    let unlistenClose: (() => void) | null = null;
    let unlistenMenu: (() => void) | null = null;

    void listenDesktopCloseRequested(() => {
      void handleDesktopAppCloseRequested();
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenClose = fn;
    });

    void listenDesktopMenuAction((action) => {
      if (action === 'about') {
        handleOpenAbout();
        return;
      }
      if (action === 'settings') {
        handleOpenDesktopSettings();
        return;
      }
      if (!hasMainFolderRef.current) return;
      if (bigSearchOpenRef.current) {
        if (action === 'big-search') {
          openBigSearch('shortcut');
        }
        return;
      }
      if (action === 'create-item') {
        openCreateModal({ mode: 'file', contextDir: null });
      } else if (action === 'new-tab') {
        void startQuickInbox();
      } else if (action === 'close-tab') {
        const activeId = tabsStateRef.current.activeTabId;
        if (activeId) {
          void handleCloseDesktopTab(activeId);
        }
      } else if (action === 'reopen-tab') {
        void handleReopenClosedTab();
      } else if (action === 'big-search') {
        openBigSearch('shortcut');
      }
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenMenu = fn;
    });

    return () => {
      cancelled = true;
      unlistenClose?.();
      unlistenMenu?.();
    };
  }, [
    handleDesktopAppCloseRequested,
    openCreateModal,
    openBigSearch,
    startQuickInbox,
    handleCloseDesktopTab,
    handleReopenClosedTab,
    handleOpenAbout,
    handleOpenDesktopSettings,
  ]);

  // Handle browser Back / Forward buttons (web only)
  useEffect(() => {
    if (IS_DESKTOP_APP) return;
    if (authState !== 'authenticated') return;
    const onPopState = () => {
      void (async () => {
        const urlFile = getFileFromUrl();
        const urlBoard = getBoardFromUrl();
        const urlTimeline = getTimelineFromUrl();
        const urlCards = getCardsFromUrl();
        if (urlFile) {
          await openFile(urlFile, { updateHistory: false });
          return;
        }
        const requestId = ++openRequestIdRef.current;
        const savedOk = await ensureCurrentSaved();
        if (!savedOk || requestId !== openRequestIdRef.current) return;
        clearWebDocument();
        if (urlCards) {
          restoreCardsRoute(urlCards, latestIndexRef.current?.data ?? null);
        } else if (urlTimeline) {
          restoreTimelineRoute(urlTimeline, latestIndexRef.current?.data ?? null);
        } else if (urlBoard) {
          if (viewportRef.current === 'mobile') {
            setMobileBrowserInitialDir(urlBoard);
            setMobileScreen('browser');
          } else if (viewportRef.current === 'tablet') {
            expandDir(urlBoard);
            setTabletDrawerOpen(true);
          } else {
            setActiveBoardPath(urlBoard);
          }
        } else {
          setMobileScreen('start');
        }
      })();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [authState, openFile, ensureCurrentSaved, expandDir, clearWebDocument, restoreCardsRoute, restoreTimelineRoute]);

  const previousFolderViewViewportRef = useRef(viewport);
  useEffect(() => {
    const previousViewport = previousFolderViewViewportRef.current;
    previousFolderViewViewportRef.current = viewport;
    if (IS_DESKTOP_APP || authState !== 'authenticated' || previousViewport === viewport || getFileFromUrl()) return;
    const urlCards = getCardsFromUrl();
    const urlTimeline = getTimelineFromUrl();
    if (!urlCards && !urlTimeline) return;
    clearWebDocument();
    const index = latestIndexRef.current?.data ?? null;
    if (urlCards) restoreCardsRoute(urlCards, index);
    else if (urlTimeline) restoreTimelineRoute(urlTimeline, index);
  }, [authState, viewport, clearWebDocument, restoreCardsRoute, restoreTimelineRoute]);

  // Refresh index when tab regains focus (and gently every 5s in desktop app while visible)
  useEffect(() => {
    if (authState !== 'authenticated') return;
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshIndex();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [authState, hasMainFolder, refreshIndex]);

  useEffect(() => {
    const visibleSidebar = viewport === 'desktop' && sidebarOpen && !focusMode;
    const prev = prevShowDesktopSidebarRef.current;
    prevShowDesktopSidebarRef.current = visibleSidebar;
    if (
      prev === false &&
      visibleSidebar &&
      authState === 'authenticated' &&
      (!IS_DESKTOP_APP || hasMainFolder)
    ) {
      void refreshIndex();
    }
  }, [viewport, sidebarOpen, focusMode, authState, hasMainFolder, refreshIndex]);

  useEffect(() => {
    if (authState !== 'authenticated' || viewport !== 'desktop' || !activeBoardPath) return;
    return subscribeToFileChanges((paths) => {
      if (
        paths.some(
          (path) =>
            isMarkdownFileName(path) && isPathInsideDir(path, activeBoardPath),
        )
      ) {
        setBoardRefreshNonce((n) => n + 1);
      }
    });
  }, [authState, viewport, activeBoardPath]);

  useEffect(() => {
    const folderPath = visibleCardsPath ?? visibleTimelinePath;
    if (authState !== 'authenticated' || !folderPath) return;
    const lastFocusRefresh = visibleCardsPath ? lastCardsFocusRefreshRef : lastTimelineFocusRefreshRef;
    const refresh = visibleCardsPath ? setCardsRefreshNonce : setTimelineRefreshNonce;
    let timer: number | undefined;
    let focusTimer: number | undefined;
    const refreshOnFocusOrVisible = () => {
      window.clearTimeout(focusTimer);
      if (document.visibilityState !== 'visible') return;
      const now = performance.now();
      const remainingCooldown = FOLDER_VIEW_FOCUS_REFRESH_COOLDOWN_MS - (now - lastFocusRefresh.current);
      if (remainingCooldown > 0) {
        if (visibleCardsPath) focusTimer = window.setTimeout(refreshOnFocusOrVisible, Math.ceil(remainingCooldown));
        return;
      }
      lastFocusRefresh.current = now;
      refresh((value) => value + 1);
    };
    const unsubscribe = subscribeToFileChanges((paths) => {
      if (document.visibilityState !== 'visible') return;
      if (paths.some((path) => isMarkdownFileName(path) && (
        visibleCardsPath ? getParentDir(path) === folderPath : isPathInsideDir(path, folderPath)
      ))) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          if (document.visibilityState === 'visible') refresh((value) => value + 1);
        }, 500);
      }
    });
    const onBlur = () => {
      if (visibleCardsPath) lastFocusRefresh.current = 0;
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', refreshOnFocusOrVisible);
    document.addEventListener('visibilitychange', refreshOnFocusOrVisible);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(focusTimer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', refreshOnFocusOrVisible);
      document.removeEventListener('visibilitychange', refreshOnFocusOrVisible);
      unsubscribe();
    };
  }, [authState, visibleCardsPath, visibleTimelinePath, cardsTab?.id, timelineTab?.id]);

  // Warn before closing browser tab with unsaved changes (web only; desktop uses CloseRequested guard)
  useEffect(() => {
    if (IS_DESKTOP_APP) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (
        isDirtyRef.current ||
        Boolean(excalidrawModalRef.current?.dirty) ||
        tabExcalidrawDirtyRef.current
      ) {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  const {
    reloadFromDisk,
    checkExternalChanges,
    handleOpenCompare,
    handleRefreshCompare,
    handleApplyCompare,
    flushSaveQueueRunner,
  } = useDocumentAutosave({
    isDesktopApp: IS_DESKTOP_APP,
    pollIntervalMs: POLL_INTERVAL_MS,
    autosaveDelayMs: AUTOSAVE_DELAY_MS,
    authState,
    sessionExpired,
    doc,
    compareLoading,
    pendingQueueLength: pendingQueueItems.length,
    docRef,
    isDirtyRef,
    savingRef,
    readingRef,
    compareSessionRef,
    saveQueueRef,
    tabsStateRef,
    tabExcalidrawDirtyRef,
    editorHandleRef,
    excalidrawTabPanelRef,
    autosaveRef,
    flushingQueueRef,
    retryStepRef,
    retryTimerRef,
    openCompareForActiveRef,
    setDoc,
    setExcalidrawVersions,
    setConflictActive,
    setCompareSession,
    setCompareLoading,
    setMissingOnDisk,
    setShowSaveAs,
    setEditorError,
    setSessionExpired,
    setFocusMode,
    setSaveQueue,
    setQueueStorageWarning,
    setBrowserOnline,
    handleSave,
    handleUnauthorized,
    applyQueueWrite,
    commitTabsState,
    showToast,
    pushScopedRecentFile,
    refreshIndex,
  });

  const readingTransitionRef = useRef(false);
  const toggleReading = useCallback(async () => {
    if (!canRead || hasBlockingModalRef.current || quickOverlayOpenRef.current) return;
    if (reading) {
      setReading(false);
      if (isDirtyRef.current) autosaveRef.current?.schedule();
      return;
    }
    const current = docRef.current;
    if (!current || readingTransitionRef.current) return;
    const queued = !IS_DESKTOP_APP && Boolean(findQueuedFile(loadSaveQueue(), current.path));
    if (
      savingRef.current || (queued && flushingQueueRef.current) || missingOnDisk || conflictActive ||
      sessionExpired || editorHandleRef.current?.hasPendingImageUploads()
    ) {
      showToast(() => translate('readingMode.saveBeforeReading'));
      return;
    }
    if (current.content !== current.savedContent || queued) {
      const openRequest = openRequestIdRef.current;
      readingTransitionRef.current = true;
      try {
        if (!await ensureCurrentSaved()) return;
      } finally {
        readingTransitionRef.current = false;
      }
      const latest = docRef.current;
      if (openRequestIdRef.current !== openRequest || latest?.path !== current.path ||
          latest.content !== current.content || hasBlockingModalRef.current ||
          quickOverlayOpenRef.current || editorHandleRef.current?.hasPendingImageUploads()) return;
      if (!IS_DESKTOP_APP && findQueuedFile(loadSaveQueue(), current.path)) {
        showToast(() => translate('readingMode.saveBeforeReading'));
        return;
      }
    }
    readingRef.current = true;
    autosaveRef.current?.cancel();
    setFocusMode(false);
    setDocSearchOpen(false);
    setMenuOpen(false);
    setAiPromptOpen(false);
    setReading(true);
  }, [canRead, reading, setReading, missingOnDisk, conflictActive, sessionExpired,
    ensureCurrentSaved, setFocusMode, showToast]);

  // Global keyboard shortcuts: Cmd/Ctrl+S, Cmd/Ctrl+B (toggle panel), Cmd/Ctrl+K (quick search),
  // Cmd/Ctrl+E (Läsläge), Cmd/Ctrl+F & Cmd+Alt+F/Ctrl+H (document search), and desktop-only tab shortcuts
  useGlobalShortcuts({
    isDesktopApp: IS_DESKTOP_APP,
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
  });

  const openExcalidrawSketchRef = useRef<
    ((filePath: string, opts?: { forceModal?: boolean }) => Promise<void>) | null
  >(null);

  const handleOpenWikiLink = useCallback(
    (target: string) => {
      const cleaned = target.split('#')[0].trim();
      if (!cleaned) return;
      const lower = cleaned.toLowerCase();
      const lowerWithMd = lower.endsWith('.md') ? lower : `${lower}.md`;

      const currentFiles = filesRef.current;
      const current = docRef.current;
      const draftDir = current?.targetDir ?? inboxDir;
      const sourcePath = current?.isDraft
        ? [draftDir, '__draft__.md'].filter(Boolean).join('/')
        : current?.path ?? '';

      const sketchMatch = resolveWikiSketchTarget(sourcePath, target, currentFiles);
      if (sketchMatch) {
        if (currentFiles.includes(sketchMatch)) {
          void openExcalidrawSketchRef.current?.(sketchMatch);
          return;
        }
        void getFileMeta(sketchMatch)
          .then(() => {
            void refreshIndex();
            void openExcalidrawSketchRef.current?.(sketchMatch);
          })
          .catch(() => {
            showToast(() => translate('workspace.noSketchFoundForTheLink', { value1: target }));
          });
        return;
      }

      // 1. Exact path match
      let match = currentFiles.find(
        (f) => f.toLowerCase() === lower || f.toLowerCase() === lowerWithMd,
      );
      // 2. Match by filename (Obsidian shortest-path wikilink)
      if (!match) {
        match = currentFiles.find((f) => {
          const base = getBaseName(f).toLowerCase();
          return (
            base === lower ||
            base === lowerWithMd ||
            (base.endsWith('.md') && base.slice(0, -3) === lower)
          );
        });
      }

      if (match) {
        if (IS_DESKTOP_APP && !isMarkdownFileName(match)) {
          void openFile(match, { mode: 'new-tab' });
        } else {
          void openFile(match);
        }
      } else {
        showToast(() => translate('workspace.noFileMatches', { value1: target }));
      }
    },
    [inboxDir, openFile, refreshIndex, showToast],
  );

  const effectiveExcalidrawOpenMode: ExcalidrawOpenMode = IS_DESKTOP_APP
    ? (desktopSettings?.excalidrawOpenMode ?? 'modal')
    : webExcalidrawOpenMode;

  const bumpExcalidrawVersion = useCallback((filePath: string, etag: string) => {
    if (!filePath || !etag) return;
    setExcalidrawVersions((prev) =>
      prev[filePath] === etag ? prev : { ...prev, [filePath]: etag },
    );
  }, []);

  const handleToggleExcalidrawOpenMode = useCallback(
    (nextMode: ExcalidrawOpenMode) => {
      if (IS_DESKTOP_APP) {
        setDesktopSettings((prev) => (prev ? { ...prev, excalidrawOpenMode: nextMode } : prev));
        void updateDesktopSettings({ excalidrawOpenMode: nextMode })
          .then((updated) => setDesktopSettings(updated))
          .catch((err) =>
            showToast(() => translateError(err, translate('workspace.couldNotSaveTheOpeningMode'))),
          );
      } else {
        setWebExcalidrawOpenMode(nextMode);
        saveWebExcalidrawOpenMode(nextMode);
      }
    },
    [showToast],
  );

  const openExcalidrawSketch = useCallback(
    async (filePath: string, opts: { forceModal?: boolean } = {}) => {
      if (!canEditExcalidrawRef.current) {
        void openFile(filePath);
        return;
      }
      const existingModal = excalidrawModalRef.current;
      if (existingModal && existingModal.filePath === filePath) {
        return;
      }
      if (docRef.current && !docRef.current.isDraft && docRef.current.path === filePath) {
        return;
      }
      if (IS_DESKTOP_APP) {
        const existingTab = findTabByPath(tabsStateRef.current, filePath);
        if (existingTab) {
          await switchToDesktopTab(existingTab.id);
          return;
        }
      }

      if (!opts.forceModal && effectiveExcalidrawOpenMode === 'tab') {
        if (IS_DESKTOP_APP) {
          await openFile(filePath, { mode: 'new-tab' });
        } else {
          window.open(buildFileUrl(filePath), `fovea-sketch:${filePath}`, 'noopener');
        }
        return;
      }

      const savedCursorState = editorHandleRef.current?.getViewState() ?? null;
      try {
        const file = await readFile(filePath);
        if (isExcalidrawSvgFileName(file.path)) {
          const inspected = inspectExcalidrawSvg(file.content);
          if (!inspected.ok && (inspected.reason === 'too_large' || inspected.reason === 'missing_scene')) {
            if (inspected.reason !== 'too_large') {
              setExcalidrawReadOnlyReasons((prev) => ({
                ...prev,
                [file.path]: inspected.message,
              }));
            }
            showToast(inspected.message, { durationMs: 5000 });
            if (inspected.reason !== 'too_large') {
              await openFile(file.path);
            }
            return;
          }
        }
        setExcalidrawReadOnlyReasons((prev) => {
          if (!(file.path in prev)) return prev;
          const next = { ...prev };
          delete next[file.path];
          return next;
        });
        bumpExcalidrawVersion(file.path, file.etag);
        setExcalidrawModal({
          filePath: file.path,
          fileName: file.name,
          targetDir: getParentDir(file.path),
          insertContext: null,
          svg: file.content,
          etag: file.etag,
          externalVersion: 0,
          saving: false,
          dirty: false,
          brokenJson: false,
          saveError: null,
          conflict: null,
          savedCursorState,
        });
      } catch (err) {
        if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return;
        }
        showToast(() => translateError(err, translate('workspace.couldNotOpenTheSketch')));
      }
    },
    [
      effectiveExcalidrawOpenMode,
      openFile,
      switchToDesktopTab,
      bumpExcalidrawVersion,
      showToast,
      handleUnauthorized,
    ],
  );
  openExcalidrawSketchRef.current = openExcalidrawSketch;

  const createStandaloneSketch = useCallback(
    async (targetDir: string, name?: string) => {
      const created = await createExcalidraw(targetDir, { name });
      bumpExcalidrawVersion(created.path, created.etag);
      void refreshIndex();
      if (effectiveExcalidrawOpenMode === 'tab') {
        if (IS_DESKTOP_APP) {
          await openFile(created.path, { mode: 'new-tab' });
        } else {
          await openFile(created.path);
        }
        return;
      }

      const savedCursorState = editorHandleRef.current?.getViewState() ?? null;
      setExcalidrawModal({
        filePath: created.path,
        fileName: created.name,
        targetDir: getParentDir(created.path),
        insertContext: null,
        svg: created.content,
        etag: created.etag,
        externalVersion: 0,
        saving: false,
        dirty: false,
        saveError: null,
        conflict: null,
        savedCursorState,
      });
    },
    [effectiveExcalidrawOpenMode, openFile, refreshIndex, bumpExcalidrawVersion],
  );

  const handleCreateStandaloneSketch = useCallback(
    async (contextDir: string | null) => {
      if (!canEditExcalidrawRef.current) return;
      if (IS_DESKTOP_APP && !hasMainFolderRef.current) return;
      const targetDir =
        contextDir ??
        zoomedDirRef.current ??
        (docRef.current && !docRef.current.isDraft ? getParentDir(docRef.current.path) : docRef.current?.targetDir ?? inboxDir);
      try {
        await createStandaloneSketch(targetDir);
      } catch (err) {
        if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
          return;
        }
        showToast(() => translateError(err, translate('workspace.couldNotCreateTheSketch')));
      }
    },
    [inboxDir, createStandaloneSketch, showToast, handleUnauthorized],
  );

  const handleRequestNewSketchInsert = useCallback(
    (ctx?: SketchInsertContext | null) => {
      if (!canEditExcalidrawRef.current) return;
      const current = docRef.current;
      if (!current || current.readOnly || (current.fileCategory ?? 'markdown') !== 'markdown') {
        return;
      }
      if (excalidrawModalRef.current) return;
      const resolvedCtx = ctx ?? editorHandleRef.current?.captureSketchInsertContext() ?? null;
      const savedCursorState = editorHandleRef.current?.getViewState() ?? null;
      const targetDir = current.isDraft ? current.targetDir ?? inboxDir : getParentDir(current.path);
      setExcalidrawModal({
        filePath: null,
        fileName: `${formatNowSketchBaseName()}.excalidraw`,
        targetDir,
        insertContext: resolvedCtx,
        svg: null,
        etag: null,
        externalVersion: 0,
        saving: false,
        dirty: false,
        brokenJson: false,
        saveError: null,
        conflict: null,
        savedCursorState,
      });
    },
    [inboxDir],
  );

  const handleRequestExistingSketchInsert = useCallback(
    (ctx?: SketchInsertContext | null) => {
      if (!canEditExcalidrawRef.current) return;
      const current = docRef.current;
      if (!current || current.readOnly || (current.fileCategory ?? 'markdown') !== 'markdown') {
        return;
      }
      const resolvedCtx = ctx ?? editorHandleRef.current?.captureSketchInsertContext();
      if (!resolvedCtx) return;
      void refreshIndex();
      setSketchPickerContext(resolvedCtx);
    },
    [refreshIndex],
  );

  const handleCloseExcalidrawModal = useCallback(() => {
    const closing = excalidrawModalRef.current;
    setExcalidrawModal(null);
    const savedState = closing?.savedCursorState;
    requestAnimationFrame(() => {
      if (savedState) {
        editorHandleRef.current?.restoreViewState(savedState);
      }
      editorHandleRef.current?.focus();
    });
  }, []);

  const handleExcalidrawModalExportSave = useCallback(
    async (svgContent: string): Promise<boolean> => {
      const modal = excalidrawModalRef.current;
      if (!modal) return false;
      setExcalidrawModal((prev) => (prev ? { ...prev, saving: true, saveError: null } : prev));
      try {
        if (!modal.filePath) {
          const created = await createExcalidraw(modal.targetDir, { content: svgContent });
          bumpExcalidrawVersion(created.path, created.etag);
          void refreshIndex();
          const nextModal = {
            ...modal,
            filePath: created.path,
            fileName: created.name,
            insertContext: null,
            etag: created.etag,
            svg: svgContent,
            saving: false,
            dirty: false,
            saveError: null,
          };
          excalidrawModalRef.current = nextModal;
          setExcalidrawModal((prev) => (prev && prev.filePath === null ? nextModal : prev));
          if (modal.insertContext) {
            const inserted = editorHandleRef.current?.insertSketchLink({
              targetPath: created.path,
              context: modal.insertContext,
            });
            if (!inserted) {
              showToast(
                () =>
                  translate('workspace.sketchCreatedLinkNotInserted', {
                    value1: created.name,
                  }),
                { durationMs: 6000 },
              );
            }
          }
          return true;
        }

        const saved = await saveFile(modal.filePath, svgContent, modal.etag ?? '', false);
        bumpExcalidrawVersion(modal.filePath, saved.etag);
        setExcalidrawModal((prev) => {
          if (!prev || prev.filePath !== modal.filePath) return prev;
          const updated = {
            ...prev,
            etag: saved.etag,
            svg: svgContent,
            saving: false,
            dirty: false,
            saveError: null,
          };
          excalidrawModalRef.current = updated;
          return updated;
        });
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && modal.filePath) {
          setExcalidrawModal((prev) =>
            prev && prev.filePath === modal.filePath
              ? {
                  ...prev,
                  saving: false,
                  conflict: {
                    localSvg: svgContent,
                    copyName: formatSketchCopyFileName(modal.filePath!),
                    busy: false,
                    error: null,
                  },
                }
              : prev,
          );
          return false;
        }
        if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
        const msg = translateError(err, translate('workspace.couldNotSaveTheSketch'));
        setExcalidrawModal((prev) =>
          prev ? { ...prev, saving: false, saveError: msg } : prev,
        );
        return false;
      }
    },
    [bumpExcalidrawVersion, refreshIndex, showToast, handleUnauthorized],
  );

  const handleExcalidrawTabExportSave = useCallback(
    async (svgContent: string): Promise<boolean> => {
      const current = docRef.current;
      if (!current || current.isDraft || current.fileCategory !== 'excalidraw') return false;
      setTabExcalidrawState((prev) => ({ ...prev, saving: true, saveError: null }));
      try {
        const saved = await saveFile(current.path, svgContent, current.etag, false);
        bumpExcalidrawVersion(current.path, saved.etag);
        setDoc((prev) =>
          prev && prev.path === current.path
            ? {
                ...prev,
                etag: saved.etag,
                mtime: saved.mtime,
                birthtime: saved.birthtime ?? prev.birthtime,
                size: saved.size ?? prev.size,
                content: svgContent,
                savedContent: svgContent,
              }
            : prev,
        );
        if (IS_DESKTOP_APP) {
          const matchingTab = findTabByPath(tabsStateRef.current, current.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({
                ...t,
                etag: saved.etag,
                mtime: saved.mtime,
                birthtime: saved.birthtime ?? t.birthtime,
                size: saved.size ?? t.size,
                content: svgContent,
                savedContent: svgContent,
                hasConflict: false,
                saveError: null,
              })),
            );
          }
        }
        setTabExcalidrawState((prev) => ({ ...prev, saving: false, dirty: false, saveError: null }));
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          if (IS_DESKTOP_APP) {
            const matchingTab = findTabByPath(tabsStateRef.current, current.path);
            if (matchingTab) {
              commitTabsState((prev) =>
                updateTab(prev, matchingTab.id, (t) => ({ ...t, hasConflict: true })),
              );
            }
          }
          setTabExcalidrawState((prev) => ({
            ...prev,
            saving: false,
            conflict: {
              filePath: current.path,
              fileName: current.name,
              localSvg: svgContent,
              copyName: formatSketchCopyFileName(current.path),
              busy: false,
              error: null,
            },
          }));
          return false;
        }
        if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
        const msg = translateError(err, translate('workspace.couldNotSaveTheSketch'));
        if (IS_DESKTOP_APP) {
          const matchingTab = findTabByPath(tabsStateRef.current, current.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({ ...t, saveError: msg })),
            );
          }
        }
        setTabExcalidrawState((prev) => ({ ...prev, saving: false, saveError: msg }));
        return false;
      }
    },
    [bumpExcalidrawVersion, commitTabsState, handleUnauthorized],
  );

  const handleConvertModalSketchToJson = useCallback(
    async (jsonContent: string): Promise<boolean> => {
      const modal = excalidrawModalRef.current;
      if (!modal?.filePath) return false;
      const baseName = stripExcalidrawExtension(modal.filePath);
      try {
        const created = await createExcalidraw(getParentDir(modal.filePath), {
          baseName,
          content: jsonContent,
        });
        bumpExcalidrawVersion(created.path, created.etag);
        void refreshIndex();
        setExcalidrawModal((prev) => {
          if (!prev || prev.filePath !== modal.filePath) return prev;
          const next = {
            ...prev,
            filePath: created.path,
            fileName: created.name,
            targetDir: getParentDir(created.path),
            svg: created.content,
            etag: created.etag,
            externalVersion: prev.externalVersion + 1,
            saving: false,
            dirty: false,
            brokenJson: false,
            saveError: null,
            conflict: null,
          };
          excalidrawModalRef.current = next;
          return next;
        });
        showToast(
          () =>
            translate('workspace.convertedSketchNotice', {
              value1: created.name,
              value2: modal.fileName,
            }),
          { durationMs: 6500 },
        );
        return true;
      } catch (err) {
        if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
        showToast(() =>
          translateError(err, translate('excalidrawEditorPanel.convertToJsonFailed')),
        );
        return false;
      }
    },
    [bumpExcalidrawVersion, refreshIndex, showToast, handleUnauthorized],
  );

  const handleConvertTabSketchToJson = useCallback(
    async (jsonContent: string): Promise<boolean> => {
      const current = docRef.current;
      if (!current || current.isDraft || current.fileCategory !== 'excalidraw') return false;
      const baseName = stripExcalidrawExtension(current.path);
      try {
        const created = await createExcalidraw(getParentDir(current.path), {
          baseName,
          content: jsonContent,
        });
        bumpExcalidrawVersion(created.path, created.etag);
        void refreshIndex();
        // Discard any pending unsaved revisions on the legacy `.excalidraw.svg` panel BEFORE
        // switching tabs so `openFile` never flushes changes back into the original SVG file.
        excalidrawTabPanelRef.current?.discardPendingChanges();
        if (IS_DESKTOP_APP) {
          const matchingTab = findTabByPath(tabsStateRef.current, current.path);
          if (matchingTab) {
            commitTabsState((prev) =>
              updateTab(prev, matchingTab.id, (t) => ({
                ...t,
                hasConflict: false,
                saveError: null,
              })),
            );
          }
        }
        setTabExcalidrawState((prev) => ({
          ...prev,
          saving: false,
          dirty: false,
          saveError: null,
          conflict: null,
        }));
        showToast(
          () =>
            translate('workspace.convertedSketchNotice', {
              value1: created.name,
              value2: current.name,
            }),
          { durationMs: 6500 },
        );
        const openResult = await openFile(created.path, {
          mode: IS_DESKTOP_APP ? 'new-tab' : 'active',
        });
        return openResult.ok;
      } catch (err) {
        if (!IS_DESKTOP_APP && err instanceof ApiError && err.status === 401) {
          handleUnauthorized();
        }
        showToast(() =>
          translateError(err, translate('excalidrawEditorPanel.convertToJsonFailed')),
        );
        return false;
      }
    },
    [bumpExcalidrawVersion, refreshIndex, commitTabsState, openFile, showToast, handleUnauthorized],
  );

  const previewRootKey = IS_DESKTOP_APP
    ? (desktopSettings?.mainFolder || 'desktop')
    : 'web';

  useEffect(() => {
    clearExcalidrawPreviewCache();
  }, [previewRootKey]);

  useEmbeddedSketchWatcher({
    enabled: Boolean(
      doc &&
        !doc.isDraft &&
        (doc.fileCategory ?? 'markdown') === 'markdown' &&
        !doc.tooLargeError &&
        !doc.readError,
    ),
    rootKey: previewRootKey,
    docPath: doc?.path ?? '',
    docContent: doc?.content ?? '',
    isReadingMode: reading,
    knownFiles: files,
    excalidrawVersions,
    onPreviewVersionUpdate: bumpExcalidrawVersion,
  });

  // Auto-recover a broken read-only `.excalidraw` modal when a new file version arrives on disk.
  // Never touches save ETag of a normal editable modal (preserves strict 409 conflict isolation).
  useEffect(() => {
    if (!excalidrawModal?.brokenJson || !excalidrawModal.filePath) return;
    const modalPath = excalidrawModal.filePath;
    let cancelled = false;
    const checkRecovery = async () => {
      try {
        const meta = await getFileMeta(modalPath);
        if (cancelled || !meta.etag || meta.etag === excalidrawModal.etag) return;
        const fresh = await readFile(modalPath);
        if (cancelled) return;
        bumpExcalidrawVersion(fresh.path, fresh.etag);
        setExcalidrawModal((prev) =>
          prev && prev.filePath === modalPath && prev.brokenJson
            ? {
                ...prev,
                svg: fresh.content,
                etag: fresh.etag,
                externalVersion: prev.externalVersion + 1,
                dirty: false,
                saveError: null,
              }
            : prev,
        );
      } catch {
        // File still missing or unreadable; retry on next tick
      }
    };
    const timer = window.setInterval(() => void checkRecovery(), 4000);
    window.addEventListener('focus', checkRecovery);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', checkRecovery);
    };
  }, [excalidrawModal?.brokenJson, excalidrawModal?.filePath, excalidrawModal?.etag, bumpExcalidrawVersion]);

  // Cmd/Ctrl+S saves active Excalidraw tab immediately
  useEffect(() => {
    if (doc?.fileCategory !== 'excalidraw' || !canEditExcalidraw) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
        if (excalidrawModalRef.current || hasBlockingModalRef.current) return;
        e.preventDefault();
        void excalidrawTabPanelRef.current?.saveNow();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [doc?.fileCategory, canEditExcalidraw]);

  const handleOpenMarkdownLink = useCallback(
    (href: string, fromFilePath?: string) => {
      if (viewportRef.current !== 'desktop' && !readingRef.current) return;
      const current = docRef.current;
      const draftDir = current?.targetDir ?? inboxDir;
      const sourcePath = fromFilePath ?? (current?.isDraft
        ? [draftDir, '__draft__.md'].filter(Boolean).join('/')
        : current?.path ?? '');

      const exactSketch = resolveExactExcalidrawTarget(sourcePath, href);
      if (exactSketch) {
        if (filesRef.current.includes(exactSketch)) {
          void openExcalidrawSketch(exactSketch);
          return;
        }
        void getFileMeta(exactSketch)
          .then(() => {
            void refreshIndex();
            void openExcalidrawSketch(exactSketch);
          })
          .catch(() => {
            showToast(() => translate('workspace.noSketchFoundForTheLink', { value1: href }));
          });
        return;
      }

      const match = resolveRelativeMarkdownLink(sourcePath, href, filesRef.current);
      if (match) {
        if (IS_DESKTOP_APP && !isMarkdownFileName(match)) {
          void openFile(match, { mode: 'new-tab' });
        } else {
          void openFile(match);
        }
      } else {
        showToast(() => translate('workspace.noFileFoundForTheLink', { value1: href }));
      }
    },
    [inboxDir, openFile, openExcalidrawSketch, refreshIndex, showToast],
  );

  const handleValidateQuickLinkTarget = useCallback(
    async (sourceFilePath: string, targetFilePath: string): Promise<boolean> => {
      if (missingOnDiskRef.current) return false;
      if (!filesRef.current.includes(targetFilePath)) return false;

      const current = docRef.current;
      const checkSource = Boolean(current && !current.isDraft && current.path === sourceFilePath);

      try {
        await getFileMeta(targetFilePath);
        if (checkSource) {
          await getFileMeta(sourceFilePath);
        }
        return !missingOnDiskRef.current;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 404 || err.status === 401)) {
          return false;
        }
        if (
          !IS_DESKTOP_APP &&
          (isRetryableNetworkError(err) ||
            (typeof navigator !== 'undefined' && navigator.onLine === false))
        ) {
          return !missingOnDiskRef.current && filesRef.current.includes(targetFilePath);
        }
        return false;
      }
    },
    [],
  );

  const handleEditorChange = useCallback(
    (nextContent: string) => {
      if (readingRef.current) return;
      setDoc((prev) => (prev ? { ...prev, content: nextContent } : prev));

      // Materialize quick-inbox draft on first typed character (or buffer offline)
      const current = docRef.current;
      if (current?.isDraft && IS_DESKTOP_APP) {
        const tabId = tabsStateRef.current.activeTabId;
        if (tabId) {
          commitTabsState((prev) => updateTab(prev, tabId, (tab) =>
            tab.isDraft ? { ...tab, content: nextContent } : tab,
          ));
          if (!isDraftOnlyPlaceholders(nextContent)) void promoteDesktopDraft(tabId, nextContent);
        }
        return;
      }

      if (current?.isDraft && isDraftOnlyPlaceholders(nextContent)) {
        if (nextContent.length === 0 && current.draftQueueId) {
          applyQueueWrite(removeQueuedInbox(current.draftQueueId));
          setDoc((prev) =>
            prev && prev.isDraft ? { ...prev, draftQueueId: undefined } : prev,
          );
        }
        return;
      }
      if (current?.isDraft && nextContent.length > 0) {
        if (!IS_DESKTOP_APP && current.draftQueueId) {
          applyQueueWrite(
            enqueueInboxSave({
              id: current.draftQueueId,
              content: nextContent,
            }),
          );
          retryStepRef.current = 0;
          return;
        }
        if (!IS_DESKTOP_APP && typeof navigator !== 'undefined' && navigator.onLine === false) {
          const res = enqueueInboxSave({ content: nextContent });
          applyQueueWrite(res);
          setDoc((prev) =>
            prev && prev.isDraft ? { ...prev, draftQueueId: res.id } : prev,
          );
          retryStepRef.current = 0;
          return;
        }
        if (!creatingDraftRef.current) {
          creatingDraftRef.current = true;
          setSaving(true);
          createInboxFile(nextContent)
            .then((created) => {
              setDoc((prev) =>
                prev?.isDraft ? {
                  ...prev,
                  path: created.path,
                  name: created.name,
                  etag: created.etag,
                  mtime: created.mtime,
                  birthtime: created.birthtime,
                  savedContent: nextContent,
                  isDraft: false,
                  draftQueueId: undefined,
                } : prev,
              );
              updateFileUrl(created.path, true);
              saveLastOpenFile(created.path);
              pushScopedRecentFile(created.path);
              void refreshIndex();
              if (docRef.current?.content !== nextContent) autosaveRef.current?.schedule();
            })
            .catch((err) => {
              if (err instanceof ApiError && err.status === 401) {
                setSessionExpired(true);
                autosaveRef.current?.pause();
              } else if (isRetryableNetworkError(err)) {
                const latestContent = docRef.current?.isDraft ? docRef.current.content : nextContent;
                const res = enqueueInboxSave({ content: latestContent });
                applyQueueWrite(res);
                setDoc((prev) => prev?.isDraft ? { ...prev, draftQueueId: res.id } : prev);
                retryStepRef.current = 0;
                setEditorError(null);
              } else {
                setEditorError(translateError(err, translate('workspace.couldNotCreateTheQuickNote')));
              }
            })
            .finally(() => {
              creatingDraftRef.current = false;
              setSaving(false);
            });
        }
        return;
      }

      if (current && !current.isDraft && !current.readOnly && !current.tooLargeError && !current.readError) {
        if (!IS_DESKTOP_APP && findQueuedFile(saveQueueRef.current, current.path)) {
          const diskPayload = toDiskPayload(nextContent, current);
          applyQueueWrite(
            enqueueFileSave({
              path: current.path,
              content: diskPayload,
              baseEtag: current.etag,
            }),
          );
          retryStepRef.current = 0;
        }
        autosaveRef.current?.schedule();
      }
    },
    [refreshIndex, applyQueueWrite, commitTabsState, promoteDesktopDraft],
  );

  const {
    handleCreateFile,
    handleCreateFolder,
    handleCreateKanbanBoard,
    handleCreateItemSubmit,
    handleCreateSubfolder,
    closeRenameModal,
    handleRenameSubmit,
    performMoveFile,
    handleMoveSelect,
    openSaveAs,
    handleSaveAsSubmit,
    handleTrashFile,
    handleOpenInDefaultApp,
    handleRevealInFinder,
    handleDeleteEmptyFolder,
    handleConvertToKanban,
    handleConfirmDeactivateKanban,
  } = useFileOperations({
    isDesktopApp: IS_DESKTOP_APP,
    viewport,
    doc,
    renameTargetPath,
    renameSyncHeading,
    moveTargetPath,
    saveAsDir,
    saveAsName,
    kanbanDirSet,
    activeBoardPath,
    deactivateBoardTarget,
    tabsStateRef,
    docRef,
    mainFolderRef,
    hasMainFolderRef,
    modalSubmitLockRef,
    autosaveRef,
    openCompareForActiveRef,
    cardsSnapshotsRef,
    cardsRenameNonceRef,
    visibleCardsPathRef,
    visibleTimelinePathRef,
    setDoc,
    setSaving,
    setConflictActive,
    setCompareSession,
    setMissingOnDisk,
    setShowSaveAs,
    setSaveAsDir,
    setSaveAsName,
    setSaveAsError,
    setEditorError,
    setActiveBoardPath,
    setActiveTimelinePath,
    setActiveCardsPath,
    setTabletDrawerOpen,
    setMobileScreen,
    setModalBusy,
    setModalError,
    setCreateModalState,
    setSessionExpired,
    setShowRenameModal,
    setRenameTargetPath,
    setRenameSyncHeading,
    setShowMoveModal,
    setMoveTargetPath,
    setDependentsConfirm,
    setCardsRenamedFile,
    setCardsRefreshNonce,
    setBoardRefreshNonce,
    setDeactivateBoardTarget,
    refreshIndex,
    expandDir,
    snapshotActiveTabView,
    saveTabRecord,
    switchToDesktopTab,
    commitTabsState,
    hydrateEditorFromTab,
    ensureCurrentSaved,
    openKanbanBoard,
    createStandaloneSketch,
    openFile,
    pushScopedRecentFile,
    replaceScopedRecentFile,
    removeScopedRecentFile,
    applyQueueWrite,
    handleUnauthorized,
    showToast,
  });

  const handleCloseMissingDoc = () => {
    if (IS_DESKTOP_APP && tabsStateRef.current.activeTabId) {
      const activeId = tabsStateRef.current.activeTabId;
      commitTabsState((prev) =>
        closeTab(prev, activeId, Date.now(), { recordInHistory: false }),
      );
      const nextActive = getActiveTab(tabsStateRef.current);
      hydrateEditorFromTab(nextActive);
      void refreshIndex();
      return;
    }
    if (doc?.path) {
      applyQueueWrite(removeQueuedFile(doc.path));
    }
    setDoc(null);
    setMissingOnDisk(false);
    setConflictActive(false);
    setCompareSession(null);
    setShowSaveAs(false);
    setEditorError(null);
    clearLastOpenFile();
    updateFileUrl(null, true);
    setMobileScreen('browser');
    void refreshIndex();
  };

  const handleMobileBackToFiles = async () => {
    const savedOk = await ensureCurrentSaved();
    if (!savedOk) return;
    if (docRef.current?.isDraft && !docRef.current.content) {
      setDoc(null);
    }
    clearLastOpenFile();
    setEditorFocused(false);
    updateFileUrl(null, false);
    setMobileScreen('browser');
    void refreshIndex();
  };

  const handleLogout = async () => {
    const hasQueued = saveQueueRef.current.length > 0;
    if (hasQueued) {
      if (
        !window.confirm(
          translate('workspace.youHaveChangesWaitingToSync'),
        )
      ) {
        return;
      }
    } else if (
      isDirtyRef.current &&
      !window.confirm(translate('workspace.youHaveUnsavedChangesSignOut'))
    ) {
      return;
    }
    try {
      await logout();
    } catch {
      // Ignore network error on logout
    }
    try {
      localStorage.removeItem('fovea:has-session');
    } catch {
      // Ignore
    }
    applyQueueWrite(clearSaveQueue());
    bigSearchMemoryRef.current = null;
    setBigSearchState(null);
    clearZoomedDir();
    setZoomedDir(null);
    setShowTrashModal(false);
    setDoc(null);
    setActiveTimelinePath(null);
    setActiveCardsPath(null);
    setSessionExpired(false);
    setShowReloginModal(false);
    setConflictActive(false);
    setCompareSession(null);
    setMissingOnDisk(false);
    clearLastOpenFile();
    window.history.replaceState(null, '', '/login');
    setAuthState('unauthenticated');
  };

  const handlePickMainFolder = useCallback(async () => {
    if (!IS_DESKTOP_APP) return;
    setMenuOpen(false);
    setDesktopSettingsError(null);

    // Save all open tabs before switching Huvudmapp
    snapshotActiveTabView();
    const tabIds = tabsStateRef.current.tabs.map((t) => t.id);
    for (const id of tabIds) {
      await saveTabRecord(id);
    }
    const blockedTab = tabsStateRef.current.tabs.find((t) => isTabAttentionNeeded(t));
    if (blockedTab) {
      if (tabsStateRef.current.activeTabId !== blockedTab.id) {
        commitTabsState((prev) => switchTab(prev, blockedTab.id));
        hydrateEditorFromTab(blockedTab);
      }
      showToast(() => translate('workspace.resolveTheSaveConflictsInOpen'),
        { durationMs: 5000 },
      );
      return;
    }

    let picked: string | null = null;
    try {
      picked = await pickMainFolder();
    } catch (err) {
      showToast(() => translateError(err, translate('workspace.couldNotOpenTheFolderPicker')));
      return;
    }
    if (!picked) return;

    const previousMainFolder = mainFolderRef.current;
    setDesktopSettingsBusy(true);
    try {
      const updated = await updateDesktopSettings({ mainFolder: picked });

      // Close open tabs & document and reset folder-bound state cleanly
      autosaveRef.current?.cancel();
      if (previousMainFolder) {
        clearPersistedTabs(previousMainFolder);
      }
      lastPersistedTabsJsonRef.current = '';
      commitTabsState(() => createEmptyTabsState());
      tabsHydratedRef.current = true;
      setDoc(null);
      setConflictActive(false);
      setCompareSession(null);
      setMissingOnDisk(false);
      setShowSaveAs(false);
      setEditorError(null);
      setDocSearchOpen(false);
      setLightboxImage(null);
      setShowTrashModal(false);
      bigSearchMemoryRef.current = null;
      setBigSearchState(null);

      clearZoomedDir();
      setZoomedDir(null);
      mainFolderRef.current = updated.mainFolder ?? null;
      setRecentFiles(
        updated.mainFolderStatus === 'ok' && updated.mainFolder
          ? loadRecentFiles(updated.mainFolder)
          : [],
      );
      const emptyExpanded = new Set<string>();
      saveExpandedDirs(emptyExpanded);
      setExpandedDirs(emptyExpanded);
      clearLastOpenFile();
      updateFileUrl(null, true);
      applyQueueWrite(clearSaveQueue());

      setDesktopSettings(updated);
      hasMainFolderRef.current = updated.mainFolderStatus === 'ok';
      bootstrappedAuthRef.current = true;

      if (updated.mainFolderStatus === 'ok') {
        setIndexLoading(true);
        await refreshIndex();
      } else {
        setDirs([]);
        setFiles([]);
        setTemplateFolder({ templatesDir: '', templatesDirStatus: 'none' });
        setIndexLoading(false);
      }
    } catch (err) {
      const msg =
        typeof err === 'string'
          ? err
          : translateError(err, translate('workspace.couldNotChangeTheMainFolder'));
      setDesktopSettingsError(msg);
      showToast(msg, { durationMs: 5000 });
    } finally {
      setDesktopSettingsBusy(false);
    }
  }, [
    snapshotActiveTabView,
    saveTabRecord,
    commitTabsState,
    hydrateEditorFromTab,
    applyQueueWrite,
    refreshIndex,
    showToast,
  ]);

  const handleCloseDesktopSettings = useCallback(() => {
    setSkipSettingsExit(false);
    setPreviewAppearance(null);
    setDesktopSettingsError(null);
    setShowDesktopSettings(false);
    const returnEl = settingsReturnFocusRef.current;
    settingsReturnFocusRef.current = null;
    if (returnEl) {
      requestAnimationFrame(() => {
        if (returnEl.isConnected) returnEl.focus();
      });
    }
  }, []);

  const handleChatGptAccountAction = useCallback(async (action: ChatGptAccountAction) => {
    const generation = ++aiConfigGeneration.current;
    try {
      const updated = await changeChatGptAccount(action);
      if (action === 'disconnect') {
        clearDesktopChatGptModelPreference();
      }
      if (aiConfigGeneration.current === generation) setAiConfig(updated);
    } catch (error) {
      // A local disconnection can succeed even if deleting a backup reports an error.
      if (action === 'disconnect' && aiConfigGeneration.current === generation) {
        const updated = await getDesktopAiConfig().catch(() => null);
        if (updated && !updated.providers.some((p) => p.id === 'chatgpt' && p.configured)) {
          clearDesktopChatGptModelPreference();
        }
        if (updated && aiConfigGeneration.current === generation) setAiConfig(updated);
      }
      throw error;
    }
  }, []);

  const handleSaveDesktopSettings = useCallback(
    async (
      input: UpdateDesktopSettingsInput,
      aiInput: UpdateAiSettingsInput | null = null,
    ) => {
      if (!IS_DESKTOP_APP) return;
      userChangedAppearanceRef.current = true;
      const hasGeneralChanges = Object.keys(input).length > 0;
      if (!hasGeneralChanges && !aiInput) {
        handleCloseDesktopSettings();
        return;
      }

      const hasFolderChanges =
        input.mainFolder !== undefined ||
        input.inboxDir !== undefined ||
        input.assetsDir !== undefined ||
        input.templatesDir !== undefined;
      setDesktopSettingsBusy(true);
      setDesktopSettingsError(null);
      try {
        if (hasGeneralChanges) {
          await appearancePersistChainRef.current;
          const updated = await updateDesktopSettings(input);
          setDesktopSettings(updated);
          const nextAppearance: AppearanceSettings = {
            mode: updated.themeMode,
            paletteId: normalizePaletteId(updated.paletteId),
            bulletThreads: updated.bulletThreads,
            smoothCursor: normalizeSmoothCursorMode(updated.smoothCursor),
            cursorStyle: normalizeCursorStyle(updated.cursorStyle),
          };
          lastConfirmedAppearanceRef.current = nextAppearance;
          setCommittedAppearance(nextAppearance);
          saveThemeMode(nextAppearance.mode);
          savePaletteId(nextAppearance.paletteId);
          saveBulletThreads(nextAppearance.bulletThreads);
          if (hasFolderChanges && updated.mainFolderStatus === 'ok') {
            void refreshIndex();
          }
        }
        if (aiInput) {
          ++aiConfigGeneration.current;
          const updatedAi = await updateDesktopAiSettings(aiInput);
          setAiConfig(updatedAi);
        }
        setPreviewAppearance(null);
        setShowDesktopSettings(false);
        const returnEl = settingsReturnFocusRef.current;
        settingsReturnFocusRef.current = null;
        if (returnEl) {
          requestAnimationFrame(() => {
            if (returnEl.isConnected) returnEl.focus();
          });
        }
        showToast(() => translate('workspace.settingsSaved'));
      } catch (err) {
        const msg =
          typeof err === 'string'
            ? err
            : translateError(err, translate('workspace.couldNotSaveSettings'));
        setDesktopSettingsError(msg);
      } finally {
        setDesktopSettingsBusy(false);
      }
    },
    [handleCloseDesktopSettings, refreshIndex, showToast],
  );

  if (authState === 'checking') {
    return (
      <div className="login-page">
        <div className="empty-state">{translate('workspace.loading')}</div>
      </div>
    );
  }

  if (authState === 'unauthenticated') {
    return (
      <div className="login-page">
        <WebAppearanceMenu themeMode={activeAppearance.mode} onChangeTheme={handleChangeTheme} />
        <LoginForm
          onSuccess={() => {
            try {
              localStorage.setItem('fovea:has-session', 'true');
            } catch {
              // Ignore
            }
            if (window.location.pathname === '/login') {
              const cards = getCardsFromUrl();
              if (cards) updateCardsUrl(cards, true);
              else updateTimelineUrl(getTimelineFromUrl(), true);
            }
            setSessionExpired(false);
            setAuthState('authenticated');
          }}
        />
      </div>
    );
  }

  const mainFolderName =
    IS_DESKTOP_APP && desktopSettings?.mainFolder
      ? getBaseName(desktopSettings.mainFolder.replace(/[/\\]+$/, ''))
      : undefined;

  const sidebarElement = (
    <DesktopSidebar
      tree={tree}
      dirs={dirs}
      files={files}
      kanbanDirs={kanbanDirSet}
      assetsDir={assetsDir}
      activeTemplatesDir={activeTemplatesDir}
      activeFilePath={doc && !doc.isDraft ? doc.path : null}
      activeBoardPath={activeBoardPath}
      expandedDirs={expandedDirs}
      zoomedDir={viewport === 'desktop' ? zoomedDir : null}
      enableContextMenu={viewport === 'desktop' && finePointer && hasMainFolder}
      enableContentSearch={viewport === 'desktop' && hasMainFolder}
      enableBigSearch={viewport === 'desktop'}
      disabled={IS_DESKTOP_APP && !hasMainFolder}
      isDesktopApp={IS_DESKTOP_APP}
      mainFolderName={mainFolderName}
      searchInputRef={searchInputRef}
      loading={indexLoading}
      error={indexError}
      onToggleDir={toggleDir}
      onExpandDir={expandDir}
      onZoomDir={handleZoomDir}
      onOpenFile={(p, target) => void openFile(p, { target })}
      onOpenFileInNewTab={
        IS_DESKTOP_APP ? (p, target) => void openFile(p, { target, mode: 'new-tab' }) : undefined
      }
      onOpenBigSearch={(opts) =>
        openBigSearch(opts?.bridgeQuery ? 'bridge' : 'button', opts)
      }
      onOpenCreate={openCreateModal}
      onCreateSketch={
        viewport === 'desktop' && (!IS_DESKTOP_APP || hasMainFolder)
          ? (dir) => void handleCreateStandaloneSketch(dir)
          : undefined
      }
      onRenameFile={
        viewport === 'desktop' && hasMainFolder
          ? (p) => {
              setModalError(null);
              setRenameTargetPath(p);
              setRenameSyncHeading(false);
              setShowRenameModal(true);
            }
          : undefined
      }
      onMoveFile={
        viewport === 'desktop' && hasMainFolder
          ? (p) => {
              setModalError(null);
              setMoveTargetPath(p);
              void refreshIndex();
              setShowMoveModal(true);
            }
          : undefined
      }
      onOpenInDefaultApp={
        IS_DESKTOP_APP && hasMainFolder ? (p) => void handleOpenInDefaultApp(p) : undefined
      }
      onRevealInFinder={
        IS_DESKTOP_APP && hasMainFolder ? (p) => void handleRevealInFinder(p) : undefined
      }
      onTrashFile={viewport === 'desktop' && hasMainFolder ? (p) => void handleTrashFile(p) : undefined}
      onDeleteEmptyFolder={
        viewport === 'desktop' && hasMainFolder ? (d) => void handleDeleteEmptyFolder(d) : undefined
      }
      onOpenKanbanBoard={
        viewport === 'desktop' && hasMainFolder ? (d) => void openKanbanBoard(d) : undefined
      }
      onOpenTimelineView={
        viewport === 'desktop' && hasMainFolder ? (d) => void openTimelineView(d) : undefined
      }
      onOpenCardsView={
        viewport === 'desktop' && hasMainFolder ? (d) => void openCardsView(d) : undefined
      }
      onConvertToKanban={
        viewport === 'desktop' && hasMainFolder ? (d) => void handleConvertToKanban(d) : undefined
      }
      onDeactivateKanban={
        viewport === 'desktop' && hasMainFolder
          ? (d) => setDeactivateBoardTarget(d)
          : undefined
      }
    />
  );

  const toastElement = toast && (
    <div className="toast" role="status" aria-live="polite">
      <span>{typeof toast.message === 'function' ? toast.message() : toast.message}</span>
      {toast.actionLabel && toast.onAction && (
        <button
          type="button"
          className="toast-action-btn"
          onClick={() => {
            const action = toast.onAction!;
            if (toastTimerRef.current !== null) {
              window.clearTimeout(toastTimerRef.current);
              toastTimerRef.current = null;
            }
            setToast(null);
            void action();
          }}
        >
          {toast.actionLabel?.()}
        </button>
      )}
    </div>
  );

  // Mobile Start or File Browser full-screen views
  const blockedMobileNotice = visibleBlockedItems.map((item) => (
    <div key={item.path} className="banner banner-conflict" role="alert">
      <span>
        {translate('workspace.couldNotSave')} <strong>{getBaseName(item.path)}</strong> (
        {item.blocked === 'conflict' ? translate('workspace.changedOnDisk') : translate('workspace.fileMissingFromDisk')})
      </span>
      <div className="banner-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => void openFile(item.path)}
        >
          {translate('workspace.open')}
        </button>
      </div>
    </div>
  ));

  const rootFolderLabel = mainFolderName || translate('workspace.mainFolder');

  const createModalElement = createModalState && (
    <CreateItemModal
      initialMode={createModalState.initialMode}
      contextDir={createModalState.contextDir}
      lockFolder={createModalState.lockFolder}
      zoomedDir={viewport === 'desktop' ? zoomedDir : null}
      inboxDir={inboxDir}
      dirs={dirs}
      rootLabel={rootFolderLabel}
      autoFocusName={finePointer}
      enableKanban={viewport === 'desktop' && (!IS_DESKTOP_APP || hasMainFolder)}
      enableSketch={canEditExcalidraw && (!IS_DESKTOP_APP || hasMainFolder)}
      busy={modalBusy}
      error={modalError}
      templateIndex={templateIndex}
      desktopApp={IS_DESKTOP_APP}
      onOpenTemplates={() => void refreshIndex()}
      onSubmit={(mode, targetDir, name, templatePath) =>
        void handleCreateItemSubmit(mode, targetDir, name, templatePath)
      }
      onCreateSubfolder={handleCreateSubfolder}
      onCancel={() => {
        setCreateModalState(null);
        setModalError(null);
      }}
    />
  );

  if (viewport === 'mobile' && mobileScreen === 'start') {
    return (
      <>
        {blockedMobileNotice}
        <MobileStartScreen
          appearanceMenu={<WebAppearanceMenu themeMode={activeAppearance.mode} onChangeTheme={handleChangeTheme} />}
          recentFiles={recentFiles}
          pendingQueueCount={pendingQueueItems.length}
          onQuickCreate={() => void startQuickInbox()}
          onOpenBrowser={() => {
            setMobileScreen('browser');
            void refreshIndex();
          }}
          onOpenFile={(p) => void openFile(p)}
          onLogout={() => void handleLogout()}
        />
        {toastElement}
      </>
    );
  }

  if (viewport === 'mobile' && mobileScreen === 'browser') {
    return (
      <>
        {blockedMobileNotice}
        <MobileFileBrowser
          appearanceMenu={<WebAppearanceMenu themeMode={activeAppearance.mode} onChangeTheme={handleChangeTheme} />}
          dirs={dirs}
          files={files}
          initialDir={mobileBrowserInitialDir}
          loading={indexLoading}
          error={indexError}
          onBackToStart={() => setMobileScreen('start')}
          onOpenFile={(p) => void openFile(p)}
          onOpenCreate={(contextDir) => openCreateModal({ mode: 'file', contextDir })}
        />
        {createModalElement}
        {toastElement}
      </>
    );
  }

  const canInsertTemplate = Boolean(
    !reading && doc && (doc.isDraft || isMarkdownFileName(doc.path)) &&
    (doc.fileCategory ?? 'markdown') === 'markdown' &&
    !doc.readOnly && !doc.tooLargeError && !doc.readError &&
    !missingOnDisk && !sessionExpired && !compareSession,
  );
  const openTemplateInsertion = (insert: TemplateInsertion) => {
    setTemplateInsertion(() => insert);
    void refreshIndex();
  };

  const draftDir = doc?.targetDir ?? inboxDir;
  const showDesktopSidebar = viewport === 'desktop' && sidebarOpen && !focusMode;
  const hasStatusFloor = Boolean(doc && viewport === 'desktop' && !focusMode);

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
        {IS_DESKTOP_APP && !focusMode && (
          <DesktopTabBar
            tabs={tabsState.tabs}
            activeTabId={tabsState.activeTabId}
            recentlyClosed={tabsState.recentlyClosed}
            hasMainFolder={hasMainFolder}
            onSelectTab={(id) => void switchToDesktopTab(id)}
            onCloseTab={(id) => void handleCloseDesktopTab(id)}
            onReorderTabs={handleReorderDesktopTabs}
            onNewDraftTab={() => void startQuickInbox()}
            onReopenClosedTab={(path, kind) => void handleReopenClosedTab(path, kind)}
          />
        )}
        {IS_DESKTOP_APP && focusMode && (
          <div className="desktop-titlebar-focus" data-tauri-drag-region>
            {IS_WINDOWS && <WindowControls className="is-focus" />}
          </div>
        )}

        <div className={`chassis-card${hasStatusFloor ? ' has-status-floor' : ''}`}>

        {/* Utgången session (401) — behåller all text och erbjuder återinloggning */}
        {sessionExpired && doc && (
          <div className="banner banner-auth" role="alert">
            <span>
              <strong>{translate('workspace.yourSessionHasExpired')}</strong> {translate('workspace.yourChangesAreStillInThe')}</span>
            <div className="banner-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setShowReloginModal(true)}
              >
                {translate('workspace.signInAgain')}
              </button>
            </div>
          </div>
        )}

        {/* Lagringsvarning vid misslyckad lokal kö-sparning (t.ex. QuotaExceededError) */}
        {queueStorageWarning && (
          <div className="banner banner-missing" role="alert">
            <span>{queueStorageWarning}</span>
          </div>
        )}

        {/* Bakgrundsköade filer som blockerats av 409 eller 404 */}
        {visibleBlockedItems.map((item) => (
          <div key={item.path} className="banner banner-conflict" role="alert">
            <span>
              {translate('workspace.couldNotSave')} <strong>{getBaseName(item.path)}</strong> (
              {item.blocked === 'conflict' ? translate('workspace.changedOnDisk') : translate('workspace.fileMissingFromDisk')})
            </span>
            <div className="banner-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void openFile(item.path)}
              >
                {translate('workspace.open')}
              </button>
            </div>
          </div>
        ))}

        {/* 404-banner MÅSTE visas ovanför verktygsfältet enligt spec */}
        {missingOnDisk && doc && (
          <div className="banner banner-missing" role="alert">
            <span>
              <strong>{translate('workspace.theFileIsNoLongerOn3')}</strong> {translate('workspace.movedOrDeletedOutsideFoveaChoose')}</span>
            <div className="banner-actions">
              {!reading && (
                <button type="button" className="btn btn-primary" onClick={openSaveAs}>
                  {translate('workspace.saveAs')}
                </button>
              )}
              <button type="button" className="btn" onClick={handleCloseMissingDoc}>
                {translate('workspace.close')}
              </button>
            </div>
          </div>
        )}

        {!reading && missingOnDisk && showSaveAs && doc && (
          <form className="save-as-box" onSubmit={(e) => void handleSaveAsSubmit(e)}>
            <label>
              {translate('workspace.folder')}<input
                type="text"
                className="text-input"
                placeholder={translate('workspace.mainFolderPlaceholder')}
                value={saveAsDir}
                onChange={(e) => setSaveAsDir(e.target.value)}
                style={{ marginLeft: 6 }}
              />
            </label>
            <label>
              {translate('workspace.filename')}<input
                type="text"
                className="text-input"
                placeholder={translate('workspace.filenameExample')}
                value={saveAsName}
                onChange={(e) => setSaveAsName(e.target.value)}
                style={{ marginLeft: 6 }}
                autoFocus
              />
            </label>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {translate('workspace.saveNewFile')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setShowSaveAs(false)}
              disabled={saving}
            >
              {translate('workspace.cancel')}
            </button>
            {saveAsError && <div className="error-inline">{saveAsError}</div>}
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
            isDirty={doc?.fileCategory === 'excalidraw' ? tabExcalidrawState.dirty : isDirty}
            saving={doc?.fileCategory === 'excalidraw' ? tabExcalidrawState.saving : saving}
            queuedWaiting={isOpenDocQueued && !conflictActive && !missingOnDisk && !sessionExpired}
            hasErrorState={conflictActive || sessionExpired || missingOnDisk}
            lineWidth={lineWidth}
            typewriterMode={typewriterMode}
            focusMode={focusMode}
            reading={reading}
            onToggleReading={canRead ? () => void toggleReading() : undefined}
            themeMode={activeAppearance.mode}
            bulletThreads={activeAppearance.bulletThreads}
            onToggleBulletThreads={!IS_DESKTOP_APP && fineHover ? handleToggleBulletThreads : undefined}
            smoothCursor={activeAppearance.smoothCursor !== 'off'}
            onToggleSmoothCursor={
              !IS_DESKTOP_APP && viewport === 'desktop' && finePointer
                ? handleToggleSmoothCursor
                : undefined
            }
            blockCursor={activeAppearance.cursorStyle === 'block'}
            onToggleBlockCursor={
              !IS_DESKTOP_APP && viewport === 'desktop' && finePointer
                ? handleToggleBlockCursor
                : undefined
            }
            menuOpen={menuOpen}
            menuRef={menuRef}
            isDesktopApp={IS_DESKTOP_APP}
            hasMainFolder={hasMainFolder}
            onToggleSidebar={toggleSidebar}
            onMobileBack={() => void handleMobileBackToFiles()}
            onFormat={(cmd) => editorHandleRef.current?.runFormat(cmd)}
            onInsertNewSketch={
              canEditExcalidraw ? () => handleRequestNewSketchInsert(null) : undefined
            }
            onInsertExistingSketch={
              canEditExcalidraw ? () => handleRequestExistingSketchInsert(null) : undefined
            }
            onChangeLineWidth={handleChangeLineWidth}
            onToggleTypewriter={() => setTypewriterMode((v) => !v)}
            onToggleFocus={() => {
              if (reading) void toggleReading();
              setFocusMode((v) => !v);
            }}
            onSaveClick={() => {
              if (doc?.fileCategory === 'excalidraw') {
                void excalidrawTabPanelRef.current?.saveNow();
                return;
              }
              if (!missingOnDisk && !showReloginModal && !compareSession) {
                if (isOpenDocQueued) {
                  void flushSaveQueueRunner({ showEmptyNotice: true });
                } else {
                  void handleSave(false);
                }
              }
            }}
            onCaptureTemplatePosition={canInsertTemplate ? () => {
              templateMenuInsertRef.current = editorHandleRef.current?.captureTemplateInsertion() ?? null;
            } : undefined}
            onInsertTemplate={canInsertTemplate ? () => {
              const insert = templateMenuInsertRef.current ?? editorHandleRef.current?.captureTemplateInsertion() ?? null;
              templateMenuInsertRef.current = null;
              setMenuOpen(false);
              if (insert) openTemplateInsertion(insert);
            } : undefined}
            onToggleMenu={() => setMenuOpen((o) => !o)}
            onOpenRename={() => {
              setMenuOpen(false);
              setModalError(null);
              setRenameTargetPath(null);
              setRenameSyncHeading(false);
              setShowRenameModal(true);
            }}
            onOpenMove={() => {
              setMenuOpen(false);
              setModalError(null);
              setMoveTargetPath(null);
              void refreshIndex();
              setShowMoveModal(true);
            }}
            onOpenInDefaultApp={
              IS_DESKTOP_APP && hasMainFolder && doc && !doc.isDraft && !missingOnDisk
                ? () => {
                    setMenuOpen(false);
                    void handleOpenInDefaultApp(doc.path);
                  }
                : undefined
            }
            onRevealInFinder={
              IS_DESKTOP_APP && hasMainFolder && doc && !doc.isDraft && !missingOnDisk
                ? () => {
                    setMenuOpen(false);
                    void handleRevealInFinder(doc.path);
                  }
                : undefined
            }
            onTrashFile={
              viewport === 'desktop' && doc && !doc.isDraft
                ? () => {
                    setMenuOpen(false);
                    void handleTrashFile(doc.path);
                  }
                : undefined
            }
            onOpenTrash={
              viewport === 'desktop'
                ? () => {
                    if (IS_DESKTOP_APP && !hasMainFolder) return;
                    setMenuOpen(false);
                    setShowTrashModal(true);
                  }
                : undefined
            }
            onPickMainFolder={
              IS_DESKTOP_APP
                ? () => {
                    void handlePickMainFolder();
                  }
                : undefined
            }
            onOpenDesktopSettings={IS_DESKTOP_APP ? handleOpenDesktopSettings : undefined}
            onOpenAbout={handleOpenAbout}
            onChangeTheme={(mode) => {
              handleChangeTheme(mode);
              setMenuOpen(false);
            }}
            onLogout={() => {
              setMenuOpen(false);
              void handleLogout();
            }}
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
              !(compareSession)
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
                  (compareSession)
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
                  (compareSession)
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
                  (compareSession)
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
                  {conflictActive && !missingOnDisk && !(compareSession) && (
                    <div className="banner banner-conflict" role="alert">
                      <span>
                        <strong>{translate('errors.conflict')}</strong> {translate('workspace.yourLocalChangesAreStillIntact')}</span>
                      <div className="banner-actions">
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => void handleOpenCompare()}
                          disabled={compareLoading}
                        >
                          {compareLoading ? translate('workspace.loading2') : translate('workspace.compareChanges')}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void reloadFromDisk(translate('workspace.reloadedFromDisk'))}
                        >
                          {translate('workspace.reloadFromDisk')}
                        </button>
                        {!reading && (
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => void handleSave(true)}
                          >
                            {translate('workspace.overwriteAnyway')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {editorError && <div className="error-inline">{editorError}</div>}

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

                  {!reading && docSearchOpen &&
                    viewport === 'desktop' &&
                    finePointer &&
                    !doc.tooLargeError &&
                    !doc.readError &&
                    (doc.fileCategory === undefined ||
                      doc.fileCategory === 'markdown' ||
                      doc.fileCategory === 'text' ||
                      doc.fileCategory === 'log') &&
                    !(compareSession) && (
                      <DocumentSearchBar
                        query={docSearchQuery}
                        replacement={docSearchReplacement}
                        showReplace={docSearchShowReplace}
                        allowReplace={!doc.readOnly}
                        activeIndex={docSearchActiveIndex}
                        totalMatches={docSearchTotalMatches}
                        focusTrigger={docSearchFocusTrigger}
                        onQueryChange={(nextQuery) => {
                          setDocSearchQuery(nextQuery);
                          const res = editorHandleRef.current?.setDocSearch(nextQuery, 0, true);
                          setDocSearchTotalMatches(res?.total ?? 0);
                          setDocSearchActiveIndex(res?.activeIndex ?? -1);
                        }}
                        onReplacementChange={setDocSearchReplacement}
                        onToggleReplace={() => setDocSearchShowReplace((v) => !v)}
                        onStepMatch={(delta) => {
                          if (docSearchTotalMatches <= 0) return;
                          const nextIdx =
                            (docSearchActiveIndex + delta + docSearchTotalMatches) %
                            docSearchTotalMatches;
                          const res = editorHandleRef.current?.setDocSearch(
                            docSearchQuery,
                            nextIdx,
                            true,
                          );
                          if (res) {
                            setDocSearchTotalMatches(res.total);
                            setDocSearchActiveIndex(res.activeIndex);
                          }
                        }}
                        onReplaceCurrent={() => {
                          const res = editorHandleRef.current?.replaceDocSearchCurrent(
                            docSearchQuery,
                            docSearchReplacement,
                            docSearchActiveIndex,
                          );
                          if (res) {
                            setDocSearchTotalMatches(res.total);
                            setDocSearchActiveIndex(res.activeIndex);
                          }
                        }}
                        onReplaceAll={() => {
                          const count =
                            editorHandleRef.current?.replaceDocSearchAll(
                              docSearchQuery,
                              docSearchReplacement,
                            ) ?? 0;
                          setDocSearchTotalMatches(0);
                          setDocSearchActiveIndex(-1);
                          if (count > 0) {
                            showToast(() => translate(count === 1 ? 'workspace.replacedOne' : 'workspace.replacedMany', { count }));
                          }
                        }}
                        onClose={() => {
                          setDocSearchOpen(false);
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
                      onRefreshDisk={() => void handleRefreshCompare()}
                      onApply={(merged) => void handleApplyCompare(merged)}
                      onCancel={() => setCompareSession(null)}
                    />
                  )}

                  {reading && !compareSession && (
                    <ReadingModeView
                      key={doc.path}
                      filePath={doc.path}
                      rootKey={previewRootKey}
                      knownFiles={files}
                      content={doc.content}
                      lineWidth={lineWidth}
                      excalidrawVersions={excalidrawVersions}
                      onOpenImage={(src, alt) => setLightboxImage({ src, alt })}
                      onOpenLink={handleOpenMarkdownLink}
                      onOpenWikiLink={handleOpenWikiLink}
                    />
                  )}

                  {doc.tooLargeError || doc.readError ? (
                    <FileCard
                      fileName={doc.name}
                      filePath={doc.path}
                      size={doc.tooLargeError?.size ?? doc.size}
                      reason={
                        doc.tooLargeError
                          ? translate('workspace.theFileExceedsTheInApp', { value1: formatFileSize(doc.tooLargeError.maxBytes, language) ?? '' })
                          : doc.readError ?? translate('workspace.couldNotOpenTheFileIn2')
                      }
                      isError
                      primaryLabel={IS_DESKTOP_APP ? translate('workspace.openInDefaultApp') : translate('workspace.download')}
                      primaryKind={IS_DESKTOP_APP ? 'open' : 'download'}
                      primaryHref={
                        IS_DESKTOP_APP
                          ? undefined
                          : buildAssetUrl(doc.path, '', { download: true })
                      }
                      onPrimaryAction={
                        IS_DESKTOP_APP
                          ? () => void handleOpenInDefaultApp(doc.path)
                          : undefined
                      }
                    />
                  ) : doc.fileCategory === 'excalidraw' &&
                    isExcalidrawJsonFileName(doc.path) &&
                    !canEditExcalidraw ? (
                    <ExcalidrawPreviewViewer
                      key={`${doc.path}:${doc.docVersion}`}
                      rootKey={previewRootKey}
                      filePath={doc.path}
                      fileName={doc.name}
                      size={doc.size}
                      cacheKey={
                        doc.etag || excalidrawVersions[doc.path] || doc.mtime
                      }
                      isDesktopApp={IS_DESKTOP_APP}
                      onDimensionsChange={setImageDimensions}
                      onOpenInDefaultApp={
                        IS_DESKTOP_APP
                          ? () => void handleOpenInDefaultApp(doc.path)
                          : undefined
                      }
                    />
                  ) : doc.fileCategory === 'image' ||
                    (doc.fileCategory === 'excalidraw' &&
                      (!canEditExcalidraw || Boolean(excalidrawReadOnlyReasons[doc.path]))) ? (
                    <>
                      {doc.fileCategory === 'excalidraw' && excalidrawReadOnlyReasons[doc.path] && (
                        <div className="banner excalidraw-readonly-banner" role="status">
                          <span>{excalidrawReadOnlyReasons[doc.path]}</span>
                        </div>
                      )}
                      <ImageViewer
                        key={`${doc.path}:${doc.docVersion}`}
                        filePath={doc.path}
                        fileName={doc.name}
                        size={doc.size}
                        cacheKey={
                          doc.etag || excalidrawVersions[doc.path] || doc.mtime
                        }
                        isDesktopApp={IS_DESKTOP_APP}
                        onDimensionsChange={setImageDimensions}
                        onOpenInDefaultApp={
                          IS_DESKTOP_APP
                            ? () => void handleOpenInDefaultApp(doc.path)
                            : undefined
                        }
                      />
                    </>
                  ) : doc.fileCategory === 'excalidraw' ? (
                    <div className="excalidraw-tab-view">
                      <Suspense fallback={<div className="empty-state">{translate('workspace.loadingSketchEditor')}</div>}>
                        <LazyExcalidrawEditorPanel
                          key={`${doc.path}:${doc.docVersion}`}
                          panelRef={excalidrawTabPanelRef}
                          filePath={doc.path}
                          fileName={doc.name}
                          initialContent={doc.content}
                          theme={resolvedTheme}
                          openMode={effectiveExcalidrawOpenMode}
                          isDesktopApp={IS_DESKTOP_APP}
                          isTabView
                          conflictActive={Boolean(tabExcalidrawState.conflict)}
                          externalVersion={tabExcalidrawState.externalVersion}
                          readOnly={Boolean(doc.readOnly)}
                          saving={tabExcalidrawState.saving}
                          saveError={tabExcalidrawState.saveError}
                          onToggleOpenMode={handleToggleExcalidrawOpenMode}
                          onExportSave={handleExcalidrawTabExportSave}
                          onConvertToExcalidrawJson={
                            isExcalidrawSvgFileName(doc.path)
                              ? handleConvertTabSketchToJson
                              : undefined
                          }
                          onSceneParseError={(reason) => {
                            setExcalidrawReadOnlyReasons((prev) => ({
                              ...prev,
                              [doc.path]: reason,
                            }));
                            showToast(reason, { durationMs: 5000 });
                          }}
                          onDirtyChange={(dirty) =>
                            setTabExcalidrawState((prev) =>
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
                      isDesktopApp={IS_DESKTOP_APP}
                      onOpenInDefaultApp={
                        IS_DESKTOP_APP
                          ? () => void handleOpenInDefaultApp(doc.path)
                          : undefined
                      }
                    />
                  ) : (
                    <div
                      inert={reading || undefined}
                      className={
                        reading ? 'reading-hidden-editor'
                          : compareSession ? 'editor-cm-hidden' : 'editor-cm-wrapper'
                      }
                    >
                      <MarkdownEditor
                        filePath={
                          doc.isDraft ? [draftDir, '__draft__.md'].filter(Boolean).join('/') : doc.path
                        }
                        isDraft={doc.isDraft}
                        inboxDir={draftDir}
                        docVersion={doc.docVersion}
                        initialContent={doc.content}
                        mode={
                          (doc.fileCategory ?? 'markdown') === 'markdown'
                            ? 'markdown'
                            : 'plain-text'
                        }
                        readOnly={Boolean(doc.readOnly)}
                        isCodeFont={!doc.isDraft && isCodeFontTextFile(doc.name)}
                        bulletThreadsEnabled={!reading && bulletThreadsEnabled}
                        bulletThreadsHover={fineHover}
                        smoothCursorMode={effectiveSmoothCursorMode}
                        cursorStyle={effectiveCursorStyle}
                        lineWidth={lineWidth}
                        focusMode={focusMode}
                        typewriterMode={typewriterMode}
                        aiPromptOpen={isAiBarEligible && aiPromptOpen}
                        onAiSelectionChange={viewport === 'desktop' ? handleAiSelectionChange : undefined}
                        desktopHelpers={desktopHelpers}
                        quickCommandsEnabled={!reading && viewport === 'desktop'}
                        onRequestTemplateInsert={canInsertTemplate ? openTemplateInsertion : undefined}
                        missingOnDisk={missingOnDisk}
                        pendingJump={pendingJump}
                        onJumpHandled={() => setPendingJump(null)}
                        onDocSearchMatchesChange={(total, activeIdx) => {
                          if (docSearchOpenRef.current) {
                            setDocSearchTotalMatches(total);
                            setDocSearchActiveIndex(activeIdx);
                          }
                        }}
                        onChange={handleEditorChange}
                        onSave={() => {
                          if (
                            !readingRef.current &&
                            !missingOnDisk &&
                            !showReloginModal &&
                            !compareSession &&
                            !doc.readOnly &&
                            !doc.tooLargeError &&
                            !doc.readError
                          ) {
                            void handleSave(false);
                          }
                        }}
                        onStatsChange={setDocStats}
                        onOpenWikiLink={handleOpenWikiLink}
                        onOpenMarkdownLink={
                          viewport === 'desktop' ? handleOpenMarkdownLink : undefined
                        }
                        onOpenExcalidrawPath={
                          canEditExcalidraw
                            ? (resolvedPath) => void openExcalidrawSketch(resolvedPath)
                            : undefined
                        }
                        onValidateLinkTarget={handleValidateQuickLinkTarget}
                        onOpenImage={(src, alt) => setLightboxImage({ src, alt })}
                        onImageError={(message) => showToast(message, { durationMs: 4500 })}
                        onUnauthorized={handleImageUploadUnauthorized}
                        onUploadAsset={uploadAsset}
                        onFocusChange={setEditorFocused}
                        onQuickOverlayOpenChange={(open) => {
                          quickOverlayOpenRef.current = open;
                        }}
                        onDocMutation={() => setDocMutationVersion((n) => n + 1)}
                        onRequestNewSketchInsert={
                          canEditExcalidraw ? handleRequestNewSketchInsert : undefined
                        }
                        onRequestExistingSketchInsert={
                          canEditExcalidraw ? handleRequestExistingSketchInsert : undefined
                        }
                        excalidrawVersions={excalidrawVersions}
                        rootKey={previewRootKey}
                        files={files}
                        zoomedDir={zoomedDir}
                        rootLabel={rootFolderLabel}
                        editorHandleRef={editorHandleRef}
                      />
                    </div>
                  )}
                </>
              ) : visibleCardsPath ? (
                <CardsView
                  key={cardsTab?.id ?? visibleCardsPath}
                  folderPath={visibleCardsPath}
                  refreshNonce={cardsRefreshNonce}
                  restoredView={cardsTab ? cardsSnapshotsRef.current.get(cardsTab.id) : undefined}
                  onRememberView={cardsTab ? (snapshot) => {
                    if (tabsStateRef.current.tabs.some((tab) => tab.id === cardsTab.id)) {
                      cardsSnapshotsRef.current.set(cardsTab.id, snapshot);
                    }
                  } : undefined}
                  rootKey={previewRootKey}
                  knownFiles={files}
                  excalidrawVersions={excalidrawVersions}
                  onOpenFile={(path) => void openFile(path)}
                  onCreateDocument={createCardsDocument}
                  onRenameFile={(path) => {
                    setModalError(null);
                    setRenameTargetPath(path);
                    setRenameSyncHeading(true);
                    setShowRenameModal(true);
                  }}
                  renamedFile={cardsRenamedFile}
                  onMissingFolder={handleMissingCardsFolder}
                  onUnauthorized={handleUnauthorized}
                  onOpenImage={(src, alt) => setLightboxImage({ src, alt })}
                  onOpenLink={(path, href) => handleOpenMarkdownLink(href, path)}
                  onOpenWikiLink={handleOpenWikiLink}
                />
              ) : visibleTimelinePath ? (
                <TimelineView
                  key={`${timelineTab?.id ?? 'web'}:${visibleTimelinePath}`}
                  folderPath={visibleTimelinePath}
                  tabId={timelineTab?.id}
                  isActive
                  refreshNonce={timelineRefreshNonce}
                  onOpenFile={(filePath) => void openFile(filePath, { updateHistory: true })}
                  onMissingFolder={() => void refreshIndex()}
                  onUnauthorized={handleUnauthorized}
                />
              ) : viewport === 'desktop' && activeBoardPath ? (
                <KanbanBoardView
                  ref={kanbanBoardRef}
                  folderPath={activeBoardPath}
                  isOnline={IS_DESKTOP_APP || browserOnline}
                  dirtyTabPaths={dirtyTabPaths}
                  externalRefreshNonce={boardRefreshNonce}
                  onOpenFileInEditor={(filePath) =>
                    openFile(filePath, {
                      mode: IS_DESKTOP_APP ? 'new-tab' : 'active',
                      updateHistory: true,
                    })
                  }
                  onOpenConflictCompare={async (filePath, mineContentOverride) => {
                    const res = await openFile(filePath, {
                      mode: IS_DESKTOP_APP ? 'new-tab' : 'active',
                      updateHistory: true,
                      skipKanbanFlush: true,
                    });
                    if (!res.ok || mineContentOverride === undefined) return;
                    const loadedDoc = docRef.current;
                    if (!loadedDoc || !samePath(loadedDoc.path, filePath)) return;
                    const mineNormalized = extractTextFormatMeta(mineContentOverride).normalized;
                    if (mineNormalized !== loadedDoc.content) {
                      const diskContent = loadedDoc.content;
                      const diskEtag = loadedDoc.etag;
                      const diskMtime = loadedDoc.mtime;
                      const diskBirthtime = loadedDoc.birthtime;
                      setDoc((prev) =>
                        prev && samePath(prev.path, filePath)
                          ? { ...prev, content: mineNormalized, docVersion: prev.docVersion + 1 }
                          : prev,
                      );
                      if (IS_DESKTOP_APP) {
                        const matchingTab = findTabByPath(tabsStateRef.current, filePath);
                        if (matchingTab) {
                          commitTabsState((prev) =>
                            updateTab(prev, matchingTab.id, (t) => ({
                              ...t,
                              content: mineNormalized,
                              hasConflict: true,
                            })),
                          );
                        }
                      }
                      setConflictActive(true);
                      autosaveRef.current?.pause();
                      setCompareSession({
                        filePath,
                        diskContent,
                        diskEtag,
                        diskMtime,
                        diskBirthtime,
                        diskChangedAgain: false,
                        busy: false,
                        error: null,
                      });
                    }
                  }}
                  onCardRenamed={(oldPath, newPath, newName) => {
                    if (IS_DESKTOP_APP) {
                      commitTabsState((prev) =>
                        applyFileRenamedOrMoved(prev, oldPath, { path: newPath, name: newName }),
                      );
                    }
                    setDoc((prev) =>
                      prev && samePath(prev.path, oldPath)
                        ? { ...prev, path: newPath, name: newName }
                        : prev,
                    );
                    replaceScopedRecentFile(oldPath, newPath);
                  }}
                  onTrashCardFile={(cardPath) => handleTrashFile(cardPath, true)}
                  onBoardIndexRefresh={() => void refreshIndex()}
                  onDeactivateBoard={(dirPath) => setDeactivateBoardTarget(dirPath)}
                />
              ) : IS_DESKTOP_APP && !hasMainFolder ? (
                <div className="editor-placeholder desktop-empty-folder">
                  <strong>
                    {desktopSettings?.mainFolderStatus === 'missing'
                      ? translate('workspace.mainFolderNotFound')
                      : translate('workspace.selectAMainFolder')}
                  </strong>
                  <span>
                    {desktopSettings?.mainFolderStatus === 'missing' &&
                    desktopSettings.mainFolderError
                      ? translate('errors.invalid_main_folder')
                      : translate('workspace.chooseTheLocalFolderContainingThe')}
                  </span>
                  <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-primary desktop-pick-folder-btn"
                      disabled={desktopSettingsBusy}
                      onClick={() => void handlePickMainFolder()}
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
                      onClick={() => void startQuickInbox()}
                    >
                      {translate('workspace.createNew')}
                    </button>
                  </div>
                </div>
              )}
              {isAiBarEligible && doc && (
                <AiPromptBar
                  docKey={
                    IS_DESKTOP_APP && tabsState.activeTabId
                      ? `${tabsState.activeTabId}:${doc.path}`
                      : doc.isDraft
                        ? '__draft__'
                        : doc.path
                  }
                  aiConfig={aiConfig}
                  readOnly={Boolean(doc.readOnly)}
                  focusMode={focusMode}
                  openSignal={aiOpenSignal}
                  aiSelection={aiSelection}
                  getEditorSelection={getAiEditorSelection}
                  shouldIgnoreGlobalEscape={shouldIgnoreAiGlobalEscape}
                  onFocusEditor={handleAiFocusEditor}
                  docMutationVersion={docMutationVersion}
                  getDocMutationCount={getAiDocMutationCount}
                  getEditorContext={getAiEditorContext}
                  onInsertAnswer={handleAiInsertAnswer}
                  onReplaceTarget={handleAiReplaceTarget}
                  onOpenChange={handleAiOpenChange}
                  onShowToast={handleAiShowToast}
                />
              )}
            </div>
          </div>
        </div>

        {hasStatusFloor && doc && !doc.tooLargeError && !doc.readError && (
          <StatusBar
            stats={docStats}
            mtime={doc.mtime}
            birthtime={doc.birthtime}
            size={doc.size}
            fileCategory={doc.fileCategory ?? 'markdown'}
            readOnly={reading || Boolean(doc.readOnly)}
            imageDimensions={doc.fileCategory === 'image' ? imageDimensions : null}
          />
        )}
        </div>

        {!reading && doc &&
          (doc.fileCategory ?? 'markdown') === 'markdown' &&
          !doc.readOnly &&
          !doc.tooLargeError &&
          !doc.readError &&
          (viewport === 'mobile' || viewport === 'tablet') && (
          <MobileFormatBar
            visible={editorFocused}
            onFormat={(cmd) => editorHandleRef.current?.runFormat(cmd)}
            onIndent={(dir) => editorHandleRef.current?.indentList(dir)}
            onUndo={() => editorHandleRef.current?.undo()}
            onDismissKeyboard={() => editorHandleRef.current?.blur()}
          />
        )}
      </main>

      {createModalElement}
      {templateInsertion && (
        <InsertTemplateDialog
          index={templateIndex}
          desktopApp={IS_DESKTOP_APP}
          onClose={() => {
            setTemplateInsertion(null);
            if (viewport === 'desktop') editorHandleRef.current?.focus();
          }}
          onInsert={(source) => {
            setTemplateInsertion(null);
            if (!templateInsertion(source)) showToast(() => translate('templates.documentChanged'));
          }}
          onReadError={(error) => {
            if (error instanceof ApiError && error.status === 401) {
              setTemplateInsertion(null);
              handleUnauthorized();
            }
          }}
          onRefresh={() => void refreshIndex()}
        />
      )}
      {showRenameModal && (renameTargetPath || (doc && !doc.isDraft)) && (
        <RenameModal
          currentName={renameTargetPath ? getBaseName(renameTargetPath) : doc!.name}
          busy={modalBusy}
          error={modalError}
          onSubmit={(newName) => void handleRenameSubmit(newName)}
          onCancel={closeRenameModal}
        />
      )}

      {showMoveModal && (moveTargetPath || (doc && !doc.isDraft)) && (
        <FolderPickerModal
          fileName={moveTargetPath ? getBaseName(moveTargetPath) : doc!.name}
          currentDir={getParentDir(moveTargetPath ?? doc!.path)}
          dirs={dirs}
          rootLabel={rootFolderLabel}
          autoFocusFilter={finePointer}
          busy={modalBusy}
          error={modalError}
          onSelect={(targetDir) => void handleMoveSelect(targetDir)}
          onCreateSubfolder={handleCreateSubfolder}
          onCancel={() => {
            setShowMoveModal(false);
            setMoveTargetPath(null);
          }}
        />
      )}

      {IS_DESKTOP_APP && pendingCloseGuard && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('workspace.unsavedChangesOrConflict')}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h3 className="modal-title">
                {pendingCloseGuard.kind === 'app'
                  ? translate('workspace.unsavedChangesBeforeQuitting')
                  : translate('workspace.couldNotSaveTab')}
              </h3>
            </div>
            <div className="modal-body">
              <p className="modal-body-text">
                {pendingCloseGuard.fileNames.length === 1 ? (
                  <>
                    <strong>{pendingCloseGuard.fileNames[0]}</strong> {translate('workspace.hasAnUnresolvedSaveConflictOr')}</>
                ) : (
                  <>
                    {translate('workspace.theseTabsHaveUnresolvedSaveConflicts')}{' '}
                    <strong>{pendingCloseGuard.fileNames.join(', ')}</strong>.
                  </>
                )}
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => setPendingCloseGuard(null)}
              >
                {translate('workspace.cancel')}
              </button>
              {conflictActive && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setPendingCloseGuard(null);
                    void handleOpenCompare();
                  }}
                >
                  {translate('workspace.resolveConflict')}
                </button>
              )}
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const guard = pendingCloseGuard;
                  setPendingCloseGuard(null);
                  if (guard.kind === 'tab') {
                    void handleCloseDesktopTab(guard.tabId, true);
                  } else {
                    void confirmDesktopClose();
                  }
                }}
              >
                {pendingCloseGuard.kind === 'app'
                  ? translate('workspace.quitWithoutSaving')
                  : translate('workspace.closeWithoutSaving')}
              </button>
            </div>
          </div>
        </div>
      )}

      <AboutModal
        open={showAbout}
        skipExitAnimation={skipAboutExit}
        anchorRef={paperCardRef}
        isDesktopApp={IS_DESKTOP_APP}
        onClose={handleCloseAbout}
      />

      {IS_DESKTOP_APP && desktopSettings && (
        <DesktopSettingsModal
          open={showDesktopSettings}
          skipExitAnimation={skipSettingsExit}
          anchorRef={paperCardRef}
          settings={desktopSettings}
          aiConfig={aiConfig}
          onChatGptAccountAction={handleChatGptAccountAction}
          committedAppearance={committedAppearance}
          systemDark={systemDark}
          busy={desktopSettingsBusy}
          error={desktopSettingsError}
          onPickMainFolder={handlePickMainFolder}
          onPreviewAppearance={setPreviewAppearance}
          onSaveSettings={handleSaveDesktopSettings}
          onClose={handleCloseDesktopSettings}
        />
      )}

      {bigSearchState && viewport === 'desktop' && hasMainFolder && (
        <BigSearchModal
          key={bigSearchState.openId}
          initialQuery={bigSearchState.initialQuery}
          initialSelectAll={bigSearchState.initialSelectAll}
          initialScopeMode={bigSearchState.initialScopeMode}
          focusTrigger={bigSearchFocusTrigger}
          dirs={dirs}
          files={files}
          recentFiles={recentFiles}
          activeFilePath={doc && !doc.isDraft ? doc.path : null}
          zoomedDir={zoomedDir}
          isDesktopApp={IS_DESKTOP_APP}
          mainFolderName={mainFolderName}
          onSessionChange={handleBigSearchSessionChange}
          onOpenFile={handleBigSearchOpenFile}
          onOpenFileInNewTab={handleBigSearchOpenFileInNewTab}
          onOpenFolder={handleBigSearchOpenFolder}
          onClose={closeBigSearch}
        />
      )}

      {showTrashModal && viewport === 'desktop' && hasMainFolder && (
        <TrashModal
          onRestored={(res) => {
            void refreshIndex();
            showToast(
              res.renamed ? translate('workspace.restoredAs', { value1: res.name }) : translate('workspace.restored', { value1: res.name }),
            );
          }}
          onUnauthorized={handleUnauthorized}
          onClose={() => setShowTrashModal(false)}
        />
      )}

      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          alt={lightboxImage.alt}
          onClose={() => setLightboxImage(null)}
        />
      )}

      {sketchPickerContext && (
        <SketchLinkPickerModal
          files={files}
          sourceFilePath={sketchPickerContext.sourceFilePath}
          zoomedDir={zoomedDir}
          rootLabel={rootFolderLabel}
          onSelect={(targetFilePath) => {
            const ctx = sketchPickerContext;
            setSketchPickerContext(null);
            editorHandleRef.current?.insertSketchLink({
              targetPath: targetFilePath,
              context: ctx,
            });
          }}
          onCancel={() => {
            setSketchPickerContext(null);
            requestAnimationFrame(() => editorHandleRef.current?.focus());
          }}
        />
      )}

      {excalidrawModal && (
        <ExcalidrawModal
          panelRef={excalidrawModalPanelRef}
          anchorRef={paperCardMainRef}
          filePath={excalidrawModal.filePath}
          fileName={excalidrawModal.fileName}
          initialContent={excalidrawModal.svg}
          theme={resolvedTheme}
          openMode={effectiveExcalidrawOpenMode}
          isDesktopApp={IS_DESKTOP_APP}
          conflictActive={Boolean(excalidrawModal.conflict)}
          externalVersion={excalidrawModal.externalVersion}
          saving={excalidrawModal.saving}
          saveError={excalidrawModal.saveError}
          onToggleOpenMode={handleToggleExcalidrawOpenMode}
          onPopoutTab={
            excalidrawModal.filePath
              ? () => {
                  const targetPath = excalidrawModal.filePath!;
                  void (excalidrawModalPanelRef.current?.flushSave() ?? Promise.resolve(true)).then(
                    (ok) => {
                      if (!ok) return;
                      handleCloseExcalidrawModal();
                      if (IS_DESKTOP_APP) {
                        void openFile(targetPath, { mode: 'new-tab' });
                      } else {
                        window.open(buildFileUrl(targetPath), `fovea-sketch:${targetPath}`, 'noopener');
                      }
                    },
                  );
                }
              : undefined
          }
          onClose={handleCloseExcalidrawModal}
          onExportSave={handleExcalidrawModalExportSave}
          onConvertToExcalidrawJson={
            excalidrawModal.filePath && isExcalidrawSvgFileName(excalidrawModal.filePath)
              ? handleConvertModalSketchToJson
              : undefined
          }
          onSceneParseError={(reason) => {
            const targetPath = excalidrawModal.filePath;
            handleCloseExcalidrawModal();
            showToast(reason, { durationMs: 5000 });
            if (targetPath) {
              setExcalidrawReadOnlyReasons((prev) => ({ ...prev, [targetPath]: reason }));
              void openFile(targetPath);
            }
          }}
          onBrokenJsonChange={(brokenJson) =>
            setExcalidrawModal((prev) =>
              prev && Boolean(prev.brokenJson) !== brokenJson ? { ...prev, brokenJson } : prev,
            )
          }
          onDirtyChange={(dirty) =>
            setExcalidrawModal((prev) => (prev && prev.dirty !== dirty ? { ...prev, dirty } : prev))
          }
        />
      )}

      {excalidrawModal?.conflict && excalidrawModal.filePath && (
        <ExcalidrawConflictModal
          fileName={excalidrawModal.fileName}
          copyNamePreview={excalidrawModal.conflict.copyName}
          busy={excalidrawModal.conflict.busy}
          error={excalidrawModal.conflict.error}
          onExportSvg={() => void excalidrawModalPanelRef.current?.exportCleanSvgFile()}
          onConvertToJson={
            isExcalidrawSvgFileName(excalidrawModal.filePath)
              ? () => {
                  const json = excalidrawModalPanelRef.current?.exportLiveJson();
                  if (json) void handleConvertModalSketchToJson(json);
                }
              : undefined
          }
          onReloadFromDisk={() => {
            const targetPath = excalidrawModal.filePath!;
            setExcalidrawModal((prev) =>
              prev && prev.conflict
                ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } }
                : prev,
            );
            void readFile(targetPath)
              .then((fresh) => {
                bumpExcalidrawVersion(fresh.path, fresh.etag);
                setExcalidrawModal((prev) =>
                  prev && prev.filePath === targetPath
                    ? {
                        ...prev,
                        svg: fresh.content,
                        etag: fresh.etag,
                        externalVersion: prev.externalVersion + 1,
                        dirty: false,
                        saveError: null,
                        conflict: null,
                      }
                    : prev,
                );
                showToast(() => translate('workspace.reloadedTheSketchFromDisk'));
              })
              .catch((err) => {
                setExcalidrawModal((prev) =>
                  prev && prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotReload')),
                        },
                      }
                    : prev,
                );
              });
          }}
          onOverwriteWithMine={() => {
            const targetPath = excalidrawModal.filePath!;
            void (async () => {
              try {
                const liveSvg =
                  (await excalidrawModalPanelRef.current?.exportLiveContent()) ??
                  excalidrawModal.conflict!.localSvg;
                const saved = await saveFile(targetPath, liveSvg, '', true);
                bumpExcalidrawVersion(targetPath, saved.etag);
                setExcalidrawModal((prev) =>
                  prev && prev.filePath === targetPath
                    ? {
                        ...prev,
                        etag: saved.etag,
                        svg: liveSvg,
                        dirty: false,
                        saveError: null,
                        conflict: null,
                      }
                    : prev,
                );
                showToast(() => translate('workspace.overwroteTheSketchWithYourVersion'));
              } catch (err) {
                setExcalidrawModal((prev) =>
                  prev && prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotOverwrite')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
          onSaveAsCopy={() => {
            const targetPath = excalidrawModal.filePath!;
            const copyBase = formatSketchCopyBaseName(targetPath);
            setExcalidrawModal((prev) =>
              prev && prev.conflict
                ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } }
                : prev,
            );
            void (async () => {
              try {
                const liveSvg =
                  (await excalidrawModalPanelRef.current?.exportLiveContent()) ??
                  excalidrawModal.conflict!.localSvg;
                const copied = await createExcalidraw(getParentDir(targetPath), {
                  baseName: copyBase,
                  ext: getExcalidrawFileExtension(targetPath),
                  content: liveSvg,
                });
                bumpExcalidrawVersion(copied.path, copied.etag);
                void refreshIndex();
                setExcalidrawModal((prev) =>
                  prev
                    ? {
                        ...prev,
                        filePath: copied.path,
                        fileName: copied.name,
                        targetDir: getParentDir(copied.path),
                        etag: copied.etag,
                        svg: liveSvg,
                        dirty: false,
                        saveError: null,
                        conflict: null,
                      }
                    : prev,
                );
                showToast(() => translate('workspace.savedACopy', { value1: copied.name }));
              } catch (err) {
                setExcalidrawModal((prev) =>
                  prev && prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotSaveACopy')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
        />
      )}

      {tabExcalidrawState.conflict && (
        <ExcalidrawConflictModal
          fileName={tabExcalidrawState.conflict.fileName}
          copyNamePreview={tabExcalidrawState.conflict.copyName}
          busy={tabExcalidrawState.conflict.busy}
          error={tabExcalidrawState.conflict.error}
          onExportSvg={() => void excalidrawTabPanelRef.current?.exportCleanSvgFile()}
          onConvertToJson={
            isExcalidrawSvgFileName(tabExcalidrawState.conflict.filePath)
              ? () => {
                  const json = excalidrawTabPanelRef.current?.exportLiveJson();
                  if (json) void handleConvertTabSketchToJson(json);
                }
              : undefined
          }
          onReloadFromDisk={() => {
            const c = tabExcalidrawState.conflict!;
            setTabExcalidrawState((prev) =>
              prev.conflict ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } } : prev,
            );
            void readFile(c.filePath)
              .then((fresh) => {
                bumpExcalidrawVersion(fresh.path, fresh.etag);
                setDoc((prev) =>
                  prev && prev.path === fresh.path
                    ? {
                        ...prev,
                        etag: fresh.etag,
                        mtime: fresh.mtime,
                        content: fresh.content,
                        savedContent: fresh.content,
                        docVersion: prev.docVersion + 1,
                      }
                    : prev,
                );
                setTabExcalidrawState({
                  saving: false,
                  dirty: false,
                  saveError: null,
                  externalVersion: tabExcalidrawState.externalVersion + 1,
                  conflict: null,
                });
                showToast(() => translate('workspace.reloadedTheSketchFromDisk'));
              })
              .catch((err) => {
                setTabExcalidrawState((prev) =>
                  prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotReload')),
                        },
                      }
                    : prev,
                );
              });
          }}
          onOverwriteWithMine={() => {
            const c = tabExcalidrawState.conflict!;
            setTabExcalidrawState((prev) =>
              prev.conflict ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } } : prev,
            );
            void (async () => {
              try {
                const liveSvg = (await excalidrawTabPanelRef.current?.exportLiveContent()) ?? c.localSvg;
                const saved = await saveFile(c.filePath, liveSvg, '', true);
                bumpExcalidrawVersion(c.filePath, saved.etag);
                setDoc((prev) =>
                  prev && prev.path === c.filePath
                    ? { ...prev, etag: saved.etag, mtime: saved.mtime, content: liveSvg, savedContent: liveSvg }
                    : prev,
                );
                if (IS_DESKTOP_APP) {
                  const matchingTab = findTabByPath(tabsStateRef.current, c.filePath);
                  if (matchingTab) {
                    commitTabsState((prev) =>
                      updateTab(prev, matchingTab.id, (t) => ({
                        ...t,
                        etag: saved.etag,
                        mtime: saved.mtime,
                        content: liveSvg,
                        savedContent: liveSvg,
                        hasConflict: false,
                        saveError: null,
                      })),
                    );
                  }
                }
                setTabExcalidrawState((prev) => ({
                  ...prev,
                  saving: false,
                  dirty: false,
                  saveError: null,
                  conflict: null,
                }));
                showToast(() => translate('workspace.overwroteTheSketchWithYourVersion'));
              } catch (err) {
                setTabExcalidrawState((prev) =>
                  prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotOverwrite')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
          onSaveAsCopy={() => {
            const c = tabExcalidrawState.conflict!;
            const copyBase = formatSketchCopyBaseName(c.filePath);
            setTabExcalidrawState((prev) =>
              prev.conflict ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } } : prev,
            );
            void (async () => {
              try {
                const liveSvg = (await excalidrawTabPanelRef.current?.exportLiveContent()) ?? c.localSvg;
                const copied = await createExcalidraw(getParentDir(c.filePath), {
                  baseName: copyBase,
                  ext: getExcalidrawFileExtension(c.filePath),
                  content: liveSvg,
                });
                bumpExcalidrawVersion(copied.path, copied.etag);
                void refreshIndex();
                if (IS_DESKTOP_APP) {
                  const matchingTab = findTabByPath(tabsStateRef.current, c.filePath);
                  if (matchingTab) {
                    commitTabsState((prev) =>
                      updateTab(prev, matchingTab.id, (t) => ({ ...t, hasConflict: false, saveError: null })),
                    );
                  }
                }
                setTabExcalidrawState((prev) => ({ ...prev, saving: false, dirty: false, conflict: null }));
                showToast(() => translate('workspace.savedACopy', { value1: copied.name }));
                void openFile(copied.path, { mode: IS_DESKTOP_APP ? 'new-tab' : 'active' });
              } catch (err) {
                setTabExcalidrawState((prev) =>
                  prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotSaveACopy')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
        />
      )}

      {deactivateBoardTarget && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('workspace.disableKanbanBoard')}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDeactivateBoardTarget(null);
          }}
        >
          <div className="modal-card kanban-confirm-modal">
            <div className="modal-header">
              <h2 className="modal-title">{translate('workspace.disableKanbanBoard2')}</h2>
            </div>
            <div className="modal-body">
              <p>
                {translate('workspace.disableBoardExplanation', { board: getBaseName(deactivateBoardTarget) })}
              </p>
              <p style={{ marginTop: 8 }}>
                {translate('workspace.allMarkdownFilesAndTheirFront')}
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => setDeactivateBoardTarget(null)}
              >
                {translate('workspace.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void handleConfirmDeactivateKanban()}
              >
                {translate('workspace.disable')}
              </button>
            </div>
          </div>
        </div>
      )}

      {dependentsConfirm && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('workspace.confirmActionOnReferencedCard')}
          onClick={(e) => {
            if (e.target === e.currentTarget) setDependentsConfirm(null);
          }}
        >
          <div className="modal-card kanban-confirm-modal">
            <div className="modal-header">
              <h2 className="modal-title">
                {dependentsConfirm.action === 'trash'
                  ? translate('workspace.moveReferencedCardToTrash')
                  : translate('workspace.moveReferencedCard')}
              </h2>
            </div>
            <div className="modal-body">
              <p>
                <strong>{dependentsConfirm.dependentPaths.length}</strong>{' '}
                {dependentsConfirm.dependentPaths.length === 1
                  ? translate('workspace.otherCardOnTheBoardReferences')
                  : translate('workspace.otherCardsOnTheBoardReference')}{' '}
                <strong>{getBaseName(dependentsConfirm.filePath)}</strong>.
              </p>
              <p style={{ marginTop: 8 }}>
                {translate('workspace.theReferencesWillAppearAsWarnings')}
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => setDependentsConfirm(null)}
              >
                {translate('workspace.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const current = dependentsConfirm;
                  setDependentsConfirm(null);
                  if (current.action === 'trash') {
                    void handleTrashFile(current.filePath, true);
                  } else {
                    void performMoveFile(current.filePath, current.targetDir ?? '');
                  }
                }}
              >
                {translate('workspace.continueAnyway')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReloginModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={translate('workspace.signInAgain')}>
          <LoginForm
            title={translate('workspace.signInAgain')}
            subtitle={translate('workspace.yourUnsavedChangesAreStillIn')}
            onSuccess={() => {
              try {
                localStorage.setItem('fovea:has-session', 'true');
              } catch {
                // Ignore
              }
              setSessionExpired(false);
              setShowReloginModal(false);
              autosaveRef.current?.resume();
              showToast(() => translate('workspace.signedInAgainYouCanNow'));
            }}
            onCancel={() => setShowReloginModal(false)}
          />
        </div>
      )}

      {toastElement}
    </div>
  );
}
