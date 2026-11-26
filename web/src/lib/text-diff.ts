export type HunkChoice = 'mine' | 'disk' | 'both';

export type HunkKind = 'modified' | 'added-on-disk' | 'added-locally';

export interface DiffHunk {
  id: string;
  /** 1-based line number in mine (or insertion point if mineLines is empty). */
  mineStartLine: number;
  /** 1-based line number in disk (or insertion point if diskLines is empty). */
  diskStartLine: number;
  mineLines: string[];
  diskLines: string[];
  canKeepBoth: boolean;
  defaultChoice: HunkChoice;
  kind: HunkKind;
}

export type DiffSegment =
  | {
      type: 'equal';
      lines: string[];
      mineStartLine: number;
      diskStartLine: number;
    }
  | {
      type: 'hunk';
      hunk: DiffHunk;
    };

export interface TextDiffResult {
  isIdentical: boolean;
  lineEnding: '\n' | '\r\n';
  mineTrailingNewline: boolean;
  diskTrailingNewline: boolean;
  segments: DiffSegment[];
  hunks: DiffHunk[];
}

interface ParsedDocLines {
  lines: string[];
  trailingNewline: boolean;
}

type LineOp =
  | { type: 'equal'; mineLine: string; diskLine: string }
  | { type: 'delete'; line: string }
  | { type: 'insert'; line: string };

const MAX_MYERS_DIFF_SIZE = 6000;
const MAX_MYERS_D = 1500;

function splitDocLines(text: string): ParsedDocLines {
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized.length === 0) {
    return { lines: [], trailingNewline: false };
  }
  const trailingNewline = normalized.endsWith('\n');
  const body = trailingNewline ? normalized.slice(0, -1) : normalized;
  return {
    lines: body.split('\n'),
    trailingNewline,
  };
}

function detectLineEnding(mine: string, disk: string): '\n' | '\r\n' {
  if (mine.includes('\r\n')) return '\r\n';
  if (!mine.includes('\n') && disk.includes('\r\n')) return '\r\n';
  return '\n';
}

/**
 * Computes a deterministic line-by-line edit script using Myers O((N+M)*D) diff
 * after stripping common prefix and suffix lines.
 */
function diffLines(a: string[], b: string[]): LineOp[] {
  const totalA = a.length;
  const totalB = b.length;

  let prefix = 0;
  const minTotal = Math.min(totalA, totalB);
  while (prefix < minTotal && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    totalA - 1 - suffix >= prefix &&
    totalB - 1 - suffix >= prefix &&
    a[totalA - 1 - suffix] === b[totalB - 1 - suffix]
  ) {
    suffix += 1;
  }

  const ops: LineOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'equal', mineLine: a[i], diskLine: b[i] });
  }

  const aMid = a.slice(prefix, totalA - suffix);
  const bMid = b.slice(prefix, totalB - suffix);
  const n = aMid.length;
  const m = bMid.length;

  if (n === 0 && m === 0) {
    for (let i = totalA - suffix; i < totalA; i++) {
      ops.push({ type: 'equal', mineLine: a[i], diskLine: b[totalB - (totalA - i)] });
    }
    return ops;
  }

  if (n === 0) {
    for (const line of bMid) ops.push({ type: 'insert', line });
  } else if (m === 0) {
    for (const line of aMid) ops.push({ type: 'delete', line });
  } else {
    const midOps = myersDiff(aMid, bMid);
    for (const op of midOps) {
      ops.push(op);
    }
  }

  for (let i = 0; i < suffix; i++) {
    const aIdx = totalA - suffix + i;
    const bIdx = totalB - suffix + i;
    ops.push({ type: 'equal', mineLine: a[aIdx], diskLine: b[bIdx] });
  }

  return ops;
}

function myersDiff(a: string[], b: string[]): LineOp[] {
  const n = a.length;
  const m = b.length;
  const max = n + m;

  if (max > MAX_MYERS_DIFF_SIZE) {
    return fallbackReplaceAll(a, b);
  }

  const offset = max;
  const v = new Int32Array(2 * max + 1);
  v[offset + 1] = 0;
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= Math.min(max, MAX_MYERS_D); d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD !== -1) break;
  }

  if (foundD === -1) {
    return fallbackReplaceAll(a, b);
  }

  // Backtrack from (n, m) through trace[0..foundD]
  const reversed: LineOp[] = [];
  let x = n;
  let y = m;

  for (let d = foundD; d > 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    const goDown = k === -d || (k !== d && prevV[offset + k - 1] < prevV[offset + k + 1]);
    const prevK = goDown ? k + 1 : k - 1;
    const prevX = prevV[offset + prevK];
    const prevY = prevX - prevK;

    const midX = goDown ? prevX : prevX + 1;
    const midY = goDown ? prevY + 1 : prevY;

    while (x > midX && y > midY) {
      x -= 1;
      y -= 1;
      reversed.push({ type: 'equal', mineLine: a[x], diskLine: b[y] });
    }

    if (goDown) {
      reversed.push({ type: 'insert', line: b[prevY] });
    } else {
      reversed.push({ type: 'delete', line: a[prevX] });
    }

    x = prevX;
    y = prevY;
  }

  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    reversed.push({ type: 'equal', mineLine: a[x], diskLine: b[y] });
  }

  reversed.reverse();
  return reversed;
}

function fallbackReplaceAll(a: string[], b: string[]): LineOp[] {
  const ops: LineOp[] = [];
  for (const line of a) ops.push({ type: 'delete', line });
  for (const line of b) ops.push({ type: 'insert', line });
  return ops;
}

function createHunk(
  index: number,
  mineStartLine: number,
  diskStartLine: number,
  mineLines: string[],
  diskLines: string[],
): DiffHunk {
  const hasMineText = mineLines.some((line) => line.length > 0);
  const hasDiskText = diskLines.some((line) => line.length > 0);
  const canKeepBoth = hasMineText && hasDiskText;

  let kind: HunkKind;
  let defaultChoice: HunkChoice;

  if (canKeepBoth) {
    kind = 'modified';
    defaultChoice = 'mine';
  } else if (!hasMineText && hasDiskText) {
    kind = 'added-on-disk';
    defaultChoice = 'disk';
  } else if (hasMineText && !hasDiskText) {
    kind = 'added-locally';
    defaultChoice = 'mine';
  } else {
    // Only whitespace/empty lines differ
    kind = mineLines.length === 0 ? 'added-on-disk' : 'added-locally';
    defaultChoice = mineLines.length === 0 ? 'disk' : 'mine';
  }

  return {
    id: `hunk-${index}`,
    mineStartLine,
    diskStartLine,
    mineLines,
    diskLines,
    canKeepBoth,
    defaultChoice,
    kind,
  };
}

/**
 * Computes a structured line-based diff between the user's editor text (`mine`)
 * and the version on disk (`disk`), grouping contiguous edits into `DiffHunk`s
 * with safe default selections.
 */
export function computeTextDiff(mineText: string, diskText: string): TextDiffResult {
  const lineEnding = detectLineEnding(mineText, diskText);
  const parsedMine = splitDocLines(mineText);
  const parsedDisk = splitDocLines(diskText);

  if (mineText === diskText) {
    return {
      isIdentical: true,
      lineEnding,
      mineTrailingNewline: parsedMine.trailingNewline,
      diskTrailingNewline: parsedDisk.trailingNewline,
      segments: parsedMine.lines.length
        ? [{ type: 'equal', lines: parsedMine.lines, mineStartLine: 1, diskStartLine: 1 }]
        : [],
      hunks: [],
    };
  }

  const ops = diffLines(parsedMine.lines, parsedDisk.lines);
  const segments: DiffSegment[] = [];
  const hunks: DiffHunk[] = [];

  let mineLineNo = 1;
  let diskLineNo = 1;
  let equalBuf: string[] = [];
  let equalMineStart = 1;
  let equalDiskStart = 1;

  let pendingMine: string[] = [];
  let pendingDisk: string[] = [];
  let hunkMineStart = 1;
  let hunkDiskStart = 1;

  const flushEqual = () => {
    if (equalBuf.length === 0) return;
    segments.push({
      type: 'equal',
      lines: equalBuf,
      mineStartLine: equalMineStart,
      diskStartLine: equalDiskStart,
    });
    equalBuf = [];
  };

  const flushHunk = () => {
    if (pendingMine.length === 0 && pendingDisk.length === 0) return;
    const hunk = createHunk(
      hunks.length + 1,
      hunkMineStart,
      hunkDiskStart,
      pendingMine,
      pendingDisk,
    );
    hunks.push(hunk);
    segments.push({ type: 'hunk', hunk });
    pendingMine = [];
    pendingDisk = [];
  };

  for (const op of ops) {
    if (op.type === 'equal') {
      flushHunk();
      if (equalBuf.length === 0) {
        equalMineStart = mineLineNo;
        equalDiskStart = diskLineNo;
      }
      equalBuf.push(op.mineLine);
      mineLineNo += 1;
      diskLineNo += 1;
    } else {
      flushEqual();
      if (pendingMine.length === 0 && pendingDisk.length === 0) {
        hunkMineStart = mineLineNo;
        hunkDiskStart = diskLineNo;
      }
      if (op.type === 'delete') {
        pendingMine.push(op.line);
        mineLineNo += 1;
      } else {
        pendingDisk.push(op.line);
        diskLineNo += 1;
      }
    }
  }

  flushEqual();
  flushHunk();

  return {
    isIdentical: hunks.length === 0 && parsedMine.trailingNewline === parsedDisk.trailingNewline,
    lineEnding,
    mineTrailingNewline: parsedMine.trailingNewline,
    diskTrailingNewline: parsedDisk.trailingNewline,
    segments,
    hunks,
  };
}

/**
 * Returns a choice map initialized with each hunk's safe default.
 */
export function buildDefaultChoices(diff: TextDiffResult): Record<string, HunkChoice> {
  const choices: Record<string, HunkChoice> = {};
  for (const hunk of diff.hunks) {
    choices[hunk.id] = hunk.defaultChoice;
  }
  return choices;
}

/**
 * Merges `diff` according to `choices` (falling back to each hunk's `defaultChoice`),
 * preserving original line endings (`\r\n` vs `\n`) and trailing newline conventions.
 */
export function mergeHunks(
  diff: TextDiffResult,
  choices: Record<string, HunkChoice>,
): string {
  const outputLines: string[] = [];

  for (const segment of diff.segments) {
    if (segment.type === 'equal') {
      for (const line of segment.lines) {
        outputLines.push(line);
      }
    } else {
      const { hunk } = segment;
      let choice = choices[hunk.id] ?? hunk.defaultChoice;
      if (choice === 'both' && !hunk.canKeepBoth) {
        choice = hunk.defaultChoice;
      }

      if (choice === 'mine') {
        for (const line of hunk.mineLines) outputLines.push(line);
      } else if (choice === 'disk') {
        for (const line of hunk.diskLines) outputLines.push(line);
      } else {
        // 'both': user's version first, followed by disk version on a new line
        for (const line of hunk.mineLines) outputLines.push(line);
        for (const line of hunk.diskLines) outputLines.push(line);
      }
    }
  }

  if (outputLines.length === 0) {
    return '';
  }

  const lastSegment = diff.segments[diff.segments.length - 1];
  let trailingNewline = diff.mineTrailingNewline || diff.diskTrailingNewline;
  if (lastSegment && lastSegment.type === 'hunk') {
    const lastChoice = choices[lastSegment.hunk.id] ?? lastSegment.hunk.defaultChoice;
    if (lastChoice === 'mine') {
      trailingNewline = diff.mineTrailingNewline;
    } else if (lastChoice === 'disk') {
      trailingNewline = diff.diskTrailingNewline;
    } else {
      trailingNewline = diff.diskTrailingNewline || diff.mineTrailingNewline;
    }
  } else if (diff.mineTrailingNewline !== diff.diskTrailingNewline) {
    trailingNewline = diff.mineTrailingNewline;
  }

  const joined = outputLines.join(diff.lineEnding);
  return trailingNewline ? `${joined}${diff.lineEnding}` : joined;
}
