import { getActiveLanguage, translate } from '../i18n/translations';
import '../lib/excalidraw-asset-path';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ArrowsClockwise, ArrowsOutSimple, Columns, DownloadSimple, Warning, X } from '@phosphor-icons/react';
import '@excalidraw/excalidraw/index.css';
import {
  Excalidraw,
  MainMenu,
  exportToSvg,
  getSceneVersion,
} from '@excalidraw/excalidraw';
import type { BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  type ExcalidrawOpenMode,
  inspectExcalidrawSvg,
  loadExcalidrawLibraryItems,
  sanitizeLoadedExcalidrawElements,
  saveExcalidrawLibraryItems,
  stripExcalidrawExtension,
} from '../lib/excalidraw';
import { saveExportedSvgFile } from '../lib/desktop';
import {
  exportCleanLightSvg,
  loadExcalidrawSvgScene,
  parseAndRestoreExcalidrawJson,
  serializeExcalidrawJson,
} from '../lib/excalidraw-scene';
import { isExcalidrawSvgFileName, MAX_EXCALIDRAW_FILE_BYTES } from '../lib/file-types';

export interface ExcalidrawEditorPanelHandle {
  flushSave: (options?: { createIfUnmodified?: boolean }) => Promise<boolean>;
  saveNow: () => Promise<boolean>;
  exportLiveContent: () => Promise<string | null>;
  exportLiveJson: () => string | null;
  exportCleanSvgFile: () => Promise<void>;
  discardPendingChanges: () => void;
}

interface ExcalidrawEditorPanelProps {
  panelRef?: RefObject<ExcalidrawEditorPanelHandle | null>;
  filePath: string | null;
  fileName: string;
  initialContent: string | null;
  theme: 'light' | 'dark';
  openMode: ExcalidrawOpenMode;
  isDesktopApp: boolean;
  isTabView: boolean;
  conflictActive: boolean;
  externalVersion: number;
  readOnly?: boolean;
  dirty?: boolean;
  saving?: boolean;
  saveError?: string | null;
  layoutRect?: { top: number; left: number; width: number; height: number } | null;
  onToggleOpenMode?: (nextMode: ExcalidrawOpenMode) => void;
  onPopoutTab?: () => void;
  onRequestClose?: () => void;
  onExportSave: (content: string, sceneRevision: number, manual: boolean) => Promise<boolean>;
  onConvertToExcalidrawJson?: (jsonContent: string) => Promise<boolean>;
  onSaveError?: (message: string) => void;
  onSceneParseError: (reason: string) => void;
  onBrokenJsonChange?: (broken: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const AUTOSAVE_DELAY_MS = 1500;

export default function ExcalidrawEditorPanel({
  panelRef,
  filePath,
  fileName,
  initialContent,
  theme,
  openMode,
  isDesktopApp,
  isTabView,
  conflictActive,
  externalVersion,
  readOnly = false,
  saving = false,
  saveError = null,
  layoutRect,
  onToggleOpenMode,
  onPopoutTab,
  onRequestClose,
  onExportSave,
  onConvertToExcalidrawJson,
  onSaveError,
  onSceneParseError,
  onBrokenJsonChange,
  onDirtyChange,
}: ExcalidrawEditorPanelProps) {
  const isLegacySvg = Boolean(filePath && isExcalidrawSvgFileName(filePath));
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [excalidrawReady, setExcalidrawReady] = useState(false);
  const [localExportError, setLocalExportError] = useState<string | null>(null);
  const [brokenJsonError, setBrokenJsonError] = useState<string | null>(null);
  const [exportingSvg, setExportingSvg] = useState(false);
  const [convertingJson, setConvertingJson] = useState(false);
  const [loadedData, setLoadedData] = useState<{
    elements: readonly unknown[];
    appState: Record<string, unknown>;
    files: BinaryFiles;
    libraryItems: readonly unknown[];
  } | null>(null);

  const baselineVersionRef = useRef<number>(0);
  const currentRevisionRef = useRef<number>(0);
  const savedRevisionRef = useRef<number>(0);
  const lastFileCountRef = useRef<number>(0);
  const saveTimerRef = useRef<number | null>(null);
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null);
  const queuedSaveRef = useRef<{ manual: boolean } | null>(null);
  const convertingRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const loadedKeyRef = useRef<string>('');
  const lastLoadedExternalVersionRef = useRef<number>(externalVersion);
  const lastLoadedFilePathRef = useRef<string | null>(filePath);

  const conflictRef = useRef(conflictActive);
  conflictRef.current = conflictActive;
  const effectiveReadOnly = readOnly || Boolean(brokenJsonError);
  const readOnlyRef = useRef(effectiveReadOnly);
  readOnlyRef.current = effectiveReadOnly;
  const onExportSaveRef = useRef(onExportSave);
  onExportSaveRef.current = onExportSave;
  const onSaveErrorRef = useRef(onSaveError);
  onSaveErrorRef.current = onSaveError;
  const onSceneParseErrorRef = useRef(onSceneParseError);
  onSceneParseErrorRef.current = onSceneParseError;
  const onBrokenJsonChangeRef = useRef(onBrokenJsonChange);
  onBrokenJsonChangeRef.current = onBrokenJsonChange;
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, []);

  // Load scene when filePath / initialContent / externalVersion changes (skipping initial null -> path promotion)
  useEffect(() => {
    let cancelled = false;
    const key = `${filePath ?? '__new__'}:${externalVersion}`;
    if (
      lastLoadedFilePathRef.current === null &&
      filePath !== null &&
      lastLoadedExternalVersionRef.current === externalVersion &&
      loadedData
    ) {
      lastLoadedFilePathRef.current = filePath;
      loadedKeyRef.current = key;
      return;
    }
    if (loadedKeyRef.current === key && (loadedData || brokenJsonError)) {
      return;
    }
    lastLoadedFilePathRef.current = filePath;
    lastLoadedExternalVersionRef.current = externalVersion;

    const load = async () => {
      const libraryItems = loadExcalidrawLibraryItems();
      setLocalExportError(null);
      if (initialContent === null) {
        if (cancelled) return;
        loadedKeyRef.current = key;
        baselineVersionRef.current = 0;
        currentRevisionRef.current = 0;
        savedRevisionRef.current = 0;
        lastFileCountRef.current = 0;
        setBrokenJsonError(null);
        onBrokenJsonChangeRef.current?.(false);
        const emptyData = {
          elements: [],
          appState: { viewBackgroundColor: '#ffffff' },
          files: {} as BinaryFiles,
          libraryItems,
        };
        setLoadedData(emptyData);
        if (apiRef.current) {
          apiRef.current.updateScene({
            elements: [],
            appState: { viewBackgroundColor: '#ffffff' } as never,
          });
        }
        onDirtyChangeRef.current?.(false);
        return;
      }

      const loaded = isLegacySvg
        ? await loadExcalidrawSvgScene(initialContent)
        : parseAndRestoreExcalidrawJson(initialContent);

      if (cancelled) return;

      if (!loaded.ok) {
        loadedKeyRef.current = key;
        if (isLegacySvg) {
          // Legacy SVG without recoverable Excalidraw scene stays read-only in ImageViewer
          onSceneParseErrorRef.current(loaded.message);
        } else {
          // Broken or incompatible `.excalidraw` JSON enters explicit read-only error state;
          // autosave/overwrite is strictly blocked and recovers automatically on next valid ETag.
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          apiRef.current = null;
          setExcalidrawReady(false);
          setLoadedData(null);
          setBrokenJsonError(loaded.message || translate('excalidraw.brokenJsonEditor'));
          onBrokenJsonChangeRef.current?.(true);
          onDirtyChangeRef.current?.(false);
        }
        return;
      }

      const sanitizedElements = loaded.scene.elements;
      const version = getSceneVersion(sanitizedElements as never);
      const fileCount = Object.keys(loaded.scene.files ?? {}).length;
      loadedKeyRef.current = key;
      baselineVersionRef.current = version;
      currentRevisionRef.current = 0;
      savedRevisionRef.current = 0;
      lastFileCountRef.current = fileCount;
      setBrokenJsonError(null);
      onBrokenJsonChangeRef.current?.(false);

      const nextData = {
        elements: sanitizedElements,
        appState: {
          ...loaded.scene.appState,
          viewBackgroundColor:
            typeof loaded.scene.appState.viewBackgroundColor === 'string' &&
            loaded.scene.appState.viewBackgroundColor
              ? loaded.scene.appState.viewBackgroundColor
              : '#ffffff',
        },
        files: loaded.scene.files,
        libraryItems,
      };
      setLoadedData(nextData);
      if (apiRef.current) {
        if (fileCount > 0) {
          apiRef.current.addFiles(Object.values(nextData.files));
        }
        apiRef.current.updateScene({
          elements: nextData.elements as never,
          appState: {
            viewBackgroundColor: nextData.appState.viewBackgroundColor,
          } as never,
        });
      }
      onDirtyChangeRef.current?.(false);
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [filePath, initialContent, externalVersion, isLegacySvg]);

  const exportAndVerifyLegacySvg = useCallback(async (): Promise<string | null> => {
    const api = apiRef.current;
    if (!api) return null;
    const elements = sanitizeLoadedExcalidrawElements(api.getSceneElements());
    const appState = api.getAppState();
    const files = api.getFiles();

    const svgEl = await exportToSvg({
      elements: elements as never,
      appState: {
        ...appState,
        exportWithDarkMode: false,
        exportBackground: true,
        viewBackgroundColor: '#ffffff',
        exportEmbedScene: true,
      },
      files,
    });
    const svgString = new XMLSerializer().serializeToString(svgEl);
    const svgBytes = new TextEncoder().encode(svgString).byteLength;
    if (svgBytes > MAX_EXCALIDRAW_FILE_BYTES) {
      throw new Error(translate('excalidrawEditorPanel.theSketchExceeds8MibAnd'));
    }
    const inspected = inspectExcalidrawSvg(svgString);
    if (!inspected.ok) {
      throw new Error(inspected.message);
    }
    // Round-trip sanity verify via streaming byte-capped loader before replacing disk content
    const roundTrip = await loadExcalidrawSvgScene(svgString);
    if (!roundTrip.ok) {
      throw new Error(translate('excalidrawEditorPanel.theEmbeddedSketchDataDidNot'));
    }
    const expectedIds = elements.filter((e) => !e.isDeleted).map((e) => e.id);
    const actualIds = new Set(
      roundTrip.scene.elements
        .filter((e) => !e.isDeleted)
        .map((e) => String(e.id ?? '')),
    );
    if (expectedIds.length !== actualIds.size || expectedIds.some((id) => !actualIds.has(id))) {
      throw new Error(translate('excalidrawEditorPanel.theEmbeddedSketchDataDidNot'));
    }
    return svgString;
  }, []);

  const exportLiveJson = useCallback((): string | null => {
    const api = apiRef.current;
    if (!api) return null;
    const elements = sanitizeLoadedExcalidrawElements(
      api.getSceneElements() as unknown as Array<{ type?: string; link?: string | null }>,
    ) as unknown as Record<string, unknown>[];
    const appState = api.getAppState() as unknown as Record<string, unknown>;
    const files = api.getFiles();
    const serialized = serializeExcalidrawJson(elements, appState, files);
    if (!serialized.ok) {
      throw new Error(serialized.message);
    }
    return serialized.json;
  }, []);

  const exportLiveContent = useCallback(async (): Promise<string | null> => {
    if (brokenJsonError) return null;
    if (isLegacySvg) {
      return exportAndVerifyLegacySvg();
    }
    return exportLiveJson();
  }, [brokenJsonError, isLegacySvg, exportAndVerifyLegacySvg, exportLiveJson]);

  const handleExportCleanSvg = useCallback(async () => {
    const api = apiRef.current;
    if (!api || brokenJsonError || exportingSvg) return;
    setExportingSvg(true);
    setLocalExportError(null);
    try {
      const elements = sanitizeLoadedExcalidrawElements(
        api.getSceneElements() as unknown as Array<{ type?: string; link?: string | null }>,
      ) as unknown as Record<string, unknown>[];
      const appState = api.getAppState() as unknown as Record<string, unknown>;
      const files = api.getFiles();
      const svgString = await exportCleanLightSvg(elements, appState, files);
      const baseName = stripExcalidrawExtension(fileName) || 'Skiss';
      await saveExportedSvgFile(`${baseName}.svg`, svgString);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : translate('excalidrawEditorPanel.couldNotExportTheSketchTo');
      if (mountedRef.current) {
        setLocalExportError(msg);
      }
    } finally {
      if (mountedRef.current) {
        setExportingSvg(false);
      }
    }
  }, [brokenJsonError, exportingSvg, fileName]);

  const discardPendingChanges = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    queuedSaveRef.current = null;
    savedRevisionRef.current = currentRevisionRef.current;
    onDirtyChangeRef.current?.(false);
  }, []);

  const handleConvertToJson = useCallback(async () => {
    if (!isLegacySvg || !onConvertToExcalidrawJson || brokenJsonError || convertingJson) return;
    // Pause any pending autosave so converting never writes back to the original `.excalidraw.svg`
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    queuedSaveRef.current = null;
    convertingRef.current = true;
    setConvertingJson(true);
    setLocalExportError(null);
    try {
      const jsonContent = exportLiveJson();
      if (!jsonContent) return;
      const converted = await onConvertToExcalidrawJson(jsonContent);
      if (converted) {
        discardPendingChanges();
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : translate('excalidrawEditorPanel.convertToJsonFailed');
      if (mountedRef.current) {
        setLocalExportError(msg);
      }
    } finally {
      convertingRef.current = false;
      if (mountedRef.current) {
        setConvertingJson(false);
      }
    }
  }, [
    isLegacySvg,
    onConvertToExcalidrawJson,
    brokenJsonError,
    convertingJson,
    exportLiveJson,
    discardPendingChanges,
  ]);

  const runSave = useCallback(
    async (manual: boolean): Promise<boolean> => {
      if (readOnlyRef.current || convertingRef.current) return true;
      if (conflictRef.current && !manual) return false;

      if (inFlightSaveRef.current) {
        queuedSaveRef.current = { manual: manual || Boolean(queuedSaveRef.current?.manual) };
        return inFlightSaveRef.current;
      }

      const runLoop = async (): Promise<boolean> => {
        let nextManual = manual;
        while (true) {
          if (readOnlyRef.current) return true;
          if (conflictRef.current && !nextManual) return false;
          const rev = currentRevisionRef.current;
          if (!nextManual && rev === savedRevisionRef.current) return true;
          const api = apiRef.current;
          if (!api) return true;
          const activeElements = api.getSceneElements().filter((el) => !el.isDeleted);
          // Deferred new sketch creation: do not save an untouched empty canvas on implicit autosave
          if (!filePath && activeElements.length === 0) {
            return true;
          }

          let serializedContent: string | null = null;
          try {
            serializedContent = await exportLiveContent();
            if (mountedRef.current) {
              setLocalExportError(null);
            }
          } catch (err) {
            const msg =
              err instanceof Error
                ? err.message
                : translate('excalidrawEditorPanel.couldNotExportTheSketchTo');
            if (mountedRef.current) {
              setLocalExportError(msg);
            }
            onSaveErrorRef.current?.(msg);
            return false;
          }
          if (!serializedContent) return false;

          const ok = await onExportSaveRef.current(serializedContent, rev, nextManual);
          if (!ok) {
            return false;
          }
          if (rev > savedRevisionRef.current) {
            savedRevisionRef.current = rev;
          }
          if (mountedRef.current) {
            onDirtyChangeRef.current?.(currentRevisionRef.current > savedRevisionRef.current);
          }

          const queued = queuedSaveRef.current;
          queuedSaveRef.current = null;
          if (
            queued &&
            currentRevisionRef.current > savedRevisionRef.current &&
            !conflictRef.current
          ) {
            nextManual = queued.manual;
            continue;
          }
          if (
            currentRevisionRef.current > savedRevisionRef.current &&
            !conflictRef.current
          ) {
            nextManual = false;
            continue;
          }
          return true;
        }
      };

      const p = runLoop().finally(() => {
        inFlightSaveRef.current = null;
      });
      inFlightSaveRef.current = p;
      return p;
    },
    [exportLiveContent, filePath],
  );

  const scheduleAutosave = useCallback(() => {
    if (readOnlyRef.current || conflictRef.current || convertingRef.current) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void runSave(false);
    }, AUTOSAVE_DELAY_MS);
  }, [runSave]);

  const flushSave = useCallback(
    async (options?: { createIfUnmodified?: boolean }): Promise<boolean> => {
      if (readOnlyRef.current) return true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (inFlightSaveRef.current) {
        const prevOk = await inFlightSaveRef.current;
        if (!prevOk) return false;
      }
      if (
        currentRevisionRef.current > savedRevisionRef.current ||
        options?.createIfUnmodified
      ) {
        return runSave(Boolean(options?.createIfUnmodified));
      }
      return true;
    },
    [runSave],
  );

  useImperativeHandle(
    panelRef,
    () => ({
      flushSave,
      saveNow: () => runSave(true),
      exportLiveContent,
      exportLiveJson,
      exportCleanSvgFile: handleExportCleanSvg,
      discardPendingChanges,
    }),
    [flushSave, runSave, exportLiveContent, exportLiveJson, handleExportCleanSvg, discardPendingChanges],
  );

  // Refresh canvas offsets whenever modal geometry / container size changes
  useEffect(() => {
    const api = apiRef.current;
    if (api && excalidrawReady) {
      const id = window.requestAnimationFrame(() => api.refresh());
      return () => window.cancelAnimationFrame(id);
    }
  }, [
    excalidrawReady,
    layoutRect?.top,
    layoutRect?.left,
    layoutRect?.width,
    layoutRect?.height,
  ]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      apiRef.current?.refresh();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [excalidrawReady]);

  const handleSceneChange = useCallback(
    (elements: readonly { isDeleted?: boolean }[], files: BinaryFiles) => {
      if (readOnlyRef.current) return;
      const version = getSceneVersion(elements as never);
      const fileCount = Object.keys(files ?? {}).length;
      if (version === baselineVersionRef.current && fileCount === lastFileCountRef.current) {
        return;
      }
      baselineVersionRef.current = version;
      lastFileCountRef.current = fileCount;
      currentRevisionRef.current += 1;
      onDirtyChangeRef.current?.(true);
      scheduleAutosave();
    },
    [scheduleAutosave],
  );

  const uiOptions = useMemo(
    () => ({
      canvasActions: {
        saveToActiveFile: false,
        loadScene: false,
        export: false as const,
        toggleTheme: false,
        saveAsImage: false,
        changeViewBackgroundColor: true,
        clearCanvas: true,
      },
      tools: {
        image: true,
      },
    }),
    [],
  );

  const canUseSceneActions = Boolean(loadedData && excalidrawReady && !brokenJsonError);

  return (
    <div ref={hostRef} className="excalidraw-panel-root">
      <div className="excalidraw-panel-header">
        <div className="excalidraw-panel-title-wrap">
          <span className="excalidraw-panel-title" title={filePath ?? fileName}>
            {fileName}
          </span>
          {saving ? (
            <span className="excalidraw-panel-status">{translate('comparison.saving')}</span>
          ) : localExportError || saveError ? (
            <span
              className="excalidraw-panel-status is-error"
              title={localExportError ?? saveError ?? ''}
            >
              {localExportError ?? saveError}
            </span>
          ) : conflictActive ? (
            <span className="excalidraw-panel-status is-error">
              {translate('excalidrawEditorPanel.conflictOnDisk')}
            </span>
          ) : null}
        </div>
        <div className="excalidraw-panel-actions">
          {isLegacySvg && onConvertToExcalidrawJson && canUseSceneActions && (
            <button
              type="button"
              className="excalidraw-header-btn"
              disabled={convertingJson}
              title={translate('excalidrawEditorPanel.convertToJsonTitle')}
              onClick={() => void handleConvertToJson()}
            >
              <ArrowsClockwise size={14} weight="regular" />
              <span>{translate('excalidrawEditorPanel.convertToJson')}</span>
            </button>
          )}
          {canUseSceneActions && (
            <button
              type="button"
              className="excalidraw-header-btn"
              disabled={exportingSvg}
              title={translate('excalidrawEditorPanel.exportAsSvgTitle')}
              onClick={() => void handleExportCleanSvg()}
            >
              <DownloadSimple size={14} weight="regular" />
              <span>{translate('excalidrawEditorPanel.exportAsSvg')}</span>
            </button>
          )}
          {onToggleOpenMode && (
            <button
              type="button"
              className="excalidraw-header-btn"
              title={
                openMode === 'modal'
                  ? translate('excalidrawEditorPanel.openInANewTabBy')
                  : translate('excalidrawEditorPanel.openInADialogByDefault')
              }
              onClick={() => onToggleOpenMode(openMode === 'modal' ? 'tab' : 'modal')}
            >
              <Columns size={14} weight="regular" />
              <span>
                {openMode === 'modal'
                  ? translate('excalidrawEditorPanel.openFutureSketchesInATab')
                  : translate('excalidrawEditorPanel.openFutureSketchesInADialog')}
              </span>
            </button>
          )}
          {!isTabView && onPopoutTab && filePath && (
            <button
              type="button"
              className="excalidraw-header-btn"
              title={
                isDesktopApp
                  ? translate('bigSearchModal.openInNewTab')
                  : translate('excalidrawEditorPanel.openInANewBrowserTab')
              }
              onClick={onPopoutTab}
            >
              <ArrowsOutSimple size={14} weight="regular" />
              <span>{translate('excalidrawEditorPanel.tab')}</span>
            </button>
          )}
          {onRequestClose && (
            <button
              type="button"
              className="sm-icon-btn"
              disabled={conflictActive}
              title={translate('excalidrawEditorPanel.closeSketchEsc')}
              aria-label={translate('excalidrawEditorPanel.closeSketch')}
              onClick={() => {
                if (conflictActive) return;
                void flushSave().then((ok) => {
                  if (ok && !conflictRef.current) {
                    onRequestClose();
                  }
                });
              }}
            >
              <X size={16} weight="regular" />
            </button>
          )}
        </div>
      </div>

      <div className="excalidraw-canvas-host">
        {brokenJsonError ? (
          <div className="excalidraw-broken-state" role="alert">
            <div className="excalidraw-broken-card">
              <Warning size={28} weight="duotone" />
              <h3>{translate('excalidrawEditorPanel.brokenJsonTitle')}</h3>
              <p>{brokenJsonError}</p>
              <p className="excalidraw-broken-hint">
                {translate('excalidrawEditorPanel.brokenJsonReadOnlyHint')}
              </p>
            </div>
          </div>
        ) : loadedData ? (
          <Excalidraw
            excalidrawAPI={(api) => {
              apiRef.current = api;
              setExcalidrawReady(true);
            }}
            initialData={loadedData as never}
            langCode={getActiveLanguage() === 'sv' ? 'sv-SE' : 'en'}
            theme={theme}
            viewModeEnabled={effectiveReadOnly}
            handleKeyboardGlobally={false}
            validateEmbeddable={() => false}
            UIOptions={uiOptions}
            onChange={(elements, _appState, files) => handleSceneChange(elements, files)}
            onLibraryChange={(items) => saveExcalidrawLibraryItems(items)}
          >
            <MainMenu>
              <MainMenu.Item
                icon={<DownloadSimple size={16} weight="regular" />}
                onSelect={() => void handleExportCleanSvg()}
              >
                {translate('excalidrawEditorPanel.exportAsSvg')}
              </MainMenu.Item>
              {isLegacySvg && onConvertToExcalidrawJson && (
                <MainMenu.Item
                  icon={<ArrowsClockwise size={16} weight="regular" />}
                  onSelect={() => void handleConvertToJson()}
                >
                  {translate('excalidrawEditorPanel.convertToJson')}
                </MainMenu.Item>
              )}
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.SearchMenu />
              <MainMenu.DefaultItems.Help />
            </MainMenu>
          </Excalidraw>
        ) : null}
      </div>
    </div>
  );
}
