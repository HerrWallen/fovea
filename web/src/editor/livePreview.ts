import { syntaxTree } from '@codemirror/language';
import {
  EditorState,
  Extension,
  Range,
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
import { buildAssetUrl } from '../api';
import { getParentDir } from '../lib/storage';

export interface LivePreviewOptions {
  /** Current open document path (used to resolve relative image paths). */
  getFilePath: () => string;
  /** Callback when user clicks a [[wikilink]] in Live Preview. */
  onOpenWikiLink?: (target: string) => void;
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

function detectFrontmatter(doc: EditorState['doc']): FrontmatterRange | null {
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

function isExternalUrl(src: string): boolean {
  return /^https?:\/\//i.test(src) || src.startsWith('data:image/');
}

function resolveImageSrc(rawSrc: string, currentFilePath: string): string | null {
  const cleaned = rawSrc.trim().replace(/^<|>$/g, '');
  if (!cleaned) return null;
  if (isExternalUrl(cleaned)) return cleaned;

  // Strip optional Obsidian size/alias suffix (e.g. "photo.png|400")
  const withoutAlias = cleaned.split('|')[0].trim();
  if (!withoutAlias) return null;

  // Decode URI components if markdown encoded spaces (%20)
  let decoded = withoutAlias;
  try {
    decoded = decodeURIComponent(withoutAlias);
  } catch {
    // keep raw
  }

  // Normalize leading ./ and relative ../ against the current document's folder
  const fromDir = getParentDir(currentFilePath);
  if (decoded.startsWith('./') || decoded.startsWith('../')) {
    const baseParts = fromDir ? fromDir.split('/') : [];
    const relParts = decoded.split('/');
    for (const part of relParts) {
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (baseParts.length === 0) return null;
        baseParts.pop();
      } else {
        baseParts.push(part);
      }
    }
    return buildAssetUrl(baseParts.join('/'), '');
  }

  return buildAssetUrl(decoded, fromDir);
}

// --- Widgets ---

class FrontmatterWidget extends WidgetType {
  constructor(private readonly fieldCount: number) {
    super();
  }

  eq(other: FrontmatterWidget): boolean {
    return this.fieldCount === other.fieldCount;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-md-frontmatter-pill';
    wrapper.setAttribute('role', 'button');
    wrapper.setAttribute('tabindex', '0');
    wrapper.title = 'Klicka för att visa och redigera YAML-frontmatter';

    const label = document.createElement('span');
    label.className = 'cm-md-frontmatter-label';
    label.textContent =
      this.fieldCount === 1
        ? 'Egenskaper · 1 fält'
        : `Egenskaper · ${this.fieldCount} fält`;
    wrapper.appendChild(label);

    const hint = document.createElement('span');
    hint.className = 'cm-md-frontmatter-hint';
    hint.textContent = 'Redigera';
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

class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly bracketPos: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return this.checked === other.checked && this.bracketPos === other.bracketPos;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = this.checked;
    input.className = 'cm-md-checkbox';
    input.setAttribute('aria-label', this.checked ? 'Avbockad uppgift' : 'Ej avbockad uppgift');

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

class ImageWidget extends WidgetType {
  constructor(
    private readonly src: string,
    private readonly alt: string,
  ) {
    super();
  }

  eq(other: ImageWidget): boolean {
    return this.src === other.src && this.alt === other.alt;
  }

  toDOM(): HTMLElement {
    const container = document.createElement('span');
    container.className = 'cm-md-image-wrap';

    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.className = 'cm-md-image';
    img.loading = 'lazy';
    img.addEventListener('error', () => {
      container.classList.add('cm-md-image-error');
      container.textContent = `Bild kunde inte laddas: ${this.alt || this.src}`;
    });

    container.appendChild(img);
    return container;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class WikiLinkWidget extends WidgetType {
  constructor(
    private readonly display: string,
    private readonly target: string,
    private readonly onOpen?: (target: string) => void,
  ) {
    super();
  }

  eq(other: WikiLinkWidget): boolean {
    return this.display === other.display && this.target === other.target;
  }

  toDOM(view: EditorView): HTMLElement {
    const link = document.createElement('span');
    link.className = 'cm-md-wikilink';
    link.textContent = this.display;
    link.title = `Öppna "${this.target}"`;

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

class ExternalLinkWidget extends WidgetType {
  constructor(
    private readonly label: string,
    private readonly href: string,
  ) {
    super();
  }

  eq(other: ExternalLinkWidget): boolean {
    return this.label === other.label && this.href === other.href;
  }

  toDOM(): HTMLElement {
    const a = document.createElement('a');
    a.className = 'cm-md-link';
    a.textContent = this.label;
    a.href = this.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = `${this.href} (öppnas i ny flik)`;
    a.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
    return a;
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

        // Blockquote (>)
        if (name === 'Blockquote') {
          const startLine = state.doc.lineAt(node.from).number;
          const endLine = state.doc.lineAt(node.to).number;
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
          const match = raw.match(/^\[([^\]]*)\]\(([^)]+)\)$/);
          if (match) {
            const label = match[1];
            const href = match[2].trim();
            if (!active) {
              if (isExternalUrl(href)) {
                addReplace(
                  node.from,
                  node.to,
                  Decoration.replace({ widget: new ExternalLinkWidget(label || href, href) }),
                );
              } else {
                // Local/internal link: hide [ ] (url), keep text styled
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

    for (let ln = startLine; ln <= endLine; ln++) {
      const line = state.doc.line(ln);
      if (fm && line.to <= fmEnd) continue;
      if (isInsideCode(line.from, line.to)) continue;

      const text = line.text;
      const lineActive = isLineActive(state, line.from, line.to);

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
            attributes: { style: `padding-left: ${2 + extraPx}px` },
          }).range(line.from),
        );
      }

      // 2a. Task list checkboxes: - [ ] or - [x]
      const taskMatch = text.match(/^(\s*)([-*+])\s+(\[([ xX])\])(\s+)/);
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
        // 2b. Unordered bullet list: - / * / +
        const bulletMatch = text.match(/^(\s*)([-*+])\s+/);
        if (bulletMatch) {
          const indentLen = bulletMatch[1].length;
          const markerStart = line.from + indentLen;
          const markerEnd = markerStart + 1;
          if (!lineActive) {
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
      const wikiImgRe = /!\[\[([^\]]+)\]\]/g;
      let wImg: RegExpExecArray | null;
      while ((wImg = wikiImgRe.exec(text)) !== null) {
        const mFrom = line.from + wImg.index;
        const mTo = mFrom + wImg[0].length;
        if (isInsideCode(mFrom, mTo)) continue;
        const src = resolveImageSrc(wImg[1], currentFilePath);
        if (!src) continue;
        const alt = wImg[1].split('|')[0].trim();
        if (!isSelectionOverlapping(state, mFrom, mTo)) {
          addReplace(mFrom, mTo, Decoration.replace({ widget: new ImageWidget(src, alt) }));
        } else {
          decos.push(Decoration.widget({ widget: new ImageWidget(src, alt), side: 1 }).range(mTo));
        }
      }

      // 2e. Standard Markdown images: ![alt](path)
      const mdImgRe = /!\[([^\]]*)\]\(([^)]+)\)/g;
      let mImg: RegExpExecArray | null;
      while ((mImg = mdImgRe.exec(text)) !== null) {
        const mFrom = line.from + mImg.index;
        const mTo = mFrom + mImg[0].length;
        if (isInsideCode(mFrom, mTo)) continue;
        const src = resolveImageSrc(mImg[2], currentFilePath);
        if (!src) continue;
        const alt = mImg[1] || mImg[2];
        if (!isSelectionOverlapping(state, mFrom, mTo)) {
          addReplace(mFrom, mTo, Decoration.replace({ widget: new ImageWidget(src, alt) }));
        } else {
          decos.push(Decoration.widget({ widget: new ImageWidget(src, alt), side: 1 }).range(mTo));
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
        if (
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

  return [frontmatterField, plugin];
}
