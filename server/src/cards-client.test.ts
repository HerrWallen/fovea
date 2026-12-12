import { cloneElement, createElement, Children, isValidElement, useState, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInboxFile, getCards, readFile, subscribeToFileChanges, type CardFile } from '../../web/src/api';
import { CardsView, type CardsViewSnapshot } from '../../web/src/components/CardsView';
import { CreateItemModal } from '../../web/src/components/CreateItemModal';
import { readingMarkdown, type ReadingMarkdownOptions } from '../../web/src/components/ReadingMarkdown';
import {
  canOpenCardsFolder, filterCards, loadCardsSort, saveCardsSort, sortCards,
} from '../../web/src/lib/cards';
import * as markdownImage from '../../web/src/lib/markdown-image';
import { lexCardExcerpt } from '../../web/src/lib/reading-mode';
import { buildCardsUrl, getCardsFromUrl, updateCardsUrl } from '../../web/src/lib/storage';

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function card(title: string, attrs: Partial<CardFile> = {}): CardFile {
  return {
    path: `Notes/${title}.md`, name: `${title}.md`, title, tags: [], excerpt: '',
    mtime: '2026-01-02T00:00:00.000Z', created: '2026-01-01T00:00:00.000Z', wordCount: 0, ...attrs,
  };
}

describe('Cards list', () => {
  it('orders cards by mtime by default and by created or words in either direction', () => {
    const first = card('Sand', { mtime: '2026-01-05T00:00:00Z', wordCount: 10 });
    const second = card('Silt', { created: '2026-01-03T00:00:00Z', wordCount: 20 });
    const third = card('Clay', { mtime: '2026-01-03T00:00:00Z', created: '2025-01-01T00:00:00Z', wordCount: 2 });
    const input = [second, first, third];
    expect(sortCards(input)).toEqual([first, third, second]);
    expect(sortCards(input, { mode: 'mtime', direction: 'asc' })).toEqual([second, third, first]);
    expect(sortCards(input, { mode: 'created', direction: 'asc' })).toEqual([third, first, second]);
    expect(sortCards(input, { mode: 'created', direction: 'desc' })).toEqual([second, first, third]);
    expect(sortCards(input, { mode: 'words', direction: 'desc' })).toEqual([second, first, third]);
    expect(sortCards(input, { mode: 'words', direction: 'asc' })).toEqual([third, first, second]);
    expect(input).toEqual([second, first, third]);
  });

  it('sorts titles naturally in Swedish with deterministic ties', () => {
    const input = ['Öl', 'Älmhult', 'zebra', 'fil 10', 'Fil 2', 'Åre'].map((title) => card(title));
    const asc = ['Fil 2', 'fil 10', 'zebra', 'Åre', 'Älmhult', 'Öl'];
    expect(sortCards(input, { mode: 'title', direction: 'asc' }).map(({ title }) => title)).toEqual(asc);
    expect(sortCards(input, { mode: 'title', direction: 'desc' }).map(({ title }) => title)).toEqual([...asc].reverse());
    const same = [card('Samma', { path: 'Notes/20.md' }), card('Samma', { path: 'Notes/2.md' })];
    expect(sortCards(same).map(({ path }) => path)).toEqual(['Notes/2.md', 'Notes/20.md']);
  });

  it('filters title, filename, tags and excerpt with case and Unicode normalization', () => {
    const title = card('Ett blåbär');
    const filename = card('Anteckning', { name: 'Äng.MD' });
    const tag = card('Infall', { tags: ['ÖVNING'] });
    const excerpt = card('Tankar', { excerpt: 'En lös idé i texten.' });
    const input = [title, filename, tag, excerpt];
    expect(filterCards(input, 'BLA\u030ABA\u0308R')).toEqual([title]);
    expect(filterCards(input, ' ÄNG ')).toEqual([filename]);
    expect(filterCards(input, 'övning')).toEqual([tag]);
    expect(filterCards(input, 'LÖS IDÉ')).toEqual([excerpt]);
    expect(filterCards(input, '.md')).toEqual([]);
    expect(filterCards(input, '  ')).toEqual(input);
  });

  it('persists one global preference and recovers from malformed or unavailable storage', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    const defaultSort = { mode: 'mtime', direction: 'desc' };
    expect(loadCardsSort()).toEqual(defaultSort);
    saveCardsSort({ mode: 'created', direction: 'asc' });
    expect(loadCardsSort()).toEqual({ mode: 'created', direction: 'asc' });
    expect([...values.keys()]).toEqual(['fovea:cards-sort']);
    for (const raw of ['bad JSON', 'null', '{"mode":"created","direction":"wrong"}']) {
      values.set('fovea:cards-sort', raw);
      expect(loadCardsSort()).toEqual(defaultSort);
    }
    const denied = () => { throw new Error('Storage unavailable'); };
    expect(loadCardsSort({ getItem: denied })).toEqual(defaultSort);
    expect(() => saveCardsSort({ mode: 'title', direction: 'asc' }, { setItem: denied })).not.toThrow();
  });

  it('only offers Kortvy for eligible subfolders', () => {
    const allowed = (path: string) => canOpenCardsFolder(path, 'Project/Assets', 'Templates');
    for (const path of ['', '/', '.trash', 'Project/.private', 'Project/.private/Sub', 'Project/../Other',
      'Project/Assets', 'Project/Assets/Sub', 'Templates', 'Templates/Sub', '/Notes', 'Notes//Other', 'C:\\Notes']) {
      expect(allowed(path), path).toBe(false);
    }
    for (const path of ['Project', 'Project/Assets Archive', 'Project/Templates', 'Templates copy']) {
      expect(allowed(path), path).toBe(true);
    }
  });
});

describe('Cards navigation', () => {
  it('round-trips an encoded path with pushState, replaceState and no-op updates', () => {
    const dir = 'År & dag/Kort #1';
    const url = '/?cards=%C3%85r%20%26%20dag%2FKort%20%231';
    const location = { pathname: '/', search: '?file=note.md' };
    const updateLocation = (_state: unknown, _unused: string, destination: string) => {
      const current = new URL(destination, 'https://fovea.test');
      location.pathname = current.pathname;
      location.search = current.search;
    };
    const history = { pushState: vi.fn(updateLocation), replaceState: vi.fn(updateLocation) };
    vi.stubGlobal('window', { location, history });
    expect(buildCardsUrl(dir)).toBe(url);
    expect(getCardsFromUrl()).toBeNull();
    updateCardsUrl(dir);
    expect(getCardsFromUrl()).toBe(dir);
    expect(history.pushState).toHaveBeenCalledWith(null, '', url);
    updateCardsUrl(dir, true);
    expect(history.replaceState).not.toHaveBeenCalled();
    updateCardsUrl(null, true);
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/');
    expect(getCardsFromUrl()).toBeNull();
    location.search = '?cards=%20';
    expect(getCardsFromUrl()).toBeNull();
  });

  it('requests the encoded folder with the caller’s abort signal', async () => {
    const response = { folderPath: 'År/Plan & Tankar', files: [], truncated: false };
    const fetch = vi.fn(async () => new Response(JSON.stringify(response)));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await expect(getCards(response.folderPath, signal)).resolves.toEqual(response);
    expect(fetch).toHaveBeenCalledWith(
      '/api/cards?path=%C3%85r%2FPlan%20%26%20Tankar', expect.objectContaining({ signal }),
    );
  });

  it('reads the expanded document with its own abort signal', async () => {
    const file = { path: 'Notes/A & B.md', content: '# Full document' };
    const fetch = vi.fn(async () => Response.json(file));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await expect(readFile(file.path, signal)).resolves.toEqual(file);
    expect(fetch).toHaveBeenCalledWith('/api/file?path=Notes%2FA%20%26%20B.md', expect.objectContaining({ signal }));
  });

  it('sends an optional inbox destination and announces the resulting file change', async () => {
    const created = { path: 'Notes/Test.md', content: 'a' };
    const fetch = vi.fn(async () => Response.json(created));
    vi.stubGlobal('fetch', fetch);
    const listener = vi.fn();
    const unsubscribe = subscribeToFileChanges(listener);
    try {
      await expect(createInboxFile('a', 'Notes')).resolves.toEqual(created);
      expect(fetch).toHaveBeenLastCalledWith('/api/inbox', expect.objectContaining({
        method: 'POST', body: JSON.stringify({ content: 'a', dir: 'Notes' }),
      }));
      expect(listener).toHaveBeenCalledWith([created.path]);
      await createInboxFile('a');
      expect(fetch).toHaveBeenLastCalledWith('/api/inbox', expect.objectContaining({
        body: JSON.stringify({ content: 'a' }),
      }));
    } finally {
      unsubscribe();
    }
  });

});

describe('Cards view', () => {
  const view = createElement(CardsView, {
    folderPath: 'Notes', refreshNonce: 0, excalidrawVersions: {},
    onOpenFile: vi.fn(), onCreateDocument: vi.fn(), onMissingFolder: vi.fn(),
    onUnauthorized: vi.fn(), onOpenImage: vi.fn(), onOpenLink: vi.fn(), onOpenWikiLink: vi.fn(),
  });

  function renderReady(files: CardFile[], query = '', restoredView?: CardsViewSnapshot) {
    vi.mocked(useState)
      .mockReturnValueOnce([{ status: 'ready', response: { folderPath: 'Notes', files, truncated: false } }, vi.fn()])
      .mockReturnValueOnce([0, vi.fn()])
      .mockReturnValueOnce([{ mode: 'mtime', direction: 'desc' }, vi.fn()])
      .mockReturnValueOnce([query, vi.fn()]);
    return renderToStaticMarkup(cloneElement(view, { restoredView }));
  }

  it('renders four sort modes and a disabled refresh button while loading', () => {
    const html = renderToStaticMarkup(view);
    expect(html.match(/<option\b/g)).toHaveLength(4);
    expect(html).toMatch(/aria-label="Refresh Cards view"[^>]*disabled/);
    expect(html).toContain('Loading Cards view');
  });

  it('keeps the create button available for an empty folder and zero matches', () => {
    const empty = renderReady([]);
    const filtered = renderReady([card('Project plan')], 'seagulls');
    expect(empty).toContain('This folder contains no documents.');
    expect(filtered).toContain('No cards match the filter.');
    expect(filtered).not.toContain('Project plan');
    for (const html of [empty, filtered]) expect(html).toContain('aria-label="Create document in this folder"');
  });

  it('restores a tab’s expanded card only while its file exists', () => {
    const restoredView = { scrollTop: 140, expandedPath: 'Notes/Plan.md' };
    const reopened = renderReady([card('Plan')], '', restoredView);
    const removed = renderReady([card('Something else')], '', restoredView);
    expect(reopened).toContain('role="dialog"');
    expect(reopened).toContain('aria-modal="true" aria-label="Plan"');
    expect(removed).not.toContain('role="dialog"');
  });

  it('renders a local thumbnail but suppresses images in the card excerpt', () => {
    const html = renderReady([
      card('Local', {
        firstImage: 'photo.svg',
        excerpt: 'Text after the image. ![Other](other.png) ![Remote](https://example.test/track.gif)',
      }),
      card('External', { firstImage: 'HTTPS://example.test/track.gif' }),
      card('Outside', { firstImage: '../../../outside.png' }),
    ]);
    expect(html.match(/<img\b/g)).toHaveLength(1);
    expect(html).toContain('photo.svg');
    expect(html).toContain('loading="lazy" decoding="async"');
    expect(html).toContain('Text after the image.');
    expect(html).not.toMatch(/<svg[^>]*photo|track\.gif|other\.png|outside\.png/);
  });

  it('renders a discreet sketch placeholder for .excalidraw cards without triggering client rendering', () => {
    const html = renderReady([
      card('Kontroller', { firstImage: 'skiss.excalidraw', excerpt: 'Kort text.' }),
    ]);
    expect(html).toContain('cards-sketch-placeholder');
    expect(html).toContain('skiss');
    expect(html).not.toMatch(/<img\b/);
  });
});

it('locks the Cards view name dialog to the context folder and file mode', () => {
  const html = renderToStaticMarkup(createElement(CreateItemModal, {
    initialMode: 'folder', contextDir: 'Notes/Selected', lockFolder: true,
    zoomedDir: 'Another folder', inboxDir: 'Inbox', dirs: ['Notes/Selected'],
    rootLabel: 'Main folder', busy: false, error: null, desktopApp: false,
    templateIndex: { templatesDir: '', templatesDirStatus: 'none', files: [] },
    enableKanban: true, enableSketch: true,
    onOpenTemplates: vi.fn(), onSubmit: vi.fn(), onCreateSubfolder: vi.fn(), onCancel: vi.fn(),
  }));
  expect(html).toContain('Notes/Selected');
  expect(html).toContain('Create file');
  expect(html).not.toMatch(/role="tablist"|folder-picker|New subfolder|Another folder/);
});

function renderExcerpt(source: string, overrides: Partial<ReadingMarkdownOptions> = {}) {
  const { tokens, links } = lexCardExcerpt(source);
  return readingMarkdown(tokens, {
    filePath: 'Notes/Note.md', excalidrawVersions: {}, blockExternalImages: true, links,
    onOpenLink: vi.fn(), onOpenWikiLink: vi.fn(), onOpenAnchor: vi.fn(), ...overrides,
  });
}

describe('Cards Markdown rendering', () => {
  it('renders only local images and keeps escaped raw HTML as visible text', () => {
    const resolve = vi.spyOn(markdownImage, 'resolveImageSrc');
    const html = renderToStaticMarkup(renderExcerpt([
      '---', '',
      '![Tracking](https://example.test/a.gif) ![Remote](http://example.test/a.gif)',
      '![Inline](data:image/gif;base64,abc) ![[//example.test/a.gif]] ![[<https://example.test/hidden.gif>]]',
      '![Local](../assets/figure.svg) ![[sketch.excalidraw.svg|drawing]] ![[diagram.excalidraw|json]]', '',
      '<script>alert(1)</script>', '', '<img src="https://example.test/raw.gif">', '',
      '<iframe src="https://example.test/"></iframe>',
    ].join('\n')));
    expect(resolve.mock.calls.map(([href]) => href)).toEqual([
      '../assets/figure.svg',
      'sketch.excalidraw.svg',
      'diagram.excalidraw',
    ]);
    expect(html.match(/<img\b/g)).toHaveLength(2);
    expect(html.match(/loading="lazy"/g)).toHaveLength(2);
    expect(html.match(/decoding="async"/g)).toHaveLength(2);
    expect(html).toContain('reading-sketch-loading');
    expect(html).toContain('/api/asset?');
    expect(html).toContain('figure.svg');
    expect(html).toContain('<hr/>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=');
    expect(html).toContain('&lt;iframe');
    expect(html).not.toMatch(/<script\b|<iframe\b|<svg\b|<button\b/);
    expect(html).toContain('Tracking');
    expect(html).toContain('Inline');
  });

  it('leaves the lightbox and external images available in existing callers', () => {
    const html = renderToStaticMarkup(renderExcerpt('![Remote](https://example.test/a.gif)', {
      blockExternalImages: false, onOpenImage: vi.fn(),
    }));
    expect(html).toContain('<button');
    expect(html).toContain('<img src="https://example.test/a.gif"');
  });

  it('handles a failed local image by replacing it with alt text', () => {
    type ChildrenProps = { children: ReactNode };
    const [fragment] = Children.toArray(renderExcerpt('![Missing image](missing.png)')) as ReactElement<ChildrenProps>[];
    const paragraph = fragment.props.children as ReactElement<ChildrenProps>;
    const [imageFragment] = Children.toArray(paragraph.props.children) as ReactElement<ChildrenProps>[];
    const imageComponent = imageFragment.props.children;
    if (!isValidElement(imageComponent) || typeof imageComponent.type !== 'function') {
      throw new Error('Expected the reading image component');
    }
    const setFailed = vi.fn();
    vi.mocked(useState).mockReturnValueOnce([false, setFailed]);
    const image = imageComponent.type(imageComponent.props) as ReactElement<{ onError: () => void }>;
    expect(image.type).toBe('img');
    image.props.onError();
    expect(setFailed).toHaveBeenCalledWith(true);
    vi.mocked(useState).mockReturnValueOnce([true, setFailed]);
    expect(imageComponent.type(imageComponent.props)).toBe('Missing image');
    expect(renderToStaticMarkup(renderExcerpt('Text after missing images'))).toContain('Text after missing images');
  });
});
