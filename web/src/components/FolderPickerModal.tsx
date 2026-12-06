import { translate } from '../i18n/translations';
import { useCallback, useEffect, useState } from 'react';
import { Folders, X } from '@phosphor-icons/react';
import { FolderPicker } from './FolderPicker';

interface FolderPickerModalProps {
  fileName: string;
  currentDir: string;
  dirs: string[];
  rootLabel: string;
  autoFocusFilter?: boolean;
  busy: boolean;
  error: string | null;
  onSelect: (targetDir: string) => void;
  onCreateSubfolder: (parentDir: string, folderName: string) => Promise<string>;
  onCancel: () => void;
}

export function FolderPickerModal({
  fileName,
  currentDir,
  dirs,
  rootLabel,
  autoFocusFilter = true,
  busy,
  error,
  onSelect,
  onCreateSubfolder,
  onCancel,
}: FolderPickerModalProps) {
  // Always start at top-level Huvudmapp ("") regardless of Mappzoom or file depth
  const [targetDir, setTargetDir] = useState('');
  const [inlineCreateOpen, setInlineCreateOpen] = useState(false);

  const isSameAsCurrent = targetDir === currentDir;
  const canConfirm = !busy && !inlineCreateOpen && !isSameAsCurrent;

  const handleConfirm = useCallback(() => {
    if (!canConfirm) return;
    onSelect(targetDir);
  }, [canConfirm, onSelect, targetDir]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inlineCreateOpen || busy) return;
        e.preventDefault();
        onCancel();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        if (inlineCreateOpen) return;
        e.preventDefault();
        handleConfirm();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, inlineCreateOpen, onCancel, handleConfirm]);

  const currentLocationLabel = currentDir
    ? `${rootLabel} / ${currentDir.split('/').join(' / ')}`
    : rootLabel;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('folderPickerModal.moveToFolder')}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div className="modal-card folder-move-modal-card">
        <div className="modal-header modal-header-stacked">
          <div className="modal-header-top">
            <h2 className="modal-title">
              <Folders size={16} weight="regular" />
              <span className="modal-title-truncate" title={fileName}>
                {translate('folderPickerModal.move')}{fileName}”
              </span>
            </h2>
            <button
              type="button"
              className="icon-btn"
              onClick={onCancel}
              disabled={busy}
              aria-label={translate('workspace.close')}
            >
              <X size={15} weight="regular" />
            </button>
          </div>
          <div className="modal-header-sub" title={currentLocationLabel}>
            {translate('folderPickerModal.currentLocation')} <span>{currentLocationLabel}
          </span>
          </div>
        </div>

        <div className="modal-body create-modal-body">
          <FolderPicker
            dirs={dirs}
            currentDir={targetDir}
            rootLabel={rootLabel}
            allowCreateSubfolder={true}
            autoFocusFilter={autoFocusFilter}
            busy={busy}
            onChangeDir={setTargetDir}
            onCreateSubfolder={onCreateSubfolder}
            onInlineCreateOpenChange={setInlineCreateOpen}
            onConfirmShortcut={handleConfirm}
            onEscape={() => {
              if (!busy && !inlineCreateOpen) onCancel();
            }}
          />

          {error && (
            <div className="login-error" role="alert">
              {error}
            </div>
          )}
        </div>

        <div className="modal-footer modal-footer-between">
          <span className="modal-footer-status">
            {isSameAsCurrent ? translate('folderPickerModal.currentFolder') : ''}
          </span>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              {translate('workspace.cancel')}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canConfirm}
              onClick={handleConfirm}
            >
              {busy ? translate('folderPickerModal.moving') : translate('folderPickerModal.moveHere')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
