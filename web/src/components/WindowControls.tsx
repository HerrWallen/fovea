import { useEffect, useState } from 'react';
import { translate } from '../i18n/translations';

interface TauriCurrentWindow {
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onResized: (handler: () => void) => Promise<() => void>;
}

function getTauriCurrentWindow(): TauriCurrentWindow | null {
  const tauri = (
    window as unknown as {
      __TAURI__?: { window?: { getCurrentWindow?: () => TauriCurrentWindow } };
    }
  ).__TAURI__;
  return tauri?.window?.getCurrentWindow?.() ?? null;
}

interface WindowControlsProps {
  className?: string;
}

export function WindowControls({ className = '' }: WindowControlsProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    const win = getTauriCurrentWindow();
    if (!win) return;

    let disposed = false;
    let unlisten: (() => void) | null = null;

    const syncMaximized = () => {
      win
        .isMaximized()
        .then((val: boolean) => {
          if (!disposed) setIsMaximized(val);
        })
        .catch(() => {});
    };

    syncMaximized();
    win
      .onResized(() => {
        syncMaximized();
      })
      .then((fn: () => void) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {});

    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, []);

  const handleMinimize = () => {
    void getTauriCurrentWindow()?.minimize();
  };

  const handleToggleMaximize = () => {
    void getTauriCurrentWindow()?.toggleMaximize();
  };

  const handleClose = () => {
    void getTauriCurrentWindow()?.close();
  };

  return (
    <div className={`window-controls ${className}`.trim()} role="group" aria-label={translate('windowControls.group')}>
      <button
        type="button"
        className="window-control-btn"
        title={translate('windowControls.minimize')}
        aria-label={translate('windowControls.minimize')}
        onClick={handleMinimize}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1 5.5h8" stroke="currentColor" strokeWidth="1" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        className="window-control-btn"
        title={isMaximized ? translate('windowControls.restore') : translate('windowControls.maximize')}
        aria-label={isMaximized ? translate('windowControls.restore') : translate('windowControls.maximize')}
        onClick={handleToggleMaximize}
      >
        {isMaximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M3 1.5h5.5V7M1.5 3h5.5v5.5H1.5z" stroke="currentColor" strokeWidth="1" fill="none" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1" fill="none" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="window-control-btn is-close"
        title={translate('windowControls.close')}
        aria-label={translate('windowControls.close')}
        onClick={handleClose}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1" fill="none" />
        </svg>
      </button>
    </div>
  );
}
