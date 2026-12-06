import { StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';

export const setAiPromptOpenEffect = StateEffect.define<boolean>();

const aiPromptOpen = StateField.define<boolean>({
  create: () => false,
  update(open, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setAiPromptOpenEffect)) open = effect.value;
    }
    return open;
  },
});

class GhostCursor extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    const cursor = view.dom.ownerDocument.createElement('span');
    cursor.className = 'cm-ai-ghost-cursor';
    cursor.setAttribute('aria-hidden', 'true');
    return cursor;
  }
}

const ghostCursor = Decoration.widget({ widget: new GhostCursor(), side: 1 });
const ghostSelection = Decoration.mark({ class: 'cm-ai-ghost-selection' });

function getDecorations(view: EditorView): DecorationSet {
  if (!view.state.field(aiPromptOpen) || view.hasFocus) return Decoration.none;
  const { from, to, empty } = view.state.selection.main;
  return Decoration.set(empty ? ghostCursor.range(from) : ghostSelection.range(from, to));
}

export const aiSelectionIndicator = [
  aiPromptOpen,
  ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = getDecorations(view);
    }

    update(update: ViewUpdate) {
      if (
        update.focusChanged || update.selectionSet || update.docChanged ||
        update.startState.field(aiPromptOpen) !== update.state.field(aiPromptOpen)
      ) {
        this.decorations = getDecorations(update.view);
      }
    }
  }, { decorations: (plugin) => plugin.decorations }),
];
