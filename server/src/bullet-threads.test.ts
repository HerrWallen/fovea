import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { Compartment, EditorState } from '@codemirror/state';
import type { TransactionSpec } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';
import type { Decoration, EditorView, ViewUpdate, WidgetType } from '@codemirror/view';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { foldedLinesField } from '../../web/src/editor/listHelpers.js';
import { createLivePreviewExtension, detectFrontmatter } from '../../web/src/editor/livePreview.js';
import { buildBulletThreadIndex, computeLineThreads } from '../../web/src/lib/bullet-threads.js';
import { loadBulletThreads, saveBulletThreads } from '../../web/src/lib/storage.js';

const markdownExtension = markdown({ base: markdownLanguage });

function indexLines(
  lines: string[],
  foldedLines?: ReadonlySet<number>,
  isExcludedLine = (_lineNumber: number) => false,
) {
  return buildBulletThreadIndex(lines.length, (lineNumber) => lines[lineNumber - 1], foldedLines, isExcludedLine);
}

describe('bullet thread index', () => {
  it('keeps rails passive and lights every level back to the local root', () => {
    const index = indexLines([
      '- Root',
      '\t* Branch',
      '\t  + Leaf',
      '\t    - Tip',
      '\t  + Other leaf',
      '\t* Other branch',
    ]);

    expect(computeLineThreads(index, 3, null, null)).toMatchObject({
      indentWidth: 6,
      bulletState: 'none',
      elbow: { marker: { lineNumber: 2, indentWidth: 4 }, state: 'none' },
      rails: [
        { marker: { lineNumber: 2 }, state: 'none' },
        { marker: { lineNumber: 1 }, state: 'none' },
      ],
      hasVisibleChildRail: true,
      stemState: 'none',
    });

    expect(computeLineThreads(index, 1, 4, null)).toMatchObject({
      elbow: null, bulletState: 'cursor', hasVisibleChildRail: true, stemState: 'cursor',
    });
    for (const line of [2, 3, 4]) {
      expect(computeLineThreads(index, line, 4, null)).toMatchObject({
        bulletState: 'cursor', elbow: { marker: { lineNumber: line - 1 }, state: 'cursor' },
      });
    }
    for (const line of [5, 6]) {
      expect(computeLineThreads(index, line, 4, null)).toMatchObject({
        bulletState: 'none', elbow: { state: 'none' },
      });
    }
  });

  it('keeps the cursor branch active and clears hover on the next lookup', () => {
    const index = indexLines([
      '- Root',
      '  - Shared parent',
      '    - Branch A',
      '      - Cursor',
      '    - Branch B',
      '      - Hover',
    ]);
    const cursorLine = 4;
    const hoverLine = 6;
    const states = (hover: number | null) =>
      [1, 2, 3, 4, 5, 6].map((line) => computeLineThreads(index, line, cursorLine, hover)?.bulletState);

    expect(states(hoverLine)).toEqual(['hover', 'hover', 'cursor', 'cursor', 'hover', 'hover']);
    expect(computeLineThreads(index, 2, cursorLine, hoverLine)).toMatchObject({
      elbow: { state: 'hover' }, stemState: 'hover',
    });
    expect(computeLineThreads(index, 3, cursorLine, hoverLine)).toMatchObject({
      elbow: { state: 'cursor' },
      rails: [{ marker: { lineNumber: 2 }, state: 'hover' }],
    });
    expect(computeLineThreads(index, 5, cursorLine, hoverLine)).toMatchObject({
      elbow: { state: 'hover' },
    });

    expect(states(null)).toEqual(['cursor', 'cursor', 'cursor', 'cursor', 'none', 'none']);
    expect(computeLineThreads(index, 3, cursorLine, null)).toMatchObject({
      elbow: { state: 'cursor' },
      rails: [{ marker: { lineNumber: 2 }, state: 'none' }],
    });
    expect(computeLineThreads(index, 5, cursorLine, null)).toMatchObject({
      elbow: { state: 'none' }, stemState: 'none',
    });
  });

  it('starts a new local root below a numbered item and omits numbered rows', () => {
    const index = indexLines([
      '- A',
      '  1. B',
      '     - C',
      '       - Child of C',
      '  1. B',
    ]);

    expect(computeLineThreads(index, 2, 4, null)).toBeNull();
    expect(computeLineThreads(index, 5, 4, null)).toBeNull();
    expect(computeLineThreads(index, 1, 4, null)).toMatchObject({
      bulletState: 'none', hasVisibleChildRail: false,
    });
    expect(computeLineThreads(index, 3, 4, null)).toMatchObject({
      indentWidth: 5, elbow: null, rails: [], bulletState: 'cursor', hasVisibleChildRail: true,
    });
    expect(computeLineThreads(index, 4, 4, null)).toMatchObject({
      elbow: { marker: { lineNumber: 3 }, state: 'cursor' },
    });
  });

  it('preserves checkbox markers on connections between bullets and tasks', () => {
    const index = indexLines(['- Root', '  - [ ] Open', '    - [x] Done', '      - Leaf']);

    expect(computeLineThreads(index, 2, 4, null)).toMatchObject({
      kind: 'checkbox', marker: { kind: 'checkbox' },
      elbow: { marker: { lineNumber: 1, kind: 'bullet' }, state: 'cursor' },
    });
    expect(computeLineThreads(index, 3, 4, null)).toMatchObject({
      kind: 'checkbox', marker: { kind: 'checkbox' },
      elbow: { marker: { lineNumber: 2, kind: 'checkbox' }, state: 'cursor' },
    });
    expect(computeLineThreads(index, 4, 4, null)).toMatchObject({
      kind: 'bullet',
      elbow: { marker: { lineNumber: 3, kind: 'checkbox' }, state: 'cursor' },
    });
  });

  it.each([
    { block: 'a blank line', lines: [''] },
    { block: 'a heading', lines: ['## Heading'] },
    { block: 'plain text', lines: ['Outside the list'] },
    { block: 'a blockquote', lines: ['    > - Quoted bullet'] },
    { block: 'a callout', lines: ['    > [!NOTE]', '    > - Quoted bullet'] },
    { block: 'an excluded code block', lines: ['    ```md', '    - Literal bullet', '    ```'], excluded: true },
  ])('breaks the thread at $block', ({ lines, excluded }) => {
    const nextRoot = 3 + lines.length;
    const index = indexLines([
      '- Before',
      '  - Before child',
      ...lines,
      '    - After',
      '      - After child',
    ], undefined, (line) => excluded === true && line >= 3 && line < nextRoot);

    for (let line = 3; line < nextRoot; line++) {
      expect(computeLineThreads(index, line, nextRoot + 1, null)).toBeNull();
    }
    expect(computeLineThreads(index, 1, nextRoot + 1, null)?.bulletState).toBe('none');
    expect(computeLineThreads(index, nextRoot, nextRoot + 1, null)).toMatchObject({
      elbow: null, rails: [], bulletState: 'cursor',
    });
  });

  it('excludes Markdown-like bullets within YAML frontmatter', () => {
    const lines = ['---', 'tags:', '  - draft', '---', '- Body', '  - Child'];
    const { doc } = EditorState.create({ doc: lines.join('\n') });
    const frontmatter = detectFrontmatter(doc);
    expect(frontmatter?.to).toBe(doc.line(4).to);
    const index = indexLines(lines, undefined, (line) => doc.line(line).from <= (frontmatter?.to ?? -1));

    expect([...index.keys()]).toEqual([5, 6]);
    expect(computeLineThreads(index, 6, 6, null)).toMatchObject({
      elbow: { marker: { lineNumber: 5 }, state: 'cursor' },
    });
  });

  it('omits hidden descendants and leaves no stem from a folded item', () => {
    const index = indexLines([
      '- Root',
      '  - Folded branch',
      '    - Hidden child',
      '      Hidden continuation',
      '      - Hidden grandchild',
      '  - Visible sibling',
      '- Folded root',
      '  - Hidden child',
    ], new Set([2, 7]));

    expect([...index.keys()]).toEqual([1, 2, 6, 7]);
    for (const line of [3, 4, 5, 8]) {
      expect(computeLineThreads(index, line, 4, 5)).toBeNull();
    }
    expect(computeLineThreads(index, 2, 4, 5)).toMatchObject({
      bulletState: 'none',
      rails: [{ marker: { lineNumber: 1 }, state: 'none' }],
      elbow: { marker: { lineNumber: 1 }, state: 'none' },
      hasVisibleChildRail: false,
      stemState: 'none',
    });
    expect(computeLineThreads(index, 6, 6, null)).toMatchObject({
      elbow: { marker: { lineNumber: 1 }, state: 'cursor' },
    });
    expect(computeLineThreads(index, 7, 8, null)).toMatchObject({
      rails: [], elbow: null, bulletState: 'none', hasVisibleChildRail: false, stemState: 'none',
    });
  });

  it('uses the parent item for the cursor path on a continuation line', () => {
    const index = indexLines([
      '- Root', '  - Branch', '    - Item', '      Continuation', '    - Sibling', '  - Other branch',
    ]);

    expect(computeLineThreads(index, 4, 5, null)).toMatchObject({
      kind: 'continuation', marker: null, elbow: null,
      rails: [
        { marker: { lineNumber: 2 }, state: 'cursor' },
        { marker: { lineNumber: 1 }, state: 'none' },
      ],
    });
    for (const line of [1, 2, 3]) {
      expect(computeLineThreads(index, line, 4, null)?.bulletState).toBe('cursor');
      expect(computeLineThreads(index, line, null, 4)?.bulletState).toBe('none');
    }
  });

  it('indexes and looks up 2,000 nested rows in under 16 ms', () => {
    const branch = [
      '- Root', '  * A', '    + B', '      - C', '        - D',
      '      - E', '    + F', '  * G', '    + H', '      - I',
    ];
    const lines = Array.from({ length: 200 }, () => branch).flat();
    computeLineThreads(indexLines(branch), 5, 5, 10);

    const start = performance.now();
    const index = indexLines(lines);
    const threads = lines.map((_, i) => computeLineThreads(index, i + 1, 5, 10));
    const elapsed = performance.now() - start;

    expect(threads.every((line) => line !== null)).toBe(true);
    expect(threads[4]?.bulletState).toBe('cursor');
    expect(threads[9]?.bulletState).toBe('hover');
    expect(threads[1999]?.elbow?.marker.lineNumber).toBe(1999);
    expect(elapsed).toBeLessThan(16);
  });
});

describe('bullet thread extension', () => {
  let createBulletThreadsExtension: typeof import('../../web/src/editor/bulletThreads.js').createBulletThreadsExtension;
  let pluginDefinition: Parameters<typeof ViewPlugin.fromClass>;

  beforeAll(async () => {
    const fromClass = vi.spyOn(ViewPlugin, 'fromClass');
    try {
      ({ createBulletThreadsExtension } = await import('../../web/src/editor/bulletThreads.js'));
      [pluginDefinition] = fromClass.mock.calls;
    } finally {
      fromClass.mockRestore();
    }
  });

  function createThreadView(state: EditorState, visibleLines?: [number, number]) {
    const ownerDocument = {
      createElement(tag: string) {
        if (tag === 'canvas') return { getContext: () => null };
        const children: Array<{ className: string }> = [];
        return {
          className: '', classList: { add: vi.fn() }, style: {}, setAttribute: vi.fn(), children,
          appendChild: (element: { className: string }) => children.push(element),
        };
      },
    };
    const visibleRanges = () => [{
      from: visibleLines ? state.doc.line(visibleLines[0]).from : 0,
      to: visibleLines ? state.doc.line(visibleLines[1]).to : state.doc.length,
    }];
    type MouseHandler = (event: { clientX: number; clientY: number }) => void;
    const handlers = new Map<string, MouseHandler>();
    const contentDOM = {
      ownerDocument,
      addEventListener: (type: string, handler: MouseHandler) => handlers.set(type, handler),
    };
    const row = {
      parentElement: contentDOM,
      getBoundingClientRect: () => ({ top: 0, bottom: 20, left: 0, right: 100 }),
    };
    let pointerPos = 0;
    const view = {
      state, visibleRanges: visibleRanges(), contentDOM, requestMeasure: vi.fn(),
      posAtCoords: () => pointerPos,
      posAtDOM: () => state.doc.lineAt(pointerPos).from,
      root: { elementFromPoint: () => ({ closest: () => row }) },
      dispatch(spec: TransactionSpec) {
        const transaction = state.update(spec);
        const startState = state;
        state = view.state = transaction.state;
        view.visibleRanges = visibleRanges();
        plugin.update?.({
          view: editorView, state, startState, transactions: [transaction],
          changes: transaction.changes,
          docChanged: transaction.docChanged, selectionSet: transaction.selection !== undefined,
          viewportChanged: false, viewportMoved: false, geometryChanged: transaction.docChanged,
          heightChanged: false, focusChanged: false,
        });
      },
    };
    const editorView = view as unknown as EditorView;
    const [Plugin, spec] = pluginDefinition;
    const plugin = new Plugin(editorView, true);
    const decorations = () => spec?.decorations?.(plugin);

    return {
      view,
      hover(line: number) {
        pointerPos = state.doc.line(line).from;
        handlers.get('mousemove')?.({ clientX: 10, clientY: 10 });
      },
      decorations,
      rows() {
        const rows = new Map<number, { classes: string; style?: string; segments: string[] }>();
        decorations()?.between(0, state.doc.length, (from, _to, { spec }) => {
          const line = state.doc.lineAt(from).number;
          const widget: WidgetType | undefined = spec.widget;
          if (widget) {
            const segments = Array.from(widget.toDOM(editorView).children, (segment) => segment.className);
            rows.get(line)!.segments = segments;
          } else {
            rows.set(line, { classes: spec.class, style: spec.attributes?.style, segments: [] });
          }
        });
        return rows;
      },
    };
  }

  it('decorates a visible continuation with rails from parents above visibleRanges', () => {
    const { doc } = EditorState.create({ doc: [
      '- Root',
      '  - Branch',
      '    - Item',
      '      Continuation',
      '    - Sibling',
      '  - Other branch',
    ].join('\n') });
    const state = EditorState.create({
      doc, selection: { anchor: doc.line(5).to },
      extensions: [markdownExtension, createBulletThreadsExtension(true, true)],
    });
    const editor = createThreadView(state, [4, 5]);
    const rows = editor.rows();

    expect([...rows.keys()]).toEqual([4, 5]);
    expect(rows.get(4)).toMatchObject({
      style: 'padding-left: 50px',
      segments: ['cm-bt-rail cm-bt-cursor', 'cm-bt-rail cm-bt-none'],
    });
    expect(rows.get(5)?.segments).toEqual(['cm-bt-rail cm-bt-none', 'cm-bt-elbow cm-bt-cursor']);
  });

  it('excludes a fenced block inside a list and indexes its contents after the fences are removed', () => {
    const state = EditorState.create({
      doc: ['- Root', '  ```md', '  - Literal bullet', '  ```', '  - Child'].join('\n'),
      extensions: [markdownExtension, createBulletThreadsExtension(true, true)],
    });
    const editor = createThreadView(state);
    expect(syntaxTree(state).toString()).toContain('FencedCode');
    expect([...editor.rows().keys()]).toEqual([1, 5]);

    editor.view.dispatch({ changes: [
      { from: state.doc.line(2).from, to: state.doc.line(3).from },
      { from: state.doc.line(4).from, to: state.doc.line(5).from },
    ] });

    expect(syntaxTree(editor.view.state).toString()).not.toContain('FencedCode');
    const rows = editor.rows();
    expect([...rows.keys()]).toEqual([1, 2, 3]);
    expect(rows.get(1)?.segments).toEqual(['cm-bt-stem cm-bt-none']);
    expect(rows.get(2)?.segments).toContain('cm-bt-elbow cm-bt-none');
  });

  it('updates folded lines and maps hover to the same item after an insertion', () => {
    const fold = new Compartment();
    const state = EditorState.create({
      doc: ['- Root', '  - Branch', '    - Branch child', '  - Hovered'].join('\n'),
      extensions: [markdownExtension, fold.of(foldedLinesField), createBulletThreadsExtension(true, true)],
    });
    const editor = createThreadView(state);
    expect(editor.rows().get(2)?.segments).toContain('cm-bt-stem cm-bt-none');

    editor.view.dispatch({ effects: fold.reconfigure(foldedLinesField.init(() => new Set([2]))) });
    expect([...editor.rows().keys()]).toEqual([1, 2, 4]);
    expect(editor.rows().get(2)?.segments).not.toContain('cm-bt-stem cm-bt-none');

    editor.hover(4);
    expect(editor.rows().get(4)?.classes).toContain('cm-bt-hover-bullet');
    editor.view.dispatch({ changes: { from: 0, insert: 'Introduction\n\n' } });

    expect(editor.view.state.field(foldedLinesField)).toEqual(new Set([4]));
    const shifted = editor.rows();
    expect([...shifted.keys()]).toEqual([3, 4, 6]);
    expect(shifted.get(4)?.classes).not.toContain('cm-bt-hover-bullet');
    expect(shifted.get(6)?.classes).toContain('cm-bt-hover-bullet');
  });

  it('rebuilds decorations on a syntax-only update only when code ranges change', () => {
    const language = new Compartment();
    const state = EditorState.create({
      doc: ['- Root', '  - Child', '', '```', '- Literal bullet', '```'].join('\n'),
      extensions: [language.of(markdownExtension), createBulletThreadsExtension(true, true)],
    });
    const editor = createThreadView(state);
    const before = editor.decorations();

    editor.view.dispatch({ effects: language.reconfigure(markdown({ base: markdownLanguage })) });
    expect(syntaxTree(editor.view.state)).not.toBe(syntaxTree(state));
    expect(editor.decorations()).toBe(before);

    editor.view.dispatch({ effects: language.reconfigure([]) });
    expect(editor.view.state.doc).toBe(state.doc);
    expect([...editor.rows().keys()]).toEqual([1, 2, 5]);
  });
});

describe('bullet thread storage', () => {
  it('falls back to enabled and tolerates saving when localStorage throws SecurityError', () => {
    const denied = () => { throw new DOMException('Storage is blocked', 'SecurityError'); };
    const getItem = vi.fn<Storage['getItem']>(denied);
    const setItem = vi.fn<Storage['setItem']>(denied);
    vi.stubGlobal('localStorage', { getItem, setItem });

    try {
      expect(loadBulletThreads()).toBe(true);
      expect(() => saveBulletThreads(false)).not.toThrow();
      expect(loadBulletThreads()).toBe(true);
      expect(getItem).toHaveBeenCalledTimes(2);
      expect(setItem).toHaveBeenCalledWith(getItem.mock.calls[0][0], 'false');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('live preview bullet marker', () => {
  it('replaces the dash with • in the active text and exposes the dash at the marker', () => {
    // Exercise the extension's decoration plugin with real state transactions and no layout engine.
    const fromClass = vi.spyOn(ViewPlugin, 'fromClass');
    const span = { className: '', textContent: '', setAttribute: vi.fn() };
    vi.stubGlobal('document', { createElement: vi.fn(() => span) });

    try {
      const doc = '- Bullet text';
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.indexOf('text') },
        extensions: [markdownExtension, createLivePreviewExtension({ getFilePath: () => 'note.md' })],
      });
      const view = {
        state,
        visibleRanges: [{ from: 0, to: state.doc.length }],
      } satisfies Pick<EditorView, 'state' | 'visibleRanges'>;
      const [Plugin, spec] = fromClass.mock.calls[0];
      const editorView = view as unknown as EditorView;
      const plugin = new Plugin(editorView, undefined);
      const markerDecorations = () => {
        const values: Decoration[] = [];
        spec?.decorations?.(plugin).between(0, 1, (from, to, decoration) => {
          if (from === 0 && to === 1) values.push(decoration);
        });
        return values;
      };

      expect(markerDecorations()).toHaveLength(1);
      expect(markerDecorations()[0].spec.widget?.toDOM(editorView)).toMatchObject({
        className: 'cm-md-bullet', textContent: '•',
      });

      const transaction = state.update({ selection: { anchor: 0 } });
      view.state = transaction.state;
      const update = {
        view: editorView, startState: state, state: transaction.state,
        transactions: [transaction], docChanged: transaction.docChanged,
        selectionSet: transaction.selection !== undefined, viewportChanged: false,
      } satisfies Pick<ViewUpdate, 'view' | 'startState' | 'state' | 'transactions' | 'docChanged' | 'selectionSet' | 'viewportChanged'>;
      plugin.update?.(update as unknown as ViewUpdate);

      expect(markerDecorations().map(({ spec }) => spec)).toEqual([{ class: 'cm-md-syntax' }]);
      expect(view.state.sliceDoc(0, 1)).toBe('-');
    } finally {
      fromClass.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
