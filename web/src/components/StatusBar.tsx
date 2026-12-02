import { DocumentStats, formatSwedishTimestamp } from '../lib/editor-stats';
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
  const modifiedLabel = formatSwedishTimestamp(mtime);
  const createdLabel = formatSwedishTimestamp(birthtime);
  const sizeLabel = formatFileSize(size);

  if (fileCategory === 'image') {
    return (
      <footer className="status-bar sm-chrome" aria-label="Bildstatus">
        <div className="status-bar-group">
          {imageDimensions && imageDimensions.width > 0 && imageDimensions.height > 0 ? (
            <span>
              {imageDimensions.width} × {imageDimensions.height} px
            </span>
          ) : (
            <span>Bild</span>
          )}
          {sizeLabel && (
            <>
              <span className="status-bar-sep">·</span>
              <span>{sizeLabel}</span>
            </>
          )}
        </div>
        <div className="status-bar-group">
          <span className="status-bar-readonly">Läsläge</span>
          {modifiedLabel && <span className="status-bar-sep">·</span>}
          {modifiedLabel && <span>Ändrad {modifiedLabel}</span>}
        </div>
      </footer>
    );
  }

  if (fileCategory === 'pdf') {
    return (
      <footer className="status-bar sm-chrome" aria-label="PDF-status">
        <div className="status-bar-group">
          <span>PDF-dokument</span>
          {sizeLabel && (
            <>
              <span className="status-bar-sep">·</span>
              <span>{sizeLabel}</span>
            </>
          )}
        </div>
        <div className="status-bar-group">
          <span className="status-bar-readonly">Läsläge</span>
          {modifiedLabel && <span className="status-bar-sep">·</span>}
          {modifiedLabel && <span>Ändrad {modifiedLabel}</span>}
        </div>
      </footer>
    );
  }

  if (fileCategory === 'excalidraw') {
    return (
      <footer className="status-bar sm-chrome" aria-label="Skiss-status">
        <div className="status-bar-group">
          <span>Excalidraw-skiss (.excalidraw.svg)</span>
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
              <span className="status-bar-readonly">Läsläge</span>
              {modifiedLabel && <span className="status-bar-sep">·</span>}
            </>
          )}
          {modifiedLabel && <span>Ändrad {modifiedLabel}</span>}
          {!modifiedLabel && createdLabel && <span>Skapad {createdLabel}</span>}
        </div>
      </footer>
    );
  }

  return (
    <footer className="status-bar sm-chrome" aria-label="Dokumentstatus">
      <div className="status-bar-group">
        <span>
          Rad {stats.line}, tecken {stats.column}
        </span>
        {stats.selectedChars > 0 && (
          <span className="status-bar-accent">
            · {stats.selectedChars} markerade
          </span>
        )}
        {readOnly && (
          <>
            <span className="status-bar-sep">·</span>
            <span className="status-bar-readonly">Läsläge</span>
          </>
        )}
      </div>

      <div className="status-bar-group">
        <span>
          {stats.words} ord · {stats.chars} tecken
        </span>
        {sizeLabel && fileCategory !== 'markdown' && (
          <>
            <span className="status-bar-sep">·</span>
            <span>{sizeLabel}</span>
          </>
        )}
        {modifiedLabel && <span className="status-bar-sep">·</span>}
        {modifiedLabel && <span>Ändrad {modifiedLabel}</span>}
        {createdLabel && (
          <>
            <span className="status-bar-sep">·</span>
            <span>Skapad {createdLabel}</span>
          </>
        )}
      </div>
    </footer>
  );
}
