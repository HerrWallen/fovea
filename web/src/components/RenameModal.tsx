import { translate } from '../i18n/translations';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { PencilSimple, X } from '@phosphor-icons/react';
import { getFileCategory, getFileExtension } from '../lib/file-types';

interface RenameModalProps {
  currentName: string;
  busy: boolean;
  error: string | null;
  onSubmit: (newName: string) => void;
  onCancel: () => void;
}

export function RenameModal({
  currentName,
  busy,
  error,
  onSubmit,
  onCancel,
}: RenameModalProps) {
  const lockedExt = getFileExtension(currentName);
  const initialStem = lockedExt ? currentName.slice(0, -lockedExt.length) : currentName;
  const [stem, setStem] = useState(initialStem);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setStem(initialStem);
    setLocalError(null);
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [currentName, initialStem]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = stem.trim();
    if (!trimmed) {
      setLocalError(translate('workspace.enterAFilename'));
      return;
    }
    if (lockedExt) {
      const typedExt = getFileExtension(trimmed).toLowerCase();
      if (typedExt && typedExt !== lockedExt.toLowerCase() && getFileCategory(trimmed) !== null) {
        setLocalError(translate('renameModal.theFileExtensionIsLockedAnd', { value1: lockedExt }));
        return;
      }
    }
    setLocalError(null);
    onSubmit(lockedExt ? `${trimmed}${lockedExt}` : trimmed);
  };

  const displayError = localError || error;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('renameModal.renameFile')}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <PencilSimple size={16} weight="regular" />
            <span>{translate('renameModal.renameFile')}</span>
          </h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={translate('workspace.close')}>
            <X size={15} weight="regular" />
          </button>
        </div>

        <form className="desktop-settings-form" onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="rename-input-group">
              <input
                ref={inputRef}
                type="text"
                className="text-input rename-stem-input"
                value={stem}
                onChange={(e) => {
                  setStem(e.target.value);
                  if (localError) setLocalError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !busy) onCancel();
                }}
                disabled={busy}
                placeholder={translate('renameModal.newFilename')}
              />
              {lockedExt && (
                <span className="rename-ext-suffix" title={translate('renameModal.fileExtensionIsLocked')}>
                  {lockedExt}
                </span>
              )}
            </div>

            {displayError && (
              <div className="login-error" role="alert">
                {displayError}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              {translate('workspace.cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? translate('comparison.saving') : translate('renameModal.rename')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
