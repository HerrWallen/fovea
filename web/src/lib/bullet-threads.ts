import { measureIndentWidth, parseListLine } from './list-ops';

export type ThreadState = 'none' | 'cursor' | 'hover';

export interface ThreadMarker {
  lineNumber: number;
  kind: 'bullet' | 'checkbox';
  indent: string;
  indentWidth: number;
  hasIndentBoost: boolean;
}

interface ThreadNode extends ThreadMarker {
  parent: ThreadNode | null;
  lastChild: number;
  subtreeEnd: number;
}

interface Continuation {
  kind: 'continuation';
  indent: string;
  indentWidth: number;
  parent: ThreadNode;
}

export type BulletThreadIndex = ReadonlyMap<number, ThreadNode | Continuation>;

interface ThreadConnection {
  marker: ThreadMarker;
  state: ThreadState;
}

interface LineThreads {
  kind: ThreadMarker['kind'] | 'continuation';
  indent: string;
  indentWidth: number;
  marker: ThreadMarker | null;
  rails: ThreadConnection[];
  elbow: ThreadConnection | null;
  bulletState: ThreadState;
  hasVisibleChildRail: boolean;
  stemState: ThreadState;
}

/** Index document lines using the editor's 1-based line numbers. */
export function buildBulletThreadIndex(
  lineCount: number,
  getLineText: (lineNumber: number) => string,
  foldedLines: ReadonlySet<number> | undefined,
  isExcludedLine: (lineNumber: number) => boolean,
): BulletThreadIndex {
  const index = new Map<number, ThreadNode | Continuation>();
  let parent: ThreadNode | null = null;
  let foldedIndent: number | null = null;

  for (let lineNumber = 1; lineNumber <= lineCount; lineNumber++) {
    const text = getLineText(lineNumber);
    const parsed = parseListLine(text, lineNumber - 1);
    const indent = parsed?.indent ?? text.match(/^[ \t]*/)?.[0] ?? '';
    const indentWidth = parsed?.indentWidth ?? measureIndentWidth(indent);
    const blank = text.trim() === '';

    if (foldedIndent !== null) {
      if (!blank && indentWidth > foldedIndent) continue;
      foldedIndent = null;
    }
    if (parsed && foldedLines?.has(lineNumber)) foldedIndent = indentWidth;

    const breaksThread = blank || text[indent.length] === '>' ||
      parsed?.kind === 'ordered' || isExcludedLine(lineNumber);
    while (parent && (breaksThread || parent.indentWidth >= indentWidth)) {
      parent.subtreeEnd = lineNumber - 1;
      parent = parent.parent;
    }
    if (breaksThread) continue;

    if (parsed && parsed.kind !== 'ordered') {
      const marker: ThreadNode = {
        lineNumber,
        kind: parsed.kind,
        indent,
        indentWidth,
        hasIndentBoost: parsed.kind === 'checkbox' || parsed.rest.length > 0,
        parent,
        lastChild: 0,
        subtreeEnd: lineCount,
      };
      if (parent) parent.lastChild = lineNumber;
      index.set(lineNumber, marker);
      parent = marker;
    } else if (parent) {
      index.set(lineNumber, { kind: 'continuation', indent, indentWidth, parent });
    }
  }

  return index;
}

export function computeLineThreads(
  index: BulletThreadIndex,
  lineNumber: number,
  cursorLine: number | null,
  hoverLine: number | null,
): LineThreads | null {
  const line = index.get(lineNumber);
  if (!line) return null;

  // A continuation inherits the path to its list item.
  const cursor = cursorLine === null ? undefined : index.get(cursorLine);
  const hover = hoverLine === null ? undefined : index.get(hoverLine);
  const activeCursor = cursor?.kind === 'continuation' ? cursor.parent.lineNumber : cursor?.lineNumber;
  const activeHover = hover?.kind === 'continuation' ? undefined : hover?.lineNumber;
  const stateForRange = (from: number, to: number): ThreadState => {
    if (activeHover !== undefined && activeHover >= from && activeHover <= to) return 'hover';
    if (activeCursor !== undefined && activeCursor >= from && activeCursor <= to) return 'cursor';
    return 'none';
  };

  const marker = line.kind === 'continuation' ? null : line;
  const rails: ThreadConnection[] = [];
  // A through rail serves children that attach below this branch's elbow.
  let pastChild = marker?.subtreeEnd ?? lineNumber;
  for (let parent = line.parent; parent; parent = parent.parent) {
    if (parent.lastChild > lineNumber) {
      rails.push({ marker: parent, state: stateForRange(pastChild + 1, parent.subtreeEnd) });
    }
    pastChild = parent.subtreeEnd;
  }

  const bulletState = marker ? stateForRange(lineNumber, marker.subtreeEnd) : 'none';
  return {
    kind: line.kind,
    indent: line.indent,
    indentWidth: line.indentWidth,
    marker,
    rails,
    elbow: marker?.parent ? { marker: marker.parent, state: bulletState } : null,
    bulletState,
    hasVisibleChildRail: Boolean(marker?.lastChild),
    stemState: marker ? stateForRange(lineNumber + 1, marker.subtreeEnd) : 'none',
  };
}
