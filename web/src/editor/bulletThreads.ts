import './bulletThreads.css';
import { syntaxTree } from '@codemirror/language';
import { countColumn, StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension, Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { buildBulletThreadIndex, computeLineThreads } from '../lib/bullet-threads';
import type { BulletThreadIndex, ThreadMarker, ThreadState } from '../lib/bullet-threads';
import { foldedLinesField } from './listHelpers';
import { detectFrontmatter } from './livePreview';

const setHoverLine = StateEffect.define<number | null>();
const hoverLineField = StateField.define<number | null>({
  create: () => null,
  update(line, transaction) {
    if (transaction.docChanged && line !== null) {
      const { doc } = transaction.startState;
      const mapped = transaction.changes.mapPos(doc.line(Math.min(line, doc.lines)).from, 1);
      line = transaction.newDoc.lineAt(mapped).number;
    }
    for (const effect of transaction.effects) {
      if (effect.is(setHoverLine)) line = effect.value;
    }
    return line;
  },
});

type CodeRange = { from: number; to: number };

function getCodeRanges(state: EditorState): CodeRange[] {
  const codeRanges: CodeRange[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
        codeRanges.push({ from: node.from, to: node.to });
        return false;
      }
      if (node.type.is('LeafBlock')) return false;
    },
  });
  return codeRanges;
}

function buildIndex(state: EditorState, codeRanges: CodeRange[]): BulletThreadIndex {
  const { doc } = state;
  const frontmatterEnd = detectFrontmatter(doc)?.to ?? -1;
  const lines = doc.iterLines();
  let offset = 0;
  let lineFrom = 0;
  let codeIndex = 0;
  return buildBulletThreadIndex(doc.lines, () => {
    const text = lines.next().value;
    lineFrom = offset;
    offset += text.length + 1;
    return text;
  }, state.field(foldedLinesField, false), () => {
    while (codeRanges[codeIndex]?.to < lineFrom) codeIndex += 1;
    return lineFrom <= frontmatterEnd || codeRanges[codeIndex]?.from < offset;
  });
}

function indentX(indent: string, tabSize: number): string {
  const columns = countColumn(indent, tabSize);
  const tabStops = Math.floor(columns / tabSize);
  const spaces = columns % tabSize;
  return `${tabStops} * var(--cm-bt-tab-width, ${tabSize * 4}px) + ${spaces} * var(--cm-bt-space-width, 4px)`;
}

function hangingIndentStyle(marker: ThreadMarker, tabSize: number): string {
  const fallback = marker.kind === 'checkbox' ? 22 : 14;
  if (!marker.indent.includes('\t')) {
    return `--cm-bt-hang: calc(${indentX(marker.indent, tabSize)} + var(--cm-bt-hang-${marker.kind}, ${fallback}px))`;
  }

  // Moving the padding by whole tab stops keeps the first line's tab stops in place.
  const fallbackTabWidth = tabSize * 4;
  const tabWidth = `var(--cm-bt-tab-width, ${fallbackTabWidth}px)`;
  const indentTabs = Math.ceil(countColumn(marker.indent, tabSize) / tabSize);
  const fallbackTabs = Math.ceil(fallback / fallbackTabWidth);
  const markerHang = `var(--cm-bt-hang-tab-${marker.kind}, ${fallbackTabs} * ${tabWidth})`;
  return `--cm-bt-hang: calc(${indentTabs} * ${tabWidth} + ${markerHang}); tab-size: ${tabWidth}`;
}

function markerX(marker: ThreadMarker, tabSize: number, center: boolean): string {
  const padding = 2 + (marker.hasIndentBoost ? marker.indentWidth * 8 : 0);
  const fallbackX = marker.kind === 'checkbox' ? '7.5px' : '4px';
  const markerOffset = center ? ` + var(--cm-bt-${marker.kind}-x, ${fallbackX})` : '';
  return `${padding}px + ${indentX(marker.indent, tabSize)}${markerOffset}`;
}

interface Segment {
  kind: 'rail' | 'elbow' | 'stem';
  state: ThreadState;
  x: string;
  width?: string;
  markerKind?: ThreadMarker['kind'];
}

class ThreadsWidget extends WidgetType {
  constructor(private readonly segments: Segment[]) {
    super();
  }

  eq(other: ThreadsWidget): boolean {
    return this.segments.length === other.segments.length && this.segments.every((segment, i) => {
      const next = other.segments[i];
      return segment.kind === next.kind && segment.state === next.state && segment.x === next.x &&
        segment.width === next.width && segment.markerKind === next.markerKind;
    });
  }

  toDOM(view: EditorView): HTMLElement {
    const doc = view.contentDOM.ownerDocument;
    const overlay = doc.createElement('span');
    overlay.className = 'cm-bt-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.contentEditable = 'false';

    for (const segment of this.segments) {
      const element = doc.createElement('span');
      element.className = `cm-bt-${segment.kind} cm-bt-${segment.state}`;
      if (segment.markerKind) element.classList.add(`cm-bt-join-${segment.markerKind}`);
      element.style.left = `calc(${segment.x})`;
      if (segment.width) element.style.width = `calc(${segment.width})`;
      overlay.appendChild(element);
    }
    return overlay;
  }
}

function buildDecorations(view: EditorView, index: BulletThreadIndex): DecorationSet {
  const { doc, selection, tabSize } = view.state;
  const cursorLine = doc.lineAt(selection.main.head).number;
  const hoverLine = view.state.field(hoverLineField, false) ?? null;
  const decorations: Range<Decoration>[] = [];
  let lastLine = 0;

  for (const { from, to } of view.visibleRanges) {
    const first = Math.max(lastLine + 1, doc.lineAt(from).number);
    lastLine = doc.lineAt(to).number;
    for (let lineNumber = first; lineNumber <= lastLine; lineNumber++) {
      const threads = computeLineThreads(index, lineNumber, cursorLine, hoverLine);
      if (!threads) continue;

      const segments: Segment[] = threads.rails.map(({ marker, state }) => ({
        kind: 'rail', state, x: markerX(marker, tabSize, true),
      }));
      const { marker, elbow, bulletState, hasVisibleChildRail, stemState } = threads;
      if (marker && elbow) {
        const x = markerX(elbow.marker, tabSize, true);
        const end = markerX(marker, tabSize, marker.kind === 'bullet');
        segments.push({
          kind: 'elbow', state: elbow.state, x, width: `max(0px, ${end} - (${x}))`,
          markerKind: marker.kind,
        });
      }
      if (marker && hasVisibleChildRail) {
        segments.push({
          kind: 'stem', state: stemState, x: markerX(marker, tabSize, true),
          markerKind: marker.kind,
        });
      }

      const lineStart = doc.line(lineNumber).from;
      const activeClass = bulletState === 'none' ? '' : ` cm-bt-${bulletState}-bullet`;
      let style = '';
      if (marker) {
        style = hangingIndentStyle(marker, tabSize);
      } else if (threads.indentWidth > 0) {
        style = `padding-left: ${2 + threads.indentWidth * 8}px`;
      }
      decorations.push(Decoration.line({
        class: `cm-bt-line${activeClass}`,
        attributes: style ? { style } : undefined,
      }).range(lineStart));
      if (segments.length > 0) {
        decorations.push(Decoration.widget({
          widget: new ThreadsWidget(segments), side: -1,
        }).range(lineStart));
      }
    }
  }
  return Decoration.set(decorations);
}

function measureMarker(view: EditorView, selector: string, fallbackX: number, fallbackMargin = 0) {
  const marker = view.contentDOM.querySelector(selector);
  const row = marker?.closest('.cm-line');
  const fallbackY = view.defaultLineHeight / 2 + 1;
  if (marker && row) {
    const rect = marker.getBoundingClientRect();
    if (rect.height > 0 && rect.width > 0) {
      const rowTop = row.getBoundingClientRect().top;
      return {
        x: rect.width / (2 * view.scaleX),
        y: (rect.top + rect.height / 2 - rowTop) / view.scaleY,
        bottom: (rect.bottom - rowTop) / view.scaleY,
        marginRight: parseFloat(getComputedStyle(marker).marginRight) || 0,
      };
    }
  }
  return { x: fallbackX, y: fallbackY, bottom: fallbackY + 7.5, marginRight: fallbackMargin };
}

type PointerCoords = { x: number; y: number };

class BulletThreadsPlugin {
  decorations: DecorationSet;
  private index: BulletThreadIndex;
  private codeRanges: CodeRange[];
  private pointer: PointerCoords | null = null;
  private destroyed = false;
  private readonly canvas: CanvasRenderingContext2D | null;
  private readonly metricProperties = new Map<string, string>();
  private readonly hoverMeasureKey = {};

  constructor(private readonly view: EditorView, private readonly hoverEnabled: boolean) {
    this.codeRanges = getCodeRanges(view.state);
    this.index = buildIndex(view.state, this.codeRanges);
    this.decorations = buildDecorations(view, this.index);
    this.canvas = view.contentDOM.ownerDocument.createElement('canvas').getContext('2d');
    this.measureMetrics();

    if (hoverEnabled) {
      view.contentDOM.addEventListener('mousemove', this.onMouseMove);
      view.contentDOM.addEventListener('mouseleave', this.clearHover);
      view.contentDOM.addEventListener('blur', this.clearHover);
      view.contentDOM.ownerDocument.defaultView?.addEventListener('blur', this.clearHover);
    }
  }

  update(update: ViewUpdate) {
    const { state, startState } = update;
    let codeRangesChanged = false;
    if (update.docChanged || syntaxTree(state) !== syntaxTree(startState)) {
      const ranges = getCodeRanges(state);
      codeRangesChanged = ranges.length !== this.codeRanges.length || ranges.some(({ from, to }, i) =>
        from !== this.codeRanges[i].from || to !== this.codeRanges[i].to);
      if (codeRangesChanged) this.codeRanges = ranges;
    }
    const indexChanged = update.docChanged || codeRangesChanged ||
      state.field(foldedLinesField, false) !== startState.field(foldedLinesField, false);
    if (indexChanged) this.index = buildIndex(state, this.codeRanges);

    const geometryChanged = update.geometryChanged || update.viewportChanged ||
      state.tabSize !== startState.tabSize;
    if (indexChanged || geometryChanged || update.selectionSet ||
        state.field(hoverLineField, false) !== startState.field(hoverLineField, false)) {
      this.decorations = buildDecorations(this.view, this.index);
    }
    if (indexChanged || geometryChanged || update.selectionSet) this.measureMetrics();
    if (indexChanged || geometryChanged) this.recheckHover();
  }

  destroy() {
    this.destroyed = true;
    const { contentDOM, dom } = this.view;
    for (const property of this.metricProperties.keys()) dom.style.removeProperty(property);
    if (this.hoverEnabled) {
      contentDOM.removeEventListener('mousemove', this.onMouseMove);
      contentDOM.removeEventListener('mouseleave', this.clearHover);
      contentDOM.removeEventListener('blur', this.clearHover);
      contentDOM.ownerDocument.defaultView?.removeEventListener('blur', this.clearHover);
    }
  }

  recheckHover() {
    if (!this.pointer) return;
    this.view.requestMeasure({
      key: this.hoverMeasureKey,
      read: () => ({ pointer: this.pointer, index: this.index, line: this.lineUnderPointer() }),
      write: ({ pointer, index, line }) => {
        // CodeMirror does not allow dispatch during its measurement write phase.
        queueMicrotask(() => {
          if (!this.destroyed && pointer === this.pointer && index === this.index) {
            this.updateHover(line);
          }
        });
      },
    });
  }

  private onMouseMove = (event: MouseEvent) => {
    this.pointer = { x: event.clientX, y: event.clientY };
    this.updateHover(this.lineUnderPointer());
  };

  private clearHover = () => {
    this.pointer = null;
    this.updateHover(null);
  };

  private updateHover(line: number | null) {
    const previous = this.view.state.field(hoverLineField, false);
    if (previous !== undefined && previous !== line) {
      this.view.dispatch({ effects: setHoverLine.of(line) });
    }
  }

  private lineUnderPointer(): number | null {
    if (!this.pointer) return null;
    const pos = this.view.posAtCoords(this.pointer);
    if (pos === null || !this.pointer) return null;

    const { x, y } = this.pointer;
    const { state, contentDOM, root } = this.view;
    const row = root.elementFromPoint(x, y)?.closest('.cm-line');
    if (!row || row.parentElement !== contentDOM) return null;
    const bounds = row.getBoundingClientRect();
    if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return null;

    const line = state.doc.lineAt(pos);
    if (line.from !== this.view.posAtDOM(row)) return null;
    const item = this.index.get(line.number);
    return item && item.kind !== 'continuation' ? line.number : null;
  }

  private measureMetrics() {
    this.view.requestMeasure({
      key: this,
      read: (view) => {
        const { contentDOM, state } = view;
        const style = getComputedStyle(contentDOM);
        let spacePx = view.defaultCharacterWidth / 2 || 4;
        let bulletX = view.defaultCharacterWidth / 2 || 4;
        if (this.canvas) {
          this.canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          spacePx = this.canvas.measureText(' ').width || spacePx;
          this.canvas.font = `700 ${style.fontSize} ${style.fontFamily}`;
          bulletX = this.canvas.measureText('0').width / 2 || bulletX;
        }
        const tabPx = spacePx * state.tabSize;
        const bullet = measureMarker(view,
          '.cm-bt-line:not(.cm-md-h1, .cm-md-h2, .cm-md-h3, .cm-md-h4, .cm-md-h5, .cm-md-h6) .cm-md-bullet',
          bulletX);
        const checkbox = measureMarker(view, '.cm-bt-line .cm-md-checkbox', 7.5, 5);
        const bulletHang = 2 * bullet.x + spacePx;
        const checkboxHang = 2 * checkbox.x + checkbox.marginRight + spacePx;
        return {
          '--cm-bt-space-width': spacePx,
          '--cm-bt-tab-width': tabPx,
          '--cm-bt-bullet-x': bullet.x,
          '--cm-bt-bullet-y': bullet.y,
          '--cm-bt-hang-bullet': bulletHang,
          '--cm-bt-hang-tab-bullet': Math.ceil(bulletHang / tabPx) * tabPx,
          '--cm-bt-checkbox-x': checkbox.x,
          '--cm-bt-checkbox-y': checkbox.y,
          '--cm-bt-checkbox-bottom': checkbox.bottom,
          '--cm-bt-hang-checkbox': checkboxHang,
          '--cm-bt-hang-tab-checkbox': Math.ceil(checkboxHang / tabPx) * tabPx,
        };
      },
      write: (properties, view) => {
        if (this.destroyed) return;
        for (const [property, value] of Object.entries(properties)) {
          const px = `${value.toFixed(2)}px`;
          if (this.metricProperties.get(property) !== px) {
            view.dom.style.setProperty(property, px);
            this.metricProperties.set(property, px);
          }
        }
      },
    });
  }
}

const plugin = ViewPlugin.fromClass(BulletThreadsPlugin, {
  decorations: (value) => value.decorations,
  eventObservers: {
    scroll() {
      this.recheckHover();
    },
  },
});

const withHover: Extension = [hoverLineField, plugin.of(true)];
const withoutHover = plugin.of(false);

export function createBulletThreadsExtension(enabled: boolean, hoverEnabled: boolean): Extension {
  if (!enabled) return [];
  return hoverEnabled ? withHover : withoutHover;
}
