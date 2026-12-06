import { translate } from '../i18n/translations';
import { useEffect, useMemo, useState } from 'react';
import {
  buildDefaultChoices,
  computeTextDiff,
  DiffHunk,
  HunkChoice,
  mergeHunks,
} from '../lib/text-diff';

interface ConflictCompareViewProps {
  fileName: string;
  mineContent: string;
  diskContent: string;
  diskChangedAgain: boolean;
  busy: boolean;
  error: string | null;
  onRefreshDisk: () => void;
  onApply: (mergedContent: string) => void;
  onCancel: () => void;
}

const CONTEXT_LINES = 2;

function getHunkLabel(hunk: DiffHunk): string {
  if (hunk.kind === 'added-on-disk') {
    return translate('comparison.addedOnDiskLine', { value1: hunk.diskStartLine });
  }
  if (hunk.kind === 'added-locally') {
    return translate('comparison.addedByYouLine', { value1: hunk.mineStartLine });
  }
  return translate('comparison.changedBlockLine', { value1: hunk.mineStartLine });
}

export function ConflictCompareView({
  fileName,
  mineContent,
  diskContent,
  diskChangedAgain,
  busy,
  error,
  onRefreshDisk,
  onApply,
  onCancel,
}: ConflictCompareViewProps) {
  const diff = useMemo(
    () => computeTextDiff(mineContent, diskContent),
    [mineContent, diskContent],
  );
  const [choices, setChoices] = useState<Record<string, HunkChoice>>(() =>
    buildDefaultChoices(diff),
  );
  const [expandedEquals, setExpandedEquals] = useState<Set<number>>(() => new Set());

  useEffect(() => {
    setChoices(buildDefaultChoices(diff));
    setExpandedEquals(new Set());
  }, [diff]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  const setHunkChoice = (hunkId: string, choice: HunkChoice) => {
    setChoices((prev) => ({ ...prev, [hunkId]: choice }));
  };

  const toggleExpandedEqual = (segmentIdx: number) => {
    setExpandedEquals((prev) => {
      const next = new Set(prev);
      if (next.has(segmentIdx)) {
        next.delete(segmentIdx);
      } else {
        next.add(segmentIdx);
      }
      return next;
    });
  };

  const hunkCount = diff.hunks.length;

  return (
    <section className="compare-view" aria-label={translate('comparison.comparisonViewFor', { value1: fileName })}>
      <header className="compare-header">
        <div className="compare-title-group">
          <h2 className="compare-title">{translate('comparison.comparisonView')}</h2>
          <span className="compare-badge">
            {hunkCount === 1 ? translate('comparison.1ChangedBlock') : translate('comparison.changedBlocks', { value1: hunkCount })}
          </span>
        </div>
        <div className="compare-actions">
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            {translate('workspace.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => onApply(mergeHunks(diff, choices))}
          >
            {busy ? translate('comparison.saving') : translate('comparison.applySelections')}
          </button>
        </div>
      </header>

      {diskChangedAgain && (
        <div className="compare-stale-bar" role="status">
          <span>{translate('comparison.theFileChangedOnDiskAgain')}</span>
          <button
            type="button"
            className="btn"
            onClick={onRefreshDisk}
            disabled={busy}
          >
            {translate('comparison.refreshComparison')}
          </button>
        </div>
      )}

      {error && <div className="error-inline">{error}</div>}

      <div className="compare-scroll">
        {diff.segments.map((segment, segIdx) => {
          if (segment.type === 'equal') {
            const total = segment.lines.length;
            const isFirst = segIdx === 0;
            const isLast = segIdx === diff.segments.length - 1;
            const isExpanded = expandedEquals.has(segIdx);

            if (isExpanded) {
              return (
                <div key={`eq-${segIdx}`} className="compare-context-block">
                  {segment.lines.map((line, i) => (
                    <div key={i} className="compare-context-line">
                      <span className="compare-line-no">{segment.mineStartLine + i}</span>
                      <span className="compare-line-text">{line || ' '}</span>
                    </div>
                  ))}
                </div>
              );
            }

            let topLines: Array<{ line: string; no: number }> = [];
            let hiddenCount = 0;
            let bottomLines: Array<{ line: string; no: number }> = [];

            if (isFirst && isLast) {
              hiddenCount = total;
            } else if (isFirst) {
              if (total <= CONTEXT_LINES) {
                bottomLines = segment.lines.map((line, i) => ({
                  line,
                  no: segment.mineStartLine + i,
                }));
              } else {
                hiddenCount = total - CONTEXT_LINES;
                bottomLines = segment.lines.slice(-CONTEXT_LINES).map((line, i) => ({
                  line,
                  no: segment.mineStartLine + hiddenCount + i,
                }));
              }
            } else if (isLast) {
              if (total <= CONTEXT_LINES) {
                topLines = segment.lines.map((line, i) => ({
                  line,
                  no: segment.mineStartLine + i,
                }));
              } else {
                topLines = segment.lines.slice(0, CONTEXT_LINES).map((line, i) => ({
                  line,
                  no: segment.mineStartLine + i,
                }));
                hiddenCount = total - CONTEXT_LINES;
              }
            } else {
              if (total <= CONTEXT_LINES * 2) {
                topLines = segment.lines.map((line, i) => ({
                  line,
                  no: segment.mineStartLine + i,
                }));
              } else {
                topLines = segment.lines.slice(0, CONTEXT_LINES).map((line, i) => ({
                  line,
                  no: segment.mineStartLine + i,
                }));
                hiddenCount = total - CONTEXT_LINES * 2;
                bottomLines = segment.lines.slice(-CONTEXT_LINES).map((line, i) => ({
                  line,
                  no: segment.mineStartLine + total - CONTEXT_LINES + i,
                }));
              }
            }

            return (
              <div key={`eq-${segIdx}`} className="compare-context-block">
                {topLines.map((item) => (
                  <div key={`t-${item.no}`} className="compare-context-line">
                    <span className="compare-line-no">{item.no}</span>
                    <span className="compare-line-text">{item.line || ' '}</span>
                  </div>
                ))}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    className="compare-collapsed-btn"
                    onClick={() => toggleExpandedEqual(segIdx)}
                  >
                    {hiddenCount === 1
                      ? translate('comparison.1UnchangedLine')
                      : translate('comparison.unchangedLines', { value1: hiddenCount })}
                  </button>
                )}
                {bottomLines.map((item) => (
                  <div key={`b-${item.no}`} className="compare-context-line">
                    <span className="compare-line-no">{item.no}</span>
                    <span className="compare-line-text">{item.line || ' '}</span>
                  </div>
                ))}
              </div>
            );
          }

          const { hunk } = segment;
          const choice = choices[hunk.id] ?? hunk.defaultChoice;
          const mineSelected = choice === 'mine' || choice === 'both';
          const diskSelected = choice === 'disk' || choice === 'both';

          return (
            <div key={hunk.id} className="compare-hunk-card">
              <div className="compare-hunk-header">
                <span className="compare-hunk-label">{getHunkLabel(hunk)}</span>
                <div className="compare-hunk-choices" role="group" aria-label={translate('comparison.blockChoices')}>
                  <button
                    type="button"
                    className={`compare-choice-btn${choice === 'mine' ? ' is-active' : ''}`}
                    aria-pressed={choice === 'mine'}
                    disabled={busy}
                    onClick={() => setHunkChoice(hunk.id, 'mine')}
                  >
                    {translate('comparison.keepMine')}
                  </button>
                  <button
                    type="button"
                    className={`compare-choice-btn${choice === 'disk' ? ' is-active' : ''}`}
                    aria-pressed={choice === 'disk'}
                    disabled={busy}
                    onClick={() => setHunkChoice(hunk.id, 'disk')}
                  >
                    {translate('comparison.useDiskVersion')}
                  </button>
                  {hunk.canKeepBoth && (
                    <button
                      type="button"
                      className={`compare-choice-btn${choice === 'both' ? ' is-active' : ''}`}
                      aria-pressed={choice === 'both'}
                      disabled={busy}
                      onClick={() => setHunkChoice(hunk.id, 'both')}
                    >
                      {translate('comparison.keepBoth')}
                    </button>
                  )}
                </div>
              </div>

              <div className="compare-hunk-columns">
                <div
                  className={`compare-side compare-side-mine ${
                    mineSelected ? 'is-selected' : 'is-dimmed'
                  }`}
                >
                  <div className="compare-side-title">{translate('comparison.yourVersion')}</div>
                  {hunk.mineLines.length > 0 ? (
                    <div className="compare-side-lines">
                      {hunk.mineLines.map((line, i) => (
                        <div key={i} className="compare-code-line">
                          <span className="compare-line-no">{hunk.mineStartLine + i}</span>
                          <span className="compare-line-text">{line || ' '}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="compare-empty-side">{translate('comparison.emptyInYourVersion')}</div>
                  )}
                </div>

                <div
                  className={`compare-side compare-side-disk ${
                    diskSelected ? 'is-selected' : 'is-dimmed'
                  }`}
                >
                  <div className="compare-side-title">{translate('comparison.onDisk')}</div>
                  {hunk.diskLines.length > 0 ? (
                    <div className="compare-side-lines">
                      {hunk.diskLines.map((line, i) => (
                        <div key={i} className="compare-code-line">
                          <span className="compare-line-no">{hunk.diskStartLine + i}</span>
                          <span className="compare-line-text">{line || ' '}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="compare-empty-side">{translate('comparison.emptyOnDisk')}</div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
