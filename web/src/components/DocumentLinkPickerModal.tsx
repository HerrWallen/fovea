import { translate } from '../i18n/translations';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Folder, LinkSimple, MagnifyingGlass, X } from '@phosphor-icons/react';
import { isMarkdownFileName } from '../lib/file-types';
import { escapeMarkdownLinkText } from '../lib/markdown-link';
import { filterFilesForZoom, getBaseName, getParentDir } from '../lib/storage';

interface DocumentLinkPickerModalProps {
  files: string[];
  sourceFilePath: string;
  zoomedDir: string | null;
  rootLabel: string;
  selectedText: string;
  onSelect: (targetFilePath: string) => void;
  onCancel: () => void;
}

export function DocumentLinkPickerModal({
  files,
  sourceFilePath,
  zoomedDir,
  rootLabel,
  selectedText,
  onSelect,
  onCancel,
}: DocumentLinkPickerModalProps) {
  const allMdFiles = useMemo(
    () =>
      files
        .filter((f) => isMarkdownFileName(f))
        .sort((a, b) => a.localeCompare(b, 'sv', { numeric: true, sensitivity: 'base' })),
    [files],
  );

  const zoomedMdFiles = useMemo(
    () => (zoomedDir ? filterFilesForZoom(allMdFiles, zoomedDir) : allMdFiles),
    [allMdFiles, zoomedDir],
  );

  const hasZoomScope = Boolean(zoomedDir && zoomedMdFiles.length > 0);
  const [scope, setScope] = useState<'zoom' | 'all'>(() => (hasZoomScope ? 'zoom' : 'all'));
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const submittedRef = useRef(false);

  const scopedFiles = scope === 'zoom' && zoomedDir ? zoomedMdFiles : allMdFiles;

  const filteredFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scopedFiles;
    return scopedFiles.filter((filePath) => {
      const name = getBaseName(filePath).toLowerCase();
      return filePath.toLowerCase().includes(q) || name.includes(q);
    });
  }, [query, scopedFiles]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Capture Escape and trap Tab focus inside the modal so Focus mode stays active
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
        return;
      }

      if (e.key === 'Tab' && cardRef.current) {
        const focusable = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (!active || !cardRef.current.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  useEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return;
    const activeEl = listEl.querySelector<HTMLElement>('.doc-link-picker-row.is-selected');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, filteredFiles.length]);

  const clampedIndex =
    filteredFiles.length > 0 ? Math.max(0, Math.min(activeIndex, filteredFiles.length - 1)) : -1;

  const commitSelection = (filePath: string) => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    onSelect(filePath);
  };

  const handleListNavigationKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (filteredFiles.length > 0) {
        setActiveIndex((prev) => (prev + 1) % filteredFiles.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (filteredFiles.length > 0) {
        setActiveIndex((prev) => (prev - 1 + filteredFiles.length) % filteredFiles.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (clampedIndex >= 0 && filteredFiles[clampedIndex]) {
        commitSelection(filteredFiles[clampedIndex]);
      }
    }
  };

  const cleanedSelection = escapeMarkdownLinkText(selectedText);
  const zoomLabel = zoomedDir ? getBaseName(zoomedDir) : '';

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('documentLinkPickerModal.linkToDocument')}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div ref={cardRef} className="modal-card doc-link-picker-card">
        <div className="modal-header modal-header-stacked">
          <div className="modal-header-top">
            <h2 className="modal-title">
              <LinkSimple size={16} weight="regular" />
              <span>{translate('documentLinkPickerModal.linkToDocument')}</span>
            </h2>
            <button
              type="button"
              className="icon-btn"
              onClick={onCancel}
              aria-label={translate('workspace.close')}
            >
              <X size={15} weight="regular" />
            </button>
          </div>
          {cleanedSelection && (
            <div className="modal-header-sub">
              {translate('documentLinkPickerModal.linkText')} <span>”{cleanedSelection}”
            </span>
            </div>
          )}
        </div>

        <div className="modal-body doc-link-picker-body">
          <div className="folder-picker-search-box">
            <MagnifyingGlass size={14} weight="regular" className="folder-picker-search-icon" />
            <input
              ref={inputRef}
              type="text"
              className="folder-picker-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleListNavigationKeyDown}
              placeholder={translate('documentLinkPickerModal.filterDocuments')}
              aria-label={translate('documentLinkPickerModal.filterDocumentsToLinkTo')}
              autoComplete="off"
              spellCheck={false}
            />
            {query && (
              <button
                type="button"
                className="big-search-clear-btn"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                {translate('aiPromptBar.clear')}
              </button>
            )}
          </div>

          {zoomedDir && (
            <div className="doc-link-picker-scope">
              <div className="big-search-scope-toggle" role="group" aria-label={translate('bigSearchModal.searchScope')}>
                <button
                  type="button"
                  className={`big-search-scope-btn${scope === 'zoom' ? ' is-active' : ''}`}
                  onClick={() => setScope('zoom')}
                >
                  <Folder size={13} weight="regular" />
                  <span>{translate('documentLinkPickerModal.in')} {zoomLabel}</span>
                </button>
                <button
                  type="button"
                  className={`big-search-scope-btn${scope === 'all' ? ' is-active' : ''}`}
                  onClick={() => setScope('all')}
                >
                  <span>{translate('documentLinkPickerModal.entire')} {rootLabel}</span>
                </button>
              </div>
            </div>
          )}

          <div
            ref={listRef}
            className="doc-link-picker-list"
            role="listbox"
            aria-label={translate('documentLinkPickerModal.documents')}
            onKeyDown={handleListNavigationKeyDown}
          >
            {allMdFiles.length === 0 ? (
              <div className="doc-link-picker-empty">
                {translate('documentLinkPickerModal.noMarkdownFilesHaveBeenIndexed')}
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="doc-link-picker-empty">
                {translate('documentLinkPickerModal.noDocumentsMatch')}{query.trim() || zoomLabel}”.
              </div>
            ) : (
              filteredFiles.map((filePath, idx) => {
                const isSelected = idx === clampedIndex;
                const isCurrentDoc = filePath === sourceFilePath;
                const base = getBaseName(filePath);
                const displayName = base.replace(/\.md$/i, '');
                const parentDir = getParentDir(filePath);
                const parentLabel = parentDir || rootLabel;

                return (
                  <button
                    key={filePath}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`doc-link-picker-row${isSelected ? ' is-selected' : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => commitSelection(filePath)}
                  >
                    <span className="doc-link-picker-row-icon">
                      <FileText size={15} weight="regular" />
                    </span>
                    <span className="doc-link-picker-row-text">
                      <span className="doc-link-picker-row-name">
                        {displayName}
                        {isCurrentDoc && (
                          <span className="doc-link-picker-current-tag"> {translate('documentLinkPickerModal.current')}</span>
                        )}
                      </span>
                      <span className="doc-link-picker-row-parent" title={filePath}>
                        {parentLabel}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        <div className="modal-footer modal-footer-between">
          <span className="modal-footer-status">
            {filteredFiles.length} {filteredFiles.length === 1 ? 'dokument' : 'dokument'}
          </span>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={onCancel}>
              {translate('workspace.cancel')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
