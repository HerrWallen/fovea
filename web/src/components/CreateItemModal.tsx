import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Folder, Kanban, Plus, ScribbleLoop, X } from '@phosphor-icons/react';
import {
  CreateItemMode,
  resolveCreateDefaultDir,
  resolveDirOnModeChange,
} from '../lib/folder-picker';
import { FolderPicker } from './FolderPicker';

interface CreateItemModalProps {
  initialMode: CreateItemMode;
  contextDir: string | null;
  zoomedDir: string | null;
  inboxDir: string;
  dirs: string[];
  rootLabel: string;
  autoFocusName?: boolean;
  enableKanban?: boolean;
  busy: boolean;
  error: string | null;
  onSubmit: (mode: CreateItemMode, targetDir: string, name: string) => void;
  onCreateSubfolder: (parentDir: string, folderName: string) => Promise<string>;
  onCreateSketch?: (targetDir: string) => void;
  onCancel: () => void;
}

export function CreateItemModal({
  initialMode,
  contextDir,
  zoomedDir,
  inboxDir,
  dirs,
  rootLabel,
  autoFocusName = true,
  enableKanban = false,
  busy,
  error,
  onSubmit,
  onCreateSubfolder,
  onCreateSketch,
  onCancel,
}: CreateItemModalProps) {
  const [mode, setMode] = useState<CreateItemMode>(initialMode);
  const [name, setName] = useState('');
  const [hasManualNav, setHasManualNav] = useState(false);
  const [inlineCreateOpen, setInlineCreateOpen] = useState(false);
  const [targetDir, setTargetDir] = useState<string>(() =>
    resolveCreateDefaultDir({
      mode: initialMode,
      contextDir,
      zoomedDir,
      inboxDir,
      dirs,
    }),
  );

  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (autoFocusName) {
      nameInputRef.current?.focus();
    }
  }, [autoFocusName]);

  const trimmedName = name.trim();
  const canSubmit = !busy && !inlineCreateOpen && trimmedName.length > 0;

  const triggerSubmit = useCallback(() => {
    if (!canSubmit) return;
    onSubmit(mode, targetDir, trimmedName);
  }, [canSubmit, mode, targetDir, trimmedName, onSubmit]);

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
        triggerSubmit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, inlineCreateOpen, onCancel, triggerSubmit]);

  const handleModeChange = (nextMode: CreateItemMode) => {
    if (busy || nextMode === mode) return;
    setMode(nextMode);
    setTargetDir((prevDir) =>
      resolveDirOnModeChange({
        currentDir: prevDir,
        nextMode,
        hasManualNav,
        contextDir,
        zoomedDir,
        inboxDir,
        dirs,
      }),
    );
    if (autoFocusName) {
      nameInputRef.current?.focus();
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    triggerSubmit();
  };

  const handleChangeDir = useCallback((nextDir: string) => {
    setHasManualNav(true);
    setTargetDir(nextDir);
  }, []);

  const handleCreateSubfolder = useCallback(
    async (parentDir: string, folderName: string) => {
      const createdPath = await onCreateSubfolder(parentDir, folderName);
      setHasManualNav(true);
      return createdPath;
    },
    [onCreateSubfolder],
  );

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Skapa ny fil eller mapp"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div className="modal-card create-item-modal-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <Plus size={16} weight="regular" />
            <span>Skapa ny</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onCancel}
            disabled={busy}
            aria-label="Stäng"
          >
            <X size={15} weight="regular" />
          </button>
        </div>

        <form className="modal-form-shell" onSubmit={handleFormSubmit}>
          <div className="modal-body create-modal-body">
            <div className="create-mode-segmented" role="tablist" aria-label="Typ att skapa">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'file'}
                className={`create-mode-btn ${mode === 'file' ? 'is-active' : ''}`}
                disabled={busy}
                onClick={() => handleModeChange('file')}
              >
                <FileText size={14} weight={mode === 'file' ? 'duotone' : 'regular'} />
                <span>Ny fil</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'folder'}
                className={`create-mode-btn ${mode === 'folder' ? 'is-active' : ''}`}
                disabled={busy}
                onClick={() => handleModeChange('folder')}
              >
                <Folder size={14} weight={mode === 'folder' ? 'duotone' : 'regular'} />
                <span>Ny mapp</span>
              </button>
              {enableKanban && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'kanban'}
                  className={`create-mode-btn ${mode === 'kanban' ? 'is-active' : ''}`}
                  disabled={busy}
                  onClick={() => handleModeChange('kanban')}
                >
                  <Kanban size={14} weight={mode === 'kanban' ? 'duotone' : 'regular'} />
                  <span>Ny kanbanbräda</span>
                </button>
              )}
            </div>

            <input
              ref={nameInputRef}
              type="text"
              className="text-input"
              placeholder={
                mode === 'file'
                  ? 'Filnamn…'
                  : mode === 'kanban'
                    ? 'Namn på brädan…'
                    : 'Mappnamn…'
              }
              aria-label={
                mode === 'file'
                  ? 'Filnamn'
                  : mode === 'kanban'
                    ? 'Brädnamn'
                    : 'Mappnamn'
              }
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
            />

            <FolderPicker
              dirs={dirs}
              currentDir={targetDir}
              rootLabel={rootLabel}
              inboxDir={inboxDir}
              allowCreateSubfolder={mode === 'file'}
              autoFocusFilter={false}
              busy={busy}
              onChangeDir={handleChangeDir}
              onCreateSubfolder={handleCreateSubfolder}
              onInlineCreateOpenChange={setInlineCreateOpen}
              onConfirmShortcut={triggerSubmit}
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

          <div className="modal-footer">
            {onCreateSketch && (
              <button
                type="button"
                className="btn create-sketch-shortcut-btn"
                disabled={busy}
                onClick={() => onCreateSketch(targetDir)}
                title="Skapar direkt en fristående .excalidraw.svg-skiss i vald mapp"
              >
                <ScribbleLoop size={14} weight="regular" />
                <span>Ny skiss</span>
              </button>
            )}
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              Avbryt
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {busy
                ? 'Skapar…'
                : mode === 'file'
                  ? 'Skapa fil'
                  : mode === 'kanban'
                    ? 'Skapa bräda'
                    : 'Skapa mapp'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
