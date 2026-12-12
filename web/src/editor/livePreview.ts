import { isExternalUrl, resolveImageSrc } from '../lib/markdown-image';
import { requestExcalidrawPreview } from '../lib/excalidraw-preview';
import { LocalizedWidget, setEditorLanguage } from './uiLanguage';
import { translate } from '../i18n/translations';
import { syntaxTree } from '@codemirror/language';
import {
  EditorState,
  Extension,
  Range,
  StateEffect,
  StateField,
} from '@codemirror/state';
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { CalloutFamily, parseCalloutHeader } from '../lib/callout';
import { unescapeMarkdownLinkText } from '../lib/markdown-link';

export const setExcalidrawVersionsEffect = StateEffect.define<Record<string, string>>();

export const excalidrawVersionsField = StateField.define<Record<string, string>>({
  create() {
    return {};
  },
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setExcalidrawVersionsEffect)) {
        return effect.value;
      }
    }
    return value;
  },
});

export interface LivePreviewOptions {
  /** Current open document path (used to resolve relative image paths). */
  getFilePath: () => string;
  /** Stable key for the current Huvudmapp / workspace root (isolates preview cache). */
  getRootKey?: () => string;
  /** Known indexed files (used for deterministic wikilink sketch resolution). */
  getKnownFiles?: () => readonly string[];
  /** Callback when user clicks a [[wikilink]] in Live Preview. */
  onOpenWikiLink?: (target: string) => void;
  /** Callback when user clicks a relative Markdown link in Live Preview. */
  onOpenMarkdownLink?: (href: string) => void;
  /** Callback when user clicks an embedded local Excalidraw sketch (exact resolved path). */
  onOpenExcalidrawPath?: (resolvedPath: string) => void;
  /** Whether clicking relative Markdown links is enabled (desktop editor only). */
  canOpenMarkdownLink?: () => boolean;
  /** Callback when user clicks a loaded image in Live Preview to open Lightbox. */
  onOpenImage?: (src: string, alt: string) => void;
}

// --- Helpers ---

function isSelectionOverlapping(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function isLineActive(state: EditorState, lineFrom: number, lineTo: number): boolean {
  return isSelectionOverlapping(state, lineFrom, lineTo);
}

interface FrontmatterRange {
  from: number;
  to: number;
  fieldCount: number;
}

export function detectFrontmatter(doc: EditorState['doc']): FrontmatterRange | null {
  if (doc.lines < 3) return null;
  const firstLine = doc.line(1);
  if (firstLine.text.trim() !== '---') return null;

  let fieldCount = 0;
  for (let lineNo = 2; lineNo <= Math.min(doc.lines, 120); lineNo++) {
    const line = doc.line(lineNo);
    const trimmed = line.text.trim();
    if (trimmed === '---' || trimmed === '...') {
      return {
        from: 0,
        to: line.to,
        fieldCount,
      };
    }
    if (/^[A-Za-z0-9_ÅÄÖåäö-]+:/.test(trimmed)) {
      fieldCount += 1;
    }
  }
  return null;
}

// --- Widgets ---

class FrontmatterWidget extends LocalizedWidget {
  constructor(private readonly fieldCount: number) {
    super();
  }

  eq(other: FrontmatterWidget): boolean {
    if (this.language !== other.language) return false;
    return this.fieldCount === other.fieldCount;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-md-frontmatter-pill';
    wrapper.setAttribute('role', 'button');
    wrapper.setAttribute('tabindex', '0');
    wrapper.title = translate('livePreview.clickToShowAndEditYaml');

    const label = document.createElement('span');
    label.className = 'cm-md-frontmatter-label';
    label.textContent =
      this.fieldCount === 1
        ? translate('livePreview.properties1Field')
        : translate('livePreview.propertiesFields', { value1: this.fieldCount });
    wrapper.appendChild(label);

    const hint = document.createElement('span');
    hint.className = 'cm-md-frontmatter-hint';
    hint.textContent = translate('livePreview.edit');
    wrapper.appendChild(hint);

    const openFrontmatter = (e: Event) => {
      e.preventDefault();
      view.dispatch({
        selection: { anchor: 0 },
        scrollIntoView: true,
      });
      view.focus();
    };

    wrapper.addEventListener('mousedown', openFrontmatter);
    wrapper.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') openFrontmatter(e);
    });
    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-md-bullet';
    span.textContent = '•';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
}

class CheckboxWidget extends LocalizedWidget {
  constructor(
    private readonly checked: boolean,
    private readonly bracketPos: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    if (this.language !== other.language) return false;
    return this.checked === other.checked && this.bracketPos === other.bracketPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.checked;
    input.className = 'cm-md-checkbox';
    input.setAttribute('aria-label', this.checked ? translate('livePreview.checkedTask') : translate('livePreview.uncheckedTask'));

    input.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = this.bracketPos;
      const current = view.state.doc.sliceString(pos, pos + 3);
      if (current === '[ ]' || current === '[x]' || current === '[X]') {
        const next = current === '[ ]' ? '[x]' : '[ ]';
        view.dispatch({
          changes: { from: pos, to: pos + 3, insert: next },
        });
      }
    });

    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class HorizontalRuleWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const hr = document.createElement('hr');
    hr.className = 'cm-md-hr';
    return hr;
  }
}

function buildCalloutSvgIcon(family: CalloutFamily): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('cm-md-callout-icon');

  const addEl = (tag: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  };

  if (family === 'info') {
    addEl('circle', { cx: '12', cy: '12', r: '10' });
    addEl('path', { d: 'M12 16v-4' });
    addEl('path', { d: 'M12 8h.01' });
  } else if (family === 'tip') {
    addEl('path', { d: 'M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5' });
    addEl('path', { d: 'M9 18h6' });
    addEl('path', { d: 'M10 22h4' });
  } else if (family === 'warning') {
    addEl('path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' });
    addEl('path', { d: 'M12 9v4' });
    addEl('path', { d: 'M12 17h.01' });
  } else if (family === 'danger') {
    addEl('polygon', { points: '7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2' });
    addEl('path', { d: 'M12 8v4' });
    addEl('path', { d: 'M12 16h.01' });
  } else if (family === 'important') {
    addEl('path', { d: 'm19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z' });
  } else {
    addEl('path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' });
    addEl('polyline', { points: '14 2 14 8 20 8' });
    addEl('line', { x1: '16', y1: '13', x2: '8', y2: '13' });
    addEl('line', { x1: '16', y1: '17', x2: '8', y2: '17' });
  }

  return svg;
}

class CalloutHeaderWidget extends WidgetType {
  constructor(
    private readonly family: CalloutFamily,
    private readonly title: string,
  ) {
    super();
  }

  eq(other: CalloutHeaderWidget): boolean {
    return this.family === other.family && this.title === other.title;
  }

  toDOM(): HTMLElement {
    const header = document.createElement('span');
    header.className = `cm-md-callout-header cm-md-callout-header-${this.family}`;
    header.appendChild(buildCalloutSvgIcon(this.family));

    const titleEl = document.createElement('span');
    titleEl.className = 'cm-md-callout-title';
    titleEl.textContent = this.title;
    header.appendChild(titleEl);

    return header;
  }
}

class ImageWidget extends LocalizedWidget {
  constructor(
    private readonly src: string,
    private readonly alt: string,
    private readonly onOpenImage?: (src: string, alt: string) => void,
    private readonly isExcalidraw = false,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    if (this.language !== other.language) return false;
    return (
      this.src === other.src &&
      this.alt === other.alt &&
      this.isExcalidraw === other.isExcalidraw
    );
  }

  toDOM(): HTMLElement {
    const container = document.createElement('span');
    container.className = 'cm-md-image-wrap';

    let loadFailed = false;
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.className = this.isExcalidraw
      ? 'cm-md-image cm-md-image-excalidraw'
      : 'cm-md-image';
    img.loading = 'lazy';

    img.addEventListener('error', () => {
      loadFailed = true;
      container.classList.add('cm-md-image-error');
      container.textContent = translate('livePreview.couldNotLoadImage', { value1: this.alt || this.src });
    });

    if (this.onOpenImage) {
      img.classList.add('cm-md-image-clickable');
      img.title = this.isExcalidraw
        ? translate('livePreview.clickToOpenSketch', { value1: this.alt || translate('livePreview.sketch') })
        : this.alt
          ? translate('livePreview.clickToEnlarge', { value1: this.alt })
          : translate('livePreview.clickToEnlarge2');
      img.addEventListener('click', (e) => {
        if (loadFailed) return;
        e.preventDefault();
        e.stopPropagation();
        this.onOpenImage?.(this.src, this.alt);
      });
    }

    container.appendChild(img);
    return container;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ExcalidrawJsonPreviewWidget extends LocalizedWidget {
  private cleanups = new WeakMap<HTMLElement, () => void>();

  constructor(
    private readonly rootKey: string,
    private readonly resolvedPath: string,
    private readonly version: string | undefined,
    private readonly alt: string,
    private readonly onOpenSketch?: () => void,
    private readonly onOpenImage?: (src: string, alt: string) => void,
  ) {
    super();
  }

  eq(other: ExcalidrawJsonPreviewWidget): boolean {
    if (this.language !== other.language) return false;
    return (
      this.rootKey === other.rootKey &&
      this.resolvedPath === other.resolvedPath &&
      this.version === other.version &&
      this.alt === other.alt &&
      Boolean(this.onOpenSketch) === Boolean(other.onOpenSketch)
    );
  }

  toDOM(): HTMLElement {
    const container = document.createElement('span');
    container.className = 'cm-md-image-wrap cm-md-sketch-preview-wrap';

    const loadingLabel = document.createElement('span');
    loadingLabel.className = 'cm-md-sketch-loading';
    loadingLabel.textContent = translate('excalidraw.renderingPreview');
    container.appendChild(loadingLabel);

    const controller = new AbortController();
    let releaseBlob: (() => void) | null = null;
    let observer: IntersectionObserver | null = null;
    let started = false;

    const showError = (msg: string) => {
      container.textContent = '';
      container.classList.add('cm-md-image-error', 'cm-md-sketch-error');
      const label = document.createElement('span');
      label.textContent = msg;
      container.appendChild(label);
      if (this.onOpenSketch) {
        container.classList.add('cm-md-image-clickable');
        container.title = translate('livePreview.clickToOpenSketch', {
          value1: this.alt || this.resolvedPath,
        });
        container.onclick = (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.onOpenSketch?.();
        };
      }
    };

    const startRender = (priority: 'high' | 'normal') => {
      if (started || controller.signal.aborted) return;
      started = true;
      void requestExcalidrawPreview({
        rootKey: this.rootKey,
        filePath: this.resolvedPath,
        expectedEtag: this.version,
        priority,
        signal: controller.signal,
      }).then((res) => {
        if (controller.signal.aborted) {
          if (res.ok) res.release();
          return;
        }
        if (!res.ok) {
          if (res.reason === 'aborted') return;
          showError(
            res.message ||
              translate('excalidraw.brokenJsonPreviewNamed', {
                value1: this.alt || this.resolvedPath,
              }),
          );
          return;
        }
        releaseBlob = res.release;
        const img = document.createElement('img');
        img.src = res.blobUrl;
        img.alt = this.alt;
        img.className = 'cm-md-image cm-md-image-excalidraw';
        img.decoding = 'async';

        img.addEventListener('error', () => {
          showError(
            translate('excalidraw.brokenJsonPreviewNamed', {
              value1: this.alt || this.resolvedPath,
            }),
          );
        });

        if (this.onOpenSketch) {
          img.classList.add('cm-md-image-clickable');
          img.title = translate('livePreview.clickToOpenSketch', {
            value1: this.alt || translate('livePreview.sketch'),
          });
          img.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.onOpenSketch?.();
          });
        } else if (this.onOpenImage) {
          img.classList.add('cm-md-image-clickable');
          img.title = this.alt
            ? translate('livePreview.clickToEnlarge', { value1: this.alt })
            : translate('livePreview.clickToEnlarge2');
          img.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.onOpenImage?.(res.blobUrl, this.alt);
          });
        }

        container.textContent = '';
        container.classList.remove('cm-md-image-error', 'cm-md-sketch-error');
        container.appendChild(img);
      });
    };

    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer?.disconnect();
            observer = null;
            startRender('high');
          }
        },
        { rootMargin: '240px' },
      );
      observer.observe(container);
    } else {
      startRender('normal');
    }

    this.cleanups.set(container, () => {
      controller.abort();
      observer?.disconnect();
      observer = null;
      if (releaseBlob) {
        releaseBlob();
        releaseBlob = null;
      }
    });

    return container;
  }

  destroy(dom: HTMLElement): void {
    const cleanup = this.cleanups.get(dom);
    if (cleanup) {
      cleanup();
      this.cleanups.delete(dom);
    }
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class WikiLinkWidget extends LocalizedWidget {
  constructor(
    private readonly display: string,
    private readonly target: string,
    private readonly onOpen?: (target: string) => void,
  ) {
    super();
  }

  eq(other: WikiLinkWidget): boolean {
    if (this.language !== other.language) return false;
    return this.display === other.display && this.target === other.target;
  }

  toDOM(view: EditorView): HTMLElement {
    const link = document.createElement('span');
    link.className = 'cm-md-wikilink';
    link.textContent = this.display;
    link.title = translate('livePreview.open', { value1: this.target });

    link.addEventListener('mousedown', (e) => {
      if (this.onOpen && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        this.onOpen(this.target);
        return;
      }
      view.focus();
    });

    return link;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class ExternalLinkWidget extends LocalizedWidget {
  constructor(
    private readonly label: string,
    private readonly href: string,
  ) {
    super();
  }

  eq(other: ExternalLinkWidget): boolean {
    if (this.language !== other.language) return false;
    return this.label === other.label && this.href === other.href;
  }

  toDOM(): HTMLElement {
    const a = document.createElement('a');
    a.className = 'cm-md-link';
    a.textContent = this.label;
    a.href = this.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = translate('livePreview.opensInANewTab', { value1: this.href });
    a.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
    return a;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class InternalLinkWidget extends LocalizedWidget {
  constructor(
    private readonly label: string,
    private readonly href: string,
    private readonly onOpen?: (href: string) => void,
  ) {
    super();
  }

  eq(other: InternalLinkWidget): boolean {
    if (this.language !== other.language) return false;
    return this.label === other.label && this.href === other.href;
  }

  toDOM(view: EditorView): HTMLElement {
    const link = document.createElement('span');
    link.className = 'cm-md-link';
    link.textContent = this.label;
    link.title = translate('livePreview.openAltClickToEdit', { value1: this.href });

    link.addEventListener('mousedown', (e) => {
      if (this.onOpen && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        this.onOpen(this.href);
        return;
      }
      view.focus();
    });

    return link;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// --- StateField for multi-line YAML frontmatter ---

function buildFrontmatterDecorations(state: EditorState): DecorationSet {
  const fm = detectFrontmatter(state.doc);
  if (!fm) return Decoration.none;

  const active = isSelectionOverlapping(state, fm.from, fm.to);
  const decos: Range<Decoration>[] = [];

  if (!active) {
    decos.push(
      Decoration.replace({
        widget: new FrontmatterWidget(fm.fieldCount),
        block: true,
      }).range(fm.from, fm.to),
    );
  } else {
    const endLine = state.doc.lineAt(fm.to).number;
    for (let n = 1; n <= endLine; n++) {
      const line = state.doc.line(n);
      decos.push(
        Decoration.line({
          class:
            n === 1
              ? 'cm-md-fm-line cm-md-fm-first'
              : n === endLine
                ? 'cm-md-fm-line cm-md-fm-last'
                : 'cm-md-fm-line',
        }).range(line.from),
      );
    }
  }

  return Decoration.set(decos, true);
}

const frontmatterField = StateField.define<DecorationSet>({
  create(state) {
    return buildFrontmatterDecorations(state);
  },
  update(value, tr) {
    if (tr.docChanged || tr.selection) {
      return buildFrontmatterDecorations(tr.state);
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// --- ViewPlugin for Live Preview decorations ---

function buildLivePreviewDecorations(
  view: EditorView,
  options: LivePreviewOptions,
): DecorationSet {
  const { state } = view;
  const decos: Range<Decoration>[] = [];
  const replacedSpans: Array<[number, number]> = [];
  const codeRanges: Array<[number, number]> = [];
  const fm = detectFrontmatter(state.doc);
  const fmEnd = fm ? fm.to : -1;

  const canReplace = (from: number, to: number): boolean => {
    if (from >= to) return false;
    if (fm && from <= fmEnd) return false;
    for (const [rFrom, rTo] of replacedSpans) {
      if (from < rTo && to > rFrom) return false;
    }
    return true;
  };

  const addReplace = (from: number, to: number, deco: Decoration): boolean => {
    if (!canReplace(from, to)) return false;
    replacedSpans.push([from, to]);
    decos.push(deco.range(from, to));
    return true;
  };

  const isInsideCode = (from: number, to: number): boolean => {
    for (const [cFrom, cTo] of codeRanges) {
      if (from >= cFrom && to <= cTo) return true;
    }
    return false;
  };

  const tree = syntaxTree(state);

  for (const { from: visFrom, to: visTo } of view.visibleRanges) {
    // 1. Walk Lezer Markdown syntax tree
    tree.iterate({
      from: visFrom,
      to: visTo,
      enter(node) {
        if (fm && node.to <= fmEnd) return false;

        const name = node.name;

        // Headings H1-H6
        if (/^ATXHeading[1-6]$/.test(name)) {
          const level = Number(name.charAt(name.length - 1));
          const line = state.doc.lineAt(node.from);
          decos.push(Decoration.line({ class: `cm-md-h${level}` }).range(line.from));
          const active = isLineActive(state, line.from, line.to);
          const text = line.text;
          const match = text.match(/^(#{1,6})\s+/);
          if (match) {
            const markEnd = line.from + match[0].length;
            if (!active) {
              addReplace(line.from, markEnd, Decoration.replace({}));
            } else {
              decos.push(
                Decoration.mark({ class: 'cm-md-syntax' }).range(line.from, markEnd),
              );
            }
          }
          return;
        }

        // Strong (**...**)
        if (name === 'StrongEmphasis') {
          const active = isSelectionOverlapping(state, node.from, node.to);
          decos.push(Decoration.mark({ class: 'cm-md-bold' }).range(node.from, node.to));
          if (!active) {
            const text = state.doc.sliceString(node.from, node.to);
            const mLen = text.startsWith('**') || text.startsWith('__') ? 2 : 0;
            if (mLen > 0 && node.to - node.from > mLen * 2) {
              addReplace(node.from, node.from + mLen, Decoration.replace({}));
              addReplace(node.to - mLen, node.to, Decoration.replace({}));
            }
          } else {
            const text = state.doc.sliceString(node.from, node.to);
            const mLen = text.startsWith('**') || text.startsWith('__') ? 2 : 0;
            if (mLen > 0 && node.to - node.from > mLen * 2) {
              decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.from, node.from + mLen));
              decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.to - mLen, node.to));
            }
          }
          return;
        }

        // Emphasis (*...* / _..._)
        if (name === 'Emphasis') {
          const active = isSelectionOverlapping(state, node.from, node.to);
          decos.push(Decoration.mark({ class: 'cm-md-italic' }).range(node.from, node.to));
          if (!active) {
            if (node.to - node.from > 2) {
              addReplace(node.from, node.from + 1, Decoration.replace({}));
              addReplace(node.to - 1, node.to, Decoration.replace({}));
            }
          } else if (node.to - node.from > 2) {
            decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.from, node.from + 1));
            decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.to - 1, node.to));
          }
          return;
        }

        // Strikethrough (~~...~~)
        if (name === 'Strikethrough') {
          const active = isSelectionOverlapping(state, node.from, node.to);
          decos.push(Decoration.mark({ class: 'cm-md-strike' }).range(node.from, node.to));
          if (!active) {
            if (node.to - node.from > 4) {
              addReplace(node.from, node.from + 2, Decoration.replace({}));
              addReplace(node.to - 2, node.to, Decoration.replace({}));
            }
          } else if (node.to - node.from > 4) {
            decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.from, node.from + 2));
            decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.to - 2, node.to));
          }
          return;
        }

        // InlineCode (`...`)
        if (name === 'InlineCode') {
          codeRanges.push([node.from, node.to]);
          const active = isSelectionOverlapping(state, node.from, node.to);
          decos.push(Decoration.mark({ class: 'cm-md-inline-code' }).range(node.from, node.to));
          const text = state.doc.sliceString(node.from, node.to);
          const openMatch = text.match(/^`+/);
          const tickLen = openMatch ? openMatch[0].length : 0;
          if (tickLen > 0 && node.to - node.from > tickLen * 2) {
            if (!active) {
              addReplace(node.from, node.from + tickLen, Decoration.replace({}));
              addReplace(node.to - tickLen, node.to, Decoration.replace({}));
            } else {
              decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.from, node.from + tickLen));
              decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(node.to - tickLen, node.to));
            }
          }
          return false;
        }

        // FencedCode (```...```)
        if (name === 'FencedCode') {
          codeRanges.push([node.from, node.to]);
          const startLine = state.doc.lineAt(node.from).number;
          const endLine = state.doc.lineAt(node.to).number;
          const active = isSelectionOverlapping(state, node.from, node.to);
          for (let ln = startLine; ln <= endLine; ln++) {
            const line = state.doc.line(ln);
            const isFence = ln === startLine || ln === endLine;
            let cls = 'cm-md-codeblock-line';
            if (ln === startLine) cls += ' cm-md-codeblock-first';
            if (ln === endLine) cls += ' cm-md-codeblock-last';
            if (isFence && !active) cls += ' cm-md-codeblock-fence-dim';
            decos.push(Decoration.line({ class: cls }).range(line.from));
          }
          return false;
        }

        // Blockquote (>) — including Obsidian/GitHub callouts (> [!type] Title)
        if (name === 'Blockquote') {
          const startLine = state.doc.lineAt(node.from).number;
          const endLine = state.doc.lineAt(node.to).number;
          const firstLine = state.doc.line(startLine);
          const callout = parseCalloutHeader(firstLine.text);

          if (callout) {
            for (let ln = startLine; ln <= endLine; ln++) {
              const line = state.doc.line(ln);
              let cls = `cm-md-callout cm-md-callout-${callout.family}`;
              if (ln === startLine) cls += ' cm-md-callout-first';
              if (ln === endLine) cls += ' cm-md-callout-last';
              decos.push(Decoration.line({ class: cls }).range(line.from));

              const active = isLineActive(state, line.from, line.to);
              if (ln === startLine) {
                if (!active) {
                  addReplace(
                    line.from,
                    line.to,
                    Decoration.replace({
                      widget: new CalloutHeaderWidget(callout.family, callout.title),
                    }),
                  );
                } else {
                  const prefixMatch = line.text.match(/^(\s*>\s*\[![A-Za-z0-9_-]+\][+-]?\s*)/);
                  if (prefixMatch) {
                    decos.push(
                      Decoration.mark({ class: 'cm-md-syntax' }).range(
                        line.from,
                        line.from + prefixMatch[1].length,
                      ),
                    );
                  }
                }
              } else {
                const m = line.text.match(/^(\s*>\s?)/);
                if (m) {
                  const mEnd = line.from + m[1].length;
                  if (!active) {
                    addReplace(line.from, mEnd, Decoration.replace({}));
                  } else {
                    decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(line.from, mEnd));
                  }
                }
              }
            }
            return;
          }

          for (let ln = startLine; ln <= endLine; ln++) {
            const line = state.doc.line(ln);
            decos.push(Decoration.line({ class: 'cm-md-quote-line' }).range(line.from));
            const active = isLineActive(state, line.from, line.to);
            const m = line.text.match(/^(\s*>\s?)/);
            if (m) {
              const mEnd = line.from + m[1].length;
              if (!active) {
                addReplace(line.from, mEnd, Decoration.replace({}));
              } else {
                decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(line.from, mEnd));
              }
            }
          }
          return;
        }

        // HorizontalRule (--- / ***)
        if (name === 'HorizontalRule') {
          const line = state.doc.lineAt(node.from);
          if (!isLineActive(state, line.from, line.to)) {
            addReplace(
              line.from,
              line.to,
              Decoration.replace({ widget: new HorizontalRuleWidget() }),
            );
          } else {
            decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(line.from, line.to));
          }
          return false;
        }

        // Link ([text](url)) — excluding images (![alt](url))
        if (name === 'Link') {
          const active = isSelectionOverlapping(state, node.from, node.to);
          const raw = state.doc.sliceString(node.from, node.to);
          const match = raw.match(/^\[((?:\\.|[^\]\\])*)\]\(([^)]+)\)$/);
          if (match) {
            const label = match[1];
            const href = match[2].trim();
            if (!active) {
              if (isExternalUrl(href)) {
                addReplace(
                  node.from,
                  node.to,
                  Decoration.replace({
                    widget: new ExternalLinkWidget(
                      unescapeMarkdownLinkText(label) || href,
                      href,
                    ),
                  }),
                );
              } else if (
                options.onOpenMarkdownLink &&
                (options.canOpenMarkdownLink?.() ?? true) &&
                !href.startsWith('#') &&
                !/^(mailto|tel):/i.test(href)
              ) {
                addReplace(
                  node.from,
                  node.to,
                  Decoration.replace({
                    widget: new InternalLinkWidget(
                      unescapeMarkdownLinkText(label) || href,
                      href,
                      options.onOpenMarkdownLink,
                    ),
                  }),
                );
              } else {
                // Non-file local link (e.g. #anchor): hide [ ] (url), keep text styled
                const labelStart = node.from + 1;
                const labelEnd = labelStart + label.length;
                addReplace(node.from, labelStart, Decoration.replace({}));
                addReplace(labelEnd, node.to, Decoration.replace({}));
                if (labelEnd > labelStart) {
                  decos.push(Decoration.mark({ class: 'cm-md-link' }).range(labelStart, labelEnd));
                }
              }
            } else {
              decos.push(Decoration.mark({ class: 'cm-md-link-raw' }).range(node.from, node.to));
            }
          }
          return false;
        }
      },
    });

    // 2. Line-level pass for tasks, bullets, <u>...</u>, [[wikilinks]], and images
    const startLine = state.doc.lineAt(visFrom).number;
    const endLine = state.doc.lineAt(visTo).number;
    const currentFilePath = options.getFilePath();
    const excalidrawVersions = state.field(excalidrawVersionsField, false);

    for (let ln = startLine; ln <= endLine; ln++) {
      const line = state.doc.line(ln);
      if (fm && line.to <= fmEnd) continue;
      if (isInsideCode(line.from, line.to)) continue;

      const text = line.text;
      // 2.0 Visual indentation boost for nested list lines (proportional sans-serif spaces are very narrow)
      const listIndentMatch = text.match(/^([ \t]+)(?:[-*+]|\d+\.)\s/);
      if (listIndentMatch) {
        let indentWidth = 0;
        for (const ch of listIndentMatch[1]) {
          indentWidth += ch === '\t' ? 4 : 1;
        }
        const extraPx = indentWidth * 8;
        decos.push(
          Decoration.line({
            attributes: { style: `padding-left: calc(${2 + extraPx}px + var(--cm-bt-hang, 0px))` },
          }).range(line.from),
        );
      }

      // 2a. Task list checkboxes: - [ ] or - [x] (including inside callouts/blockquotes)
      const taskMatch = text.match(/^(\s*(?:>\s*)?)([-*+])\s+(\[([ xX])\])(\s+)/);
      if (taskMatch) {
        const indentLen = taskMatch[1].length;
        const markerStart = line.from + indentLen;
        const bracketOffset = indentLen + taskMatch[2].length + 1;
        const bracketPos = line.from + bracketOffset;
        const markerEnd = line.from + taskMatch[0].length - taskMatch[5].length;
        const checked = taskMatch[4].toLowerCase() === 'x';

        if (checked) {
          decos.push(Decoration.line({ class: 'cm-md-task-done' }).range(line.from));
        }

        // Show raw syntax only if cursor is right inside the "- [ ]" marker itself
        const cursorInMarker = isSelectionOverlapping(state, markerStart, markerEnd);
        if (!cursorInMarker) {
          addReplace(
            markerStart,
            markerEnd,
            Decoration.replace({ widget: new CheckboxWidget(checked, bracketPos) }),
          );
        }
      } else {
        // 2b. Unordered bullet list: - / * / + (including inside callouts/blockquotes)
        const bulletMatch = text.match(/^(\s*(?:>\s*)?)([-*+])\s+/);
        if (bulletMatch) {
          const indentLen = bulletMatch[1].length;
          const markerStart = line.from + indentLen;
          const markerEnd = markerStart + 1;
          const cursorInMarker = isSelectionOverlapping(state, markerStart, markerEnd);
          if (!cursorInMarker) {
            addReplace(
              markerStart,
              markerEnd,
              Decoration.replace({ widget: new BulletWidget() }),
            );
          } else {
            decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(markerStart, markerEnd));
          }
        }
      }

      // 2c. Underline: <u>...</u>
      const underlineRe = /<u>([\s\S]*?)<\/u>/g;
      let uMatch: RegExpExecArray | null;
      while ((uMatch = underlineRe.exec(text)) !== null) {
        const uFrom = line.from + uMatch.index;
        const uTo = uFrom + uMatch[0].length;
        if (isInsideCode(uFrom, uTo)) continue;
        const innerFrom = uFrom + 3;
        const innerTo = uTo - 4;
        if (innerTo <= innerFrom) continue;

        decos.push(Decoration.mark({ class: 'cm-md-underline' }).range(innerFrom, innerTo));
        if (!isSelectionOverlapping(state, uFrom, uTo)) {
          addReplace(uFrom, innerFrom, Decoration.replace({}));
          addReplace(innerTo, uTo, Decoration.replace({}));
        } else {
          decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(uFrom, innerFrom));
          decos.push(Decoration.mark({ class: 'cm-md-syntax' }).range(innerTo, uTo));
        }
      }

      // 2d. Obsidian image embeds: ![[image.png]] or ![[image.png|400]]
      const rootKey = options.getRootKey?.() ?? 'default';
      const knownFiles = options.getKnownFiles?.();
      const canOpenDesktopLink = options.canOpenMarkdownLink?.() ?? true;

      const wikiImgRe = /!\[\[([^\]]+)\]\]/g;
      let wImg: RegExpExecArray | null;
      while ((wImg = wikiImgRe.exec(text)) !== null) {
        const mFrom = line.from + wImg.index;
        const mTo = mFrom + wImg[0].length;
        if (isInsideCode(mFrom, mTo)) continue;
        const resolved = resolveImageSrc(wImg[1], currentFilePath, excalidrawVersions, {
          isWikiEmbed: true,
          knownFiles,
        });
        if (!resolved) continue;
        const alt = wImg[1].split('|')[0].trim();
        const openSketchHandler =
          resolved.isExcalidraw && canOpenDesktopLink
            ? resolved.resolvedPath && options.onOpenExcalidrawPath
              ? () => options.onOpenExcalidrawPath?.(resolved.resolvedPath!)
              : options.onOpenMarkdownLink
                ? () => options.onOpenMarkdownLink?.(resolved.rawHref)
                : undefined
            : undefined;
        const widget: WidgetType =
          resolved.isExcalidrawJson && resolved.resolvedPath
            ? new ExcalidrawJsonPreviewWidget(
                rootKey,
                resolved.resolvedPath,
                resolved.version,
                alt,
                openSketchHandler,
                options.onOpenImage,
              )
            : new ImageWidget(
                resolved.src,
                alt,
                openSketchHandler ?? options.onOpenImage,
                resolved.isExcalidraw,
              );
        if (!isSelectionOverlapping(state, mFrom, mTo)) {
          addReplace(mFrom, mTo, Decoration.replace({ widget }));
        } else {
          decos.push(Decoration.widget({ widget, side: 1 }).range(mTo));
        }
      }

      // 2e. Standard Markdown images: ![alt](path)
      const mdImgRe = /!\[([^\]]*)\]\(([^)]+)\)/g;
      let mImg: RegExpExecArray | null;
      while ((mImg = mdImgRe.exec(text)) !== null) {
        const mFrom = line.from + mImg.index;
        const mTo = mFrom + mImg[0].length;
        if (isInsideCode(mFrom, mTo)) continue;
        const resolved = resolveImageSrc(mImg[2], currentFilePath, excalidrawVersions, {
          isWikiEmbed: false,
          knownFiles,
        });
        if (!resolved) continue;
        const alt = mImg[1] || mImg[2];
        const openSketchHandler =
          resolved.isExcalidraw && canOpenDesktopLink
            ? resolved.resolvedPath && options.onOpenExcalidrawPath
              ? () => options.onOpenExcalidrawPath?.(resolved.resolvedPath!)
              : options.onOpenMarkdownLink
                ? () => options.onOpenMarkdownLink?.(resolved.rawHref)
                : undefined
            : undefined;
        const widget: WidgetType =
          resolved.isExcalidrawJson && resolved.resolvedPath
            ? new ExcalidrawJsonPreviewWidget(
                rootKey,
                resolved.resolvedPath,
                resolved.version,
                alt,
                openSketchHandler,
                options.onOpenImage,
              )
            : new ImageWidget(
                resolved.src,
                alt,
                openSketchHandler ?? options.onOpenImage,
                resolved.isExcalidraw,
              );
        if (!isSelectionOverlapping(state, mFrom, mTo)) {
          addReplace(mFrom, mTo, Decoration.replace({ widget }));
        } else {
          decos.push(Decoration.widget({ widget, side: 1 }).range(mTo));
        }
      }

      // 2f. Obsidian wikilinks: [[target]] or [[target|alias]] (not preceded by !)
      const wikiLinkRe = /\[\[([^\]]+)\]\]/g;
      let wLink: RegExpExecArray | null;
      while ((wLink = wikiLinkRe.exec(text)) !== null) {
        if (wLink.index > 0 && text[wLink.index - 1] === '!') continue;
        const mFrom = line.from + wLink.index;
        const mTo = mFrom + wLink[0].length;
        if (isInsideCode(mFrom, mTo)) continue;
        const parts = wLink[1].split('|');
        const target = parts[0].trim();
        const display = (parts[1] ?? parts[0]).trim();
        if (!target) continue;

        if (!isSelectionOverlapping(state, mFrom, mTo)) {
          addReplace(
            mFrom,
            mTo,
            Decoration.replace({
              widget: new WikiLinkWidget(display, target, options.onOpenWikiLink),
            }),
          );
        } else {
          decos.push(Decoration.mark({ class: 'cm-md-wikilink-raw' }).range(mFrom, mTo));
        }
      }
    }
  }

  return Decoration.set(decos, true);
}

export function createLivePreviewExtension(options: LivePreviewOptions): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildLivePreviewDecorations(view, options);
      }

      update(update: ViewUpdate) {
        const versionsChanged =
          update.startState.field(excalidrawVersionsField, false) !==
          update.state.field(excalidrawVersionsField, false);
        if (
          update.transactions.some((tr) => tr.effects.some((effect) => effect.is(setEditorLanguage))) ||
          versionsChanged ||
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state)
        ) {
          this.decorations = buildLivePreviewDecorations(update.view, options);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );

  return [frontmatterField, excalidrawVersionsField, plugin];
}
