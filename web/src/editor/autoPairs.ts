import { isolateHistory } from '@codemirror/commands';
import { EditorState, Extension, Prec, TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { indentListItem, parseListLine } from '../lib/list-ops';

const OPEN_TO_CLOSE: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
  '`': '`',
  '*': '*',
  '_': '_',
};

const CLOSING_CHARS = new Set([')', ']', '}', '"', "'", '`', '*', '_']);
const NO_SPACE_AFTER_RE = /^[ \t)\]}"'`*_.,;:!?]/;
const LETTER_RE = /\p{L}/u;

/**
 * Computes a transaction for auto-closing pairs, wrapping selection, or skipping over closing char.
 * Returns null if default typing behavior should proceed.
 */
export function computeAutoPairInput(
  state: EditorState,
  from: number,
  to: number,
  text: string,
): TransactionSpec | null {
  if (text.length !== 1) return null;

  const closeForOpen = OPEN_TO_CLOSE[text];
  const isClosing = CLOSING_CHARS.has(text);
  if (!closeForOpen && !isClosing) return null;

  const doc = state.doc;

  // 1. Selection wrap: keep selection inside the inserted pair
  if (from < to) {
    if (!closeForOpen) return null;
    const selected = doc.sliceString(from, to);
    return {
      changes: { from, to, insert: `${text}${selected}${closeForOpen}` },
      selection: { anchor: from + 1, head: to + 1 },
      userEvent: 'input.type',
    };
  }

  // Empty selection at `from`
  const prevChar = from > 0 ? doc.sliceString(from - 1, from) : '';
  const nextChar = from < doc.length ? doc.sliceString(from, from + 1) : '';

  // Special case: typing `*` inside an empty `*|` pair upgrades to bold `**|**`
  if (text === '*' && prevChar === '*' && nextChar === '*') {
    return {
      changes: { from, to: from, insert: '**' },
      selection: { anchor: from + 1 },
      userEvent: 'input.type',
    };
  }

  // 2. Skip over existing closing char directly ahead of cursor
  if (isClosing && nextChar === text) {
    // For symmetric quotes/emphasis, skip over when cursor is closing an open token
    return {
      selection: { anchor: from + 1 },
      userEvent: 'input.type',
    };
  }

  if (!closeForOpen) return null;

  // 3. Apostrophe guard: don't auto-close `'` immediately after a letter (e.g. "it's")
  if (text === "'" && prevChar && LETTER_RE.test(prevChar)) {
    return null;
  }

  // 4. Don't auto-close symmetric `_` or `*` mid-word after a letter unless opening fresh
  if (text === '_' && prevChar && LETTER_RE.test(prevChar)) {
    return null;
  }

  // Insert pair with cursor inside
  return {
    changes: { from, to: from, insert: `${text}${closeForOpen}` },
    selection: { anchor: from + 1 },
    userEvent: 'input.type',
  };
}

/**
 * Computes a transaction for Backspace inside an empty auto-pair (e.g. `(|)` -> ``).
 */
export function computeAutoPairBackspace(state: EditorState): TransactionSpec | null {
  const sel = state.selection.main;
  if (!sel.empty || sel.from === 0 || sel.from >= state.doc.length) return null;

  const prev = state.doc.sliceString(sel.from - 1, sel.from);
  const next = state.doc.sliceString(sel.from, sel.from + 1);
  if (OPEN_TO_CLOSE[prev] === next) {
    return {
      changes: { from: sel.from - 1, to: sel.from + 1, insert: '' },
      selection: { anchor: sel.from - 1 },
      userEvent: 'delete.backward',
    };
  }
  return null;
}

/**
 * Computes a transaction for semi-intelligent Tab:
 * Priority 2: Directly before a closing char of an auto-pair (including `**`) -> jump out,
 *             adding a trailing space ONLY if next char is not whitespace, closing char, or punctuation.
 * Priority 3: On a list line -> indent list item + children.
 * (Priority 1, table cells, is handled inside the interactive table widget itself.)
 */
export function computeSmartTab(state: EditorState): TransactionSpec | null {
  const sel = state.selection.main;
  const doc = state.doc;

  // Priority 2: Jump out of closing pair char(s) when selection is empty
  if (sel.empty && sel.from < doc.length) {
    const nextChar = doc.sliceString(sel.from, sel.from + 1);
    if (CLOSING_CHARS.has(nextChar)) {
      // Handle double closing `**` (bold) or `~~`
      let jumpLen = 1;
      if (
        nextChar === '*' &&
        sel.from + 1 < doc.length &&
        doc.sliceString(sel.from + 1, sel.from + 2) === '*'
      ) {
        jumpLen = 2;
      }

      const afterPos = sel.from + jumpLen;
      const charAfter = afterPos < doc.length ? doc.sliceString(afterPos, afterPos + 1) : '';
      const needsSpace = charAfter === '' || !NO_SPACE_AFTER_RE.test(charAfter);

      if (needsSpace) {
        return {
          changes: { from: afterPos, to: afterPos, insert: ' ' },
          selection: { anchor: afterPos + 1 },
          userEvent: 'input.type',
        };
      }
      return {
        selection: { anchor: afterPos },
      };
    }
  }

  // Priority 3: Indent list item + subtree
  return computeListIndentTransaction(state, 'indent');
}

export function computeListIndentTransaction(
  state: EditorState,
  direction: 'indent' | 'outdent',
): TransactionSpec | null {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  const lineIndex = line.number - 1;
  if (!parseListLine(line.text, lineIndex)) return null;

  const lines = state.doc.toString().split('\n');
  const result = indentListItem(lines, lineIndex, direction);
  if (!result) return null;

  const nextText = result.lines.join('\n');
  if (nextText === state.doc.toString()) return null;

  const colOffset = sel.head - line.from;
  const delta = result.indentDelta ?? 0;

  // Calculate new line start in updated doc
  let newLineFrom = 0;
  for (let i = 0; i < result.newLineIndex; i++) {
    newLineFrom += result.lines[i].length + 1;
  }
  const newCol = Math.max(0, Math.min(result.lines[result.newLineIndex].length, colOffset + delta));

  return {
    changes: { from: 0, to: state.doc.length, insert: nextText },
    selection: { anchor: newLineFrom + newCol },
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  };
}

export function createAutoPairsExtension(enabled: boolean): Extension {
  if (!enabled) return [];

  const inputHandler = EditorView.inputHandler.of((view, from, to, text) => {
    const tr = computeAutoPairInput(view.state, from, to, text);
    if (!tr) return false;
    view.dispatch(tr);
    return true;
  });

  const keys = Prec.high(
    keymap.of([
      {
        key: 'Backspace',
        run: (view) => {
          const tr = computeAutoPairBackspace(view.state);
          if (!tr) return false;
          view.dispatch(tr);
          return true;
        },
      },
      {
        key: 'Tab',
        run: (view) => {
          const tr = computeSmartTab(view.state);
          if (!tr) return false;
          view.dispatch(tr);
          return true;
        },
      },
      {
        key: 'Shift-Tab',
        run: (view) => {
          const tr = computeListIndentTransaction(view.state, 'outdent');
          if (!tr) return false;
          view.dispatch(tr);
          return true;
        },
      },
    ]),
  );

  return [inputHandler, keys];
}
