import { translate } from '../i18n/translations';
import { Suspense, lazy, useEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { ExcalidrawOpenMode } from '../lib/excalidraw';
import type { ExcalidrawEditorPanelHandle } from './ExcalidrawEditorPanel';

const LazyExcalidrawEditorPanel = lazy(() => import('./ExcalidrawEditorPanel'));

interface ExcalidrawModalProps {
  panelRef: RefObject<ExcalidrawEditorPanelHandle | null>;
  anchorRef: RefObject<HTMLElement | null>;
  filePath: string | null;
  fileName: string;
  initialContent: string | null;
  theme: 'light' | 'dark';
  openMode: ExcalidrawOpenMode;
  isDesktopApp: boolean;
  conflictActive: boolean;
  externalVersion: number;
  readOnly?: boolean;
  saving?: boolean;
  saveError?: string | null;
  onToggleOpenMode: (nextMode: ExcalidrawOpenMode) => void;
  onPopoutTab?: () => void;
  onClose: () => void;
  onExportSave: (content: string, sceneRevision: number, manual: boolean) => Promise<boolean>;
  onConvertToExcalidrawJson?: (jsonContent: string) => Promise<boolean>;
  onSceneParseError: (reason: string) => void;
  onBrokenJsonChange?: (broken: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

export function ExcalidrawModal({
  panelRef,
  anchorRef,
  filePath,
  fileName,
  initialContent,
  theme,
  openMode,
  isDesktopApp,
  conflictActive,
  externalVersion,
  readOnly = false,
  saving = false,
  saveError = null,
  onToggleOpenMode,
  onPopoutTab,
  onClose,
  onExportSave,
  onConvertToExcalidrawJson,
  onSceneParseError,
  onBrokenJsonChange,
  onDirtyChange,
}: ExcalidrawModalProps) {
  const [rect, setRect] = useState<{
    top: number;
    left: number;
    width: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    const updateRect = () => {
      const anchor = anchorRef.current;
      if (!anchor) {
        setRect(null);
        return;
      }
      const r = anchor.getBoundingClientRect();
      if (r.width > 120 && r.height > 120) {
        setRect({
          top: Math.round(r.top),
          left: Math.round(r.left),
          width: Math.round(r.width),
          height: Math.round(r.height),
        });
      }
    };

    updateRect();
    const ro =
      typeof ResizeObserver !== 'undefined' && anchorRef.current
        ? new ResizeObserver(() => updateRect())
        : null;
    if (ro && anchorRef.current) {
      ro.observe(anchorRef.current);
    }
    window.addEventListener('resize', updateRect);
    window.addEventListener('scroll', updateRect, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateRect);
      window.removeEventListener('scroll', updateRect, true);
    };
  }, [anchorRef]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        void panelRef.current?.saveNow();
        return;
      }
      if (e.key === 'Escape' && !conflictActive) {
        // Defer closing when Excalidraw is actively editing inline text or has its own dialog
        const target = e.target as HTMLElement | null;
        if (target && target.closest('.excalidraw-textEditorContainer, .excalidraw .Modal')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        void (panelRef.current?.flushSave() ?? Promise.resolve(true)).then((ok) => {
          if (ok) onClose();
        });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [conflictActive, onClose, panelRef]);

  const cardStyle = rect
    ? {
        position: 'fixed' as const,
        top: `${rect.top}px`,
        left: `${rect.left}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      }
    : undefined;

  return (
    <div
      className="excalidraw-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Skisseditor: ${fileName}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !conflictActive) {
          void (panelRef.current?.flushSave() ?? Promise.resolve(true)).then((ok) => {
            if (ok) onClose();
          });
        }
      }}
    >
      <div className="excalidraw-modal-card paper-card" style={cardStyle}>
        <Suspense fallback={<div className="empty-state">{translate('workspace.loadingSketchEditor')}</div>}>
          <LazyExcalidrawEditorPanel
            panelRef={panelRef}
            filePath={filePath}
            fileName={fileName}
            initialContent={initialContent}
            theme={theme}
            openMode={openMode}
            isDesktopApp={isDesktopApp}
            isTabView={false}
            conflictActive={conflictActive}
            externalVersion={externalVersion}
            readOnly={readOnly}
            saving={saving}
            saveError={saveError}
            layoutRect={rect}
            onToggleOpenMode={onToggleOpenMode}
            onPopoutTab={onPopoutTab}
            onRequestClose={onClose}
            onExportSave={onExportSave}
            onConvertToExcalidrawJson={onConvertToExcalidrawJson}
            onSceneParseError={onSceneParseError}
            onBrokenJsonChange={onBrokenJsonChange}
            onDirtyChange={onDirtyChange}
          />
        </Suspense>
      </div>
    </div>
  );
}
