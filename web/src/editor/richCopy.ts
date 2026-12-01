import { EditorState, Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { markdownToSemanticHtml } from '../lib/markdown-to-html';

/**
 * Extracts the selected Markdown text from an EditorState, joining multiple
 * non-empty selection ranges with the document's line break (matching CodeMirror's default copy).
 * Returns null if no text is selected.
 */
export function extractSelectedMarkdown(state: EditorState): string | null {
  const nonEmptyRanges = state.selection.ranges.filter((range) => !range.empty);
  if (nonEmptyRanges.length === 0) {
    return null;
  }
  return nonEmptyRanges
    .map((range) => state.doc.sliceString(range.from, range.to))
    .join(state.lineBreak);
}

function isEventInsideNestedEditable(event: ClipboardEvent, view: EditorView): boolean {
  const target = event.target;
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.closest('input, textarea')) {
    return true;
  }
  const editableHost = target.closest('[contenteditable="true"]');
  return editableHost !== null && editableHost !== view.contentDOM;
}

/**
 * Writes semantic HTML (`text/html`) to `event.clipboardData` for a Markdown selection.
 * Never throws so that CodeMirror's `text/plain` clipboard data is always preserved.
 */
export function appendRichHtmlToClipboard(
  event: ClipboardEvent,
  plainText: string,
  convert: (markdown: string) => string = markdownToSemanticHtml,
): boolean {
  if (!event.clipboardData || !plainText) {
    return false;
  }
  try {
    const html = convert(plainText);
    if (!html) {
      return false;
    }
    event.clipboardData.setData('text/html', html);
    return true;
  } catch {
    return false;
  }
}

interface RichCopyPluginValue {
  captureSelection(event: ClipboardEvent, view: EditorView): void;
  destroy(): void;
}

/**
 * CodeMirror extension that lets CodeMirror run its native copy/cut handling
 * (maintaining line-copy state, cut undo history, and `text/plain`), then appends
 * clean semantic HTML (`text/html`) on the bubbling clipboard event when text was selected.
 */
export function createRichCopyExtension(): Extension {
  return ViewPlugin.define<RichCopyPluginValue>(
    (view) => {
      const pendingSelections = new WeakMap<ClipboardEvent, string>();

      const handleAfterCopyOrCut = (event: ClipboardEvent) => {
        const plainText = pendingSelections.get(event);
        pendingSelections.delete(event);
        if (!plainText || !event.defaultPrevented) {
          return;
        }
        appendRichHtmlToClipboard(event, plainText);
      };

      view.dom.addEventListener('copy', handleAfterCopyOrCut);
      view.dom.addEventListener('cut', handleAfterCopyOrCut);

      return {
        captureSelection(event, currentView) {
          if (event.type === 'cut' && currentView.state.readOnly) {
            return;
          }
          if (isEventInsideNestedEditable(event, currentView)) {
            return;
          }
          const plainText = extractSelectedMarkdown(currentView.state);
          if (plainText) {
            pendingSelections.set(event, plainText);
          }
        },
        destroy() {
          view.dom.removeEventListener('copy', handleAfterCopyOrCut);
          view.dom.removeEventListener('cut', handleAfterCopyOrCut);
        },
      };
    },
    {
      eventObservers: {
        copy(event, view) {
          this.captureSelection(event, view);
        },
        cut(event, view) {
          this.captureSelection(event, view);
        },
      },
    },
  );
}
