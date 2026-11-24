import { Extension, Range } from '@codemirror/state';
import {
  Decoration,
  DecorationSet,
  EditorView,
  ViewPlugin,
  ViewUpdate,
} from '@codemirror/view';

const WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;
const WHOLE_WORD_RE = /^[\p{L}\p{N}_]{2,}$/u;

function isWordChar(ch: string): boolean {
  return ch.length === 1 && WORD_CHAR_RE.test(ch);
}

function buildWordHighlightDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const sel = state.selection.main;
  if (sel.empty || sel.to - sel.from < 2) return Decoration.none;

  const selected = state.doc.sliceString(sel.from, sel.to);
  if (selected.includes('\n') || !WHOLE_WORD_RE.test(selected)) {
    return Decoration.none;
  }

  // Ensure the selection itself is a whole word (not a slice inside a longer word)
  const beforeSel = sel.from > 0 ? state.doc.sliceString(sel.from - 1, sel.from) : '';
  const afterSel = sel.to < state.doc.length ? state.doc.sliceString(sel.to, sel.to + 1) : '';
  if (isWordChar(beforeSel) || isWordChar(afterSel)) {
    return Decoration.none;
  }

  const needle = selected.toLocaleLowerCase('sv');
  const needleLen = selected.length;
  const decos: Range<Decoration>[] = [];
  const doc = state.doc;

  for (const { from: visFrom, to: visTo } of view.visibleRanges) {
    const startLine = doc.lineAt(visFrom).number;
    const endLine = doc.lineAt(visTo).number;

    for (let ln = startLine; ln <= endLine; ln++) {
      const line = doc.line(ln);
      const lowerText = line.text.toLocaleLowerCase('sv');
      let idx = 0;

      while (idx <= lowerText.length - needleLen) {
        const found = lowerText.indexOf(needle, idx);
        if (found === -1) break;

        const mFrom = line.from + found;
        const mTo = mFrom + needleLen;
        idx = found + 1;

        // Skip the active selection itself
        if (mFrom === sel.from && mTo === sel.to) continue;

        // Whole-word boundary check (Unicode-aware, supports åäöÅÄÖ)
        const charBefore = found > 0 ? line.text[found - 1] : '';
        const charAfter = found + needleLen < line.text.length ? line.text[found + needleLen] : '';
        if (isWordChar(charBefore) || isWordChar(charAfter)) continue;

        decos.push(Decoration.mark({ class: 'cm-word-match' }).range(mFrom, mTo));
      }
    }
  }

  return Decoration.set(decos, true);
}

export function createWordHighlightExtension(enabled: boolean): Extension {
  if (!enabled) return [];

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildWordHighlightDecorations(view);
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged) {
          this.decorations = buildWordHighlightDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );
}
