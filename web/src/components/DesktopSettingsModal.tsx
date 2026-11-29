import { FormEvent, useEffect, useState } from 'react';
import { FolderOpen, GearSix, X } from '@phosphor-icons/react';
import type { DesktopSettings } from '../lib/desktop';

interface DesktopSettingsModalProps {
  settings: DesktopSettings;
  busy: boolean;
  error: string | null;
  onPickMainFolder: () => Promise<void>;
  onSaveDirs: (inboxDir: string, assetsDir: string) => Promise<void>;
  onClose: () => void;
}

export function DesktopSettingsModal({
  settings,
  busy,
  error,
  onPickMainFolder,
  onSaveDirs,
  onClose,
}: DesktopSettingsModalProps) {
  const [inboxDir, setInboxDir] = useState(settings.inboxDir);
  const [assetsDir, setAssetsDir] = useState(settings.assetsDir);

  useEffect(() => {
    setInboxDir(settings.inboxDir);
    setAssetsDir(settings.assetsDir);
  }, [settings.inboxDir, settings.assetsDir]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void onSaveDirs(inboxDir, assetsDir);
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Lokala inställningar"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div className="modal-card desktop-settings-card">
        <div className="modal-header">
          <h2 className="modal-title desktop-settings-title">
            <GearSix size={16} weight="regular" />
            <span>Inställningar</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="Stäng"
          >
            <X size={15} weight="regular" />
          </button>
        </div>

        <form className="desktop-settings-form" onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="desktop-settings-section">
              <div className="desktop-settings-label">Huvudmapp</div>
              <div className="desktop-settings-folder-row">
                <div
                  className={`desktop-settings-path ${
                    settings.mainFolderStatus === 'missing' ? 'is-missing' : ''
                  }`}
                  title={settings.mainFolder ?? 'Ingen huvudmapp vald'}
                >
                  {settings.mainFolder ?? 'Ingen huvudmapp vald'}
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void onPickMainFolder()}
                >
                  <FolderOpen size={14} weight="regular" />
                  <span>{settings.mainFolder ? 'Byt mapp…' : 'Välj mapp…'}</span>
                </button>
              </div>
              {settings.mainFolderStatus === 'missing' && settings.mainFolderError && (
                <div className="error-inline">{settings.mainFolderError}</div>
              )}
            </div>

            <label className="desktop-settings-field">
              <span className="desktop-settings-label">Inkorg</span>
              <input
                type="text"
                className="text-input"
                placeholder="Tom = huvudmappens rot (eller inbox)"
                value={inboxDir}
                onChange={(e) => setInboxDir(e.target.value)}
                disabled={busy}
              />
              <span className="desktop-settings-hint">
                Relativ sökväg inuti huvudmappen för nya anteckningar och snabbnoteringar. Skapas
                automatiskt vid behov.
              </span>
            </label>

            <label className="desktop-settings-field">
              <span className="desktop-settings-label">Bilagemapp</span>
              <input
                type="text"
                className="text-input"
                placeholder="attachments"
                value={assetsDir}
                onChange={(e) => setAssetsDir(e.target.value)}
                disabled={busy}
              />
              <span className="desktop-settings-hint">
                Relativ sökväg inuti huvudmappen där inklistrade och släppta bilder sparas (standard:
                attachments).
              </span>
            </label>

            {error && <div className="error-inline">{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Avbryt
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Sparar…' : 'Spara'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
