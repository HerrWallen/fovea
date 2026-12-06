import { translate } from '../i18n/translations';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Folder, MagnifyingGlass, ScribbleLoop, X } from '@phosphor-icons/react';
import { isExcalidrawFileName } from '../lib/file-types';
import { filterFilesForZoom, getBaseName, getParentDir } from '../lib/storage';

interface SketchLinkPickerModalProps {
  files: string[];
  sourceFilePath: string;
  zoomedDir: string | null;
  rootLabel: string;
  onSelect: (targetFilePath: string) => void;
  onCancel: () => void;
}

export function SketchLinkPickerModal({
  files,
  sourceFilePath,
  zoomedDir,
  rootLabel,
  onSelect,
  onCancel,
}: SketchLinkPickerModalProps) {
  const allSketches = useMemo(
    () =>
      files
        .filter((f) => isExcalidrawFileName(f))
        .sort((a, b) => a.localeCompare(b, 'sv', { numeric: true, sensitivity: 'base' })),
    [files],
  );

  const zoomedSketches = useMemo(
    () => (zoomedDir ? filterFilesForZoom(allSketches, zoomedDir) : allSketches),
    [allSketches, zoomedDir],
  );

  const hasZoomScope = Boolean(zoomedDir && zoomedSketches.length > 0);
  const [scope, setScope] = useState<'zoom' | 'all'>(() => (hasZoomScope ? 'zoom' : 'all'));
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const submittedRef = useRef(false);

  const scopedSketches = scope === 'zoom' && zoomedDir ? zoomedSketches : allSketches;

  const filteredSketches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return scopedSketches;
    return scopedSketches.filter((filePath) => {
      const name = getBaseName(filePath).toLowerCase();
      return filePath.toLowerCase().includes(q) || name.includes(q);
    });
  }, [query, scopedSketches]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, scope]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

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
        } else if (e.shiftKey && active === first) {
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
    const activeEl = listEl.querySelector<HTMLElement>('.doc-link-picker-item.is-active');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, filteredSketches.length]);

  const handleChoose = (filePath: string) => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    onSelect(filePath);
  };

  return (
    <div
      className="modal-backdrop doc-link-picker-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('toolbar.insertExistingSketch')}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div ref={cardRef} className="modal-card doc-link-picker-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <ScribbleLoop size={16} weight="regular" />
            <span>{translate('toolbar.insertExistingSketch')}</span>
          </h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={translate('workspace.close')}>
            <X size={15} weight="regular" />
          </button>
        </div>

        <div className="modal-body doc-link-picker-body">
          {zoomedDir && (
            <div className="doc-link-picker-scope" role="group" aria-label={translate('bigSearchModal.searchScope')}>
              <button
                type="button"
                className={`doc-link-scope-btn ${scope === 'zoom' ? 'is-active' : ''}`}
                onClick={() => setScope('zoom')}
              >
                <Folder size={13} weight="regular" />
                <span>{translate('sketchLinkPickerModal.within')} {getBaseName(zoomedDir)}</span>
              </button>
              <button
                type="button"
                className={`doc-link-scope-btn ${scope === 'all' ? 'is-active' : ''}`}
                onClick={() => setScope('all')}
              >
                <span>{translate('documentLinkPickerModal.entire')} {rootLabel}</span>
              </button>
            </div>
          )}

          <div className="doc-link-picker-search-wrap">
            <MagnifyingGlass size={14} weight="regular" className="doc-link-picker-search-icon" />
            <input
              ref={inputRef}
              type="search"
              className="text-input doc-link-picker-input"
              placeholder={translate('sketchLinkPickerModal.searchSketchesExcalidrawSvg')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (filteredSketches.length > 0) {
                    setActiveIndex((prev) => (prev + 1) % filteredSketches.length);
                  }
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (filteredSketches.length > 0) {
                    setActiveIndex(
                      (prev) => (prev - 1 + filteredSketches.length) % filteredSketches.length,
                    );
                  }
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const target = filteredSketches[activeIndex];
                  if (target) handleChoose(target);
                }
              }}
            />
          </div>

          <div ref={listRef} className="doc-link-picker-list" role="listbox" aria-label={translate('sketchLinkPickerModal.sketches')}>
            {filteredSketches.length === 0 ? (
              <div className="doc-link-picker-empty">
                {allSketches.length === 0
                  ? translate('sketchLinkPickerModal.thereAreNoSketchesExcalidrawSvg')
                  : translate('sketchLinkPickerModal.noSketchesMatchTheSearch')}
              </div>
            ) : (
              filteredSketches.map((filePath, idx) => {
                const isActive = idx === activeIndex;
                const name = getBaseName(filePath);
                const parentDir = getParentDir(filePath);
                const isSelf = filePath === sourceFilePath;
                return (
                  <button
                    key={filePath}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`doc-link-picker-item ${isActive ? 'is-active' : ''}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => handleChoose(filePath)}
                  >
                    <ScribbleLoop
                      size={15}
                      weight={isActive ? 'duotone' : 'regular'}
                      className="doc-link-picker-item-icon is-sketch-file-icon"
                    />
                    <span className="doc-link-picker-item-main">
                      <span className="doc-link-picker-item-name">
                        {name}
                        {isSelf ? ' (aktuell)' : ''}
                      </span>
                      <span className="doc-link-picker-item-path">
                        {parentDir ? parentDir.split('/').join(' / ') : rootLabel}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
