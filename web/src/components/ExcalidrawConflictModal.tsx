import { Warning, X } from '@phosphor-icons/react';

interface ExcalidrawConflictModalProps {
  fileName: string;
  copyNamePreview: string;
  busy: boolean;
  error: string | null;
  onReloadFromDisk: () => void;
  onOverwriteWithMine: () => void;
  onSaveAsCopy: () => void;
  onClose?: () => void;
}

export function ExcalidrawConflictModal({
  fileName,
  copyNamePreview,
  busy,
  error,
  onReloadFromDisk,
  onOverwriteWithMine,
  onSaveAsCopy,
  onClose,
}: ExcalidrawConflictModalProps) {
  return (
    <div
      className="modal-backdrop excalidraw-conflict-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Filkonflikt för ${fileName}`}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <Warning size={16} weight="duotone" />
            <span>Skissen har ändrats på disk</span>
          </h2>
          {onClose && (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              onClick={onClose}
              aria-label="Stäng"
            >
              <X size={15} weight="regular" />
            </button>
          )}
        </div>

        <div className="modal-body">
          <p className="modal-lead">
            <strong>{fileName}</strong> ändrades av en annan process sedan du öppnade den.
            Autospar har pausats för att förhindra dataförlust.
          </p>

          {error && (
            <div className="login-error" role="alert">
              {error}
            </div>
          )}

          <div className="excalidraw-conflict-actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onReloadFromDisk}
            >
              Ladda om från disk
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onSaveAsCopy}
              title={`Sparar en ny fil (${copyNamePreview})`}
            >
              Spara som kopia
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={onOverwriteWithMine}
            >
              {busy ? 'Sparar…' : 'Skriv över med min version'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
