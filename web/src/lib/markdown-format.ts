import type { EditorView } from '@codemirror/view';

export type FormatCommand =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'headingCycle'
  | 'bullet'
  | 'ordered'
  | 'checkbox'
  | 'quote'
  | 'code'
  | 'inlineCode'
  | 'codeBlock'
  | 'hr';

export interface FormatEditResult {
  /** New full document string. */
  doc: string;
  /** Change span in the original document. */
  from: number;
  to: number;
  insert: string;
  /** New selection anchor/head after the edit. */
  selectionFrom: number;
  selectionTo: number;
}

function getSelectedLineBounds(doc: string, from: number, to: number): { start: number; end: number } {
  const start = doc.lastIndexOf('\n', Math.max(0, from - 1)) + 1;
  // If selection ends right at the start of a new line (and isn't empty), don't include that trailing line
  const effectiveTo = to > from && doc[to - 1] === '\n' ? to - 1 : to;
  const nextNl = doc.indexOf('\n', effectiveTo);
  const end = nextNl === -1 ? doc.length : nextNl;
  return { start, end };
}

export function toggleInlineWrap(
  doc: string,
  from: number,
  to: number,
  prefix: string,
  suffix = prefix,
): FormatEditResult {
  const pLen = prefix.length;
  const sLen = suffix.length;
  const selected = doc.slice(from, to);

  // Case 1: markers are immediately outside the selection
  if (
    from >= pLen &&
    to + sLen <= doc.length &&
    doc.slice(from - pLen, from) === prefix &&
    doc.slice(to, to + sLen) === suffix
  ) {
    const editFrom = from - pLen;
    const editTo = to + sLen;
    const nextDoc = doc.slice(0, editFrom) + selected + doc.slice(editTo);
    return {
      doc: nextDoc,
      from: editFrom,
      to: editTo,
      insert: selected,
      selectionFrom: editFrom,
      selectionTo: editFrom + selected.length,
    };
  }

  // Case 2: markers are at the edges inside the selection
  if (
    selected.length >= pLen + sLen &&
    selected.startsWith(prefix) &&
    selected.endsWith(suffix)
  ) {
    const inner = selected.slice(pLen, selected.length - sLen);
    const nextDoc = doc.slice(0, from) + inner + doc.slice(to);
    return {
      doc: nextDoc,
      from,
      to,
      insert: inner,
      selectionFrom: from,
      selectionTo: from + inner.length,
    };
  }

  // Case 3: wrap selection (or insert empty pair with cursor inside)
  const insert = `${prefix}${selected}${suffix}`;
  const nextDoc = doc.slice(0, from) + insert + doc.slice(to);
  return {
    doc: nextDoc,
    from,
    to,
    insert,
    selectionFrom: from + pLen,
    selectionTo: from + pLen + selected.length,
  };
}

export function toggleHeading(
  doc: string,
  from: number,
  to: number,
  level: 1 | 2 | 3,
): FormatEditResult {
  const { start, end } = getSelectedLineBounds(doc, from, to);
  const block = doc.slice(start, end);
  const lines = block.split('\n');
  const targetPrefix = `${'#'.repeat(level)} `;

  const allAlreadyTarget = lines.every((line) => line.startsWith(targetPrefix));

  const nextLines = lines.map((line) => {
    const stripped = line.replace(/^#{1,6}\s+/, '');
    if (allAlreadyTarget) {
      return stripped;
    }
    return `${targetPrefix}${stripped}`;
  });

  const insert = nextLines.join('\n');
  const nextDoc = doc.slice(0, start) + insert + doc.slice(end);
  const delta = insert.length - block.length;
  const newTo = Math.max(start, to + delta);
  const newFrom = from === to ? newTo : start;

  return {
    doc: nextDoc,
    from: start,
    to: end,
    insert,
    selectionFrom: newFrom,
    selectionTo: newTo,
  };
}

export function toggleLinePrefix(
  doc: string,
  from: number,
  to: number,
  kind: 'bullet' | 'ordered' | 'checkbox' | 'quote',
): FormatEditResult {
  const { start, end } = getSelectedLineBounds(doc, from, to);
  const block = doc.slice(start, end);
  const lines = block.split('\n');

  const isTarget = (line: string): boolean => {
    switch (kind) {
      case 'bullet':
        return /^[-*+]\s+(?!\[[ xX]\])/.test(line);
      case 'ordered':
        return /^\d+\.\s+/.test(line);
      case 'checkbox':
        return /^[-*+]\s+\[[ xX]\]\s+/.test(line);
      case 'quote':
        return /^>\s?/.test(line);
    }
  };

  const nonEmptyLines = lines.filter((l) => l.trim().length > 0);
  const allTarget = nonEmptyLines.length > 0 && nonEmptyLines.every(isTarget);

  const nextLines = lines.map((line, idx) => {
    if (allTarget) {
      switch (kind) {
        case 'bullet':
          return line.replace(/^[-*+]\s+/, '');
        case 'ordered':
          return line.replace(/^\d+\.\s+/, '');
        case 'checkbox':
          return line.replace(/^[-*+]\s+\[[ xX]\]\s+/, '');
        case 'quote':
          return line.replace(/^>\s?/, '');
      }
    }

    if (kind === 'quote') {
      return isTarget(line) ? line : `> ${line}`;
    }

    // For list kinds, replace any existing list marker cleanly
    const cleaned = line
      .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^\d+\.\s+/, '');

    if (kind === 'bullet') return `- ${cleaned}`;
    if (kind === 'ordered') return `${idx + 1}. ${cleaned}`;
    return `- [ ] ${cleaned}`;
  });

  const insert = nextLines.join('\n');
  const nextDoc = doc.slice(0, start) + insert + doc.slice(end);
  const delta = insert.length - block.length;
  const newTo = Math.max(start, to + delta);
  const newFrom = from === to ? newTo : start;

  return {
    doc: nextDoc,
    from: start,
    to: end,
    insert,
    selectionFrom: newFrom,
    selectionTo: newTo,
  };
}

export function toggleCode(doc: string, from: number, to: number): FormatEditResult {
  const selected = doc.slice(from, to);
  if (selected.includes('\n')) {
    return toggleCodeBlock(doc, from, to);
  }
  return toggleInlineWrap(doc, from, to, '`', '`');
}

export function toggleCodeBlock(doc: string, from: number, to: number): FormatEditResult {
  const selected = doc.slice(from, to);
  const alreadyWrappedOutside =
    from >= 4 &&
    to + 4 <= doc.length &&
    doc.slice(from - 4, from) === '```\n' &&
    doc.slice(to, to + 4) === '\n```';
  const alreadyWrappedInside =
    selected.length >= 8 && selected.startsWith('```\n') && selected.endsWith('\n```');

  if (alreadyWrappedOutside || alreadyWrappedInside) {
    return toggleInlineWrap(doc, from, to, '```\n', '\n```');
  }

  const needsLeadingNl = from > 0 && doc[from - 1] !== '\n';
  const needsTrailingNl = to < doc.length && doc[to] !== '\n';
  const prefix = needsLeadingNl ? '\n```\n' : '```\n';
  const suffix = needsTrailingNl ? '\n```\n' : '\n```';
  const insert = `${prefix}${selected}${suffix}`;
  const nextDoc = doc.slice(0, from) + insert + doc.slice(to);

  return {
    doc: nextDoc,
    from,
    to,
    insert,
    selectionFrom: from + prefix.length,
    selectionTo: from + prefix.length + selected.length,
  };
}

export function insertHorizontalRule(doc: string, from: number, to: number): FormatEditResult {
  const { start: lineStart, end: lineEnd } = getSelectedLineBounds(doc, from, to);

  const isPrevLineNonEmpty = (pos: number): boolean => {
    if (pos <= 0) return false;
    const prevEnd = pos - 1; // index of '\n' before pos
    const prevStart = doc.lastIndexOf('\n', Math.max(0, prevEnd - 1)) + 1;
    return doc.slice(prevStart, prevEnd).trim().length > 0;
  };

  if (from !== to) {
    // Preserve selected text and selection, insert --- on its own line below
    const lastLineStart = doc.lastIndexOf('\n', Math.max(0, (doc[to - 1] === '\n' ? to - 1 : to) - 1)) + 1;
    const lastLineEmpty = doc.slice(lastLineStart, lineEnd).trim().length === 0;
    const needsBlankLine = !lastLineEmpty || isPrevLineNonEmpty(lastLineStart);
    const insert = `${needsBlankLine ? '\n\n' : '\n'}---\n`;
    const nextDoc = doc.slice(0, lineEnd) + insert + doc.slice(lineEnd);
    return {
      doc: nextDoc,
      from: lineEnd,
      to: lineEnd,
      insert,
      selectionFrom: from,
      selectionTo: to,
    };
  }

  const currentLineText = doc.slice(lineStart, lineEnd);
  if (currentLineText.trim().length === 0) {
    const prefix = isPrevLineNonEmpty(lineStart) ? '\n' : '';
    const insert = `${prefix}---\n`;
    const nextDoc = doc.slice(0, lineStart) + insert + doc.slice(lineEnd);
    const cursor = lineStart + insert.length;
    return {
      doc: nextDoc,
      from: lineStart,
      to: lineEnd,
      insert,
      selectionFrom: cursor,
      selectionTo: cursor,
    };
  }

  const insert = '\n\n---\n';
  const nextDoc = doc.slice(0, lineEnd) + insert + doc.slice(lineEnd);
  const cursor = lineEnd + insert.length;
  return {
    doc: nextDoc,
    from: lineEnd,
    to: lineEnd,
    insert,
    selectionFrom: cursor,
    selectionTo: cursor,
  };
}

export function computeMinimalSingleEdit(
  originalDoc: string,
  nextDoc: string,
  selectionFrom: number,
  selectionTo: number,
): FormatEditResult {
  const minLen = Math.min(originalDoc.length, nextDoc.length);
  let prefix = 0;
  while (prefix < minLen && originalDoc[prefix] === nextDoc[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < originalDoc.length - prefix &&
    suffix < nextDoc.length - prefix &&
    originalDoc[originalDoc.length - 1 - suffix] === nextDoc[nextDoc.length - 1 - suffix]
  ) {
    suffix++;
  }

  return {
    doc: nextDoc,
    from: prefix,
    to: originalDoc.length - suffix,
    insert: nextDoc.slice(prefix, nextDoc.length - suffix),
    selectionFrom,
    selectionTo,
  };
}

export function cycleHeading(doc: string, from: number, to: number): FormatEditResult {
  const { start, end } = getSelectedLineBounds(doc, from, to);
  const block = doc.slice(start, end);
  const firstLine = block.split('\n')[0] ?? '';
  const match = firstLine.match(/^(#{1,6})\s+/);
  const currentLevel = match ? match[1].length : 0;

  if (currentLevel === 0) return toggleHeading(doc, from, to, 1);
  if (currentLevel === 1) return toggleHeading(doc, from, to, 2);
  if (currentLevel === 2) return toggleHeading(doc, from, to, 3);
  return toggleHeading(doc, from, to, 3); // toggles off level 3 -> plain text
}

export function computeFormatEdit(
  doc: string,
  from: number,
  to: number,
  command: FormatCommand,
): FormatEditResult {
  switch (command) {
    case 'bold':
      return toggleInlineWrap(doc, from, to, '**');
    case 'italic':
      return toggleInlineWrap(doc, from, to, '*');
    case 'underline':
      return toggleInlineWrap(doc, from, to, '<u>', '</u>');
    case 'strikethrough':
      return toggleInlineWrap(doc, from, to, '~~');
    case 'h1':
      return toggleHeading(doc, from, to, 1);
    case 'h2':
      return toggleHeading(doc, from, to, 2);
    case 'h3':
      return toggleHeading(doc, from, to, 3);
    case 'headingCycle':
      return cycleHeading(doc, from, to);
    case 'bullet':
      return toggleLinePrefix(doc, from, to, 'bullet');
    case 'ordered':
      return toggleLinePrefix(doc, from, to, 'ordered');
    case 'checkbox':
      return toggleLinePrefix(doc, from, to, 'checkbox');
    case 'quote':
      return toggleLinePrefix(doc, from, to, 'quote');
    case 'code':
      return toggleCode(doc, from, to);
    case 'inlineCode':
      return toggleInlineWrap(doc, from, to, '`', '`');
    case 'codeBlock':
      return toggleCodeBlock(doc, from, to);
    case 'hr':
      return insertHorizontalRule(doc, from, to);
  }
}

export function applyFormatCommand(view: EditorView, command: FormatCommand): void {
  const { state } = view;
  const sel = state.selection.main;
  const result = computeFormatEdit(state.doc.toString(), sel.from, sel.to, command);
  view.dispatch({
    changes: {
      from: result.from,
      to: result.to,
      insert: result.insert,
    },
    selection: {
      anchor: result.selectionFrom,
      head: result.selectionTo,
    },
    scrollIntoView: true,
  });
  view.focus();
}
