import { EditorState, Extension, Range, StateEffect, StateField, TransactionSpec } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView } from '@codemirror/view';

export interface DocSearchMatch {
  from: number;
  to: number;
}

export interface DocSearchState {
  query: string;
  activeIndex: number;
  matches: DocSearchMatch[];
}

export const setDocSearchEffect = StateEffect.define<{
  query: string;
  activeIndex: number;
}>();

export function findDocumentMatches(docText: string, query: string): DocSearchMatch[] {
  if (!query) return [];
  const lowerDoc = docText.toLowerCase();
  const lowerQuery = query.toLowerCase();
  if (!lowerQuery) return [];

  const matches: DocSearchMatch[] = [];
  let pos = 0;
  while (pos <= lowerDoc.length - lowerQuery.length) {
    const idx = lowerDoc.indexOf(lowerQuery, pos);
    if (idx === -1) break;
    matches.push({ from: idx, to: idx + lowerQuery.length });
    pos = idx + lowerQuery.length;
  }
  return matches;
}

export function wrapMatchIndex(index: number, total: number): number {
  if (total <= 0) return -1;
  return ((index % total) + total) % total;
}

export function computeReplaceCurrentTransaction(
  state: EditorState,
  query: string,
  replacement: string,
  activeIndex: number,
): { tr: TransactionSpec; nextIndex: number; nextTotal: number } | null {
  const matches = findDocumentMatches(state.doc.toString(), query);
  if (matches.length === 0) return null;

  const idx = wrapMatchIndex(activeIndex, matches.length);
  const target = matches[idx];
  const delta = replacement.length - (target.to - target.from);

  // Recompute remaining matches after this replacement
  const nextDocText =
    state.doc.sliceString(0, target.from) + replacement + state.doc.sliceString(target.to);
  const nextMatches = findDocumentMatches(nextDocText, query);

  let nextIndex = -1;
  if (nextMatches.length > 0) {
    const afterOffset = target.to + delta;
    const foundAfter = nextMatches.findIndex((m) => m.from >= afterOffset);
    nextIndex = foundAfter !== -1 ? foundAfter : 0;
  }

  const nextCursorPos =
    nextIndex >= 0 ? nextMatches[nextIndex].from : target.from + replacement.length;

  return {
    tr: {
      changes: { from: target.from, to: target.to, insert: replacement },
      selection:
        nextIndex >= 0
          ? { anchor: nextMatches[nextIndex].from, head: nextMatches[nextIndex].to }
          : { anchor: nextCursorPos },
      effects: [
        setDocSearchEffect.of({ query, activeIndex: nextIndex }),
        EditorView.scrollIntoView(nextCursorPos, { y: 'center' }),
      ],
    },
    nextIndex,
    nextTotal: nextMatches.length,
  };
}

export function computeReplaceAllTransaction(
  state: EditorState,
  query: string,
  replacement: string,
): { tr: TransactionSpec; count: number } | null {
  const matches = findDocumentMatches(state.doc.toString(), query);
  if (matches.length === 0) return null;

  return {
    tr: {
      changes: matches.map((m) => ({ from: m.from, to: m.to, insert: replacement })),
      effects: setDocSearchEffect.of({ query, activeIndex: -1 }),
    },
    count: matches.length,
  };
}

export function computeJumpToLineTransaction(
  state: EditorState,
  lineNumber: number,
  query?: string,
): TransactionSpec {
  const clampedLine = Math.max(1, Math.min(lineNumber, state.doc.lines));
  const line = state.doc.line(clampedLine);
  let from = line.from;
  let to = line.from;

  const cleanQuery = query?.trim() ?? '';
  if (cleanQuery.length > 0) {
    const idx = line.text.toLowerCase().indexOf(cleanQuery.toLowerCase());
    if (idx !== -1) {
      from = line.from + idx;
      to = from + cleanQuery.length;
    }
  }

  return {
    selection: { anchor: from, head: to },
    effects: EditorView.scrollIntoView(from, { y: 'center' }),
  };
}

function buildSearchDecorations(searchState: DocSearchState): DecorationSet {
  if (!searchState.query || searchState.matches.length === 0) {
    return Decoration.none;
  }
  const decos: Range<Decoration>[] = [];
  for (let i = 0; i < searchState.matches.length; i++) {
    const match = searchState.matches[i];
    const isActive = i === searchState.activeIndex;
    decos.push(
      Decoration.mark({
        class: isActive ? 'cm-doc-search-match cm-doc-search-active' : 'cm-doc-search-match',
      }).range(match.from, match.to),
    );
  }
  return Decoration.set(decos, true);
}

export const docSearchField = StateField.define<DocSearchState>({
  create: () => ({ query: '', activeIndex: -1, matches: [] }),
  update(value, tr) {
    let query = value.query;
    let activeIndex = value.activeIndex;
    let needsRecompute = tr.docChanged;

    for (const effect of tr.effects) {
      if (effect.is(setDocSearchEffect)) {
        query = effect.value.query;
        activeIndex = effect.value.activeIndex;
        needsRecompute = true;
      }
    }

    if (!needsRecompute) return value;

    const matches = query ? findDocumentMatches(tr.newDoc.toString(), query) : [];
    const normalizedIdx =
      matches.length === 0 ? -1 : activeIndex >= 0 ? wrapMatchIndex(activeIndex, matches.length) : 0;

    return {
      query,
      activeIndex: normalizedIdx,
      matches,
    };
  },
  provide: (field) =>
    EditorView.decorations.from(field, (state) => buildSearchDecorations(state)),
});

export function createDocSearchExtension(): Extension {
  return docSearchField;
}
