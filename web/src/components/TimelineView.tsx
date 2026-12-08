import { ArrowsClockwise, CaretLeft, CaretRight, FolderSimple, Triangle } from '@phosphor-icons/react';
import {
  useCallback, useId, useLayoutEffect, useMemo, useRef, useState,
  type PointerEvent, type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ApiError, getTimeline, type TimelineFileItem, type TimelineResponse } from '../api';
import { useI18n } from '../i18n/I18nProvider';
import { lexTimelinePreview } from '../lib/reading-mode';
import { getBaseName } from '../lib/storage';
import { samePath } from '../lib/path-normalize';
import {
  buildTimelinePeriods, changeTimelineResolution, getRecentTimelineFiles, groupTimelineFilesByDate,
  loadTimelineBalance, loadTimelineSelection, saveTimelineBalance, saveTimelineSelection,
  type TimelineBalance, type TimelinePeriod, type TimelineResolution, type TimelineSelection,
} from '../lib/timeline';
import { readingMarkdown } from './ReadingMarkdown';
import './TimelineView.css';

type Translate = ReturnType<typeof useI18n>['t'];

export interface TimelineViewProps {
  folderPath: string;
  tabId?: string | null;
  isActive?: boolean;
  refreshNonce?: number;
  onOpenFile: (filePath: string) => void;
  onMissingFolder?: (folderPath: string) => void;
  onUnauthorized?: () => void;
}

const nextBalance: Record<TimelineBalance, TimelineBalance> = {
  balanced: 'more-top',
  'more-top': 'more-bottom',
  'more-bottom': 'balanced',
};

const balanceLabels = {
  balanced: 'timeline.balanceBalanced',
  'more-top': 'timeline.balanceMoreTop',
  'more-bottom': 'timeline.balanceMoreBottom',
} as const;

const resolutions = ['day', 'week', 'month'] as const;

type HoveredFile = { file: TimelineFileItem; x: number; y: number };
const ignorePreviewAction = () => {};

function TimelinePreview({ hoveredFile, t }: { hoveredFile: HoveredFile; t: Translate }) {
  const { file, x, y } = hoveredFile;
  const panelRef = useRef<HTMLDivElement>(null);
  const { tokens, links } = useMemo(() => lexTimelinePreview(file.excerpt), [file.excerpt]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const gap = 12;
    const { clientWidth, clientHeight } = document.documentElement;
    const { offsetWidth, offsetHeight } = panel;
    const left = x + gap + offsetWidth <= clientWidth - gap ? x + gap : x - gap - offsetWidth;
    const top = y + gap + offsetHeight <= clientHeight - gap ? y + gap : y - gap - offsetHeight;
    panel.style.left = `${Math.max(gap, Math.min(left, clientWidth - gap - offsetWidth))}px`;
    panel.style.top = `${Math.max(gap, Math.min(top, clientHeight - gap - offsetHeight))}px`;
  }, [x, y, tokens]);

  return createPortal(
    <div className="timeline-preview" ref={panelRef} aria-hidden="true" inert>
      {tokens.length ? readingMarkdown(tokens, {
        filePath: file.path,
        links,
        disableImages: true,
        excalidrawVersions: {},
        onOpenImage: ignorePreviewAction,
        onOpenLink: ignorePreviewAction,
        onOpenWikiLink: ignorePreviewAction,
        onOpenAnchor: ignorePreviewAction,
      }) : <><h2>{file.title}</h2><p>{t('timeline.noPreview')}</p></>}
    </div>,
    document.body,
  );
}

function TimelineTrack({ periods, selectedIndex, resolution, onSelect, onChangeResolution, t, countFormat, viewportRef }: {
  periods: TimelinePeriod[];
  selectedIndex: number;
  resolution: TimelineResolution;
  onSelect: (index: number) => void;
  onChangeResolution: (resolution: TimelineResolution) => void;
  t: Translate;
  countFormat: Intl.NumberFormat;
  viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const dragPointerRef = useRef<number | null>(null);
  const selected = periods[selectedIndex];
  const maxCount = useMemo(() => periods.reduce((max, period) => Math.max(max, period.files.length), 1), [periods]);
  const bars = useMemo(() => periods.map((period) => (
    <span className="timeline-bar-slot" key={period.key}>
      <span className="timeline-bar" style={{ height: `${period.files.length / maxCount * 100}%` }} />
    </span>
  )), [periods, maxCount]);
  const editedCount = t(selected.files.length === 1 ? 'timeline.editedOne' : 'timeline.editedMany', {
    count: countFormat.format(selected.files.length),
  });

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const summary = summaryRef.current;
    const track = trackRef.current;
    if (!viewport || !summary || !track) return;

    const markerPosition = () => (selectedIndex + 0.5) / periods.length * track.clientWidth;

    const positionSummary = () => {
      const halfWidth = summary.offsetWidth / 2;
      const x = markerPosition() - viewport.scrollLeft;
      summary.style.left = `${Math.max(halfWidth, Math.min(x, viewport.clientWidth - halfWidth))}px`;
    };

    const revealMarker = () => {
      const x = markerPosition();
      const left = viewport.scrollLeft;
      if (x < left + 8) viewport.scrollLeft = x - 8;
      if (x > left + viewport.clientWidth - 8) viewport.scrollLeft = x - viewport.clientWidth + 8;
      positionSummary();
    };

    revealMarker();
    const resizeObserver = new ResizeObserver(revealMarker);
    resizeObserver.observe(viewport);
    resizeObserver.observe(summary);
    viewport.addEventListener('scroll', positionSummary, { passive: true });
    return () => {
      resizeObserver.disconnect();
      viewport.removeEventListener('scroll', positionSummary);
    };
  }, [periods.length, selectedIndex, editedCount, selected.label, viewportRef]);

  function selectAtPointer(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const index = Math.floor((event.clientX - left) / width * periods.length);
    onSelect(Math.max(0, Math.min(index, periods.length - 1)));
  }

  return (
    <footer className="timeline-controls">
      <label className="timeline-resolution">
        <span>{t('timeline.resolution')}</span>
        <select value={resolution} onChange={(event) => onChangeResolution(event.target.value as TimelineResolution)}>
          {resolutions.map((value) => <option key={value} value={value}>{t(`timeline.${value}`)}</option>)}
        </select>
      </label>
      <div className="timeline-axis">
        <div
          className="timeline-track-viewport"
          ref={viewportRef}
          tabIndex={0}
          role="slider"
          aria-label={t('timeline.activity')}
          aria-valuemin={1}
          aria-valuemax={periods.length}
          aria-valuenow={selectedIndex + 1}
          aria-valuetext={t('timeline.periodSummary', { period: selected.label, edited: editedCount })}
          onKeyDown={(event) => {
            let index: number;
            switch (event.key) {
              case 'ArrowLeft':
              case 'ArrowDown': index = selectedIndex - 1; break;
              case 'ArrowRight':
              case 'ArrowUp': index = selectedIndex + 1; break;
              case 'Home': index = 0; break;
              case 'End': index = periods.length - 1; break;
              default: return;
            }
            event.preventDefault();
            onSelect(index);
          }}
        >
          <div
            className="timeline-track"
            style={{ minWidth: periods.length * 8 }}
            ref={trackRef}
            aria-hidden="true"
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              viewportRef.current?.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              dragPointerRef.current = event.pointerId;
              selectAtPointer(event);
            }}
            onPointerMove={(event) => {
              if (dragPointerRef.current === event.pointerId) selectAtPointer(event);
            }}
            onPointerUp={(event) => {
              if (dragPointerRef.current === event.pointerId) dragPointerRef.current = null;
            }}
            onLostPointerCapture={() => { dragPointerRef.current = null; }}
          >
            {bars}
            <span className="timeline-bar-slot timeline-active-period" style={{
              left: `${selectedIndex / periods.length * 100}%`, width: `${100 / periods.length}%`,
            }}>
              <span className="timeline-bar" style={{ height: `${selected.files.length / maxCount * 100}%` }} />
              <span className="timeline-marker" />
            </span>
          </div>
        </div>
        <div className="timeline-period-row">
          <div className="timeline-period-summary" ref={summaryRef}>
            <button type="button" className="timeline-icon-button" disabled={selectedIndex === 0}
              title={t('timeline.previousPeriod')} aria-label={t('timeline.previousPeriod')}
              onClick={() => onSelect(selectedIndex - 1)}>
              <CaretLeft size={14} aria-hidden="true" />
            </button>
            <span aria-live="polite">
              <strong>{selected.label}</strong><span>{editedCount}</span>
            </span>
            <button type="button" className="timeline-icon-button" disabled={selectedIndex === periods.length - 1}
              title={t('timeline.nextPeriod')} aria-label={t('timeline.nextPeriod')}
              onClick={() => onSelect(selectedIndex + 1)}>
              <CaretRight size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </footer>
  );
}

export function TimelineView(props: TimelineViewProps) {
  // Reset the request and preview, and restore the selection for the new tab and folder.
  return <TimelineFolderView key={JSON.stringify([props.tabId, props.folderPath])} {...props} />;
}

function TimelineFolderView({
  folderPath, tabId = null, isActive = true, refreshNonce, onOpenFile, onMissingFolder, onUnauthorized,
}: TimelineViewProps) {
  const { language, t } = useI18n();
  const locale = language === 'sv' ? 'sv-SE' : 'en-US';
  const recentHeadingId = useId();
  const chronologyRef = useRef<HTMLElement>(null);
  const trackViewportRef = useRef<HTMLDivElement>(null);
  const [load, setLoad] = useState<{
    response?: TimelineResponse;
    status: 'loading' | 'ready' | 'missing' | 'error';
  }>({ status: 'loading' });
  const [manualRefresh, setManualRefresh] = useState(0);
  const [balance, setBalance] = useState(loadTimelineBalance);
  const [selection, setSelection] = useState(() => loadTimelineSelection(tabId, folderPath));
  const requestEpochRef = useRef(0);
  const onMissingFolderRef = useRef(onMissingFolder);
  const onUnauthorizedRef = useRef(onUnauthorized);

  useLayoutEffect(() => {
    onMissingFolderRef.current = onMissingFolder;
    onUnauthorizedRef.current = onUnauthorized;
  }, [onMissingFolder, onUnauthorized]);

  useLayoutEffect(() => {
    if (!isActive) return;
    const controller = new AbortController();
    const epoch = ++requestEpochRef.current;
    const isCurrent = () => !controller.signal.aborted && requestEpochRef.current === epoch;
    setLoad((current) => ({ response: current.response, status: 'loading' }));

    void getTimeline(folderPath, controller.signal).then((response) => {
      if (!isCurrent()) return;
      if (!samePath(response.folderPath, folderPath)) {
        setLoad((current) => ({ response: current.response, status: 'error' }));
        return;
      }
      setLoad({ response, status: 'ready' });
    }, (error: unknown) => {
      if (!isCurrent()) return;
      if (error instanceof ApiError && error.status === 401) {
        onUnauthorizedRef.current?.();
        setLoad((current) => ({ response: current.response, status: 'error' }));
      } else if (error instanceof ApiError && (error.status === 404 || error.code === 'folder_not_found')) {
        setLoad({ status: 'missing' });
        onMissingFolderRef.current?.(folderPath);
      } else {
        setLoad((current) => ({ response: current.response, status: 'error' }));
      }
    });

    return () => {
      requestEpochRef.current += 1;
      controller.abort();
    };
  }, [folderPath, isActive, manualRefresh, refreshNonce]);

  const response = load.response;
  const timeline = useMemo(() => buildTimelinePeriods(response?.files ?? [], {
    locale,
    resolution: selection?.resolution,
  }), [response, locale, selection?.resolution]);
  const { resolution } = timeline;
  const pinnedPeriodKey = selection?.pinnedPeriodKey;
  const { periods, selectedPeriodKey } = useMemo(() => {
    if (!pinnedPeriodKey) return timeline;
    if (timeline.periods.some((period) => period.key === pinnedPeriodKey)) {
      return { periods: timeline.periods, selectedPeriodKey: pinnedPeriodKey };
    }
    return buildTimelinePeriods(response?.files ?? [], { locale, resolution, pinnedPeriodKey });
  }, [timeline, pinnedPeriodKey, response, locale, resolution]);
  const selectedIndex = periods.findIndex((period) => period.key === selectedPeriodKey);
  const selectedPeriod = periods[selectedIndex];
  useLayoutEffect(() => {
    if (chronologyRef.current) chronologyRef.current.scrollTop = 0;
  }, [selectedPeriodKey, resolution]);

  const groups = useMemo(() => groupTimelineFilesByDate(selectedPeriod?.files ?? []), [selectedPeriod]);
  const recent = useMemo(() => getRecentTimelineFiles(response?.files ?? [], balance), [response, balance]);
  const formats = useMemo(() => ({
    day: new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }),
    metadata: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
    count: new Intl.NumberFormat(locale),
  }), [locale]);

  useLayoutEffect(() => {
    if (selection || !selectedPeriod || !response?.files.length) return;
    const initial = {
      resolution, pinnedPeriodKey: selectedPeriod.key, dateKey: groups[0]?.dateKey ?? selectedPeriod.key,
    };
    saveTimelineSelection(tabId, folderPath, initial);
    setSelection(initial);
  }, [selection, selectedPeriod, resolution, groups, response, tabId, folderPath]);

  function select(next: TimelineSelection) {
    setSelection(next);
    saveTimelineSelection(tabId, folderPath, next);
  }

  function selectPeriod(index: number) {
    const period = periods[index];
    if (!period || index === selectedIndex) return;
    const [newest] = groupTimelineFilesByDate(period.files);
    select({ resolution, pinnedPeriodKey: period.key, dateKey: newest?.dateKey ?? period.key });
  }

  const hoverTargetRef = useRef<HoveredFile | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const [preview, setPreview] = useState<HoveredFile | null>(null);

  const cancelHover = useCallback(() => {
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
    hoverTargetRef.current = null;
  }, []);

  const clearPreview = useCallback(() => {
    cancelHover();
    setPreview(null);
  }, [cancelHover]);

  useLayoutEffect(() => {
    clearPreview();
    if (!isActive) return;
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') clearPreview();
    };
    window.addEventListener('scroll', clearPreview, true);
    window.addEventListener('resize', clearPreview);
    window.addEventListener('blur', clearPreview);
    window.addEventListener('keydown', dismissOnEscape);
    return () => {
      cancelHover();
      window.removeEventListener('scroll', clearPreview, true);
      window.removeEventListener('resize', clearPreview);
      window.removeEventListener('blur', clearPreview);
      window.removeEventListener('keydown', dismissOnEscape);
    };
  }, [isActive, response, balance, resolution, selectedPeriodKey, cancelHover, clearPreview]);

  const startPreview = useCallback((file: TimelineFileItem, event: PointerEvent<HTMLButtonElement>) => {
    clearPreview();
    if (event.pointerType === 'touch') return;
    const target = { file, x: event.clientX, y: event.clientY };
    hoverTargetRef.current = target;
    hoverTimerRef.current = window.setTimeout(() => {
      if (hoverTargetRef.current !== target) return;
      hoverTimerRef.current = null;
      setPreview({ ...target });
    }, 250);
  }, [clearPreview]);

  const renderCards = useCallback((files: TimelineFileItem[]) => {
    function formatMetadataDate(timestamp: string) {
      const date = new Date(timestamp);
      return Number.isFinite(date.getTime()) ? formats.metadata.format(date) : t('timeline.unknownDate');
    }
    return (
      <div className="timeline-cards">
        {files.map((file) => (
          <button type="button" className="timeline-card" key={file.path}
            onClick={() => { clearPreview(); onOpenFile(file.path); }}
            onPointerEnter={(event) => startPreview(file, event)}
            onPointerMove={(event) => {
              const target = hoverTargetRef.current;
              if (hoverTimerRef.current !== null && target?.file.path === file.path) {
                target.x = event.clientX;
                target.y = event.clientY;
              }
            }}
            onPointerLeave={clearPreview}
            onPointerCancel={clearPreview}
          >
            <strong className="timeline-card-title">{file.title}</strong>
            {file.relativeDir && <span className="timeline-card-path" title={file.relativeDir}>{file.relativeDir}</span>}
            {file.tags.length > 0 && (
              <span className="timeline-card-tags">{file.tags.map((tag) => <span key={tag}>#{tag}</span>)}</span>
            )}
            <span className="timeline-card-details">
              <span>{t('timeline.modified', { date: formatMetadataDate(file.mtime) })}</span>
              {file.birthtime && <span>{t('timeline.created', { date: formatMetadataDate(file.birthtime) })}</span>}
              <span>{t(file.wordCount === 1 ? 'timeline.wordOne' : 'timeline.wordMany', {
                count: formats.count.format(file.wordCount),
              })}</span>
            </span>
          </button>
        ))}
      </div>
    );
  }, [clearPreview, startPreview, onOpenFile, formats, t]);

  const recentCards = useMemo(() => renderCards(recent.files), [recent.files, renderCards]);
  const chronologicalCards = useMemo(() => groups.map((group) => (
    <div className="timeline-date-group" key={group.dateKey}>
      <h2>{group.dateKey === 'unknown'
        ? t('timeline.unknownDate')
        : formats.day.format(Date.parse(group.dateKey))}</h2>
      {renderCards(group.files)}
    </div>
  )), [groups, renderCards, formats, t]);

  const loading = load.status === 'loading';
  const hasFiles = Boolean(response?.files.length && selectedPeriod);
  const refresh = () => setManualRefresh((value) => value + 1);
  const refreshLabel = t(loading ? 'timeline.loading' : 'timeline.refresh');
  const balanceLabel = t('timeline.changeBalance', {
    current: t(balanceLabels[balance]),
    next: t(balanceLabels[nextBalance[balance]]),
  });

  return (
    <section className="timeline-view" aria-label={t('desktopTabBar.timelineView')} hidden={!isActive}>
      <header className="timeline-header">
        <FolderSimple size={17} aria-hidden="true" />
        <span className="timeline-folder" title={folderPath}>{getBaseName(folderPath)}</span>
        <button type="button" className="timeline-icon-button timeline-refresh" title={refreshLabel}
          aria-label={refreshLabel} disabled={loading} onClick={refresh}>
          <ArrowsClockwise size={17} aria-hidden="true" className={loading ? 'timeline-refreshing' : undefined} />
        </button>
      </header>
      {(load.status === 'error' || load.status === 'missing') && (
        <div className="timeline-error">
          {load.status === 'missing'
            ? <span role="status">{t('errors.folder_not_found')}</span>
            : <span role="alert">{t('timeline.loadError')}</span>}
          <button type="button" className="timeline-retry" onClick={refresh}>{t('timeline.retry')}</button>
        </div>
      )}
      {loading && !response && <p className="timeline-message" role="status">{t('timeline.loading')}</p>}
      {response?.truncated && <p className="timeline-limit" role="status">{t('timeline.limitedResults')}</p>}
      {response?.files.length === 0 && (
        <p className="timeline-message" role="status">
          {t(response.truncated ? 'timeline.emptyResult' : 'timeline.emptyFolder')}
        </p>
      )}
      {hasFiles && (
        <div className="timeline-sections" data-balance={balance}>
          <section className="timeline-recent" aria-labelledby={recentHeadingId}>
            <h2 id={recentHeadingId}>{t(recent.usedFallback ? 'timeline.recentFallback' : 'timeline.recentWeek')}</h2>
            {recentCards}
          </section>
          <div className="timeline-divider">
            <button type="button" className="timeline-icon-button" aria-label={balanceLabel} title={balanceLabel}
              onClick={() => {
                const next = nextBalance[balance];
                setBalance(next);
                saveTimelineBalance(next);
              }}>
              <Triangle weight="fill" size={7} aria-hidden="true" />
              <Triangle weight="fill" size={7} aria-hidden="true" />
            </button>
            <button type="button" className="timeline-retry timeline-skip-to-track"
              onClick={() => trackViewportRef.current?.focus()}>
              {t('timeline.skipToTrack')}
            </button>
          </div>
          <section className="timeline-chronology" ref={chronologyRef} aria-label={t('timeline.periodDocuments')}>
            {groups.length === 0 && <p className="timeline-message">{t('timeline.emptyPeriod')}</p>}
            {chronologicalCards}
          </section>
          <TimelineTrack
            periods={periods} selectedIndex={selectedIndex} resolution={resolution}
            onSelect={selectPeriod} onChangeResolution={(next) => {
              if (selection) select(changeTimelineResolution(selection, next));
            }}
            t={t} countFormat={formats.count} viewportRef={trackViewportRef}
          />
        </div>
      )}
      {isActive && preview && preview.file.path === hoverTargetRef.current?.file.path && (
        <TimelinePreview key={preview.file.path} hoveredFile={preview} t={t} />
      )}
    </section>
  );
}
