export type ColumnAlign = 'none' | 'left' | 'center' | 'right';

export interface ParsedGfmTable {
  /** 0-based inclusive start and end line indices in the document. */
  startLine: number;
  endLine: number;
  headers: string[];
  alignments: ColumnAlign[];
  rows: string[][];
}

const SEPARATOR_CELL_RE = /^:?-{1,}:?$/;

/**
 * Splits a single GFM table row into trimmed cell contents, respecting escaped pipes `\|`.
 */
export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '\\|';
      i += 1;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseAlignmentCell(cell: string): ColumnAlign | null {
  const c = cell.trim();
  if (!SEPARATOR_CELL_RE.test(c)) return null;
  const left = c.startsWith(':');
  const right = c.endsWith(':');
  if (left && right) return 'center';
  if (left) return 'left';
  if (right) return 'right';
  return 'none';
}

function formatAlignmentCell(align: ColumnAlign): string {
  switch (align) {
    case 'left':
      return ':---';
    case 'center':
      return ':---:';
    case 'right':
      return '---:';
    case 'none':
      return '---';
  }
}

function escapeCellContent(raw: string): string {
  return raw.replace(/\r?\n/g, ' ').replace(/(?<!\\)\|/g, '\\|').trim();
}

function normalizeRowLength(row: string[], colCount: number): string[] {
  const copy = row.slice(0, colCount);
  while (copy.length < colCount) copy.push('');
  return copy;
}

/**
 * Scans document lines and returns all valid GFM tables (skipping fenced code blocks and YAML frontmatter).
 */
export function findGfmTables(lines: string[]): ParsedGfmTable[] {
  const tables: ParsedGfmTable[] = [];
  let inFence = false;
  let i = 0;

  // Skip YAML frontmatter at top of file
  if (lines.length >= 3 && lines[0].trim() === '---') {
    for (let j = 1; j < Math.min(lines.length, 120); j++) {
      if (lines[j].trim() === '---' || lines[j].trim() === '...') {
        i = j + 1;
        break;
      }
    }
  }

  while (i < lines.length - 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      i += 1;
      continue;
    }
    if (inFence) {
      i += 1;
      continue;
    }

    const nextLine = lines[i + 1];
    if (line.includes('|') && nextLine.includes('|')) {
      const headerCells = splitTableRow(line);
      const sepCells = splitTableRow(nextLine);
      if (
        headerCells.length >= 1 &&
        sepCells.length === headerCells.length &&
        sepCells.every((c) => parseAlignmentCell(c) !== null)
      ) {
        const alignments = sepCells.map((c) => parseAlignmentCell(c)!);
        const colCount = headerCells.length;
        const rows: string[][] = [];
        let endLine = i + 1;

        for (let r = i + 2; r < lines.length; r++) {
          const rowLine = lines[r];
          if (rowLine.trim() === '' || !rowLine.includes('|') || /^\s*```/.test(rowLine)) {
            break;
          }
          rows.push(normalizeRowLength(splitTableRow(rowLine), colCount));
          endLine = r;
        }

        tables.push({
          startLine: i,
          endLine,
          headers: headerCells,
          alignments,
          rows,
        });
        i = endLine + 1;
        continue;
      }
    }

    i += 1;
  }

  return tables;
}

export function serializeGfmTable(table: Pick<ParsedGfmTable, 'headers' | 'alignments' | 'rows'>): string {
  const colCount = table.headers.length;
  const headerLine = `| ${table.headers.map(escapeCellContent).join(' | ')} |`;
  const sepLine = `| ${table.alignments
    .slice(0, colCount)
    .map((a) => formatAlignmentCell(a ?? 'none'))
    .join(' | ')} |`;
  const rowLines = table.rows.map(
    (row) => `| ${normalizeRowLength(row, colCount).map(escapeCellContent).join(' | ')} |`,
  );
  return [headerLine, sepLine, ...rowLines].join('\n');
}

export function updateTableCell(
  table: ParsedGfmTable,
  rowIndex: number, // -1 for header row, >= 0 for body rows
  colIndex: number,
  value: string,
): ParsedGfmTable {
  if (rowIndex === -1) {
    const nextHeaders = [...table.headers];
    nextHeaders[colIndex] = value;
    return { ...table, headers: nextHeaders };
  }
  const nextRows = table.rows.map((r, idx) => {
    if (idx !== rowIndex) return r;
    const copy = [...r];
    copy[colIndex] = value;
    return copy;
  });
  return { ...table, rows: nextRows };
}

export function addTableRow(table: ParsedGfmTable, atIndex?: number): ParsedGfmTable {
  const emptyRow = Array.from({ length: table.headers.length }, () => '');
  const nextRows = [...table.rows];
  const idx =
    typeof atIndex === 'number'
      ? Math.max(0, Math.min(nextRows.length, atIndex))
      : nextRows.length;
  nextRows.splice(idx, 0, emptyRow);
  return { ...table, rows: nextRows };
}

export function removeTableRow(table: ParsedGfmTable, rowIndex: number): ParsedGfmTable {
  if (table.rows.length === 0 || rowIndex < 0 || rowIndex >= table.rows.length) {
    return table;
  }
  return {
    ...table,
    rows: table.rows.filter((_, idx) => idx !== rowIndex),
  };
}

export function addTableColumn(table: ParsedGfmTable, atIndex?: number): ParsedGfmTable {
  const idx =
    typeof atIndex === 'number'
      ? Math.max(0, Math.min(table.headers.length, atIndex))
      : table.headers.length;

  const nextHeaders = [...table.headers];
  nextHeaders.splice(idx, 0, '');
  const nextAlignments = [...table.alignments];
  nextAlignments.splice(idx, 0, 'none');
  const nextRows = table.rows.map((row) => {
    const copy = [...row];
    copy.splice(idx, 0, '');
    return copy;
  });

  return {
    ...table,
    headers: nextHeaders,
    alignments: nextAlignments,
    rows: nextRows,
  };
}

export function removeTableColumn(table: ParsedGfmTable, colIndex: number): ParsedGfmTable {
  if (table.headers.length <= 1 || colIndex < 0 || colIndex >= table.headers.length) {
    return table;
  }
  return {
    ...table,
    headers: table.headers.filter((_, idx) => idx !== colIndex),
    alignments: table.alignments.filter((_, idx) => idx !== colIndex),
    rows: table.rows.map((row) => row.filter((_, idx) => idx !== colIndex)),
  };
}
