import { getActiveLanguage, translate } from '../i18n/translations';
import { DocumentStats, formatTimestamp } from '../lib/editor-stats';
import { FileCategory, formatFileSize } from '../lib/file-types';

interface StatusBarProps {
  stats: DocumentStats;
  mtime?: string;
  birthtime?: string;
  size?: number;
  fileCategory?: FileCategory;
  readOnly?: boolean;
  imageDimensions?: { width: number; height: number } | null;
}

export function StatusBar({
  stats,
  mtime,
  birthtime,
  size,
  fileCategory = 'markdown',
  readOnly = false,
  imageDimensions,
}: StatusBarProps) {
  const modifiedLabel = formatTimestamp(mtime, getActiveLanguage());
  const createdLabel = formatTimestamp(birthtime, getActiveLanguage());
  const sizeLabel = formatFileSize(size, getActiveLanguage());

  if (fileCategory === 'image') {
    return (
      <footer className="status-bar sm-chrome" aria-label={translate('statusBar.imageStatus')}>
        <div className="status-bar-group">
          {imageDimensions && imageDimensions.width > 0 && imageDimensions.height > 0 ? (
            <span>
              {imageDimensions.width} × {imageDimensions.height} px
            </span>
          ) : (
            <span>{translate('statusBar.image')}</span>
          )}
          {sizeLabel && (
            <>
              <span className="status-bar-sep">·</span>
              <span>{sizeLabel}</span>
            </>
          )}
        </div>
        <div className="status-bar-group">
          <span className="status-bar-readonly">{translate('statusBar.readingMode')}</span>
          {modifiedLabel && <span className="status-bar-sep">·</span>}
          {modifiedLabel && <span>{translate('statusBar.modified')} {modifiedLabel}</span>}
        </div>
      </footer>
    );
  }

  if (fileCategory === 'pdf') {
    return (
      <footer className="status-bar sm-chrome" aria-label={translate('statusBar.pdfStatus')}>
        <div className="status-bar-group">
          <span>{translate('statusBar.pdfDocument')}</span>
          {sizeLabel && (
            <>
              <span className="status-bar-sep">·</span>
              <span>{sizeLabel}</span>
            </>
          )}
        </div>
        <div className="status-bar-group">
          <span className="status-bar-readonly">{translate('statusBar.readingMode')}</span>
          {modifiedLabel && <span className="status-bar-sep">·</span>}
          {modifiedLabel && <span>{translate('statusBar.modified')} {modifiedLabel}</span>}
        </div>
      </footer>
    );
  }

  if (fileCategory === 'excalidraw') {
    return (
      <footer className="status-bar sm-chrome" aria-label={translate('statusBar.sketchStatus')}>
        <div className="status-bar-group">
          <span>{translate('statusBar.excalidrawSketchExcalidrawSvg')}</span>
          {sizeLabel && (
            <>
              <span className="status-bar-sep">·</span>
              <span>{sizeLabel}</span>
            </>
          )}
        </div>
        <div className="status-bar-group">
          {readOnly && (
            <>
              <span className="status-bar-readonly">{translate('statusBar.readingMode')}</span>
              {modifiedLabel && <span className="status-bar-sep">·</span>}
            </>
          )}
          {modifiedLabel && <span>{translate('statusBar.modified')} {modifiedLabel}</span>}
          {!modifiedLabel && createdLabel && <span>{translate('statusBar.created')} {createdLabel}</span>}
        </div>
      </footer>
    );
  }

  return (
    <footer className="status-bar sm-chrome" aria-label={translate('statusBar.documentStatus')}>
      <div className="status-bar-group">
        <span>
          {translate('statusBar.line')} {stats.line}{translate('statusBar.character')} {stats.column}
        </span>
        {stats.selectedChars > 0 && (
          <span className="status-bar-accent">
            · {stats.selectedChars} {translate('statusBar.selected')}</span>
        )}
        {readOnly && (
          <>
            <span className="status-bar-sep">·</span>
            <span className="status-bar-readonly">{translate('statusBar.readingMode')}</span>
          </>
        )}
      </div>

      <div className="status-bar-group">
        <span>
          {stats.words} {translate('statusBar.words')} {stats.chars} {translate('statusBar.characters')}</span>
        {sizeLabel && fileCategory !== 'markdown' && (
          <>
            <span className="status-bar-sep">·</span>
            <span>{sizeLabel}</span>
          </>
        )}
        {modifiedLabel && <span className="status-bar-sep">·</span>}
        {modifiedLabel && <span>{translate('statusBar.modified')} {modifiedLabel}</span>}
        {createdLabel && (
          <>
            <span className="status-bar-sep">·</span>
            <span>{translate('statusBar.created')} {createdLabel}</span>
          </>
        )}
      </div>
    </footer>
  );
}
