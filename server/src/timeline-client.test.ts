import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFile, getTimeline, moveFile, renameFile, saveFile, subscribeToFileChanges, trashFile,
  type TimelineFileItem,
} from '../../web/src/api';
import { readingMarkdown } from '../../web/src/components/ReadingMarkdown';
import * as markdownImage from '../../web/src/lib/markdown-image';
import { lexTimelinePreview } from '../../web/src/lib/reading-mode';
import { buildTimelineUrl, getTimelineFromUrl, updateTimelineUrl } from '../../web/src/lib/storage';
import {
  buildTimelinePeriods,
  canOpenTimelineFolder,
  changeTimelineResolution,
  getRecentTimelineFiles,
  getTimelinePeriodKey,
  groupTimelineFilesByDate,
  loadTimelineBalance,
  loadTimelineSelection,
  saveTimelineBalance,
  saveTimelineSelection,
  type TimelineBalance,
} from '../../web/src/lib/timeline';

const now = new Date('2026-06-22T12:00:00Z');
const dayMs = 86_400_000;

function file(title: string, mtime: string): TimelineFileItem {
  const name = `${title}.md`;
  return { path: `Projekt/${name}`, name, title, relativeDir: '', tags: [], mtime, wordCount: 0, excerpt: '' };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('timeline periods', () => {
  beforeEach(() => vi.stubEnv('TZ', 'Europe/Stockholm'));

  it('fills empty calendar days and groups local dates in descending order', () => {
    const first = file('First', '2026-06-18T21:59:59Z');
    const nextDay = file('Next day', '2026-06-18T22:00:00Z');
    const later = file('Later', '2026-06-19T13:00:00Z');
    const last = file('Last', '2026-06-21T11:00:00Z');
    const files = [nextDay, last, first, later];
    const timeline = buildTimelinePeriods(files, { now });
    expect(timeline.resolution).toBe('day');
    expect(timeline.selectedPeriodKey).toBe('2026-06-21');
    expect(timeline.periods.map(({ key, files }) => [key, files])).toEqual([
      ['2026-06-18', [first]], ['2026-06-19', [later, nextDay]],
      ['2026-06-20', []], ['2026-06-21', [last]],
    ]);
    expect(groupTimelineFilesByDate(files)).toEqual([
      { dateKey: '2026-06-21', files: [last] },
      { dateKey: '2026-06-19', files: [later, nextDay] },
      { dateKey: '2026-06-18', files: [first] },
    ]);
  });

  it('starts ISO weeks on local Monday across the ISO week-year boundary', () => {
    const thursday = file('Thursday', '2020-12-31T12:00:00Z');
    const sunday = file('Sunday', '2021-01-03T22:59:59Z');
    const monday = file('Monday', '2021-01-03T23:00:00Z');
    const { periods } = buildTimelinePeriods([monday, thursday, sunday], { resolution: 'week', now });
    expect(periods.map(({ key, files }) => [key, files])).toEqual([
      ['2020-12-28', [sunday, thursday]], ['2021-01-04', [monday]],
    ]);
    expect(getTimelinePeriodKey('2021-01-01', 'week')).toBe('2020-12-28');
  });

  it('uses the local month and formats period labels in both languages', () => {
    const june = file('June', '2026-05-31T22:30:00Z');
    const april = file('April', '2026-04-04T12:00:00Z');
    const monthOptions = { resolution: 'month', now } as const;
    const result = buildTimelinePeriods([june, april], monthOptions);
    expect(result.periods.map(({ key, label, files }) => [key, label, files])).toEqual([
      ['2026-04-01', 'april 2026', [april]],
      ['2026-05-01', 'maj 2026', []],
      ['2026-06-01', 'juni 2026', [june]],
    ]);
    expect(buildTimelinePeriods([june], { ...monthOptions, locale: 'en-US' }).periods[0].label).toBe('June 2026');
  });

  it.each([
    ['spring', '2026-03-28T22:30:00Z', '2026-03-29T22:30:00Z', ['2026-03-28', '2026-03-29', '2026-03-30']],
    ['autumn', '2025-10-25T21:30:00Z', '2025-10-26T23:30:00Z', ['2025-10-25', '2025-10-26', '2025-10-27']],
  ])('steps through the %s clock change using calendar days', (_, start, end, keys) => {
    const result = buildTimelinePeriods([file('Start', start), file('End', end)], { now });
    expect(result.periods.map(({ key }) => key)).toEqual(keys);
    expect(result.periods.map(({ files }) => files.length)).toEqual([1, 0, 1]);
  });

  it.each([[60, 'day'], [61, 'week'], [365, 'week'], [366, 'month']])(
    'selects a resolution for a span of %i local days', (span, expected) => {
      const start = new Date(2024, 2, 1, 12);
      const end = new Date(2024, 2, 1 + span, 12);
      const result = buildTimelinePeriods([file('Start', start.toISOString()), file('End', end.toISOString())], { now });
      expect(result.resolution).toBe(expected);
    },
  );

  it('isolates old, far future and broken dates while retaining every file', () => {
    const regular = [
      file('Monday', '2026-06-15T12:00:00Z'),
      file('Wednesday', '2026-06-17T12:00:00Z'),
    ];
    const outliers = [
      file('Zero', '0'),
      file('Epoch', '1970-01-01T00:00:00Z'),
      file('Old', '1994-12-31T12:00:00Z'),
      file('Invalid', 'bad-date'),
      file('Overflow', '2026-02-30T12:00:00Z'),
      file('Future', '2026-06-23T12:00:00.001Z'),
      file('Distant future', '+150000-01-01T00:00:00Z'),
    ];
    const { periods, resolution, selectedPeriodKey } = buildTimelinePeriods([...outliers, ...regular], { now });
    expect(resolution).toBe('day');
    expect(periods.map(({ key }) => key)).toEqual([
      'unknown', '1970-01-01', '1994-12-31', '2026-06-15', '2026-06-16',
      '2026-06-17', '2026-06-23', '+150000-01-01',
    ]);
    expect(selectedPeriodKey).toBe('2026-06-17');
    expect(new Set(periods.filter(({ isOutlier }) => isOutlier).flatMap(({ files }) => files))).toEqual(new Set(outliers));
    expect(periods.flatMap(({ files }) => files)).toHaveLength(regular.length + outliers.length);
    const onlyBroken = buildTimelinePeriods([outliers[0]], { now, locale: 'en-US' });
    expect(onlyBroken.selectedPeriodKey).toBe('unknown');
    expect(onlyBroken.periods[0].label).toBe('Unknown date');
    expect(buildTimelinePeriods([], { now }).selectedPeriodKey).toBeNull();
  });

  it('uses a stable bar for a week shared by regular files and a future outlier', () => {
    const regular = file('Regular', '2026-06-22T11:00:00Z');
    const future = file('Future', '2026-06-24T11:00:00Z');
    const result = buildTimelinePeriods([regular, future], { now, resolution: 'week' });
    expect(result.periods.map(({ key, files, isOutlier }) => [key, files, isOutlier])).toEqual([
      ['2026-06-22', [future, regular], false],
    ]);
    expect(result.selectedPeriodKey).toBe('2026-06-22');
    const later = buildTimelinePeriods([regular, future], {
      now: new Date('2026-06-24T12:00:00Z'), resolution: 'week', pinnedPeriodKey: result.selectedPeriodKey,
    });
    expect(later).toEqual(result);
  });

  it('retains the selected empty period when its last file moves on reload', () => {
    const original = file('Note', '2026-06-10T12:00:00Z');
    const before = buildTimelinePeriods([original], { now });
    const edited = { ...original, mtime: '2026-06-20T12:00:00Z' };
    const after = buildTimelinePeriods([edited], { now, pinnedPeriodKey: before.selectedPeriodKey });
    expect(after.selectedPeriodKey).toBe('2026-06-10');
    expect(after.periods.map(({ key, files }) => [key, files])).toEqual([
      ['2026-06-10', []], ['2026-06-20', [edited]],
    ]);
  });

  it('maps the original date across resolutions and keeps selection per tab and folder', () => {
    const selected = { resolution: 'day', dateKey: '2026-06-03', pinnedPeriodKey: '2026-06-03' } as const;
    saveTimelineSelection('tab-a', 'Projekt', selected);
    const week = changeTimelineResolution(selected, 'week');
    const month = changeTimelineResolution(week, 'month');
    expect(week.pinnedPeriodKey).toBe('2026-06-01');
    expect(month.pinnedPeriodKey).toBe('2026-06-01');
    saveTimelineSelection('tab-a', 'Projekt', month);
    const remembered = loadTimelineSelection('tab-a', 'Projekt')!;
    expect(remembered).toEqual(month);
    expect(changeTimelineResolution(remembered, 'day')).toEqual(selected);
    expect(loadTimelineSelection('tab-b', 'Projekt')).toBeUndefined();
    expect(loadTimelineSelection('tab-a', 'Other/Projekt')).toBeUndefined();
  });

  it('reuses the saved resolution and period on reload when the file span changes', () => {
    const first = file('First', '2025-01-01T12:00:00Z');
    const last = file('Last', '2025-03-05T12:00:00Z');
    const before = buildTimelinePeriods([first, last], { now });
    expect(before.resolution).toBe('week');
    saveTimelineSelection('reload', 'Projekt', {
      resolution: before.resolution, dateKey: '2025-03-05', pinnedPeriodKey: before.selectedPeriodKey!,
    });

    const edited = { ...last, mtime: '2026-06-20T12:00:00Z' };
    expect(buildTimelinePeriods([first, edited], { now }).resolution).toBe('month');
    const selection = loadTimelineSelection('reload', 'Projekt');
    const after = buildTimelinePeriods([first, edited], { ...selection, now });
    expect(after).toMatchObject({ resolution: 'week', selectedPeriodKey: '2025-03-03' });
    expect(after.periods.find(({ key }) => key === after.selectedPeriodKey)?.files).toEqual([]);
  });
});

describe('recent timeline files', () => {
  it.each([
    ['more-bottom', 4], ['balanced', 8], ['more-top', 16],
  ] satisfies Array<[TimelineBalance, number]>)('caps both recent and fallback cards in %s', (balance, limit) => {
    const recent = Array.from({ length: 20 }, (_, i) =>
      file(`Recent ${i}`, new Date(now.getTime() - i * 1000).toISOString()),
    );
    const old = Array.from({ length: 20 }, (_, i) =>
      file(`Old ${i}`, new Date(now.getTime() - 8 * dayMs - i * 1000).toISOString()),
    );
    expect(getRecentTimelineFiles([...old, ...recent].reverse(), balance, now)).toEqual({
      files: recent.slice(0, limit), usedFallback: false,
    });
    expect(getRecentTimelineFiles([...old].reverse(), balance, now)).toEqual({
      files: old.slice(0, limit), usedFallback: true,
    });
  });

  it('includes the seven-day boundary and excludes older files from the recent selection', () => {
    const boundary = file('Boundary', new Date(now.getTime() - 7 * dayMs).toISOString());
    const older = file('Older', new Date(now.getTime() - 7 * dayMs - 1).toISOString());
    expect(getRecentTimelineFiles([older, boundary], undefined, now)).toEqual({
      files: [boundary], usedFallback: false,
    });
    expect(getRecentTimelineFiles([], undefined, now)).toEqual({ files: [], usedFallback: false });
  });

  it('keeps files dated up to one day ahead in the recent selection', () => {
    const justSaved = file('Just saved', new Date(now.getTime() + 1000).toISOString());
    const boundary = file('Boundary', new Date(now.getTime() + dayMs).toISOString());
    const tooFarAhead = file('Too far ahead', new Date(now.getTime() + dayMs + 1).toISOString());
    expect(getRecentTimelineFiles([justSaved, tooFarAhead, boundary], undefined, now)).toEqual({
      files: [boundary, justSaved], usedFallback: false,
    });
  });

  it('persists balance in localStorage and defaults safely when access fails or data is invalid', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    expect(loadTimelineBalance()).toBe('balanced');
    saveTimelineBalance('more-top');
    expect(values.get('fovea:timeline-balance')).toBe('more-top');
    expect(loadTimelineBalance()).toBe('more-top');
    values.set('fovea:timeline-balance', 'broken');
    expect(loadTimelineBalance()).toBe('balanced');
    const denied = () => { throw new Error('Storage unavailable'); };
    expect(loadTimelineBalance({ getItem: denied })).toBe('balanced');
    expect(() => saveTimelineBalance('more-bottom', { setItem: denied })).not.toThrow();
  });
});

describe('timeline preview', () => {
  it('drops invalid YAML, retains the first document heading and limits body lines', () => {
    const excerpt = [
      '\uFEFF---', 'tags: [broken', '...', 'Preamble', '', '```md', '# In code', '```', '',
      '# Title', '', ...Array.from({ length: 14 }, (_, i) => `Line ${i + 1}`),
    ].join('\r\n');
    const { tokens } = lexTimelinePreview(excerpt);
    expect(tokens[0]).toMatchObject({ type: 'heading', text: 'Title' });
    expect(tokens[1]).toMatchObject({
      type: 'paragraph',
      text: Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join('\n'),
    });
    expect(tokens).toHaveLength(2);
  });

  it('recovers at a heading after unclosed YAML and hides an excerpt consisting only of YAML', () => {
    expect(lexTimelinePreview('---\ntags: [broken\n\n# Note\nBody').tokens).toMatchObject([
      { type: 'heading', text: 'Note' }, { type: 'paragraph', text: 'Body' },
    ]);
    expect(lexTimelinePreview('---\ntags: [broken').tokens).toEqual([]);
    expect(lexTimelinePreview('').tokens).toEqual([]);
  });

  it('keeps a headingless excerpt whose Markdown body starts with a thematic break', () => {
    expect(lexTimelinePreview('---\n\nBody remains visible.').tokens).toMatchObject([
      { type: 'paragraph', text: 'Body remains visible.' },
    ]);
  });

  it('previews headingless documents and keeps reference links available', () => {
    const { tokens, links } = lexTimelinePreview('Plain [text][ref].\n\n[ref]: https://example.com');
    expect(tokens[0]).toMatchObject({
      type: 'paragraph',
      tokens: expect.arrayContaining([
        expect.objectContaining({ type: 'link', href: 'https://example.com', text: 'text' }),
      ]),
    });
    expect(links.ref.href).toBe('https://example.com');
  });

  it('renders only the alt text of images and escapes raw HTML', () => {
    const { tokens, links } = lexTimelinePreview([
      '# Title', '', '![Remote image](https://example.com/image.png) ![](local.png) ![[sketch.png]]',
      '', '<iframe src="https://example.com"></iframe>',
    ].join('\n'));
    const resolveImage = vi.spyOn(markdownImage, 'resolveImageSrc');
    const options = {
      filePath: 'Projekt/note.md',
      excalidrawVersions: {},
      onOpenImage: vi.fn(),
      onOpenLink: vi.fn(),
      onOpenWikiLink: vi.fn(),
      onOpenAnchor: vi.fn(),
      links,
    };
    const html = renderToStaticMarkup(readingMarkdown(tokens, { ...options, disableImages: true }));
    expect(html).toContain('<h1 data-reading-anchor="title">Title</h1>');
    expect(html).toContain('Remote image');
    expect(html).toContain('sketch.png');
    expect(html).toContain('&lt;iframe');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('image.png');
    expect(resolveImage).not.toHaveBeenCalled();
    expect(renderToStaticMarkup(readingMarkdown(tokens, options))).toContain('<img');
  });
});

describe('timeline API and URL helpers', () => {
  const folderPath = 'Projekt/År & dag#1';

  it('requests the encoded folder and passes the abort signal', async () => {
    const response = { folderPath, files: [], truncated: false };
    const fetch = vi.fn(async () => Response.json(response));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await expect(getTimeline(folderPath, signal)).resolves.toEqual(response);
    expect(fetch).toHaveBeenCalledWith(
      '/api/timeline?path=Projekt%2F%C3%85r%20%26%20dag%231', expect.objectContaining({ signal }),
    );
  });

  it('excludes the main folder, assets and active templates without excluding similarly named folders', () => {
    const canOpen = (path: string) => canOpenTimelineFolder(path, 'Assets', 'Projekt/Mallar');
    for (const path of ['', '/', 'Assets', 'Assets/Bilder', 'Projekt/Mallar', 'Projekt/Mallar/Privat']) {
      expect(canOpen(path), path).toBe(false);
    }
    expect(canOpen('Assets2')).toBe(true);
    expect(canOpen('Projekt/Mallar2')).toBe(true);
    expect(canOpenTimelineFolder('Projekt/Mallar', 'Assets', '')).toBe(true);
  });

  it('notifies active views after successful file changes, including both sides of moves', async () => {
    const path = 'Projekt/A.md';
    const renamedPath = 'Projekt/B.md';
    const movedPath = 'Arkiv/B.md';
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ path }))
      .mockResolvedValueOnce(Response.json({ path }))
      .mockResolvedValueOnce(Response.json({ oldPath: path, path: renamedPath }))
      .mockResolvedValueOnce(Response.json({ oldPath: renamedPath, path: movedPath }))
      .mockResolvedValueOnce(Response.json({ originalPath: movedPath }))
      .mockResolvedValueOnce(Response.json({ errorCode: 'not_found' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ path }));
    vi.stubGlobal('fetch', fetch);
    const listener = vi.fn();
    const unsubscribe = subscribeToFileChanges(listener);
    try {
      await createFile('Projekt', 'A.md');
      await saveFile(path, 'Text', 'etag');
      await renameFile(path, 'B.md');
      await moveFile(renamedPath, 'Arkiv');
      await trashFile(movedPath);
      await expect(saveFile(movedPath, 'Text', 'etag')).rejects.toMatchObject({ status: 404 });
      expect(listener.mock.calls).toEqual([
        [[path]], [[path]], [[path, renamedPath]], [[renamedPath, movedPath]], [[movedPath]],
      ]);
    } finally {
      unsubscribe();
    }
    await createFile('Projekt', 'A.md');
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it('round-trips an encoded folder and pushes or replaces the history entry', () => {
    const url = buildTimelineUrl(folderPath);
    const location = { pathname: '/', search: '?file=note.md' };
    const history = { pushState: vi.fn(), replaceState: vi.fn() };
    vi.stubGlobal('window', { location, history });
    expect(getTimelineFromUrl()).toBeNull();
    updateTimelineUrl(folderPath);
    expect(history.pushState).toHaveBeenCalledWith(null, '', url);
    location.search = url.slice(1);
    expect(getTimelineFromUrl()).toBe(folderPath);
    updateTimelineUrl(folderPath);
    expect(history.pushState).toHaveBeenCalledTimes(1);
    updateTimelineUrl(null, true);
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/');
  });
});
