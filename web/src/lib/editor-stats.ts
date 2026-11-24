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

export function formatSwedishTimestamp(iso?: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;

  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();

  return new Intl.DateTimeFormat('sv-SE', {
    year: sameYear ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
