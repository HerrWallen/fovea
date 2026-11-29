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
        ? '0 träffar'
        : `${activeIndex + 1} / ${totalMatches}`;

  return (
    <div className="doc-search-bar" role="search" aria-label="Dokumentsök">
      <div className="doc-search-row">
        {allowReplace && (
          <button
            type="button"
            className="sm-icon-btn doc-search-toggle-btn"
            title={showReplace ? 'Dölj Ersätt' : 'Visa Ersätt'}
            aria-label={showReplace ? 'Dölj Ersätt' : 'Visa Ersätt'}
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
          placeholder="Sök i dokumentet…"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={handleQueryKeyDown}
          aria-label="Sök i dokumentet"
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
          title="Föregående träff (Skift+Enter)"
          aria-label="Föregående träff"
          disabled={totalMatches === 0}
          onClick={() => onStepMatch(-1)}
        >
          <ArrowUp size={14} weight="regular" />
        </button>
        <button
          type="button"
          className="sm-icon-btn doc-search-nav-btn"
          title="Nästa träff (Enter)"
          aria-label="Nästa träff"
          disabled={totalMatches === 0}
          onClick={() => onStepMatch(1)}
        >
          <ArrowDown size={14} weight="regular" />
        </button>
        <button
          type="button"
          className="sm-icon-btn doc-search-nav-btn"
          title="Stäng (Esc)"
          aria-label="Stäng dokumentsök"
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
            placeholder="Ersätt med…"
            value={replacement}
            onChange={(e) => onReplacementChange(e.target.value)}
            onKeyDown={handleReplaceKeyDown}
            aria-label="Ersätt med"
          />
          <button
            type="button"
            className="btn doc-replace-btn"
            disabled={totalMatches === 0}
            onClick={onReplaceCurrent}
          >
            Ersätt
          </button>
          <button
            type="button"
            className="btn doc-replace-btn"
            disabled={totalMatches === 0}
            onClick={onReplaceAll}
          >
            Ersätt alla
          </button>
        </div>
      )}
    </div>
  );
}
