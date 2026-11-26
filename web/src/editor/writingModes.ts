import { Extension, Range } from '@codemirror/state';
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
} from '@codemirror/view';
import { externalReloadAnnotation } from './contentSync';

/**
 * iA Writer-style paragraph focus mode:
 * Keeps the active paragraph (contiguous non-empty lines around cursor) at full contrast
 * and dims all surrounding lines with `.cm-focus-dim`.
 */
function buildFocusDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const doc = state.doc;
  const headLine = doc.lineAt(state.selection.main.head).number;

  // Expand upwards and downwards until an empty/whitespace-only line
  let paraStart = headLine;
  while (paraStart > 1 && doc.line(paraStart - 1).text.trim().length > 0) {
    paraStart -= 1;
  }

  let paraEnd = headLine;
  while (paraEnd < doc.lines && doc.line(paraEnd + 1).text.trim().length > 0) {
    paraEnd += 1;
  }

  // If cursor is currently on an empty line, keep just that line un-dimmed
  if (doc.line(headLine).text.trim().length === 0) {
    paraStart = headLine;
    paraEnd = headLine;
  }

  const decos: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    const first = doc.lineAt(from).number;
    const last = doc.lineAt(to).number;
    for (let ln = first; ln <= last; ln++) {
      if (ln < paraStart || ln > paraEnd) {
        decos.push(Decoration.line({ class: 'cm-focus-dim' }).range(doc.line(ln).from));
      }
    }
  }

  return Decoration.set(decos, true);
}

export function createFocusParagraphExtension(enabled: boolean): Extension {
  if (!enabled) return [];

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildFocusDecorations(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged) {
          this.decorations = buildFocusDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );
}

/**
 * Typewriter scrolling:
 * Keeps the active cursor line vertically centered in the editor's scroll container
 * while typing and navigating (even near the very end of the document).
 */
export function createTypewriterExtension(enabled: boolean): Extension {
  if (!enabled) return [];

  return EditorView.updateListener.of((update) => {
    if (!update.docChanged && !update.selectionSet) return;
    if (update.transactions.some((tr) => tr.annotation(externalReloadAnnotation))) return;
    const view = update.view;
    const head = view.state.selection.main.head;

    requestAnimationFrame(() => {
      if (!view.dom.isConnected) return;
      const coords = view.coordsAtPos(head);
      if (!coords) return;
      const scroller = view.scrollDOM;
      const scrollerRect = scroller.getBoundingClientRect();
      const targetCenter = scrollerRect.top + scrollerRect.height / 2;
      const cursorCenter = (coords.top + coords.bottom) / 2;
      const delta = cursorCenter - targetCenter;
      if (Math.abs(delta) > 2) {
        scroller.scrollTop += delta;
      }
    });
  });
}
