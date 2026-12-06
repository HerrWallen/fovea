import { translate, translateError } from '../i18n/translations';
import { useEffect, useState } from 'react';
import { ArrowSquareOut } from '@phosphor-icons/react';
import { buildAssetUrl } from '../api';
import { FileCard } from './FileCard';

class PdfPreviewError extends Error {}

interface PdfViewerProps {
  filePath: string;
  fileName: string;
  size?: number;
  cacheKey?: string;
  finePointer: boolean;
  isDesktopApp: boolean;
  onOpenInDefaultApp?: () => void;
}

export function PdfViewer({
  filePath,
  fileName,
  size,
  cacheKey,
  finePointer,
  isDesktopApp,
  onOpenInDefaultApp,
}: PdfViewerProps) {
  const assetUrl = buildAssetUrl(filePath, '', { version: cacheKey });
  const downloadUrl = buildAssetUrl(filePath, '', { version: cacheKey, download: true });
  const [viewerState, setViewerState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; frameUrl: string }
    | { status: 'error'; reason: string }
  >({ status: 'loading' });

  // Validate PDF (and in Tauri create a same-origin blob: URL via res.blob()) before embedding.
  useEffect(() => {
    if (!finePointer) return;

    let cancelled = false;
    let objectUrl: string | null = null;
    const controller = new AbortController();
    setViewerState({ status: 'loading' });

    if (isDesktopApp) {
      fetch(assetUrl, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) {
            if (res.status === 422) {
              throw new PdfPreviewError(translate('pdfViewer.thePdfIsDamagedOrIncomplete'));
            }
            if (res.status === 413) {
              throw new PdfPreviewError(translate('pdfViewer.thePdfExceedsTheInApp'));
            }
            throw new PdfPreviewError(translate('pdfViewer.couldNotReadThePdf'));
          }
          const blob = await res.blob();
          if (cancelled) return;

          const headText = await blob.slice(0, 5).text();
          const tailStart = Math.max(0, blob.size - 1024);
          const tailText = await blob.slice(tailStart).text();
          if (cancelled) return;

          if (blob.size < 5 || headText !== '%PDF-' || !tailText.includes('%%EOF')) {
            throw new PdfPreviewError(translate('pdfViewer.thePdfIsDamagedOrIncomplete'));
          }

          const pdfBlob =
            blob.type === 'application/pdf' ? blob : blob.slice(0, blob.size, 'application/pdf');
          objectUrl = URL.createObjectURL(pdfBlob);
          setViewerState({ status: 'ready', frameUrl: objectUrl });
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setViewerState({
            status: 'error',
            reason:
              translateError(err, err instanceof PdfPreviewError ? err.message : translate('pdfViewer.couldNotDisplayThePdfIn')),
          });
        });
    } else {
      fetch(assetUrl, { method: 'HEAD', signal: controller.signal })
        .then((res) => {
          if (cancelled) return;
          if (!res.ok) {
            if (res.status === 422) {
              throw new PdfPreviewError(translate('pdfViewer.thePdfIsDamagedOrIncomplete'));
            }
            if (res.status === 413) {
              throw new PdfPreviewError(translate('pdfViewer.thePdfExceedsTheInApp'));
            }
            throw new PdfPreviewError(translate('pdfViewer.couldNotReadThePdf'));
          }
          setViewerState({ status: 'ready', frameUrl: assetUrl });
        })
        .catch((err) => {
          if (cancelled) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          setViewerState({
            status: 'error',
            reason:
              translateError(err, err instanceof PdfPreviewError ? err.message : translate('pdfViewer.couldNotDisplayThePdf')),
          });
        });
    }

    return () => {
      cancelled = true;
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [assetUrl, isDesktopApp, finePointer]);

  // Touch devices (mobile & tablet including iPad landscape): clean file card without PDF iframe
  if (!finePointer) {
    return (
      <FileCard
        fileName={fileName}
        filePath={filePath}
        size={size}
        primaryLabel={translate('pdfViewer.openPdf')}
        primaryKind="open"
        primaryHref={assetUrl}
      />
    );
  }

  if (viewerState.status === 'error') {
    return (
      <FileCard
        fileName={fileName}
        filePath={filePath}
        size={size}
        reason={viewerState.reason}
        isError
        primaryLabel={isDesktopApp ? translate('workspace.openInDefaultApp') : translate('workspace.download')}
        primaryKind={isDesktopApp ? 'open' : 'download'}
        primaryHref={isDesktopApp ? undefined : downloadUrl}
        onPrimaryAction={isDesktopApp ? onOpenInDefaultApp : undefined}
      />
    );
  }

  if (isDesktopApp) {
    return (
      <div className="pdf-viewer-root">
        <div className="pdf-viewer-controls">
          {onOpenInDefaultApp && (
            <button
              type="button"
              className="btn pdf-action-btn"
              onClick={onOpenInDefaultApp}
            >
              <ArrowSquareOut size={14} weight="regular" />
              <span>{translate('workspace.openInDefaultApp')}</span>
            </button>
          )}
        </div>
        {viewerState.status === 'loading' ? (
          <div className="empty-state">{translate('pdfViewer.loadingPdf')}</div>
        ) : (
          <iframe
            key={viewerState.frameUrl}
            src={viewerState.frameUrl}
            title={fileName}
            className="pdf-viewer-frame"
          />
        )}
      </div>
    );
  }

  // Web desktop: native browser PDF viewer iframe + "Öppna i ny flik"
  return (
    <div className="pdf-viewer-root">
      <div className="pdf-viewer-controls">
        <a
          href={assetUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn pdf-action-btn"
        >
          <ArrowSquareOut size={14} weight="regular" />
          <span>{translate('bigSearchModal.openInNewTab')}</span>
        </a>
      </div>
      {viewerState.status === 'loading' ? (
        <div className="empty-state">{translate('pdfViewer.loadingPdf')}</div>
      ) : (
        <iframe
          key={viewerState.frameUrl}
          src={viewerState.frameUrl}
          title={fileName}
          className="pdf-viewer-frame"
        />
      )}
    </div>
  );
}
