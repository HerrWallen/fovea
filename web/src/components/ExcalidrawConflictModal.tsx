import { translate } from '../i18n/translations';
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
      aria-label={translate('excalidrawConflictModal.fileConflictFor', { value1: fileName })}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <Warning size={16} weight="duotone" />
            <span>{translate('excalidrawConflictModal.theSketchChangedOnDisk')}</span>
          </h2>
          {onClose && (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              onClick={onClose}
              aria-label={translate('workspace.close')}
            >
              <X size={15} weight="regular" />
            </button>
          )}
        </div>

        <div className="modal-body">
          <p className="modal-lead">
            <strong>{fileName}</strong> {translate('excalidrawConflictModal.changedOutsideFoveaAfterYouOpened')}</p>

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
              {translate('workspace.reloadFromDisk')}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onSaveAsCopy}
              title={translate('excalidrawConflictModal.savingANewFile', { value1: copyNamePreview })}
            >
              {translate('excalidrawConflictModal.saveACopy')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={onOverwriteWithMine}
            >
              {busy ? translate('comparison.saving') : translate('excalidrawConflictModal.overwriteWithMyVersion')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
