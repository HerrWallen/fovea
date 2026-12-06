import { translate } from '../i18n/translations';
import { KeyboardEvent, useEffect, useRef } from 'react';
import { ArrowDown, ArrowUp, CaretDown, CaretRight, X } from '@phosphor-icons/react';

interface DocumentSearchBarProps {
  query: string;
  replacement: string;
  showReplace: boolean;
  allowReplace?: boolean;
  activeIndex: number;
  totalMatches: number;
  focusTrigger: number;
  onQueryChange: (nextQuery: string) => void;
  onReplacementChange: (nextReplacement: string) => void;
  onToggleReplace: () => void;
  onStepMatch: (delta: 1 | -1) => void;
  onReplaceCurrent: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

export function DocumentSearchBar({
  query,
  replacement,
  showReplace,
  allowReplace = true,
  activeIndex,
  totalMatches,
  focusTrigger,
  onQueryChange,
  onReplacementChange,
  onToggleReplace,
  onStepMatch,
  onReplaceCurrent,
  onReplaceAll,
  onClose,
}: DocumentSearchBarProps) {
  const queryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const input = queryInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusTrigger]);

  const handleQueryKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (totalMatches > 0) {
        onStepMatch(e.shiftKey ? -1 : 1);
      }
    }
  };

  const handleReplaceKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (totalMatches > 0) {
        onReplaceCurrent();
      }
    }
  };

  const counterText =
    query.length === 0
      ? ''
      : totalMatches === 0
        ? translate('documentSearchBar.0Matches')
        : `${activeIndex + 1} / ${totalMatches}`;

  return (
    <div className="doc-search-bar" role="search" aria-label={translate('documentSearchBar.documentSearch')}>
      <div className="doc-search-row">
        {allowReplace && (
          <button
            type="button"
            className="sm-icon-btn doc-search-toggle-btn"
            title={showReplace ? translate('documentSearchBar.hideReplace') : translate('documentSearchBar.showReplace')}
            aria-label={showReplace ? translate('documentSearchBar.hideReplace') : translate('documentSearchBar.showReplace')}
            aria-expanded={showReplace}
            onClick={onToggleReplace}
          >
            {showReplace ? <CaretDown size={13} weight="bold" /> : <CaretRight size={13} weight="bold" />}
          </button>
        )}

        <input
          ref={queryInputRef}
          type="text"
          className="doc-search-input"
          placeholder={translate('documentSearchBar.searchInDocument')}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleQueryKeyDown}
          aria-label={translate('documentSearchBar.searchInDocument2')}
        />

        {counterText && (
          <span
            className={`doc-search-count ${totalMatches === 0 ? 'is-empty' : ''}`}
            aria-live="polite"
          >
            {counterText}
          </span>
        )}

        <button
          type="button"
          className="sm-icon-btn doc-search-nav-btn"
          title={translate('documentSearchBar.previousMatchShiftEnter')}
          aria-label={translate('documentSearchBar.previousMatch')}
          disabled={totalMatches === 0}
          onClick={() => onStepMatch(-1)}
        >
          <ArrowUp size={14} weight="regular" />
        </button>
        <button
          type="button"
          className="sm-icon-btn doc-search-nav-btn"
          title={translate('documentSearchBar.nextMatchEnter')}
          aria-label={translate('documentSearchBar.nextMatch')}
          disabled={totalMatches === 0}
          onClick={() => onStepMatch(1)}
        >
          <ArrowDown size={14} weight="regular" />
        </button>
        <button
          type="button"
          className="sm-icon-btn doc-search-nav-btn"
          title={translate('aiPromptBar.closeEsc')}
          aria-label={translate('documentSearchBar.closeDocumentSearch')}
          onClick={onClose}
        >
          <X size={14} weight="regular" />
        </button>
      </div>

      {allowReplace && showReplace && (
        <div className="doc-search-row doc-replace-row">
          <span className="doc-replace-spacer" aria-hidden="true" />
          <input
            type="text"
            className="doc-search-input"
            placeholder={translate('documentSearchBar.replaceWith')}
            value={replacement}
            onChange={(e) => onReplacementChange(e.target.value)}
            onKeyDown={handleReplaceKeyDown}
            aria-label={translate('documentSearchBar.replaceWith2')}
          />
          <button
            type="button"
            className="btn doc-replace-btn"
            disabled={totalMatches === 0}
            onClick={onReplaceCurrent}
          >
            {translate('aiPromptBar.replace')}
          </button>
          <button
            type="button"
            className="btn doc-replace-btn"
            disabled={totalMatches === 0}
            onClick={onReplaceAll}
          >
            {translate('documentSearchBar.replaceAll')}
          </button>
        </div>
      )}
    </div>
  );
}
