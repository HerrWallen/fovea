import { translate } from '../i18n/translations';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Folder, Kanban, Plus, ScribbleLoop, X } from '@phosphor-icons/react';
import {
  CreateItemMode,
  resolveCreateDefaultDir,
  resolveDirOnModeChange,
} from '../lib/folder-picker';
import { templateTitle, type TemplateIndex } from '../lib/templates';
import { TemplatePicker } from './TemplatePicker';
import { FolderPicker } from './FolderPicker';

interface CreateItemModalProps {
  initialMode: CreateItemMode;
  contextDir: string | null;
  lockFolder?: boolean;
  zoomedDir: string | null;
  inboxDir: string;
  dirs: string[];
  rootLabel: string;
  autoFocusName?: boolean;
  enableKanban?: boolean;
  enableSketch?: boolean;
  busy: boolean;
  error: string | null;
  templateIndex: TemplateIndex;
  desktopApp: boolean;
  onOpenTemplates: () => void;
  onSubmit: (mode: CreateItemMode, targetDir: string, name: string, templatePath: string) => void;
  onCreateSubfolder: (parentDir: string, folderName: string) => Promise<string>;
  onCancel: () => void;
}

const modeLabelKeys = {
  file: { name: 'createItemModal.filename', placeholder: 'createItemModal.filename2', submit: 'createItemModal.createFile' },
  folder: { name: 'createItemModal.folderName', placeholder: 'createItemModal.folderName2', submit: 'createItemModal.createFolder' },
  kanban: { name: 'createItemModal.boardName', placeholder: 'createItemModal.boardName2', submit: 'createItemModal.createBoard' },
  sketch: { name: 'createItemModal.sketchName', placeholder: 'createItemModal.sketchPlaceholder', submit: 'createItemModal.createSketch' },
} as const;

export function CreateItemModal({
  initialMode,
  contextDir,
  lockFolder = false,
  zoomedDir,
  inboxDir,
  dirs,
  rootLabel,
  autoFocusName = true,
  enableKanban = false,
  enableSketch = false,
  busy,
  error,
  templateIndex,
  desktopApp,
  onOpenTemplates,
  onSubmit,
  onCreateSubfolder,
  onCancel,
}: CreateItemModalProps) {
  const [selectedMode, setMode] = useState<CreateItemMode>(initialMode);
  const mode = lockFolder || (selectedMode === 'sketch' && !enableSketch) ? 'file' : selectedMode;
  const [name, setName] = useState('');
  const [templatePath, setTemplatePath] = useState('');
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const templateButtonRef = useRef<HTMLButtonElement>(null);
  const [hasManualNav, setHasManualNav] = useState(false);
  const [inlineCreateOpen, setInlineCreateOpen] = useState(false);
  const [selectedDir, setTargetDir] = useState<string>(() =>
    resolveCreateDefaultDir({
      mode: initialMode,
      contextDir,
      zoomedDir,
      inboxDir,
      dirs,
    }),
  );

  const targetDir = lockFolder ? contextDir ?? '' : selectedDir;

  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (autoFocusName) {
      nameInputRef.current?.focus();
    }
  }, [autoFocusName]);

  const trimmedName = name.trim();
  const canSubmit = !busy && !inlineCreateOpen && (mode === 'sketch' || trimmedName.length > 0);

  const triggerSubmit = useCallback(() => {
    if (!canSubmit) return;
    onSubmit(mode, targetDir, trimmedName, mode === 'file' && !lockFolder ? templatePath : '');
  }, [canSubmit, mode, targetDir, trimmedName, templatePath, lockFolder, onSubmit]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inlineCreateOpen || busy) return;
        e.preventDefault();
        if (mode === 'file' && templatesOpen) {
          setTemplatesOpen(false);
          templateButtonRef.current?.focus();
        } else {
          onCancel();
        }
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
  }, [busy, inlineCreateOpen, mode, templatesOpen, onCancel, triggerSubmit]);

  const handleModeChange = (nextMode: CreateItemMode) => {
    if (lockFolder || busy || nextMode === selectedMode) return;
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
      aria-label={translate('createItemModal.createNew')}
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
            <span>{translate('createItemModal.createNew')}</span>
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

        <form className="modal-form-shell" onSubmit={handleFormSubmit}>
          <div className="modal-body create-modal-body">
            {!lockFolder && (
              <div className="create-mode-segmented" role="tablist" aria-label={translate('createItemModal.itemType')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'file'}
                  className={`create-mode-btn ${mode === 'file' ? 'is-active' : ''}`}
                  disabled={busy}
                  onClick={() => handleModeChange('file')}
                >
                  <FileText size={14} weight={mode === 'file' ? 'duotone' : 'regular'} />
                  <span>{translate('createItemModal.newFile')}</span>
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
                  <span>{translate('createItemModal.newFolder')}</span>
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
                    <span>{translate('createItemModal.newKanbanBoard')}</span>
                  </button>
                )}
                {enableSketch && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'sketch'}
                    className={`create-mode-btn ${mode === 'sketch' ? 'is-active' : ''}`}
                    disabled={busy}
                    onClick={() => handleModeChange('sketch')}
                  >
                    <ScribbleLoop size={14} weight={mode === 'sketch' ? 'duotone' : 'regular'} />
                    <span>{translate('createItemModal.newSketch')}</span>
                  </button>
                )}
              </div>
            )}

            <input
              ref={nameInputRef}
              type="text"
              className="text-input"
              placeholder={translate(modeLabelKeys[mode].placeholder)}
              aria-label={translate(modeLabelKeys[mode].name)}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
            />

            {mode === 'file' && !lockFolder && (
              <div className="template-field">
                <label htmlFor="create-template-choice">{translate('templates.field')}</label>
                <button
                  id="create-template-choice"
                  ref={templateButtonRef}
                  type="button"
                  className="btn"
                  aria-expanded={templatesOpen}
                  disabled={busy}
                  onClick={() => {
                    if (!templatesOpen) onOpenTemplates();
                    setTemplatesOpen(!templatesOpen);
                  }}
                >
                  {templatePath ? templateTitle(templatePath) : translate('templates.none')}
                </button>
                {templatesOpen && (
                  <TemplatePicker
                    index={templateIndex}
                    desktopApp={desktopApp}
                    selectedPath={templatePath}
                    allowNone
                    disabled={busy}
                    autoFocus={autoFocusName}
                    onSelect={(path) => {
                      setTemplatePath(path);
                      setTemplatesOpen(false);
                      templateButtonRef.current?.focus();
                    }}
                  />
                )}
              </div>
            )}

            {lockFolder ? (
              <div className="template-field">
                <span>{translate('folderPicker.currentFolder')}</span>
                <strong>{targetDir || rootLabel}</strong>
              </div>
            ) : (
              <FolderPicker
                dirs={dirs}
                currentDir={targetDir}
                rootLabel={rootLabel}
                inboxDir={inboxDir}
                allowCreateSubfolder={mode === 'file' || mode === 'sketch'}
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
            )}

            {error && (
              <div className="login-error" role="alert">
                {error}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              {translate('workspace.cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {busy ? translate('createItemModal.creating') : translate(modeLabelKeys[mode].submit)}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
