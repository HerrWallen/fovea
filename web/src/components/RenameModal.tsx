import { FormEvent, useEffect, useRef, useState } from 'react';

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
          <h2 className="modal-title">Döp om fil</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Stäng">
            ✕
          </button>
        </div>

        <form className="login-form" onSubmit={handleSubmit}>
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

          <div className="login-actions">
            <button type="submit" className="btn btn-primary login-submit" disabled={busy}>
              {busy ? 'Sparar…' : 'Döp om'}
            </button>
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              Avbryt
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
