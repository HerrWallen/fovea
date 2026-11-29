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
      setLocalError('Ange ett filnamn.');
      return;
    }
    if (lockedExt) {
      const typedExt = getFileExtension(trimmed).toLowerCase();
      if (typedExt && typedExt !== lockedExt.toLowerCase() && getFileCategory(trimmed) !== null) {
        setLocalError(`Filändelsen (${lockedExt}) är låst och kan inte ändras.`);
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
      aria-label="Döp om fil"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <PencilSimple size={16} weight="regular" />
            <span>Döp om fil</span>
          </h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Stäng">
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
                placeholder="Nytt filnamn"
              />
              {lockedExt && (
                <span className="rename-ext-suffix" title="Filändelsen är låst">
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
              Avbryt
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Sparar…' : 'Döp om'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
