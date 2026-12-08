import { BookOpen, CaretRight } from '@phosphor-icons/react';
import { useId, useMemo, useRef, useState } from 'react';
import { translate } from '../i18n/translations';
import { containsReadingAnchor, hasReadingToken, parseReadingDocument, readingHeadingId } from '../lib/reading-mode';
import type { LineWidthMode } from '../lib/storage';
import { readingMarkdown, type ReadingMarkdownOptions } from './ReadingMarkdown';
import './ReadingModeView.css';

const behaviorKey = 'fovea.reading.freeSections';

export function ReadingModeButton({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const label = translate('readingMode.label');
  return (
    <button type="button" className={`sm-icon-btn ${active ? 'active' : ''}`}
      title={`${label} (${/mac/i.test(typeof navigator !== 'undefined' ? navigator.platform ?? '' : '') ? '⌘E' : 'Ctrl+E'})`} aria-label={label} aria-pressed={active}
      aria-keyshortcuts="Meta+E Control+E" onClick={onToggle}>
      <BookOpen size={16} weight={active ? 'duotone' : 'regular'} />
    </button>
  );
}

interface ReadingModeViewProps extends Omit<ReadingMarkdownOptions, 'onOpenAnchor' | 'links'> {
  content: string;
  lineWidth: LineWidthMode;
}

export function ReadingModeView({ content, lineWidth, ...options }: ReadingModeViewProps) {
  const { intro, sections, links } = useMemo(() => parseReadingDocument(content), [content]);
  const articleRef = useRef<HTMLElement>(null);
  const headingPrefix = useId();
  const [free, setFree] = useState(() => {
    try {
      return localStorage.getItem(behaviorKey) === 'true';
    } catch {
      return false;
    }
  });
  // Null follows the document's first section until the reader makes a choice.
  const [selection, setSelection] = useState<Set<string> | null>(null);
  const expanded = selection ?? new Set(sections.slice(0, 1).map(({ id }) => id));

  function changeBehavior(next: boolean) {
    if (free === next) return;
    if (!next) {
      setSelection(new Set(sections.filter(({ id }) => expanded.has(id)).slice(0, 1).map(({ id }) => id)));
    }
    setFree(next);
    try {
      localStorage.setItem(behaviorKey, String(next));
    } catch {
      // Ignore storage errors in restricted browser contexts.
    }
  }

  function toggleSection(id: string) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else {
      if (!free) next.clear();
      next.add(id);
    }
    setSelection(next);
  }

  function onOpenAnchor(hash: string) {
    let target: string;
    try {
      target = decodeURIComponent(hash);
    } catch {
      return;
    }
    const section = sections.find(({ heading, body }) =>
      readingHeadingId(heading) === target ||
      containsReadingAnchor(body, target),
    );
    if (section && !expanded.has(section.id)) toggleSection(section.id);
    requestAnimationFrame(() => {
      const headings = articleRef.current?.querySelectorAll<HTMLElement>('[data-reading-anchor]');
      Array.from(headings ?? []).find((heading) => heading.dataset.readingAnchor === target)?.scrollIntoView();
    });
  }

  const markdownOptions = { ...options, onOpenAnchor, links };
  return (
    <div className="reading-scroll">
      <article ref={articleRef} className={`reading-document reading-width-${lineWidth}`} aria-label={translate('readingMode.label')}>
        {sections.length > 0 && (
          <div className="reading-controls">
            <div className="width-segmented" role="group" aria-label={translate('readingMode.sectionBehavior')}>
              <button type="button" className={`width-seg-btn ${free ? '' : 'active'}`}
                aria-pressed={!free} onClick={() => changeBehavior(false)}>
                {translate('readingMode.oneAtATime')}
              </button>
              <button type="button" className={`width-seg-btn ${free ? 'active' : ''}`}
                aria-pressed={free} onClick={() => changeBehavior(true)}>
                {translate('readingMode.freeSections')}
              </button>
            </div>
            <button type="button" className="btn" onClick={() => setSelection(new Set(sections.map(({ id }) => id)))}>
              {translate('readingMode.expandAll')}
            </button>
            <button type="button" className="btn" onClick={() => setSelection(new Set())}>
              {translate('readingMode.collapseAll')}
            </button>
          </div>
        )}
        {readingMarkdown(intro, markdownOptions)}
        {sections.map(({ id, heading, body }, index) => {
          const open = expanded.has(id);
          const Heading = `h${heading.depth}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
          const interactiveHeading = hasReadingToken(heading.tokens, ({ type }) =>
            type === 'link' || type === 'wikiLink' || type === 'image',
          );
          const titleId = `${headingPrefix}-${index}`;
          return (
            <section key={id} className="reading-section">
              <Heading className="reading-section-heading" data-reading-anchor={readingHeadingId(heading)}>
                {interactiveHeading ? (
                  <span className="reading-heading-with-links">
                    <button type="button" className="reading-section-toggle" aria-expanded={open}
                      aria-labelledby={titleId} onClick={() => toggleSection(id)}>
                      <CaretRight size={14} aria-hidden="true" />
                    </button>
                    <span id={titleId}>{readingMarkdown(heading.tokens, markdownOptions)}</span>
                  </span>
                ) : (
                  <button type="button" className="reading-section-toggle" aria-expanded={open} onClick={() => toggleSection(id)}>
                    <CaretRight size={14} aria-hidden="true" />
                    <span>{readingMarkdown(heading.tokens, markdownOptions, true)}</span>
                  </button>
                )}
              </Heading>
              {open && <div className="reading-section-body">{readingMarkdown(body, markdownOptions)}</div>}
            </section>
          );
        })}
      </article>
    </div>
  );
}
