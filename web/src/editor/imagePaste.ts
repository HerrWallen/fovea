import { isolateHistory } from '@codemirror/commands';
import {
  EditorSelection,
  Extension,
  StateEffect,
  StateField,
  Transaction,
  TransactionSpec,
} from '@codemirror/state';
import { translate } from '../i18n/translations';
import { imageUploadPlaceholder } from '../lib/image-paste';

export interface PlaceholderSpan {
  from: number;
  to: number;
}

export const addUploadPlaceholderEffect = StateEffect.define<{
  token: string;
  from: number;
  to: number;
}>();

export const removeUploadPlaceholderEffect = StateEffect.define<string>();

/**
 * Tracks live [from, to] ranges of in-flight image upload placeholders across concurrent edits,
 * so placeholders are replaced or cleaned up at the exact right position even if the user keeps typing.
 */
export const uploadPlaceholderField = StateField.define<Map<string, PlaceholderSpan>>({
  create: () => new Map(),
  update(value, tr) {
    let next = value;
    let cloned = false;
    const ensureCloned = () => {
      if (!cloned) {
        next = new Map(value);
        cloned = true;
      }
    };

    if (tr.docChanged && value.size > 0) {
      ensureCloned();
      for (const [token, span] of value.entries()) {
        next.set(token, {
          from: tr.changes.mapPos(span.from, 1),
          to: tr.changes.mapPos(span.to, -1),
        });
      }
    }

    for (const effect of tr.effects) {
      if (effect.is(addUploadPlaceholderEffect)) {
        ensureCloned();
        next.set(effect.value.token, { from: effect.value.from, to: effect.value.to });
      } else if (effect.is(removeUploadPlaceholderEffect)) {
        if (next.has(effect.value)) {
          ensureCloned();
          next.delete(effect.value);
        }
      }
    }

    return next;
  },
});

export function createImagePlaceholderExtension(): Extension {
  return uploadPlaceholderField;
}

/**
 * Inserts N temporary placeholders on separate lines without adding them to undo history.
 */
export function buildInsertPlaceholdersTransaction(
  from: number,
  to: number,
  tokens: string[],
): TransactionSpec {
  const placeholder = imageUploadPlaceholder(translate('imagePaste.uploading'));
  const blockText = tokens.map(() => placeholder).join('\n');
  const effects = tokens.map((token, idx) => {
    const start = from + idx * (placeholder.length + 1);
    return addUploadPlaceholderEffect.of({
      token,
      from: start,
      to: start + placeholder.length,
    });
  });

  return {
    changes: { from, to, insert: blockText },
    selection: EditorSelection.cursor(from + blockText.length),
    effects,
    annotations: Transaction.addToHistory.of(false),
  };
}

/**
 * Builds the 2-step transactions to resolve a placeholder into a real Markdown link so that
 * ONE Cmd/Ctrl+Z removes the final link cleanly without ever bringing back the placeholder text.
 */
export function buildResolvePlaceholderTransactions(
  docTextLength: number,
  span: PlaceholderSpan,
  token: string,
  markdownLink: string,
): { clearPlaceholder: TransactionSpec; insertLink: TransactionSpec } {
  const from = Math.max(0, Math.min(span.from, docTextLength));
  const to = Math.max(from, Math.min(span.to, docTextLength));

  return {
    clearPlaceholder: {
      changes: { from, to, insert: '' },
      effects: removeUploadPlaceholderEffect.of(token),
      annotations: Transaction.addToHistory.of(false),
    },
    insertLink: {
      changes: { from, to: from, insert: markdownLink },
      selection: EditorSelection.cursor(from + markdownLink.length),
      annotations: isolateHistory.of('full'),
    },
  };
}

/**
 * Removes a failed placeholder (including an extra newline if it was on its own line in a multi-image batch)
 * without polluting undo history.
 */
export function buildRemovePlaceholderTransaction(
  docText: string,
  span: PlaceholderSpan,
  token: string,
): TransactionSpec {
  let from = Math.max(0, Math.min(span.from, docText.length));
  let to = Math.max(from, Math.min(span.to, docText.length));

  // Trim adjoining newline if this placeholder stood alone on a line next to another line
  if (to < docText.length && docText[to] === '\n' && (from === 0 || docText[from - 1] === '\n')) {
    to += 1;
  } else if (from > 0 && docText[from - 1] === '\n' && (to === docText.length || docText[to] === '\n')) {
    from -= 1;
  }

  return {
    changes: { from, to, insert: '' },
    effects: removeUploadPlaceholderEffect.of(token),
    annotations: Transaction.addToHistory.of(false),
  };
}
