export type ListKind = 'bullet' | 'ordered' | 'checkbox';

export interface ParsedListLine {
  lineIndex: number; // 0-based
  indent: string;
  indentWidth: number;
  kind: ListKind;
  marker: string; // e.g. "-", "*", "+", "1.", "- [ ]", "- [x]"
  rest: string;
}

const CHECKBOX_RE = /^([ \t]*)([-*+]\s+\[[ xX]\])(\s+.*)$|^([ \t]*)([-*+]\s+\[[ xX]\])$/;
const BULLET_RE = /^([ \t]*)([-*+])(\s+.*)$|^([ \t]*)([-*+])$/;
const ORDERED_RE = /^([ \t]*)(\d+\.)(\s+.*)$|^([ \t]*)(\d+\.)$/;

export function measureIndentWidth(indent: string): number {
  let width = 0;
  for (const ch of indent) {
    width += ch === '\t' ? 4 : 1;
  }
  return width;
}

export function parseListLine(line: string, lineIndex: number): ParsedListLine | null {
  let m = line.match(CHECKBOX_RE);
  if (m) {
    const indent = m[1] ?? m[4] ?? '';
    const marker = m[2] ?? m[5] ?? '';
    const rest = m[3] ?? '';
    return {
      lineIndex,
      indent,
      indentWidth: measureIndentWidth(indent),
      kind: 'checkbox',
      marker,
      rest,
    };
  }

  m = line.match(ORDERED_RE);
  if (m) {
    const indent = m[1] ?? m[4] ?? '';
    const marker = m[2] ?? m[5] ?? '';
    const rest = m[3] ?? '';
    return {
      lineIndex,
      indent,
      indentWidth: measureIndentWidth(indent),
      kind: 'ordered',
      marker,
      rest,
    };
  }

  m = line.match(BULLET_RE);
  if (m) {
    const indent = m[1] ?? m[4] ?? '';
    const marker = m[2] ?? m[5] ?? '';
    const rest = m[3] ?? '';
    return {
      lineIndex,
      indent,
      indentWidth: measureIndentWidth(indent),
      kind: 'bullet',
      marker,
      rest,
    };
  }

  return null;
}

/**
 * Detects the document's existing list indentation unit (tab, 4 spaces, or 2 spaces).
 * Defaults to 2 spaces if no indented list lines exist.
 */
export function detectIndentUnit(lines: string[]): string {
  let tabCount = 0;
  let twoCount = 0;
  let fourCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const parsed = parseListLine(lines[i], i);
    if (!parsed || parsed.indent.length === 0) continue;
    if (parsed.indent.includes('\t')) {
      tabCount += 1;
    } else if (parsed.indent.length % 4 === 0 && parsed.indent.length >= 4) {
      fourCount += 1;
    } else if (parsed.indent.length >= 2) {
      twoCount += 1;
    }
  }

  if (tabCount > 0 && tabCount >= twoCount && tabCount >= fourCount) return '\t';
  if (fourCount > twoCount) return '    ';
  return '  ';
}

/**
 * Returns the inclusive 0-based line range [start, end] for a list item and all its nested children.
 */
export function getListSubtreeRange(
  lines: string[],
  lineIndex: number,
): { start: number; end: number; item: ParsedListLine } | null {
  if (lineIndex < 0 || lineIndex >= lines.length) return null;
  const item = parseListLine(lines[lineIndex], lineIndex);
  if (!item) return null;

  let end = lineIndex;
  for (let i = lineIndex + 1; i < lines.length; i++) {
    const next = lines[i];
    if (next.trim() === '') break;
    const parsedNext = parseListLine(next, i);
    if (parsedNext) {
      if (parsedNext.indentWidth > item.indentWidth) {
        end = i;
        continue;
      }
      break;
    }
    // Continuation line indented deeper than the list item
    const rawIndent = next.match(/^[ \t]*/)?.[0] ?? '';
    if (measureIndentWidth(rawIndent) > item.indentWidth) {
      end = i;
      continue;
    }
    break;
  }

  return { start: lineIndex, end, item };
}

/**
 * Renumbers contiguous ordered list siblings at the same indentation level within a list block.
 */
export function renumberOrderedLists(lines: string[]): string[] {
  const result = [...lines];
  // Track next number per indentWidth; reset when leaving list or returning to shallower indent
  const counters = new Map<number, number>();

  for (let i = 0; i < result.length; i++) {
    const line = result[i];
    if (line.trim() === '') {
      counters.clear();
      continue;
    }
    const parsed = parseListLine(line, i);
    if (!parsed) {
      // Non-list line resets counters at or deeper than its indent
      const rawIndent = measureIndentWidth(line.match(/^[ \t]*/)?.[0] ?? '');
      for (const key of Array.from(counters.keys())) {
        if (key >= rawIndent) counters.delete(key);
      }
      continue;
    }

    // Clear counters for deeper levels whenever we hit a shallower/equal item
    for (const key of Array.from(counters.keys())) {
      if (key > parsed.indentWidth) counters.delete(key);
    }

    if (parsed.kind === 'ordered') {
      const nextNum = (counters.get(parsed.indentWidth) ?? 0) + 1;
      counters.set(parsed.indentWidth, nextNum);
      result[i] = `${parsed.indent}${nextNum}.${parsed.rest}`;
    } else {
      counters.delete(parsed.indentWidth);
    }
  }

  return result;
}

export interface ListEditResult {
  lines: string[];
  /** New 0-based line index where the moved/edited item starts. */
  newLineIndex: number;
  /** Number of characters added/removed on the cursor line (for cursor adjustment). */
  indentDelta?: number;
}

/**
 * Moves the list item at `lineIndex` (including all its children) up or down past its adjacent sibling.
 */
export function moveListItem(
  lines: string[],
  lineIndex: number,
  direction: 'up' | 'down',
): ListEditResult | null {
  const current = getListSubtreeRange(lines, lineIndex);
  if (!current) return null;

  const { start, end, item } = current;
  const block = lines.slice(start, end + 1);

  if (direction === 'up') {
    if (start === 0) return null;
    // Find previous sibling at the same indentWidth (without crossing blank lines or shallower items)
    let prevSiblingStart = -1;
    for (let i = start - 1; i >= 0; i--) {
      if (lines[i].trim() === '') break;
      const p = parseListLine(lines[i], i);
      if (!p) continue;
      if (p.indentWidth < item.indentWidth) break;
      if (p.indentWidth === item.indentWidth) {
        prevSiblingStart = i;
        break;
      }
    }
    if (prevSiblingStart === -1) return null;

    const prevBlock = lines.slice(prevSiblingStart, start);
    const nextLines = [
      ...lines.slice(0, prevSiblingStart),
      ...block,
      ...prevBlock,
      ...lines.slice(end + 1),
    ];
    return {
      lines: renumberOrderedLists(nextLines),
      newLineIndex: prevSiblingStart,
    };
  } else {
    if (end >= lines.length - 1) return null;
    const nextStart = end + 1;
    if (lines[nextStart].trim() === '') return null;
    const nextSibling = getListSubtreeRange(lines, nextStart);
    if (!nextSibling || nextSibling.item.indentWidth !== item.indentWidth) return null;

    const nextBlock = lines.slice(nextSibling.start, nextSibling.end + 1);
    const nextLines = [
      ...lines.slice(0, start),
      ...nextBlock,
      ...block,
      ...lines.slice(nextSibling.end + 1),
    ];
    return {
      lines: renumberOrderedLists(nextLines),
      newLineIndex: start + nextBlock.length,
    };
  }
}

/**
 * Moves a list item (and its subtree) before or after a target line index (for drag-and-drop).
 */
export function moveListItemToLine(
  lines: string[],
  sourceLineIndex: number,
  targetLineIndex: number,
  placeAfter: boolean,
): ListEditResult | null {
  const source = getListSubtreeRange(lines, sourceLineIndex);
  if (!source) return null;
  if (targetLineIndex >= source.start && targetLineIndex <= source.end) return null;

  let insertAt = targetLineIndex;
  if (placeAfter) {
    const targetSub = getListSubtreeRange(lines, targetLineIndex);
    insertAt = targetSub ? targetSub.end + 1 : targetLineIndex + 1;
  }

  const block = lines.slice(source.start, source.end + 1);
  const withoutSource = [...lines.slice(0, source.start), ...lines.slice(source.end + 1)];

  const adjustedInsertAt = insertAt > source.end ? insertAt - block.length : insertAt;
  const clampedInsertAt = Math.max(0, Math.min(withoutSource.length, adjustedInsertAt));

  const nextLines = [
    ...withoutSource.slice(0, clampedInsertAt),
    ...block,
    ...withoutSource.slice(clampedInsertAt),
  ];

  return {
    lines: renumberOrderedLists(nextLines),
    newLineIndex: clampedInsertAt,
  };
}

/**
 * Indents or outdents a list item and all its nested children, preserving the document's indent style
 * and renumbering ordered lists cleanly.
 */
export function indentListItem(
  lines: string[],
  lineIndex: number,
  direction: 'indent' | 'outdent',
): ListEditResult | null {
  const sub = getListSubtreeRange(lines, lineIndex);
  if (!sub) return null;

  const indentUnit = detectIndentUnit(lines);
  const nextLines = [...lines];

  if (direction === 'indent') {
    for (let i = sub.start; i <= sub.end; i++) {
      nextLines[i] = indentUnit + nextLines[i];
    }
    return {
      lines: renumberOrderedLists(nextLines),
      newLineIndex: sub.start,
      indentDelta: indentUnit.length,
    };
  } else {
    if (sub.item.indent.length === 0) return null;

    const removeIndent = (line: string): { next: string; removed: number } => {
      if (line.startsWith(indentUnit)) {
        return { next: line.slice(indentUnit.length), removed: indentUnit.length };
      }
      if (line.startsWith('\t')) {
        return { next: line.slice(1), removed: 1 };
      }
      const spaceMatch = line.match(/^ {1,4}/);
      if (spaceMatch) {
        const len = Math.min(spaceMatch[0].length, indentUnit.length);
        return { next: line.slice(len), removed: len };
      }
      return { next: line, removed: 0 };
    };

    let firstDelta = 0;
    for (let i = sub.start; i <= sub.end; i++) {
      const { next, removed } = removeIndent(nextLines[i]);
      if (i === sub.start) firstDelta = -removed;
      nextLines[i] = next;
    }

    return {
      lines: renumberOrderedLists(nextLines),
      newLineIndex: sub.start,
      indentDelta: firstDelta,
    };
  }
}
