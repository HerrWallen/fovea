import { KeyboardEvent, useEffect, useMemo, useState } from 'react';
import { Folder, Folders, X } from '@phosphor-icons/react';
import { matchesSearch } from '../lib/storage';

interface FolderPickerModalProps {
  fileName: string;
  currentDir: string;
  dirs: string[];
  busy: boolean;
  error: string | null;
  onSelect: (targetDir: string) => void;
  onCancel: () => void;
}

export function FolderPickerModal({
  fileName,
  currentDir,
  dirs,
  busy,
  error,
  onSelect,
  onCancel,
}: FolderPickerModalProps) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const options = useMemo(() => {
    const all = [
      { path: '', label: 'Hem (rotmapp)' },
      ...dirs.map((d) => ({ path: d, label: d })),
    ];
    return all.filter((opt) => matchesSearch(opt.label, query));
  }, [dirs, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(i + 1, Math.max(0, options.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && options[selectedIndex]) {
      e.preventDefault();
      onSelect(options[selectedIndex].path);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Flytta till mapp"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <Folders size={16} weight="regular" />
            <span>Flytta ”{fileName}” till mapp</span>
          </h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Stäng">
            <X size={15} weight="regular" />
          </button>
        </div>

        <div className="modal-body">
          <input
            type="search"
            className="text-input"
            placeholder="Filtrera mappar…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            autoFocus
            disabled={busy}
          />

          {error && (
            <div className="login-error" role="alert">
              {error}
            </div>
          )}

          <ul className="picker-list">
            {options.length === 0 ? (
              <li className="empty-state">Inga mappar matchar ”{query}”.</li>
            ) : (
              options.map((opt, idx) => {
                const isCurrent = opt.path === currentDir;
                return (
                  <li key={opt.path || '__root__'}>
                    <button
                      type="button"
                      className={`file-item-btn ${idx === selectedIndex ? 'active' : ''}`}
                      disabled={busy}
                      onClick={() => onSelect(opt.path)}
                    >
                      <span className="entry-icon" aria-hidden="true">
                        <Folder
                          size={15}
                          weight={idx === selectedIndex ? 'duotone' : 'regular'}
                        />
                      </span>
                      <span className="entry-name">{opt.label}</span>
                      {isCurrent && <span className="badge-muted">nuvarande</span>}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      </div>
    </div>
  );
}
