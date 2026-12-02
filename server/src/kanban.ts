import { isMap, isScalar, isSeq, parseDocument } from 'yaml';

export const KANBAN_FILE_NAME = '.kanban.md';

export type KanbanPriority = 'låg' | 'normal' | 'hög' | 'brådskande';

export interface KanbanColumn {
  name: string;
  done: boolean;
}

export interface KanbanCardMetadata {
  status: string | null;
  priority: KanbanPriority | null;
  tags: string[];
  parent: string | null;
  blocked_by: string[];
  archived: boolean;
}

export interface KanbanCardMetadataPatch {
  status?: string | null;
  priority?: KanbanPriority | string | null;
  tags?: string[];
  parent?: string | null;
  blocked_by?: string[];
  archived?: boolean;
}

export interface ParsedKanbanBoardConfig {
  version: number;
  columns: KanbanColumn[];
  order: Record<string, string[]>;
  boardError: string | null;
}

export interface ParsedCardFrontmatter {
  hasBom: boolean;
  lineEnding: '\r\n' | '\n';
  hasFrontmatter: boolean;
  yamlRaw: string;
  body: string;
  metadata: KanbanCardMetadata;
  yamlError: string | null;
}

export interface KanbanRelationResolution {
  raw: string;
  resolvedName: string | null;
  ambiguous: boolean;
}

export const DEFAULT_KANBAN_COLUMNS: KanbanColumn[] = [
  { name: 'Obearbetad', done: false },
  { name: 'Ny', done: false },
  { name: 'Pågår', done: false },
  { name: 'Färdig', done: true },
];

const MANAGED_PRIORITIES = new Set<KanbanPriority>(['låg', 'normal', 'hög', 'brådskande']);

export function defaultKanbanColumns(): KanbanColumn[] {
  return DEFAULT_KANBAN_COLUMNS.map((c) => ({ ...c }));
}

export function normalizeKanbanCardPriority(raw: unknown): KanbanPriority | null {
  if (typeof raw !== 'string') return null;
  const lowered = raw.trim().toLocaleLowerCase('sv') as KanbanPriority;
  return MANAGED_PRIORITIES.has(lowered) ? lowered : null;
}

/**
 * Strips Obsidian wikilink brackets `[[...]]`, alias `|...` and optional trailing `.md`.
 */
export function unwrapWikiRef(raw: string): string {
  let value = raw.trim();
  if (value.startsWith('[[') && value.endsWith(']]') && value.length >= 4) {
    value = value.slice(2, -2).trim();
  }
  const pipeIndex = value.indexOf('|');
  if (pipeIndex !== -1) {
    value = value.slice(0, pipeIndex).trim();
  }
  if (/\.md$/i.test(value)) {
    value = value.slice(0, -3).trim();
  }
  return value.normalize('NFC');
}

export function formatWikiRef(rawName: string): string {
  const clean = unwrapWikiRef(rawName);
  return `[[${clean}]]`;
}

/**
 * Resolves a relation reference against direct `.md` filenames in the board directory.
 * Matches NFC-normalized stem exactly first, then case-insensitively only when unique.
 */
export function resolveKanbanCardRef(
  rawRef: string,
  directMdFileNames: string[],
): KanbanRelationResolution {
  const targetStem = unwrapWikiRef(rawRef);
  if (!targetStem) {
    return { raw: rawRef, resolvedName: null, ambiguous: false };
  }

  const normalizedEntries = directMdFileNames.map((fileName) => ({
    fileName,
    stem: fileName.replace(/\.md$/i, '').normalize('NFC'),
  }));

  const exact = normalizedEntries.filter((entry) => entry.stem === targetStem);
  if (exact.length === 1) {
    return { raw: rawRef, resolvedName: exact[0].fileName, ambiguous: false };
  }
  if (exact.length > 1) {
    return { raw: rawRef, resolvedName: null, ambiguous: true };
  }

  const loweredTarget = targetStem.toLocaleLowerCase('sv');
  const ciMatches = normalizedEntries.filter(
    (entry) => entry.stem.toLocaleLowerCase('sv') === loweredTarget,
  );
  if (ciMatches.length === 1) {
    return { raw: rawRef, resolvedName: ciMatches[0].fileName, ambiguous: false };
  }
  if (ciMatches.length > 1) {
    return { raw: rawRef, resolvedName: null, ambiguous: true };
  }

  return { raw: rawRef, resolvedName: null, ambiguous: false };
}

export function detectBomAndLineEnding(raw: string): {
  hasBom: boolean;
  lineEnding: '\r\n' | '\n';
  withoutBom: string;
} {
  const hasBom = raw.startsWith('\uFEFF');
  const withoutBom = hasBom ? raw.slice(1) : raw;
  const lineEnding: '\r\n' | '\n' = withoutBom.includes('\r\n') ? '\r\n' : '\n';
  return { hasBom, lineEnding, withoutBom };
}

interface FrontmatterSplitResult {
  hasBom: boolean;
  lineEnding: '\r\n' | '\n';
  hasFrontmatter: boolean;
  closingDelimiter: '---' | '...';
  hadTrailingNewlineAfterClose: boolean;
  yamlRaw: string;
  body: string;
  splitError: string | null;
}

export function splitFrontmatter(raw: string): FrontmatterSplitResult {
  const { hasBom, lineEnding, withoutBom } = detectBomAndLineEnding(raw);
  const firstBreak = withoutBom.search(/\r?\n/);
  const firstLine = firstBreak === -1 ? withoutBom : withoutBom.slice(0, firstBreak);

  if (firstLine.trimEnd() !== '---') {
    return {
      hasBom,
      lineEnding,
      hasFrontmatter: false,
      closingDelimiter: '---',
      hadTrailingNewlineAfterClose: false,
      yamlRaw: '',
      body: withoutBom,
      splitError: null,
    };
  }

  if (firstBreak === -1) {
    return {
      hasBom,
      lineEnding,
      hasFrontmatter: true,
      closingDelimiter: '---',
      hadTrailingNewlineAfterClose: false,
      yamlRaw: '',
      body: '',
      splitError: 'Oavslutad YAML frontmatter (saknar avslutande ---).',
    };
  }

  const firstNewlineLen = withoutBom[firstBreak] === '\r' && withoutBom[firstBreak + 1] === '\n' ? 2 : 1;
  const afterOpenIdx = firstBreak + firstNewlineLen;

  let cursor = afterOpenIdx;
  while (cursor <= withoutBom.length) {
    const nextBreak = withoutBom.slice(cursor).search(/\r?\n/);
    const lineEnd = nextBreak === -1 ? withoutBom.length : cursor + nextBreak;
    const line = withoutBom.slice(cursor, lineEnd);
    const trimmed = line.trimEnd();

    if (trimmed === '---' || trimmed === '...') {
      const newlineLen =
        nextBreak === -1
          ? 0
          : withoutBom[lineEnd] === '\r' && withoutBom[lineEnd + 1] === '\n'
            ? 2
            : 1;
      const yamlRaw = withoutBom.slice(afterOpenIdx, cursor);
      const body = withoutBom.slice(lineEnd + newlineLen);
      return {
        hasBom,
        lineEnding,
        hasFrontmatter: true,
        closingDelimiter: trimmed,
        hadTrailingNewlineAfterClose: newlineLen > 0,
        yamlRaw,
        body,
        splitError: null,
      };
    }

    if (nextBreak === -1) break;
    const newlineLen = withoutBom[lineEnd] === '\r' && withoutBom[lineEnd + 1] === '\n' ? 2 : 1;
    cursor = lineEnd + newlineLen;
  }

  return {
    hasBom,
    lineEnding,
    hasFrontmatter: true,
    closingDelimiter: '---',
    hadTrailingNewlineAfterClose: false,
    yamlRaw: withoutBom.slice(afterOpenIdx),
    body: '',
    splitError: 'Oavslutad YAML frontmatter (saknar avslutande ---).',
  };
}

function emptyCardMetadata(): KanbanCardMetadata {
  return {
    status: null,
    priority: null,
    tags: [],
    parent: null,
    blocked_by: [],
    archived: false,
  };
}

function scalarToTrimmedString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const t = value.trim();
    return t.length > 0 ? t : null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return null;
}

function parseTagsValue(raw: unknown): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const addTag = (item: unknown) => {
    const str = scalarToTrimmedString(item);
    if (!str) return;
    const normalized = str.replace(/^#+/, '').trim();
    if (!normalized) return;
    const key = normalized.toLocaleLowerCase('sv');
    if (seen.has(key)) return;
    seen.add(key);
    result.push(normalized);
  };

  if (Array.isArray(raw)) {
    for (const item of raw) addTag(item);
  } else {
    addTag(raw);
  }
  return result;
}

function parseBlockedByValue(raw: unknown): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const addRef = (item: unknown) => {
    const str = scalarToTrimmedString(item);
    if (!str) return;
    const unwrapped = unwrapWikiRef(str);
    if (!unwrapped) return;
    if (seen.has(unwrapped)) return;
    seen.add(unwrapped);
    result.push(unwrapped);
  };

  if (Array.isArray(raw)) {
    for (const item of raw) addRef(item);
  } else {
    addRef(raw);
  }
  return result;
}

function parseYamlMappingObject(yamlRaw: string): {
  obj: Record<string, unknown> | null;
  error: string | null;
} {
  if (!yamlRaw.trim()) {
    return { obj: {}, error: null };
  }

  let doc;
  try {
    doc = parseDocument(yamlRaw, {
      uniqueKeys: true,
      strict: true,
    });
  } catch (err) {
    return {
      obj: null,
      error: err instanceof Error ? err.message : 'Ogiltig YAML-syntax.',
    };
  }

  if (doc.errors.length > 0) {
    return {
      obj: null,
      error: doc.errors[0].message,
    };
  }

  if (doc.contents === null) {
    return { obj: {}, error: null };
  }

  if (!isMap(doc.contents)) {
    return {
      obj: null,
      error: 'YAML frontmatter måste vara ett nyckel-värde-objekt.',
    };
  }

  try {
    const js = doc.toJS({ maxAliasCount: 25 }) as unknown;
    if (!js || typeof js !== 'object' || Array.isArray(js)) {
      return {
        obj: null,
        error: 'YAML frontmatter måste vara ett nyckel-värde-objekt.',
      };
    }
    return { obj: js as Record<string, unknown>, error: null };
  } catch (err) {
    return {
      obj: null,
      error: err instanceof Error ? err.message : 'Kunde inte tolka YAML.',
    };
  }
}

export function parseCardFrontmatter(raw: string): ParsedCardFrontmatter {
  const split = splitFrontmatter(raw);
  if (split.splitError) {
    return {
      hasBom: split.hasBom,
      lineEnding: split.lineEnding,
      hasFrontmatter: true,
      yamlRaw: split.yamlRaw,
      body: split.body,
      metadata: emptyCardMetadata(),
      yamlError: split.splitError,
    };
  }

  if (!split.hasFrontmatter) {
    return {
      hasBom: split.hasBom,
      lineEnding: split.lineEnding,
      hasFrontmatter: false,
      yamlRaw: '',
      body: split.body,
      metadata: emptyCardMetadata(),
      yamlError: null,
    };
  }

  const parsed = parseYamlMappingObject(split.yamlRaw);
  if (parsed.error || !parsed.obj) {
    return {
      hasBom: split.hasBom,
      lineEnding: split.lineEnding,
      hasFrontmatter: true,
      yamlRaw: split.yamlRaw,
      body: split.body,
      metadata: emptyCardMetadata(),
      yamlError: parsed.error ?? 'Ogiltig YAML i frontmatter.',
    };
  }

  const obj = parsed.obj;
  const rawStatus = scalarToTrimmedString(obj.status);
  const rawPriority = scalarToTrimmedString(obj.priority);
  const rawParent = scalarToTrimmedString(obj.parent);
  const archivedRaw = obj.archived;
  const archived =
    archivedRaw === true ||
    (typeof archivedRaw === 'string' && archivedRaw.trim().toLowerCase() === 'true');

  return {
    hasBom: split.hasBom,
    lineEnding: split.lineEnding,
    hasFrontmatter: true,
    yamlRaw: split.yamlRaw,
    body: split.body,
    metadata: {
      status: rawStatus,
      priority: normalizeKanbanCardPriority(rawPriority),
      tags: parseTagsValue(obj.tags),
      parent: rawParent ? unwrapWikiRef(rawParent) || null : null,
      blocked_by: parseBlockedByValue(obj.blocked_by),
      archived,
    },
    yamlError: null,
  };
}

export function formatYamlScalar(value: string): string {
  const isYamlNumber =
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
    /^(?:0[xX][0-9a-fA-F]+|0[oO][0-7]+)$/.test(value) ||
    /^[+-]?\.(?:inf|nan)$/i.test(value);
  const needsQuotes =
    value.length === 0 ||
    value.trim() !== value ||
    /^(?:true|false|yes|no|on|off|null|~)$/i.test(value) ||
    isYamlNumber ||
    /^[-?:,\[\]{}#&*!|>'"%@`]/.test(value) ||
    value.includes(': ') ||
    value.endsWith(':') ||
    value.includes(' #') ||
    value.startsWith('#') ||
    value.includes('\n') ||
    value.includes('\r') ||
    value.includes('[[');

  if (!needsQuotes) {
    return value;
  }
  return JSON.stringify(value);
}

interface TopLevelKeySpan {
  key: string;
  start: number;
  end: number; // exclusive
  restAfterColon: string;
}

function decodeDoubleQuotedYamlKey(rawToken: string): string {
  try {
    const parsed = JSON.parse(rawToken) as unknown;
    if (typeof parsed === 'string') return parsed;
  } catch {
    // Fallback for YAML-specific escapes like \0, \xXX, \/
  }
  return rawToken.slice(1, -1).replace(/\\(.)/g, '$1');
}

function extractInlineYamlComment(restAfterColon: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < restAfterColon.length; i += 1) {
    const ch = restAfterColon[i];
    if (inSingle) {
      if (ch === "'" && restAfterColon[i + 1] === "'") {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
    } else if (inDouble) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === '"') {
      inDouble = true;
    } else if (ch === '#' && (i === 0 || restAfterColon[i - 1] === ' ' || restAfterColon[i - 1] === '\t')) {
      return i > 0 ? ` ${restAfterColon.slice(i)}` : restAfterColon.slice(i);
    }
  }
  return '';
}

function parseTopLevelKeyName(line: string): { key: string; restAfterColon: string } | null {
  if (!line || /^\s/.test(line) || line.startsWith('#') || line.startsWith('-')) {
    return null;
  }

  if (line.startsWith('"')) {
    let i = 1;
    while (i < line.length) {
      const ch = line[i];
      if (ch === '\\' && i + 1 < line.length) {
        i += 2;
        continue;
      }
      if (ch === '"') {
        const after = line.slice(i + 1);
        const colonMatch = after.match(/^\s*:(?:\s(.*)|$)/);
        if (!colonMatch) return null;
        return {
          key: decodeDoubleQuotedYamlKey(line.slice(0, i + 1)),
          restAfterColon: (colonMatch[1] ?? '').trim(),
        };
      }
      i += 1;
    }
    return null;
  }

  if (line.startsWith("'")) {
    let i = 1;
    let unescaped = '';
    while (i < line.length) {
      if (line[i] === "'" && line[i + 1] === "'") {
        unescaped += "'";
        i += 2;
        continue;
      }
      if (line[i] === "'") {
        const after = line.slice(i + 1);
        const colonMatch = after.match(/^\s*:(?:\s(.*)|$)/);
        if (!colonMatch) return null;
        return { key: unescaped, restAfterColon: (colonMatch[1] ?? '').trim() };
      }
      unescaped += line[i];
      i += 1;
    }
    return null;
  }

  const colonIdx = findUnquotedColon(line);
  if (colonIdx <= 0) return null;
  const key = line.slice(0, colonIdx).trim();
  if (!key) return null;
  const restAfterColon = line.slice(colonIdx + 1).trim();
  return { key, restAfterColon };
}

function findUnquotedColon(line: string): number {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === ':') {
      if (i + 1 === line.length || line[i + 1] === ' ' || line[i + 1] === '\t') {
        return i;
      }
    }
    if (line[i] === '#' && (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t')) {
      return -1;
    }
  }
  return -1;
}

function scanTopLevelKeySpans(lines: string[]): TopLevelKeySpan[] {
  const spans: TopLevelKeySpan[] = [];
  let i = 0;

  while (i < lines.length) {
    const keyInfo = parseTopLevelKeyName(lines[i]);
    if (!keyInfo) {
      i += 1;
      continue;
    }

    const start = i;
    const isBlockScalar = /^[|>][+-]?\d*(?:\s+#.*)?$/.test(keyInfo.restAfterColon);
    const emptyHeader = keyInfo.restAfterColon.length === 0 || keyInfo.restAfterColon.startsWith('#');

    let end = i + 1;
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j];
      if (next.trim() === '' || (!isBlockScalar && next.startsWith('#'))) {
        let k = j + 1;
        while (k < lines.length && (lines[k].trim() === '' || (!isBlockScalar && lines[k].startsWith('#')))) {
          k += 1;
        }
        if (k >= lines.length) break;
        const afterBlank = lines[k];
        if (/^\s/.test(afterBlank) || (emptyHeader && /^-(?:\s|$)/.test(afterBlank))) {
          end = k + 1;
          j = k + 1;
          continue;
        }
        break;
      }

      if (/^\s/.test(next) || (emptyHeader && /^-(?:\s|$)/.test(next))) {
        end = j + 1;
        j += 1;
        continue;
      }

      if (isBlockScalar && next.startsWith('#')) {
        // Block scalars require indentation; column-0 `#` ends it.
        break;
      }

      break;
    }

    spans.push({ key: keyInfo.key, start, end, restAfterColon: keyInfo.restAfterColon });
    i = end;
  }

  return spans;
}

function formatKeyBlockLines(
  key: string,
  value: unknown,
  existingRestAfterColon?: string,
): string[] | null {
  if (value === null || value === undefined || value === false) {
    return null;
  }
  const inlineComment = existingRestAfterColon
    ? extractInlineYamlComment(existingRestAfterColon)
    : '';
  const strippedRest = existingRestAfterColon
    ? existingRestAfterColon.slice(
        0,
        inlineComment ? existingRestAfterColon.length - inlineComment.trimStart().length : undefined,
      ).trim()
    : '';
  const isFlowArray = strippedRest.startsWith('[');

  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (isFlowArray) {
      const joined = value.map((item) => formatYamlScalar(String(item))).join(', ');
      return [`${key}: [${joined}]${inlineComment}`];
    }
    const lines = [`${key}:${inlineComment}`];
    for (const item of value) {
      lines.push(`  - ${formatYamlScalar(String(item))}`);
    }
    return lines;
  }
  if (typeof value === 'boolean') {
    return [`${key}: ${value ? 'true' : 'false'}${inlineComment}`];
  }
  const str = String(value);
  return [`${key}: ${formatYamlScalar(str)}${inlineComment}`];
}

export function patchCardFrontmatter(
  rawContent: string,
  patch: KanbanCardMetadataPatch,
): { content: string; metadata: KanbanCardMetadata } {
  const split = splitFrontmatter(rawContent);
  if (split.splitError) {
    throw new Error(split.splitError);
  }

  if (split.hasFrontmatter) {
    const parsed = parseYamlMappingObject(split.yamlRaw);
    if (parsed.error) {
      throw new Error(parsed.error);
    }
  }

  const orderedEntries: Array<[string, unknown]> = [];
  if (patch.status !== undefined) {
    const cleaned = patch.status?.trim() ?? '';
    orderedEntries.push(['status', cleaned ? cleaned : null]);
  }
  if (patch.priority !== undefined) {
    const cleanedPriority =
      patch.priority === null ? null : normalizeKanbanCardPriority(String(patch.priority));
    orderedEntries.push(['priority', cleanedPriority]);
  }
  if (patch.tags !== undefined) {
    const normalizedTags = parseTagsValue(patch.tags);
    orderedEntries.push(['tags', normalizedTags]);
  }
  if (patch.parent !== undefined) {
    const cleanedParent = patch.parent ? unwrapWikiRef(patch.parent) : '';
    orderedEntries.push(['parent', cleanedParent ? formatWikiRef(cleanedParent) : null]);
  }
  if (patch.blocked_by !== undefined) {
    const normalizedRefs = parseBlockedByValue(patch.blocked_by).map((ref) => formatWikiRef(ref));
    orderedEntries.push(['blocked_by', normalizedRefs]);
  }
  if (patch.archived !== undefined) {
    orderedEntries.push(['archived', patch.archived ? true : null]);
  }

  const eol = split.lineEnding;
  let yamlLines: string[] = [];
  if (split.hasFrontmatter && split.yamlRaw.length > 0) {
    const rawWithoutTrailingEol = split.yamlRaw.replace(/(?:\r?\n)$/, '');
    yamlLines = rawWithoutTrailingEol.length > 0 ? rawWithoutTrailingEol.split(/\r?\n/) : [];
  }

  for (const [key, val] of orderedEntries) {
    const spans = scanTopLevelKeySpans(yamlLines);
    const existing = spans.find((s) => s.key === key);
    const replacementLines = formatKeyBlockLines(key, val, existing?.restAfterColon);

    if (existing) {
      if (replacementLines) {
        yamlLines.splice(existing.start, existing.end - existing.start, ...replacementLines);
      } else {
        yamlLines.splice(existing.start, existing.end - existing.start);
      }
    } else if (replacementLines) {
      // Insert before any trailing blank lines at the end of frontmatter
      let insertAt = yamlLines.length;
      while (insertAt > 0 && yamlLines[insertAt - 1].trim() === '') {
        insertAt -= 1;
      }
      yamlLines.splice(insertAt, 0, ...replacementLines);
    }
  }

  const newYamlRaw = yamlLines.length > 0 ? `${yamlLines.join(eol)}${eol}` : '';
  const validation = parseYamlMappingObject(newYamlRaw);
  if (validation.error) {
    throw new Error(`Patchad YAML blev ogiltig: ${validation.error}`);
  }

  const bomPrefix = split.hasBom ? '\uFEFF' : '';
  let rebuilt: string;
  if (split.hasFrontmatter) {
    const closeSep = split.hadTrailingNewlineAfterClose || split.body.length > 0 ? eol : '';
    rebuilt = `${bomPrefix}---${eol}${newYamlRaw}${split.closingDelimiter}${closeSep}${split.body}`;
  } else if (yamlLines.length === 0) {
    rebuilt = `${bomPrefix}${split.body}`;
  } else {
    const bodySep = split.body.length > 0 && !split.body.startsWith('\n') && !split.body.startsWith('\r\n')
      ? eol
      : '';
    rebuilt = `${bomPrefix}---${eol}${newYamlRaw}---${eol}${bodySep}${split.body}`;
  }

  const reparsed = parseCardFrontmatter(rebuilt);
  if (reparsed.yamlError) {
    throw new Error(reparsed.yamlError);
  }
  return { content: rebuilt, metadata: reparsed.metadata };
}

export function normalizeKanbanColumns(rawColumns: KanbanColumn[]): {
  columns: KanbanColumn[];
  error: string | null;
} {
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) {
    return { columns: [], error: 'Brädan måste ha minst en kolumn.' };
  }
  const seen = new Set<string>();
  const cleaned: KanbanColumn[] = [];
  for (const col of rawColumns) {
    const name = typeof col?.name === 'string' ? col.name.trim() : '';
    if (!name) {
      return { columns: [], error: 'Kolumnnamn får inte vara tomt.' };
    }
    if (name.includes('\n') || name.includes('\r')) {
      return { columns: [], error: 'Kolumnnamn får inte innehålla radbrytningar.' };
    }
    const key = name.toLocaleLowerCase('sv');
    if (seen.has(key)) {
      return { columns: [], error: `Kolumnnamnet "${name}" förekommer mer än en gång.` };
    }
    seen.add(key);
    cleaned.push({ name, done: Boolean(col.done) });
  }
  return { columns: cleaned, error: null };
}

export function parseKanbanBoardFile(raw: string): ParsedKanbanBoardConfig {
  const split = splitFrontmatter(raw);
  if (split.splitError) {
    return {
      version: 1,
      columns: defaultKanbanColumns(),
      order: {},
      boardError: `Ogiltig .kanban.md: ${split.splitError}`,
    };
  }

  const yamlSource = split.hasFrontmatter ? split.yamlRaw : split.body;
  const parsed = parseYamlMappingObject(yamlSource);
  if (parsed.error || !parsed.obj) {
    return {
      version: 1,
      columns: defaultKanbanColumns(),
      order: {},
      boardError: `Ogiltig .kanban.md: ${parsed.error ?? 'Kunde inte läsa YAML.'}`,
    };
  }

  const obj = parsed.obj;
  const versionRaw = obj.version;
  const version =
    typeof versionRaw === 'number' && Number.isInteger(versionRaw) ? versionRaw : 1;

  const colsRaw = obj.columns;
  if (!Array.isArray(colsRaw) || colsRaw.length === 0) {
    return {
      version,
      columns: defaultKanbanColumns(),
      order: {},
      boardError: 'Ogiltig .kanban.md: fältet "columns" saknas eller är tomt.',
    };
  }

  const rawCols: KanbanColumn[] = [];
  for (const item of colsRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        version,
        columns: defaultKanbanColumns(),
        order: {},
        boardError: 'Ogiltig .kanban.md: varje kolumn måste vara ett objekt med name och done.',
      };
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.name !== 'string') {
      return {
        version,
        columns: defaultKanbanColumns(),
        order: {},
        boardError: 'Ogiltig .kanban.md: kolumnens name måste vara en textsträng.',
      };
    }
    rawCols.push({
      name: rec.name,
      done: rec.done === true,
    });
  }

  const colCheck = normalizeKanbanColumns(rawCols);
  if (colCheck.error) {
    return {
      version,
      columns: defaultKanbanColumns(),
      order: {},
      boardError: `Ogiltig .kanban.md: ${colCheck.error}`,
    };
  }

  const order: Record<string, string[]> = {};
  if (obj.order && typeof obj.order === 'object' && !Array.isArray(obj.order)) {
    for (const [colKey, val] of Object.entries(obj.order as Record<string, unknown>)) {
      if (!Array.isArray(val)) continue;
      const items: string[] = [];
      const seen = new Set<string>();
      for (const entry of val) {
        const s = scalarToTrimmedString(entry);
        if (!s || seen.has(s)) continue;
        seen.add(s);
        items.push(s);
      }
      order[colKey] = items;
    }
  }

  return {
    version,
    columns: colCheck.columns,
    order,
    boardError: null,
  };
}

export function serializeNewKanbanBoardFile(
  columns: KanbanColumn[] = DEFAULT_KANBAN_COLUMNS,
  order: Record<string, string[]> = {},
): string {
  return updateKanbanBoardFile('', columns, order);
}

/**
 * Updates `.kanban.md` preserving unknown top-level frontmatter fields (and comments/body)
 * while writing `version`, `columns` and `order`.
 */
export function updateKanbanBoardFile(
  existingRaw: string,
  columns: KanbanColumn[],
  order: Record<string, string[]>,
  options: { updateColumns?: boolean } = {},
): string {
  const { updateColumns = true } = options;
  const colCheck = normalizeKanbanColumns(columns);
  if (colCheck.error) {
    throw new Error(colCheck.error);
  }

  if (existingRaw.trim().length === 0) {
    const doc = parseDocument('version: 1\ncolumns: []\norder: {}\n');
    doc.set('version', 1);
    doc.set(
      'columns',
      colCheck.columns.map((c) => ({ name: c.name, done: c.done })),
    );
    doc.set('order', cleanOrderObject(order));
    return `---\n${doc.toString()}---\n`;
  }

  const split = splitFrontmatter(existingRaw);
  if (split.splitError) {
    throw new Error(split.splitError);
  }
  const yamlSource = split.hasFrontmatter ? split.yamlRaw : split.body;
  const doc = parseDocument(yamlSource, { uniqueKeys: true, strict: true });
  if (doc.errors.length > 0) {
    throw new Error(doc.errors[0].message);
  }
  if (doc.contents !== null && !isMap(doc.contents)) {
    throw new Error('.kanban.md YAML måste vara ett objekt.');
  }

  if (!doc.has('version')) {
    doc.set('version', 1);
  }
  if (updateColumns) {
    const existingColsJs = doc.get('columns', true);
    const existingByLower = new Map<string, Record<string, unknown>>();
    if (Array.isArray(existingColsJs)) {
      for (const item of existingColsJs) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          if (typeof rec.name === 'string') {
            existingByLower.set(rec.name.trim().toLocaleLowerCase('sv'), rec);
          }
        }
      }
    }
    doc.set(
      'columns',
      colCheck.columns.map((c) => {
        const prev = existingByLower.get(c.name.toLocaleLowerCase('sv'));
        return prev ? { ...prev, name: c.name, done: c.done } : { name: c.name, done: c.done };
      }),
    );
  }
  doc.set('order', cleanOrderObject(order));

  const renderedYaml = doc.toString().replace(/\r?\n/g, split.lineEnding);
  const ensureTrailingEol = renderedYaml.endsWith(split.lineEnding)
    ? renderedYaml
    : `${renderedYaml}${split.lineEnding}`;
  const bomPrefix = split.hasBom ? '\uFEFF' : '';
  const bodyPart = split.hasFrontmatter ? split.body : '';
  const closeSep = split.hasFrontmatter
    ? split.hadTrailingNewlineAfterClose || bodyPart.length > 0
      ? split.lineEnding
      : ''
    : split.lineEnding;

  return `${bomPrefix}---${split.lineEnding}${ensureTrailingEol}${split.closingDelimiter}${closeSep}${bodyPart}`;
}

function cleanOrderObject(order: Record<string, string[]>): Record<string, string[]> {
  const cleaned: Record<string, string[]> = {};
  for (const [colName, names] of Object.entries(order)) {
    if (!Array.isArray(names) || names.length === 0) continue;
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of names) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      deduped.push(trimmed);
    }
    if (deduped.length > 0) {
      cleaned[colName] = deduped;
    }
  }
  return cleaned;
}

/**
 * Rewrites `parent` and `blocked_by` inside a single card file when `oldCardName` is renamed to `newCardName`.
 * Returns `null` if no reference in this card matched `oldCardName`.
 */
export function rewriteCardReferencesForRename(
  rawCardContent: string,
  oldCardName: string,
  newCardName: string,
  directMdFileNames: string[],
): { content: string } | null {
  const parsed = parseCardFrontmatter(rawCardContent);
  if (parsed.yamlError) {
    throw new Error(parsed.yamlError);
  }

  const newStem = newCardName.replace(/\.md$/i, '').normalize('NFC');
  const patch: KanbanCardMetadataPatch = {};
  let changed = false;

  if (parsed.metadata.parent) {
    const resolution = resolveKanbanCardRef(parsed.metadata.parent, directMdFileNames);
    if (resolution.resolvedName === oldCardName) {
      patch.parent = newStem;
      changed = true;
    }
  }

  if (parsed.metadata.blocked_by.length > 0) {
    let blockedChanged = false;
    const nextBlockedBy = parsed.metadata.blocked_by.map((ref) => {
      const resolution = resolveKanbanCardRef(ref, directMdFileNames);
      if (resolution.resolvedName === oldCardName) {
        blockedChanged = true;
        return newStem;
      }
      return ref;
    });
    if (blockedChanged) {
      changed = true;
      patch.blocked_by = nextBlockedBy;
    }
  }

  if (!changed) return null;
  const result = patchCardFrontmatter(rawCardContent, patch);
  return { content: result.content };
}

/**
 * Rewrites card name entries inside `.kanban.md`'s `order` lists after renaming `oldCardName` -> `newCardName`.
 */
export function rewriteBoardOrderForRename(
  boardRaw: string,
  oldCardName: string,
  newCardName: string,
): string | null {
  const parsed = parseKanbanBoardFile(boardRaw);
  if (parsed.boardError) {
    throw new Error(parsed.boardError);
  }
  let changed = false;
  const nextOrder: Record<string, string[]> = {};
  for (const [col, names] of Object.entries(parsed.order)) {
    nextOrder[col] = names.map((name) => {
      if (name === oldCardName) {
        changed = true;
        return newCardName;
      }
      return name;
    });
  }
  if (!changed) return null;
  return updateKanbanBoardFile(boardRaw, parsed.columns, nextOrder, { updateColumns: false });
}
