import { getActiveLanguage, translate, translateError } from '../i18n/translations';
import { useEffect, useState } from 'react';
import { ArrowCounterClockwise, Trash, X } from '@phosphor-icons/react';
import { ApiError, listTrash, restoreTrashFile, TrashItem, TrashRestoreResponse } from '../api';
import { getParentDir } from '../lib/storage';
import { FileTypeIcon } from './FileTypeIcon';

interface TrashModalProps {
  onRestored: (res: TrashRestoreResponse) => void;
  onUnauthorized: () => void;
  onClose: () => void;
}

function formatTrashDate(iso: string): string {
  try {
    const date = new Date(iso);
    return date.toLocaleString(getActiveLanguage(), {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function TrashModal({ onRestored, onUnauthorized, onClose }: TrashModalProps) {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [restoringPath, setRestoringPath] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listTrash()
      .then((res) => {
        if (!cancelled) {
          setItems(res.items);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onClose();
          onUnauthorized();
          return;
        }
        setError(translateError(err, translate('trashModal.couldNotLoadTheTrash')));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [onClose, onUnauthorized]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && restoringPath === null) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, restoringPath]);

  const handleRestore = async (item: TrashItem) => {
    if (restoringPath !== null) return;
    setRestoringPath(item.trashPath);
    setError(null);
    try {
      const res = await restoreTrashFile(item.trashPath);
      setItems((prev) => prev.filter((x) => x.trashPath !== item.trashPath));
      onRestored(res);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onClose();
        onUnauthorized();
        return;
      }
      setError(translateError(err, translate('trashModal.couldNotRestoreTheFile')));
    } finally {
      setRestoringPath(null);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('trashModal.trash')}
      onClick={(e) => {
        if (e.target === e.currentTarget && restoringPath === null) {
          onClose();
        }
      }}
    >
      <div className="modal-card trash-modal-card">
        <div className="modal-header">
          <h2 className="modal-title trash-modal-title">
            <Trash size={16} weight="regular" />
            <span>{translate('trashModal.trash')}</span>
            {!loading && items.length > 0 && (
              <span className="modal-count-badge">{items.length}</span>
            )}
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={restoringPath !== null}
            aria-label={translate('workspace.close')}
          >
            <X size={15} weight="regular" />
          </button>
        </div>

        {error && <div className="error-inline">{error}</div>}

        {loading ? (
          <div className="empty-state">{translate('trashModal.loadingTrash')}</div>
        ) : items.length === 0 ? (
          <div className="empty-state">{translate('trashModal.theTrashIsEmpty')}</div>
        ) : (
          <ul className="picker-list trash-list">
            {items.map((item) => {
              const parent = getParentDir(item.originalPath);
              const busy = restoringPath === item.trashPath;
              return (
                <li key={item.trashPath} className="trash-item-row">
                  <div className="trash-item-info">
                    <span className="trash-item-name">
                      <FileTypeIcon fileName={item.name} size={14} className="tree-node-icon" />
                      <span>{item.name}</span>
                    </span>
                    <span className="trash-item-meta">
                      {parent ? `${parent.split('/').join(' / ')} · ` : ''}
                      {formatTrashDate(item.mtime)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    disabled={restoringPath !== null}
                    onClick={() => void handleRestore(item)}
                  >
                    <ArrowCounterClockwise size={13} weight="regular" />
                    <span>{busy ? translate('trashModal.restoring') : translate('trashModal.restore')}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="modal-footer-note">
          {translate('trashModal.filesInTheTrashRemainIn')}
        </div>
      </div>
    </div>
  );
}
