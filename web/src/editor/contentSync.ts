import { Annotation, EditorSelection, EditorState, Transaction, TransactionSpec } from '@codemirror/state';

/**
 * Annotation marking transactions that sync state from disk (or conflict merge already persisted
 * via App state) so MarkdownEditor's onChange listener does not re-trigger autosave and
 * typewriter scrolling does not hijack the user's reading scroll position.
 */
export const externalReloadAnnotation = Annotation.define<boolean>();

export interface MinimalTextChange {
  from: number;
  to: number;
  insert: string;
}

/**
 * Computes the minimal single contiguous change span transforming `oldText` into `nextText`.
 * Keeping the change localized avoids unnecessarily invalidating untouched widgets/lines.
 */
export function computeMinimalChange(oldText: string, nextText: string): MinimalTextChange | null {
  if (oldText === nextText) return null;

  let prefix = 0;
  const minLen = Math.min(oldText.length, nextText.length);
  while (prefix < minLen && oldText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let oldEnd = oldText.length;
  let nextEnd = nextText.length;
  while (
    oldEnd > prefix &&
    nextEnd > prefix &&
    oldText.charCodeAt(oldEnd - 1) === nextText.charCodeAt(nextEnd - 1)
  ) {
    oldEnd -= 1;
    nextEnd -= 1;
  }

  return {
    from: prefix,
    to: oldEnd,
    insert: nextText.slice(prefix, nextEnd),
  };
}

export interface ReplaceContentOptions {
  /** Whether this replacement should be recorded in CodeMirror's undo history. Default: false. */
  addToHistory?: boolean;
  /** Whether updateListener should emit onChange back to React state. Default: same as addToHistory. */
  emitChange?: boolean;
}

/**
 * Builds a CodeMirror TransactionSpec that replaces the editor document with `nextContent`
 * while preserving the user's current selection (clamped to the new document length)
 * and controlling undo history + external-reload annotation.
 */
export function computeReplaceContentTransaction(
  state: EditorState,
  nextContent: string,
  options: ReplaceContentOptions = {},
): TransactionSpec | null {
  const oldContent = state.doc.toString();
  const change = computeMinimalChange(oldContent, nextContent);
  if (!change) return null;

  const addToHistory = options.addToHistory ?? false;
  const emitChange = options.emitChange ?? addToHistory;

  const currentSel = state.selection.main;
  const nextLength = nextContent.length;
  const clampedAnchor = Math.max(0, Math.min(currentSel.anchor, nextLength));
  const clampedHead = Math.max(0, Math.min(currentSel.head, nextLength));

  const annotations = [Transaction.addToHistory.of(addToHistory)];
  if (!emitChange) {
    annotations.push(externalReloadAnnotation.of(true));
  }

  return {
    changes: change,
    selection: EditorSelection.single(clampedAnchor, clampedHead),
    scrollIntoView: false,
    annotations,
  };
}
