import { ArrowDown, ArrowUp, ArrowsClockwise, MagnifyingGlass, PencilSimple, Plus, X } from '@phosphor-icons/react';
import {
  memo, useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState,
  type MouseEvent,
} from 'react';
import { ApiError, getCards, readFile, type CardFile, type CardsResponse } from '../api';
import { useI18n } from '../i18n/I18nProvider';
import { filterCards, loadCardsSort, saveCardsSort, sortCards, type CardsSort } from '../lib/cards';
import { stripExcalidrawExtension } from '../lib/excalidraw';
import { resolveImageSrc } from '../lib/markdown-image';
import { lexCardExcerpt, parseReadingDocument } from '../lib/reading-mode';
import { getBaseName } from '../lib/storage';
import { samePath } from '../lib/path-normalize';
import { FileTypeIcon } from './FileTypeIcon';
import { readingMarkdown, type ReadingMarkdownOptions } from './ReadingMarkdown';
import './CardsView.css';

export interface CardsViewSnapshot {
  scrollTop: number;
  expandedPath: string | null;
}

export interface CardsRenamedFile {
  oldPath: string;
  newPath: string;
  nonce: number;
}

interface CardsViewProps {
  folderPath: string;
  refreshNonce: number;
  restoredView?: CardsViewSnapshot;
  onRememberView?: (snapshot: CardsViewSnapshot) => void;
  rootKey?: string;
  knownFiles?: readonly string[];
  excalidrawVersions: Record<string, string>;
  onOpenFile: (path: string) => void;
  onCreateDocument: (folderPath: string) => void;
  onRenameFile?: (path: string) => void;
  renamedFile?: CardsRenamedFile | null;
  onMissingFolder: (folderPath: string) => void;
  onUnauthorized: () => void;
  onOpenImage: NonNullable<ReadingMarkdownOptions['onOpenImage']>;
  onOpenLink: (filePath: string, href: string) => void;
  onOpenWikiLink: (target: string) => void;
}

type CardMarkdownOptions = Omit<ReadingMarkdownOptions, 'links' | 'onOpenAnchor'>;
type CardsLoad = {
  status: 'loading' | 'ready' | 'missing' | 'error';
  response?: CardsResponse;
};

const sortLabels = {
  mtime: 'cards.sortMtime',
  created: 'cards.sortCreated',
  title: 'cards.sortTitle',
  words: 'cards.sortWords',
} as const;

const CLICK_DELAY_MS = 220;
const MASONRY_MIN_COLUMN_WIDTH = 245;
const MASONRY_GAP = 14;

function computeColumnCount(width: number): number {
  if (width <= 0) return 1;
  return Math.max(1, Math.floor((width + MASONRY_GAP) / (MASONRY_MIN_COLUMN_WIDTH + MASONRY_GAP)));
}

function estimateCardWeight(card: CardFile): number {
  const titleLines = Math.max(1, Math.ceil(card.title.length / 26));
  const excerptLines = card.excerpt ? Math.min(8, Math.max(1, card.excerpt.split('\n').length)) : 0;
  return (card.firstImage ? 150 : 0) + titleLines * 22 + excerptLines * 20 + 48;
}

function distributeMasonryColumns(cards: CardFile[], columnCount: number): CardFile[][] {
  const columns: CardFile[][] = Array.from({ length: columnCount }, () => []);
  const heights = new Array<number>(columnCount).fill(0);
  for (const card of cards) {
    let shortest = 0;
    for (let i = 1; i < columnCount; i++) {
      if (heights[i] < heights[shortest]) shortest = i;
    }
    columns[shortest].push(card);
    heights[shortest] += estimateCardWeight(card);
  }
  return columns;
}

function canActivateCard(event: MouseEvent<HTMLElement>) {
  return event.target instanceof Element &&
    !event.target.closest('a, button, input, select, textarea, [role="button"], [contenteditable="true"]');
}

function openAnchor(container: HTMLElement | null, hash: string) {
  let target: string;
  try {
    target = decodeURIComponent(hash);
  } catch {
    return;
  }
  const headings = container?.querySelectorAll<HTMLElement>('[data-reading-anchor]');
  Array.from(headings ?? []).find((heading) => heading.dataset.readingAnchor === target)
    ?.scrollIntoView({ block: 'nearest' });
}

function CardImage({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : (
    <img className="cards-thumbnail" src={src} alt="" loading="lazy" decoding="async"
      onError={() => setFailed(true)} />
  );
}

const CardExcerpt = memo(function CardExcerpt({
  card,
  refreshGeneration,
  knownFiles,
  excalidrawVersions,
  onOpenImage,
  onOpenLink,
  onOpenWikiLink,
}: {
  card: CardFile;
  refreshGeneration: number;
  knownFiles?: readonly string[];
  excalidrawVersions: Record<string, string>;
  onOpenImage: NonNullable<ReadingMarkdownOptions['onOpenImage']>;
  onOpenLink: (filePath: string, href: string) => void;
  onOpenWikiLink: (target: string) => void;
}) {
  const { tokens, links } = useMemo(() => {
    const excerpt = lexCardExcerpt(card.excerpt);
    const [first, ...rest] = excerpt.tokens;
    const tokens = first?.type === 'heading' && first.depth === 1 && first.text === card.title
      ? rest
      : excerpt.tokens;
    return { tokens, links: excerpt.links };
  }, [card.excerpt, card.title]);
  const excerptRef = useRef<HTMLDivElement>(null);
  const target = card.firstImage?.trim().replace(/^<|>$/g, '').trim();
  const image = target && !/^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(target.replace(/[\u0000-\u0020]/g, ''))
    ? resolveImageSrc(target, card.path, excalidrawVersions, {
        isWikiEmbed: true,
        knownFiles,
      })
    : null;
  const markdownOptions = useMemo<ReadingMarkdownOptions>(() => ({
    filePath: card.path,
    blockExternalImages: true,
    disableImages: true,
    excalidrawVersions,
    onOpenImage,
    onOpenWikiLink,
    onOpenLink: (href) => onOpenLink(card.path, href),
    links,
    onOpenAnchor: (hash) => openAnchor(excerptRef.current, hash),
  }), [card.path, excalidrawVersions, links, onOpenImage, onOpenLink, onOpenWikiLink]);
  const sketchName = image?.isExcalidrawJson
    ? getBaseName(image.resolvedPath || target || '')
    : '';
  return (
    <>
      {image?.isExcalidrawJson ? (
        <div className="cards-sketch-placeholder" aria-label={sketchName}>
          <FileTypeIcon fileName={sketchName || 'skiss.excalidraw'} size={18} />
          <span className="cards-sketch-placeholder-name">
            {stripExcalidrawExtension(sketchName) || sketchName}
          </span>
        </div>
      ) : image ? (
        <CardImage key={`${image.src}:${card.mtime}:${refreshGeneration}`} src={image.src} />
      ) : null}
      <h2 className="cards-title">{card.title}</h2>
      {tokens.length > 0 && (
        <div className="cards-markdown cards-excerpt" ref={excerptRef}>
          {readingMarkdown(tokens, markdownOptions)}
        </div>
      )}
    </>
  );
});

function ExpandedDocument({ path, revision, options, onMissing, onUnauthorized }: {
  path: string;
  revision: CardsResponse;
  options: CardMarkdownOptions;
  onMissing: () => void;
  onUnauthorized: () => void;
}) {
  const { t } = useI18n();
  const [load, setLoad] = useState<{ content?: string; error?: boolean }>({});
  const [retry, setRetry] = useState(0);
  const documentRef = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onMissing, onUnauthorized });

  useLayoutEffect(() => {
    callbacks.current = { onMissing, onUnauthorized };
  }, [onMissing, onUnauthorized]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    setLoad((current) => ({ content: current.content }));
    void readFile(path, controller.signal).then(({ content }) => {
      if (!controller.signal.aborted) setLoad({ content });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 404) {
        callbacks.current.onMissing();
        return;
      }
      if (error instanceof ApiError && error.status === 401) callbacks.current.onUnauthorized();
      setLoad((current) => ({ ...current, error: true }));
    });
    return () => controller.abort();
  }, [path, retry, revision]);

  const parsed = useMemo(() => load.content === undefined ? null : parseReadingDocument(load.content), [load.content]);
  const markdownOptions = parsed && {
    ...options, links: parsed.links,
    onOpenAnchor: (hash: string) => openAnchor(documentRef.current, hash),
  };

  return (
    <div className="cards-markdown cards-full-document" ref={documentRef}>
      {load.error ? (
        <div className="cards-status" role="alert">
          <span>{t('cards.documentError')}</span>
          <button type="button" onClick={() => setRetry((n) => n + 1)}>{t('cards.retry')}</button>
        </div>
      ) : !parsed && <p role="status">{t('cards.documentLoading')}</p>}
      {parsed && markdownOptions && (
        <>
          {readingMarkdown(parsed.intro, markdownOptions)}
          {parsed.sections.map(({ id, heading, body }) => (
            <section key={id}>{readingMarkdown([heading, ...body], markdownOptions)}</section>
          ))}
        </>
      )}
    </div>
  );
}

export function CardsView(props: CardsViewProps) {
  return <CardsFolder key={props.folderPath} {...props} />;
}

function CardsFolder({
  folderPath, refreshNonce, restoredView, onRememberView,
  rootKey, knownFiles, excalidrawVersions, onOpenFile, onCreateDocument,
  onRenameFile, renamedFile,
  onMissingFolder, onUnauthorized, onOpenImage, onOpenLink, onOpenWikiLink,
}: CardsViewProps) {
  const { t } = useI18n();
  const [load, setLoad] = useState<CardsLoad>({ status: 'loading' });
  const [manualRefresh, setManualRefresh] = useState(0);
  const [sort, setSort] = useState(loadCardsSort);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [expandedPath, setExpandedPath] = useState(restoredView?.expandedPath ?? null);
  const [columnCount, setColumnCount] = useState(3);
  const requestEpochRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridHostRef = useRef<HTMLDivElement>(null);
  const scrollTopRef = useRef(restoredView?.scrollTop ?? 0);
  const snapshotRef = useRef({ onRememberView, expandedPath });
  const clickTimerRef = useRef<number | undefined>(undefined);
  const openerRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const lastHandledRenameNonceRef = useRef<number | null>(renamedFile?.nonce ?? null);
  const callbacks = useRef({ onMissingFolder, onUnauthorized, onOpenImage, onOpenLink, onOpenWikiLink });

  useLayoutEffect(() => {
    callbacks.current = { onMissingFolder, onUnauthorized, onOpenImage, onOpenLink, onOpenWikiLink };
  }, [onMissingFolder, onUnauthorized, onOpenImage, onOpenLink, onOpenWikiLink]);

  const stableOpenImage = useCallback<NonNullable<ReadingMarkdownOptions['onOpenImage']>>(
    (src, alt) => callbacks.current.onOpenImage(src, alt),
    [],
  );
  const stableOpenLink = useCallback((filePath: string, href: string) => {
    callbacks.current.onOpenLink(filePath, href);
  }, []);
  const stableOpenWikiLink = useCallback((target: string) => {
    callbacks.current.onOpenWikiLink(target);
  }, []);

  useLayoutEffect(() => {
    snapshotRef.current = { onRememberView, expandedPath };
  }, [onRememberView, expandedPath]);

  useLayoutEffect(() => () => {
    snapshotRef.current.onRememberView?.({
      scrollTop: scrollTopRef.current,
      expandedPath: snapshotRef.current.expandedPath,
    });
  }, []);

  const cancelClick = useCallback(() => window.clearTimeout(clickTimerRef.current), []);
  const closeCard = useCallback(() => {
    cancelClick();
    setExpandedPath(null);
  }, [cancelClick]);
  const refresh = () => setManualRefresh((n) => n + 1);

  useLayoutEffect(() => {
    if (!renamedFile || renamedFile.nonce === lastHandledRenameNonceRef.current) return;
    lastHandledRenameNonceRef.current = renamedFile.nonce;
    if (renamedFile.oldPath === renamedFile.newPath) return;
    if (!samePath(snapshotRef.current.expandedPath, renamedFile.oldPath)) return;
    requestEpochRef.current += 1;
    snapshotRef.current.expandedPath = renamedFile.newPath;
    setExpandedPath(renamedFile.newPath);
    setLoad((current) => {
      if (!current.response) return current;
      let changed = false;
      const files = current.response.files.map((card) => {
        if (!samePath(card.path, renamedFile.oldPath)) return card;
        changed = true;
        return {
          ...card,
          path: renamedFile.newPath,
          name: getBaseName(renamedFile.newPath),
        };
      });
      return changed
        ? { ...current, response: { ...current.response, files } }
        : current;
    });
  }, [renamedFile]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const epoch = ++requestEpochRef.current;
    const isCurrent = () => !controller.signal.aborted && requestEpochRef.current === epoch;
    setLoad((current) => ({ ...current, status: 'loading' }));

    void getCards(folderPath, controller.signal).then((response) => {
      if (!isCurrent()) return;
      if (!samePath(response.folderPath, folderPath)) {
        setLoad((current) => ({ ...current, status: 'error' }));
        return;
      }
      setLoad({ response, status: 'ready' });
      setExpandedPath((path) => response.files.find((card) => samePath(card.path, path))?.path ?? null);
    }, (error: unknown) => {
      if (!isCurrent()) return;
      if (error instanceof ApiError && error.status === 401) callbacks.current.onUnauthorized();
      if (error instanceof ApiError && (error.status === 404 || error.code === 'not_a_directory')) {
        closeCard();
        setLoad({ status: 'missing' });
        callbacks.current.onMissingFolder(folderPath);
      } else {
        setLoad((current) => ({ ...current, status: 'error' }));
      }
    });
    return () => controller.abort();
  }, [folderPath, refreshNonce, manualRefresh, closeCard]);

  const { response, status } = load;
  const refreshGeneration = refreshNonce + manualRefresh;
  const cards = useMemo(() => sortCards(filterCards(response?.files ?? [], deferredQuery), sort), [response, deferredQuery, sort]);
  const cardColumns = useMemo(() => distributeMasonryColumns(cards, columnCount), [cards, columnCount]);
  const expandedCard = response?.files.find((card) => samePath(card.path, expandedPath));
  const dialogOpen = Boolean(expandedCard);
  useLayoutEffect(() => {
    if (response && scrollRef.current) scrollRef.current.scrollTop = scrollTopRef.current;
  }, [response]);

  useLayoutEffect(() => {
    const host = gridHostRef.current;
    if (!host) return;
    const updateColumns = (width: number) => {
      const next = computeColumnCount(width);
      setColumnCount((prev) => (prev === next ? prev : next));
    };
    updateColumns(host.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) updateColumns(entry.contentRect.width);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [response !== undefined]);

  useLayoutEffect(() => {
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('.modal-backdrop')) return;
      cancelClick();
      if (!dialogOpen) return;
      event.preventDefault();
      closeCard();
    }
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onEscape);
      cancelClick();
    };
  }, [dialogOpen, cancelClick, closeCard]);

  useLayoutEffect(() => {
    if (dialogOpen) {
      dialogRef.current?.focus({ preventScroll: true });
    } else if (openerRef.current) {
      (openerRef.current.isConnected ? openerRef.current : filterRef.current)?.focus({ preventScroll: true });
      openerRef.current = null;
    }
  }, [dialogOpen]);

  function changeSort(next: CardsSort) {
    setSort(next);
    saveCardsSort(next);
  }

  function expandCard(path: string, opener: HTMLElement) {
    openerRef.current = opener;
    setExpandedPath(path);
  }

  function scheduleClick(event: MouseEvent<HTMLElement>, action: () => void) {
    if (event.detail > 1 || !canActivateCard(event) || window.getSelection()?.toString()) return;
    cancelClick();
    const card = event.currentTarget;
    clickTimerRef.current = window.setTimeout(() => {
      if (card.isConnected && !window.getSelection()?.toString()) action();
    }, CLICK_DELAY_MS);
  }

  function openOnDoubleClick(event: MouseEvent<HTMLElement>, path: string) {
    cancelClick();
    // A native double-click can select the word underneath it.
    if (canActivateCard(event)) onOpenFile(path);
  }

  function markdownOptions(path: string): CardMarkdownOptions {
    return {
      filePath: path, rootKey, knownFiles, blockExternalImages: true, excalidrawVersions, onOpenImage, onOpenWikiLink,
      onOpenLink: (href) => onOpenLink(path, href),
    };
  }

  const DirectionIcon = sort.direction === 'asc' ? ArrowUp : ArrowDown;
  const directionLabel = t(sort.direction === 'asc' ? 'cards.ascending' : 'cards.descending');

  return (
    <section className="cards-view" aria-label={t('desktopTabBar.cardsView')}>
      <header className="cards-toolbar" inert={dialogOpen}>
        <h1 className="cards-folder-title" title={folderPath}>{getBaseName(folderPath)}</h1>
        <div className="cards-controls">
          <select aria-label={t('cards.sort')} value={sort.mode} onChange={(event) => {
            const mode = event.target.value as CardsSort['mode'];
            changeSort({ mode, direction: mode === 'title' ? 'asc' : 'desc' });
          }}>
            {Object.entries(sortLabels).map(([mode, label]) => <option key={mode} value={mode}>{t(label)}</option>)}
          </select>
          <button type="button" title={directionLabel} aria-label={directionLabel}
            onClick={() => changeSort({ ...sort, direction: sort.direction === 'asc' ? 'desc' : 'asc' })}>
            <DirectionIcon size={16} aria-hidden="true" />
          </button>
          <div className="cards-filter">
            <MagnifyingGlass size={15} aria-hidden="true" />
            <input ref={filterRef} type="text" value={query} aria-label={t('cards.filter')}
              placeholder={t('cards.filter')} onChange={(event) => { cancelClick(); setQuery(event.target.value); }} />
            {query && (
              <button type="button" aria-label={t('cards.clearFilter')} title={t('cards.clearFilter')}
                onClick={() => { setQuery(''); filterRef.current?.focus(); }}>
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <button type="button" aria-label={t('cards.refresh')} title={t('cards.refresh')}
            disabled={status === 'loading'} onClick={refresh}>
            <ArrowsClockwise size={17} className={status === 'loading' ? 'cards-spinning' : undefined} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="cards-scroll" ref={scrollRef} inert={dialogOpen} aria-busy={status === 'loading'}
        onScroll={(event) => {
          if (response) scrollTopRef.current = event.currentTarget.scrollTop;
        }}>
        {status === 'loading' && !response && <div className="cards-status" role="status">{t('cards.loading')}</div>}
        {status === 'missing' && <div className="cards-status" role="status">{t('cards.missingFolder')}</div>}
        {status === 'error' && (
          <div className="cards-status" role="alert">
            <span>{t('cards.loadError')}</span>
            <button type="button" onClick={refresh}>{t('cards.retry')}</button>
          </div>
        )}
        {response && (
          <>
            {response.truncated && <p className="cards-limited">{t('cards.limitedResults')}</p>}
            <div ref={gridHostRef}>
              {cards.length > 0 ? (
                <div className="cards-grid">
                  {cardColumns.map((column, colIndex) => (
                    <div key={colIndex} className="cards-column">
                      {column.map((card) => (
                        <article key={card.path} className="cards-card" tabIndex={0} aria-label={card.title}
                          onClick={(event) => {
                            const opener = event.currentTarget;
                            scheduleClick(event, () => expandCard(card.path, opener));
                          }}
                          onDoubleClick={(event) => openOnDoubleClick(event, card.path)}
                          onKeyDown={(event) => {
                            if (event.currentTarget !== event.target || event.key !== 'Enter') return;
                            event.preventDefault();
                            cancelClick();
                            if (event.ctrlKey || event.metaKey) onOpenFile(card.path);
                            else expandCard(card.path, event.currentTarget);
                          }}>
                          <CardExcerpt card={card} refreshGeneration={refreshGeneration}
                            knownFiles={knownFiles} excalidrawVersions={excalidrawVersions}
                            onOpenImage={stableOpenImage}
                            onOpenLink={stableOpenLink} onOpenWikiLink={stableOpenWikiLink} />
                        </article>
                      ))}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="cards-empty" role="status">
                  {t(response.files.length === 0 ? 'cards.emptyFolder' : 'cards.emptyFilter')}
                </p>
              )}
            </div>
            <button type="button" className="cards-add" aria-label={t('cards.createDocument')}
              title={t('cards.createDocument')} onClick={() => onCreateDocument(folderPath)}>
              <Plus size={21} aria-hidden="true" />
            </button>
          </>
        )}
      </div>

      {expandedCard && response && (
        <div className="cards-backdrop" onClick={(event) => { if (event.target === event.currentTarget) closeCard(); }}>
          <article className="cards-expanded" role="dialog" aria-modal="true" aria-label={expandedCard.title}
            tabIndex={-1} ref={dialogRef}
            onClick={(event) => scheduleClick(event, closeCard)}
            onDoubleClick={(event) => openOnDoubleClick(event, expandedCard.path)}
            onKeyDown={(event) => {
              if (event.key === 'Tab') {
                const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
                  'a[href], button:not([disabled])',
                ));
                const first = controls[0];
                const last = controls.at(-1);
                const boundary = event.shiftKey ? first : last;
                if (event.target === boundary || event.target === event.currentTarget) {
                  event.preventDefault();
                  (event.shiftKey ? last : first)?.focus();
                }
              } else if (event.target === event.currentTarget && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                cancelClick();
                onOpenFile(expandedCard.path);
              }
            }}>
            <header className="cards-expanded-header">
              <strong>{expandedCard.title}</strong>
              <div className="cards-expanded-actions">
                {onRenameFile && (
                  <button
                    type="button"
                    aria-label={t('cards.renameFile')}
                    title={t('cards.renameFile')}
                    onClick={() => {
                      cancelClick();
                      onRenameFile(expandedCard.path);
                    }}
                  >
                    <PencilSimple size={18} aria-hidden="true" />
                  </button>
                )}
                <button type="button" aria-label={t('cards.closeCard')} title={t('cards.closeCard')} onClick={closeCard}>
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </header>
            <ExpandedDocument path={expandedCard.path} revision={response}
              options={markdownOptions(expandedCard.path)} onUnauthorized={onUnauthorized}
              onMissing={() => { closeCard(); refresh(); }} />
          </article>
        </div>
      )}
    </section>
  );
}
