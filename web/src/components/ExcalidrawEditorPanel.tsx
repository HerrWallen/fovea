import { getActiveLanguage, translate } from '../i18n/translations';
import '../lib/excalidraw-asset-path';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { ArrowsOutSimple, Columns, X } from '@phosphor-icons/react';
import '@excalidraw/excalidraw/index.css';
import {
  Excalidraw,
  MainMenu,
  exportToSvg,
  getSceneVersion,
  loadFromBlob,
} from '@excalidraw/excalidraw';
import type { BinaryFiles, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import {
  type ExcalidrawOpenMode,
  MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES,
  inspectExcalidrawSvg,
  loadExcalidrawLibraryItems,
  sanitizeLoadedExcalidrawElements,
  saveExcalidrawLibraryItems,
} from '../lib/excalidraw';
import { MAX_EXCALIDRAW_FILE_BYTES } from '../lib/file-types';

export interface ExcalidrawEditorPanelHandle {
  flushSave: (options?: { createIfUnmodified?: boolean }) => Promise<boolean>;
  saveNow: () => Promise<boolean>;
  exportLiveSvg: () => Promise<string | null>;
}

interface ExcalidrawEditorPanelProps {
  panelRef?: RefObject<ExcalidrawEditorPanelHandle | null>;
  filePath: string | null;
  fileName: string;
  initialSvg: string | null;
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
  onExportSave: (svgContent: string, sceneRevision: number, manual: boolean) => Promise<boolean>;
  onSaveError?: (message: string) => void;
  onSceneParseError: (reason: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const AUTOSAVE_DELAY_MS = 1500;

export default function ExcalidrawEditorPanel({
  panelRef,
  filePath,
  fileName,
  initialSvg,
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
  onSaveError,
  onSceneParseError,
  onDirtyChange,
}: ExcalidrawEditorPanelProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [excalidrawReady, setExcalidrawReady] = useState(false);
  const [localExportError, setLocalExportError] = useState<string | null>(null);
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
  const mountedRef = useRef<boolean>(true);
  const loadedSvgKeyRef = useRef<string>('');
  const lastLoadedExternalVersionRef = useRef<number>(externalVersion);
  const lastLoadedFilePathRef = useRef<string | null>(filePath);

  const conflictRef = useRef(conflictActive);
  conflictRef.current = conflictActive;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const onExportSaveRef = useRef(onExportSave);
  onExportSaveRef.current = onExportSave;
  const onSaveErrorRef = useRef(onSaveError);
  onSaveErrorRef.current = onSaveError;
  const onSceneParseErrorRef = useRef(onSceneParseError);
  onSceneParseErrorRef.current = onSceneParseError;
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

  // Load scene when filePath / initialSvg / externalVersion changes (skipping initial null -> path promotion)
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
      loadedSvgKeyRef.current = key;
      return;
    }
    if (loadedSvgKeyRef.current === key && loadedData) {
      return;
    }
    lastLoadedFilePathRef.current = filePath;
    lastLoadedExternalVersionRef.current = externalVersion;

    const load = async () => {
      const libraryItems = loadExcalidrawLibraryItems();
      setLocalExportError(null);
      if (initialSvg === null) {
        if (cancelled) return;
        loadedSvgKeyRef.current = key;
        baselineVersionRef.current = 0;
        currentRevisionRef.current = 0;
        savedRevisionRef.current = 0;
        lastFileCountRef.current = 0;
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

      const inspected = inspectExcalidrawSvg(initialSvg);
      if (!inspected.ok) {
        if (!cancelled) {
          onSceneParseErrorRef.current(inspected.message);
        }
        return;
      }

      try {
        const blob = new Blob([initialSvg], { type: 'image/svg+xml' });
        const scene = await loadFromBlob(blob, null, null);
        if (cancelled) return;
        const sanitizedElements = sanitizeLoadedExcalidrawElements(scene.elements ?? []);
        const decompressedSize = JSON.stringify({
          elements: sanitizedElements,
          files: scene.files ?? {},
        }).length;
        if (decompressedSize > MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES) {
          onSceneParseErrorRef.current(
            translate('excalidrawEditorPanel.theUnpackedSketchIsTooLarge'),
          );
          return;
        }
        const version = getSceneVersion(sanitizedElements);
        const fileCount = Object.keys(scene.files ?? {}).length;
        loadedSvgKeyRef.current = key;
        baselineVersionRef.current = version;
        currentRevisionRef.current = 0;
        savedRevisionRef.current = 0;
        lastFileCountRef.current = fileCount;

        const nextData = {
          elements: sanitizedElements,
          appState: {
            ...(scene.appState ?? {}),
            viewBackgroundColor: '#ffffff',
          },
          files: (scene.files ?? {}) as BinaryFiles,
          libraryItems,
        };
        setLoadedData(nextData);
        if (apiRef.current) {
          if (fileCount > 0) {
            apiRef.current.addFiles(Object.values(nextData.files));
          }
          apiRef.current.updateScene({
            elements: nextData.elements as never,
            appState: { viewBackgroundColor: '#ffffff' } as never,
          });
        }
        onDirtyChangeRef.current?.(false);
      } catch {
        if (!cancelled) {
          onSceneParseErrorRef.current(
            translate('excalidrawEditorPanel.theExcalidrawSceneCouldNotBe'),
          );
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [filePath, initialSvg, externalVersion]);

  const exportAndVerifySvg = useCallback(async (): Promise<string | null> => {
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
      throw new Error(
        translate('excalidrawEditorPanel.theSketchExceeds8MibAnd'),
      );
    }
    const inspected = inspectExcalidrawSvg(svgString);
    if (!inspected.ok) {
      throw new Error(inspected.message);
    }
    // Round-trip sanity verify (structure + element count + IDs) before replacing disk content
    const roundTrip = await loadFromBlob(
      new Blob([svgString], { type: 'image/svg+xml' }),
      null,
      null,
    );
    const expectedIds = elements.filter((e) => !e.isDeleted).map((e) => e.id);
    const actualIds = new Set((roundTrip.elements ?? []).filter((e) => !e.isDeleted).map((e) => e.id));
    if (expectedIds.length !== actualIds.size || expectedIds.some((id) => !actualIds.has(id))) {
      throw new Error(
        translate('excalidrawEditorPanel.theEmbeddedSketchDataDidNot'),
      );
    }
    return svgString;
  }, []);

  const runSave = useCallback(
    async (manual: boolean): Promise<boolean> => {
      if (readOnlyRef.current) return true;
      if (conflictRef.current && !manual) return false;

      if (inFlightSaveRef.current) {
        queuedSaveRef.current = { manual: manual || Boolean(queuedSaveRef.current?.manual) };
        return inFlightSaveRef.current;
      }

      const runLoop = async (): Promise<boolean> => {
        let nextManual = manual;
        while (true) {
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

          let svgString: string | null = null;
          try {
            svgString = await exportAndVerifySvg();
            if (mountedRef.current) {
              setLocalExportError(null);
            }
          } catch (err) {
            const msg =
              err instanceof Error ? err.message : translate('excalidrawEditorPanel.couldNotExportTheSketchTo');
            if (mountedRef.current) {
              setLocalExportError(msg);
            }
            onSaveErrorRef.current?.(msg);
            return false;
          }
          if (!svgString) return false;

          const ok = await onExportSaveRef.current(svgString, rev, nextManual);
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
    [exportAndVerifySvg, filePath],
  );

  const scheduleAutosave = useCallback(() => {
    if (readOnlyRef.current || conflictRef.current) return;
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
      exportLiveSvg: exportAndVerifySvg,
    }),
    [flushSave, runSave, exportAndVerifySvg],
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
            <span className="excalidraw-panel-status is-error" title={localExportError ?? saveError ?? ''}>
              {localExportError ?? saveError}
            </span>
          ) : conflictActive ? (
            <span className="excalidraw-panel-status is-error">{translate('excalidrawEditorPanel.conflictOnDisk')}</span>
          ) : null}
        </div>
        <div className="excalidraw-panel-actions">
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
              <span>{openMode === 'modal' ? translate('excalidrawEditorPanel.openFutureSketchesInATab') : translate('excalidrawEditorPanel.openFutureSketchesInADialog')}</span>
            </button>
          )}
          {!isTabView && onPopoutTab && filePath && (
            <button
              type="button"
              className="excalidraw-header-btn"
              title={isDesktopApp ? translate('bigSearchModal.openInNewTab') : translate('excalidrawEditorPanel.openInANewBrowserTab')}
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
        {loadedData && (
          <Excalidraw
            excalidrawAPI={(api) => {
              apiRef.current = api;
              setExcalidrawReady(true);
            }}
            initialData={loadedData as never}
            langCode={getActiveLanguage() === 'sv' ? 'sv-SE' : 'en'}
            theme={theme}
            viewModeEnabled={readOnly}
            handleKeyboardGlobally={false}
            validateEmbeddable={() => false}
            UIOptions={uiOptions}
            onChange={(elements, _appState, files) => handleSceneChange(elements, files)}
            onLibraryChange={(items) => saveExcalidrawLibraryItems(items)}
          >
            <MainMenu>
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.SearchMenu />
              <MainMenu.DefaultItems.Help />
            </MainMenu>
          </Excalidraw>
        )}
      </div>
    </div>
  );
}
