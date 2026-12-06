import { useEffect, useMemo, useRef, useState } from 'react';
import { readFile } from '../api';
import { translate } from '../i18n/translations';
import { listTemplates, type TemplateIndex } from '../lib/templates';

interface TemplatePickerProps {
  index: TemplateIndex;
  desktopApp: boolean;
  onSelect: (path: string) => void;
  selectedPath?: string;
  allowNone?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
}

export function TemplatePicker({
  index,
  desktopApp,
  onSelect,
  selectedPath,
  allowNone = false,
  disabled = false,
  autoFocus = false,
}: TemplatePickerProps) {
  const [query, setQuery] = useState('');
  const templates = useMemo(() => listTemplates(index), [index]);
  const filter = query.trim().toLocaleLowerCase();
  const matches = templates.filter(({ name, folder }) =>
    `${folder}/${name}`.toLocaleLowerCase().includes(filter),
  );
  const setup = translate(desktopApp ? 'templates.setupDesktop' : 'templates.setupWeb');
  let message = '';
  if (index.templatesDirStatus === 'missing') {
    message = translate('templates.missing', { path: index.templatesDir, setup });
  } else if (index.templatesDirStatus === 'none') {
    message = translate('templates.unconfigured', { setup });
  } else if (!templates.length) {
    message = translate('templates.empty');
  } else if (!matches.length) {
    message = translate('templates.noMatches');
  }

  return (
    <div className="template-picker">
      {templates.length > 0 && (
        <input
          className="text-input"
          type="search"
          aria-label={translate('templates.search')}
          placeholder={translate('templates.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              if (!disabled && matches.length === 1) onSelect(matches[0].path);
            }
          }}
          autoFocus={autoFocus}
          disabled={disabled}
        />
      )}
      <div className="template-picker-list">
        {allowNone && (
          <button type="button" className="btn template-choice" disabled={disabled}
            aria-pressed={!selectedPath} onClick={() => onSelect('')}>
            {translate('templates.none')}
          </button>
        )}
        {matches.map(({ path, name, folder }) => (
          <button key={path} type="button" className="btn template-choice" disabled={disabled}
            aria-pressed={allowNone ? path === selectedPath : undefined} onClick={() => onSelect(path)}>
            <span>{name}</span>
            {folder && <small>{folder}</small>}
          </button>
        ))}
      </div>
      {message && <p className="template-picker-message" role="status">{message}</p>}
    </div>
  );
}

interface InsertTemplateDialogProps {
  index: TemplateIndex;
  desktopApp: boolean;
  onInsert: (source: string) => void;
  onClose: () => void;
  onReadError: (error: unknown) => void;
  onRefresh: () => void;
}

export function InsertTemplateDialog({
  index, desktopApp, onInsert, onClose, onReadError, onRefresh,
}: InsertTemplateDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<object | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  function close() {
    pending.current = null;
    onClose();
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      pending.current = null;
      onClose();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  async function select(path: string) {
    if (pending.current) return;
    const request = {};
    pending.current = request;
    setBusy(true);
    setError(false);
    try {
      const file = await readFile(path);
      if (pending.current !== request || !dialogRef.current) return;
      if (file.encodingWarning) throw new Error(translate('templates.readError'));
      onInsert(file.content);
    } catch (error) {
      if (pending.current !== request || !dialogRef.current) return;
      onReadError(error);
      setError(true);
      onRefresh();
    } finally {
      if (pending.current === request && dialogRef.current) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <div
      ref={dialogRef}
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('templates.insert')}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div className="modal-card">
        <div className="modal-header">
          <h2 className="modal-title">{translate('templates.insert')}</h2>
        </div>
        <div className="modal-body" aria-busy={busy}>
          <TemplatePicker index={index} desktopApp={desktopApp} onSelect={select} disabled={busy} autoFocus />
          {error && <div className="login-error" role="alert">{translate('templates.readError')}</div>}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={close} autoFocus={!listTemplates(index).length}>
            {translate('workspace.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
