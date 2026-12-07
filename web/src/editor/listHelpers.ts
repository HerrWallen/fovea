import { LocalizedWidget, setEditorLanguage } from './uiLanguage';
import { translate } from '../i18n/translations';
import { isolateHistory } from '@codemirror/commands';
import {
  EditorState,
  Extension,
  Prec,
  Range,
  StateEffect,
  StateField,
  TransactionSpec,
} from '@codemirror/state';
import {
  Decoration,
  DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import {
  getListSubtreeRange,
  moveListItem,
  moveListItemToLine,
  parseListLine,
} from '../lib/list-ops';

// --- State effects & fields for folded list items ---

const toggleFoldLineEffect = StateEffect.define<number>(); // 1-based line number

export const foldedLinesField = StateField.define<Set<number>>({
  create() {
    return new Set<number>();
  },
  update(value, tr) {
    let next = value;
    if (tr.docChanged && value.size > 0) {
      // Map existing folded line numbers safely across document edits
      const mapped = new Set<number>();
      for (const oldLineNo of value) {
        if (oldLineNo >= 1 && oldLineNo <= tr.startState.doc.lines) {
          const oldPos = tr.startState.doc.line(oldLineNo).from;
          const newPos = tr.changes.mapPos(oldPos, 1);
          const newLine = tr.state.doc.lineAt(newPos);
          if (parseListLine(newLine.text, newLine.number - 1)) {
            mapped.add(newLine.number);
          }
        }
      }
      next = mapped;
    }

    for (const eff of tr.effects) {
      if (eff.is(toggleFoldLineEffect)) {
        const copy = new Set(next);
        if (copy.has(eff.value)) {
          copy.delete(eff.value);
        } else {
          copy.add(eff.value);
        }
        next = copy;
      }
    }

    return next;
  },
});

class FoldedBadgeWidget extends LocalizedWidget {
  constructor(private readonly lineNumber: number) {
    super();
  }

  eq(other: FoldedBadgeWidget): boolean {
    if (this.language !== other.language) return false;
    return this.lineNumber === other.lineNumber;
  }

  toDOM(view: EditorView): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-list-folded-badge';
    btn.textContent = '▸ …';
    btn.title = translate('listHelpers.clickToExpandSubitems');
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({ effects: toggleFoldLineEffect.of(this.lineNumber) });
    });
    return btn;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const foldDecorationsField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(_value, tr) {
    const folded = tr.state.field(foldedLinesField);
    if (folded.size === 0) return Decoration.none;

    const lines = tr.state.doc.toString().split('\n');
    const decos: Range<Decoration>[] = [];
    const sorted = Array.from(folded).sort((a, b) => a - b);
    let coveredUntil = -1;

    for (const lineNo of sorted) {
      if (lineNo < 1 || lineNo > tr.state.doc.lines) continue;
      const lineIdx = lineNo - 1;
      if (lineIdx <= coveredUntil) continue;

      const sub = getListSubtreeRange(lines, lineIdx);
      if (!sub || sub.end <= sub.start) continue;

      const from = tr.state.doc.line(sub.start + 1).to;
      const to = tr.state.doc.line(sub.end + 1).to;
      if (to > from) {
        decos.push(
          Decoration.replace({
            widget: new FoldedBadgeWidget(lineNo),
          }).range(from, to),
        );
        coveredUntil = sub.end;
      }
    }

    return Decoration.set(decos, true);
  },
  provide: (f) => EditorView.decorations.from(f),
});

// --- Drag state (pointer/mouse-based for 100% reliability inside contenteditable) ---

interface DragState {
  sourceLineIndex: number;
  targetLineIndex: number | null;
  placeAfter: boolean;
}

const dragOverlayEffect = StateEffect.define<DragState | null>();

const dragOverlayField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(value, tr) {
    for (const eff of tr.effects) {
      if (eff.is(dragOverlayEffect)) {
        const st = eff.value;
        if (!st || st.targetLineIndex === null) return Decoration.none;
        const lineNo = st.targetLineIndex + 1;
        if (lineNo < 1 || lineNo > tr.state.doc.lines) return Decoration.none;
        const line = tr.state.doc.line(lineNo);
        return Decoration.set([
          Decoration.line({
            class: st.placeAfter ? 'cm-list-drop-after' : 'cm-list-drop-before',
          }).range(line.from),
        ]);
      }
    }
    return tr.docChanged ? Decoration.none : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// --- Hover controls widget (drag handle ⋮⋮ + optional fold arrow) ---

class ListGutterControlsWidget extends LocalizedWidget {
  constructor(
    private readonly lineNumber: number,
    private readonly hasChildren: boolean,
    private readonly isFolded: boolean,
  ) {
    super();
  }

  eq(other: ListGutterControlsWidget): boolean {
    if (this.language !== other.language) return false;
    return (
      this.lineNumber === other.lineNumber &&
      this.hasChildren === other.hasChildren &&
      this.isFolded === other.isFolded
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = `cm-list-gutter-controls${this.isFolded ? ' is-folded' : ''}`;
    wrap.contentEditable = 'false';

    // Drag handle (⋮⋮) using mousedown/mousemove/mouseup
    const handle = document.createElement('span');
    handle.className = 'cm-list-drag-handle';
    handle.textContent = '⋮⋮';
    handle.title = translate('listHelpers.dragToMoveThisItemAnd');

    handle.addEventListener('mousedown', (downEvent) => {
      if (downEvent.button !== 0) return;
      downEvent.preventDefault();
      downEvent.stopPropagation();

      const sourceLineIndex = this.lineNumber - 1;
      const st: DragState = {
        sourceLineIndex,
        targetLineIndex: null,
        placeAfter: false,
      };

      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'grabbing';
      document.body.style.userSelect = 'none';

      const computeTarget = (clientY: number) => {
        const contentRect = view.contentDOM.getBoundingClientRect();
        const sampleX = contentRect.left + Math.min(40, Math.max(8, contentRect.width / 4));
        const pos = view.posAtCoords({ x: sampleX, y: clientY });
        if (pos === null) return;

        const line = view.state.doc.lineAt(pos);
        const coords = view.coordsAtPos(line.from);
        const placeAfter = coords ? clientY > (coords.top + coords.bottom) / 2 : false;
        const targetLineIndex = line.number - 1;

        if (st.targetLineIndex !== targetLineIndex || st.placeAfter !== placeAfter) {
          st.targetLineIndex = targetLineIndex;
          st.placeAfter = placeAfter;
          view.dispatch({ effects: dragOverlayEffect.of({ ...st }) });
        }
      };

      const onMouseMove = (moveEvent: MouseEvent) => {
        moveEvent.preventDefault();
        computeTarget(moveEvent.clientY);
      };

      const onMouseUp = () => {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        view.dispatch({ effects: dragOverlayEffect.of(null) });

        if (st.targetLineIndex === null) return;
        const lines = view.state.doc.toString().split('\n');
        const moved = moveListItemToLine(lines, st.sourceLineIndex, st.targetLineIndex, st.placeAfter);
        if (!moved) return;

        const nextText = moved.lines.join('\n');
        if (nextText === view.state.doc.toString()) return;

        let newLineFrom = 0;
        for (let i = 0; i < moved.newLineIndex; i++) {
          newLineFrom += moved.lines[i].length + 1;
        }

        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: nextText },
          selection: { anchor: newLineFrom },
          annotations: isolateHistory.of('full'),
          scrollIntoView: true,
        });
        view.focus();
      };

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    });

    wrap.appendChild(handle);

    // Fold toggle arrow (only on items with children)
    if (this.hasChildren) {
      const foldBtn = document.createElement('button');
      foldBtn.type = 'button';
      foldBtn.className = 'cm-list-fold-btn';
      foldBtn.textContent = this.isFolded ? '▸' : '▾';
      foldBtn.title = this.isFolded ? translate('listHelpers.expandSubitems') : translate('listHelpers.collapseSubitems');
      foldBtn.setAttribute('aria-label', foldBtn.title);
      foldBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        view.dispatch({ effects: toggleFoldLineEffect.of(this.lineNumber) });
      });
      wrap.appendChild(foldBtn);
    }

    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

// --- Pure transaction builders (exported for unit tests) ---

export function computeMoveListItemTransaction(
  state: EditorState,
  direction: 'up' | 'down',
): TransactionSpec | null {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);
  const lineIndex = line.number - 1;
  if (!parseListLine(line.text, lineIndex)) return null;

  const lines = state.doc.toString().split('\n');
  const result = moveListItem(lines, lineIndex, direction);
  if (!result) return null;

  const nextText = result.lines.join('\n');
  const colOffset = sel.head - line.from;
  let newLineFrom = 0;
  for (let i = 0; i < result.newLineIndex; i++) {
    newLineFrom += result.lines[i].length + 1;
  }
  const newCol = Math.min(result.lines[result.newLineIndex].length, colOffset);

  return {
    changes: { from: 0, to: state.doc.length, insert: nextText },
    selection: { anchor: newLineFrom + newCol },
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
  };
}

/**
 * First Cmd/Ctrl+A on a list item selects the item + all its children;
 * second Cmd/Ctrl+A (when that exact subtree is already selected) falls through to select whole document.
 */
export function computeListSelectAllTransaction(state: EditorState): TransactionSpec | null {
  const sel = state.selection.main;
  const startLine = state.doc.lineAt(sel.from);
  const lineIndex = startLine.number - 1;
  if (!parseListLine(startLine.text, lineIndex)) return null;

  const lines = state.doc.toString().split('\n');
  const sub = getListSubtreeRange(lines, lineIndex);
  if (!sub) return null;

  const subFrom = state.doc.line(sub.start + 1).from;
  const subTo = state.doc.line(sub.end + 1).to;

  // If this exact subtree is already selected, let default Cmd/Ctrl+A select the whole document!
  if (sel.from === subFrom && sel.to === subTo) {
    return null;
  }

  return {
    selection: { anchor: subFrom, head: subTo },
  };
}

// --- ViewPlugin for list hover controls & drag-and-drop ---

function buildListControlDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const lines = state.doc.toString().split('\n');
  const folded = state.field(foldedLinesField);
  const decos: Range<Decoration>[] = [];

  for (const { from: visFrom, to: visTo } of view.visibleRanges) {
    const startLine = state.doc.lineAt(visFrom).number;
    const endLine = state.doc.lineAt(visTo).number;

    for (let ln = startLine; ln <= endLine; ln++) {
      const lineIdx = ln - 1;
      const parsed = parseListLine(lines[lineIdx], lineIdx);
      if (!parsed) continue;

      const line = state.doc.line(ln);
      const sub = getListSubtreeRange(lines, lineIdx);
      const hasChildren = Boolean(sub && sub.end > sub.start);
      const isFolded = folded.has(ln);

      decos.push(Decoration.line({ class: 'cm-list-line' }).range(line.from));
      decos.push(
        Decoration.widget({
          widget: new ListGutterControlsWidget(ln, hasChildren, isFolded),
          side: -1,
        }).range(line.from),
      );
    }
  }

  return Decoration.set(decos, true);
}

export function createListHelpersExtension(enabled: boolean): Extension {
  if (!enabled) return [];

  const controlsPlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildListControlDecorations(view);
      }

      update(update: ViewUpdate) {
        const foldChanged =
          update.startState.field(foldedLinesField) !== update.state.field(foldedLinesField);
        const languageChanged = update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(setEditorLanguage)),
        );
        if (update.docChanged || update.viewportChanged || foldChanged || languageChanged) {
          this.decorations = buildListControlDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );

  const keys = Prec.high(
    keymap.of([
      {
        key: 'Alt-ArrowUp',
        preventDefault: true,
        run: (view) => {
          const tr = computeMoveListItemTransaction(view.state, 'up');
          if (!tr) return false;
          view.dispatch(tr);
          return true;
        },
      },
      {
        key: 'Alt-ArrowDown',
        preventDefault: true,
        run: (view) => {
          const tr = computeMoveListItemTransaction(view.state, 'down');
          if (!tr) return false;
          view.dispatch(tr);
          return true;
        },
      },
      {
        key: 'Mod-a',
        run: (view) => {
          const tr = computeListSelectAllTransaction(view.state);
          if (!tr) return false;
          view.dispatch(tr);
          return true;
        },
      },
    ]),
  );

  return [foldedLinesField, foldDecorationsField, dragOverlayField, controlsPlugin, keys];
}
