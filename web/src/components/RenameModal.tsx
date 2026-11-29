import { FormEvent, useEffect, useRef, useState } from 'react';
import { PencilSimple, X } from '@phosphor-icons/react';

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
  const [name, setName] = useState(currentName);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const dotIdx = currentName.toLowerCase().endsWith('.md')
      ? currentName.length - 3
      : currentName.length;
    el.setSelectionRange(0, dotIdx);
  }, [currentName]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    onSubmit(name.trim());
  };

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
            <input
              ref={inputRef}
              type="text"
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !busy) onCancel();
              }}
              disabled={busy}
              placeholder="Nytt filnamn (.md läggs till automatiskt)"
            />

            {error && (
              <div className="login-error" role="alert">
                {error}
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
