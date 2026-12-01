import { FormEvent, KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react';
import { FolderOpen, GearSix, X } from '@phosphor-icons/react';
import type { DesktopSettings, UpdateDesktopSettingsInput } from '../lib/desktop';

interface DesktopSettingsModalProps {
  settings: DesktopSettings;
  busy: boolean;
  error: string | null;
  onPickMainFolder: () => Promise<void>;
  onSaveSettings: (input: UpdateDesktopSettingsInput) => Promise<void>;
  onClose: () => void;
}

export function DesktopSettingsModal({
  settings,
  busy,
  error,
  onPickMainFolder,
  onSaveSettings,
  onClose,
}: DesktopSettingsModalProps) {
  const [inboxDir, setInboxDir] = useState(settings.inboxDir);
  const [assetsDir, setAssetsDir] = useState(settings.assetsDir);
  const [focusWithTypewriter, setFocusWithTypewriter] = useState(settings.focusWithTypewriter);
  const withoutTypewriterBtnRef = useRef<HTMLButtonElement | null>(null);
  const withTypewriterBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setInboxDir(settings.inboxDir);
    setAssetsDir(settings.assetsDir);
    setFocusWithTypewriter(settings.focusWithTypewriter);
  }, [settings.inboxDir, settings.assetsDir, settings.focusWithTypewriter]);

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
    const payload: UpdateDesktopSettingsInput = { focusWithTypewriter };
    if (inboxDir !== settings.inboxDir || settings.inboxDirCustom) {
      payload.inboxDir = inboxDir;
    }
    if (assetsDir !== settings.assetsDir) {
      payload.assetsDir = assetsDir;
    }
    void onSaveSettings(payload);
  };

  const handleFocusRadioKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusWithTypewriter(false);
      withoutTypewriterBtnRef.current?.focus();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusWithTypewriter(true);
      withTypewriterBtnRef.current?.focus();
    }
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

            <div className="desktop-settings-field">
              <span className="desktop-settings-label" id="desktop-settings-focus-label">
                Fokusläge
              </span>
              <div
                className="desktop-settings-segmented"
                role="radiogroup"
                aria-labelledby="desktop-settings-focus-label"
                onKeyDown={handleFocusRadioKeyDown}
              >
                <button
                  ref={withoutTypewriterBtnRef}
                  type="button"
                  role="radio"
                  aria-checked={!focusWithTypewriter}
                  tabIndex={!focusWithTypewriter ? 0 : -1}
                  className={`desktop-settings-segment-btn ${!focusWithTypewriter ? 'is-active' : ''}`}
                  onClick={() => setFocusWithTypewriter(false)}
                  disabled={busy}
                >
                  Utan skrivmaskinsrullning
                </button>
                <button
                  ref={withTypewriterBtnRef}
                  type="button"
                  role="radio"
                  aria-checked={focusWithTypewriter}
                  tabIndex={focusWithTypewriter ? 0 : -1}
                  className={`desktop-settings-segment-btn ${focusWithTypewriter ? 'is-active' : ''}`}
                  onClick={() => setFocusWithTypewriter(true)}
                  disabled={busy}
                >
                  Med skrivmaskinsrullning
                </button>
              </div>
              <span className="desktop-settings-hint">
                Välj om skrivmaskinsrullning ska slås på automatiskt i fokusläge. Föregående läge
                återställs när fokusläge avslutas.
              </span>
            </div>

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
