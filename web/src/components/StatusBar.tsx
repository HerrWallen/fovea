import { DocumentStats, formatSwedishTimestamp } from '../lib/editor-stats';

interface StatusBarProps {
  stats: DocumentStats;
  mtime?: string;
  birthtime?: string;
}

export function StatusBar({ stats, mtime, birthtime }: StatusBarProps) {
  const modifiedLabel = formatSwedishTimestamp(mtime);
  const createdLabel = formatSwedishTimestamp(birthtime);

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
      </div>

      <div className="status-bar-group">
        <span>
          {stats.words} ord · {stats.chars} tecken
        </span>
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
