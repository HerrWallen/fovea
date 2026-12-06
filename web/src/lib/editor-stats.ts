export interface DocumentStats {
  line: number;
  column: number;
  selectedChars: number;
  words: number;
  chars: number;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function computeDocumentStats(
  text: string,
  selectionFrom: number,
  selectionTo: number,
  headPos = selectionTo,
): DocumentStats {
  const clampedHead = Math.max(0, Math.min(text.length, headPos));
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < clampedHead; i++) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastNewline = i;
    }
  }
  const column = clampedHead - lastNewline;

  return {
    line,
    column,
    selectedChars: Math.abs(selectionTo - selectionFrom),
    words: countWords(text),
    chars: text.length,
  };
}

export function formatTimestamp(iso: string | undefined, locale: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();

  return new Intl.DateTimeFormat(locale, {
    year: sameYear ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/**
 * Computes the 1-based inclusive line range [start, end] that should remain
 * un-dimmed in Fokusläge.
 *
 * Pressing Enter once at the end of a paragraph leaves the cursor on an empty
 * line whose immediate predecessor is non-empty: keep that paragraph in focus
 * so there is no flicker while continuing onto the next line. Pressing Enter a
 * second time (leaving an empty line above the cursor) separates the paragraph
 * and dims the preceding text.
 */
export function computeFocusParagraphRange(
  lineCount: number,
  getLineText: (lineNumber: number) => string,
  headLine: number,
): { start: number; end: number } {
  const safeCount = Math.max(1, lineCount);
  const clampedHead = Math.max(1, Math.min(safeCount, headLine));
  const isNonEmpty = (ln: number) => getLineText(ln).trim().length > 0;

  if (isNonEmpty(clampedHead)) {
    let start = clampedHead;
    while (start > 1 && isNonEmpty(start - 1)) {
      start -= 1;
    }
    let end = clampedHead;
    while (end < safeCount && isNonEmpty(end + 1)) {
      end += 1;
    }
    return { start, end };
  }

  // Cursor is on an empty/whitespace-only line:
  // If the line directly above has text (single Enter), keep that paragraph focused.
  if (clampedHead > 1 && isNonEmpty(clampedHead - 1)) {
    let start = clampedHead - 1;
    while (start > 1 && isNonEmpty(start - 1)) {
      start -= 1;
    }
    return { start, end: clampedHead };
  }

  return { start: clampedHead, end: clampedHead };
}
