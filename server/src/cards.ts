import { formatBirthtime, formatMtime, HttpError } from './fs-service.js';
import { parseCardFrontmatter } from './kanban.js';
import {
  countOverviewWords,
  extractTitle,
  getFolderOverview,
  linesOutsideFences,
  makeExcerpt,
  readOverviewBytes,
  type OverviewCandidate,
  type ResolveTemplatesDir,
} from './timeline.js';

export const MAX_CARDS_FILES = 2000;
const MAX_IMAGE_TARGET_BYTES = 4096;
const OVERSIZED_FRONTMATTER_BYTES = 64 * 1024;
const MAX_TAGS = 64;
const MAX_TAG_CHARS = 1200;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export interface CardFile {
  path: string;
  name: string;
  title: string;
  tags: string[];
  mtime: string;
  birthtime?: string;
  created: string;
  wordCount: number;
  excerpt: string;
  firstImage?: string;
}

export interface CardsResponse {
  folderPath: string;
  files: CardFile[];
  truncated: boolean;
}

// Date-only values are UTC. Timestamps must include an explicit offset.
function parseCreated(value: string | undefined): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(value)) {
    return undefined;
  }
  const day = value.slice(0, 10);
  const midnight = new Date(day);
  if (!Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== day) return undefined;
  return new Date(value).toISOString();
}

function dateInFilename(name: string): string | undefined {
  for (const match of name.matchAll(/(?<![0-9])\d{4}-\d{2}-\d{2}(?![0-9])/g)) {
    const date = parseCreated(match[0]);
    if (date) return date;
  }
}

// Match Markdown's balanced delimiters and leave escapes for the image resolver.
function closingDelimiter(source: string, start: number, open: string, close: string): number {
  let depth = 1;
  for (let index = start; index < source.length; index++) {
    if (source[index] === '\\') index++;
    else if (source[index] === open) depth++;
    else if (source[index] === close && --depth === 0) return index;
  }
  return -1;
}

function markdownTarget(source: string): string | undefined {
  const endLabel = closingDelimiter(source, 2, '[', ']');
  if (endLabel < 0 || source[endLabel + 1] !== '(') return;
  const destination = source.slice(endLabel + 2).trimStart();
  if (destination.startsWith('<')) {
    const end = destination.indexOf('>');
    if (end > 0 && validImageTail(destination.slice(end + 1))) return destination.slice(1, end);
    return;
  }
  let depth = 0;
  for (let index = 0; index < destination.length; index++) {
    const char = destination[index];
    if (char === '\\') index++;
    else if (char === '(') depth++;
    else if (char === ')' && depth-- === 0) return destination.slice(0, index);
    else if (/[ \t\n]/.test(char)) {
      if (depth === 0 && validImageTail(destination.slice(index))) return destination.slice(0, index);
      return;
    }
  }
}

function validImageTail(tail: string): boolean {
  return /^\s*(?:(?:"[^"]*"|'[^']*'|\([^)]*\))\s*)?\)/u.test(tail);
}

function localTarget(raw: string | undefined): string | undefined {
  const target = raw?.replace(/\\([!-/:-@\[-`{-~])/g, '$1').trim().replace(/^<|>$/g, '').trim();
  if (target && !/[<>\u0000-\u001f]/.test(target) && Buffer.byteLength(target) <= MAX_IMAGE_TARGET_BYTES &&
      !/^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(target.replace(/[\u0000-\u0020]/g, ''))) {
    return target;
  }
}

function* imageBlocks(body: string): Generator<string> {
  const source = body.split('\n').map((line) => {
    const unquoted = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
    return unquoted.replace(/^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]/, '');
  }).join('\n');
  let block: string[] = [];
  for (const line of linesOutsideFences(source)) {
    if (line !== null && line.trim() && !/^(?: {4}| {0,3}\t)/.test(line)) {
      block.push(line);
    } else if (block.length) {
      yield block.join('\n');
      block = [];
    }
  }
  if (block.length) yield block.join('\n');
}

export function firstLocalImage(body: string): string | undefined {
  let htmlEnd: string | undefined;
  const imageReference = /[\s\S]{0,4096}/uy;
  for (const block of imageBlocks(body)) {
    const lower = block.replace(/[A-Z]/g, (char) => char.toLowerCase());
    // Build the run pairs once so malformed/unmatched code spans are cheap to scan.
    const runs = [...block.matchAll(/`+/g)];
    const nextRun = new Map<number, number>();
    const lastByLength = new Map<number, number>();
    for (const run of runs.reverse()) {
      const next = lastByLength.get(run[0].length);
      if (next !== undefined) nextRun.set(run.index, next + run[0].length);
      lastByLength.set(run[0].length, run.index);
    }
    let index = 0;
    while (index < block.length) {
      if (htmlEnd) {
        const end = lower.indexOf(htmlEnd, index);
        if (end === -1) break;
        index = end + htmlEnd.length;
        htmlEnd = undefined;
        continue;
      }
      const char = block[index];
      if (char === '\\') {
        index += 2;
        continue;
      }
      if (char === '`') {
        const end = nextRun.get(index);
        if (end !== undefined) index = end;
        else while (block[index] === '`') index++;
        continue;
      }
      if (char === '<') {
        const html = /^(<!--|<(script|style|pre|textarea|iframe)(?=[ \t\n>]))/i.exec(block.slice(index));
        if (html) {
          htmlEnd = html[2] ? `</${html[2].toLowerCase()}>` : '-->';
          index += html[0].length;
          continue;
        }
        const tag = /^<\/?[a-z][^<>]*>/i.exec(block.slice(index));
        if (tag) {
          index += tag[0].length;
          continue;
        }
      }
      if (char === '!' && block[index + 1] === '[') {
        // Bound each candidate parse even on a line containing many malformed openers.
        imageReference.lastIndex = index;
        const reference = imageReference.exec(block)![0];
        const wiki = /^!\[\[([^\]\n|]+)(?:\|[^\]\n]*)?\]\]/.exec(reference);
        const target = localTarget(wiki ? wiki[1] : markdownTarget(reference));
        if (target) return target;
        if (wiki) index += wiki[0].length - 1;
      }
      index++;
    }
  }
}

function boundedTags(tags: string[]): string[] {
  const selected: string[] = [];
  let remaining = MAX_TAG_CHARS;
  for (const tag of tags) {
    if (selected.length >= MAX_TAGS || remaining === 0) break;
    let length = 0;
    for (const _ of tag) {
      if (++length > remaining) break;
    }
    if (length <= remaining) {
      selected.push(tag);
      remaining -= length;
    }
  }
  return selected;
}

async function readCard(
  candidate: OverviewCandidate,
  stillResolves: () => Promise<boolean>,
): Promise<CardFile | undefined> {
  const { relPath, name, stat } = candidate;
  const mtime = formatMtime(stat);
  const birthtime = formatBirthtime(stat);
  const card: CardFile = {
    path: relPath,
    name,
    title: name.slice(0, -3).normalize('NFC'),
    tags: [],
    mtime,
    ...(birthtime ? { birthtime } : {}),
    created: dateInFilename(name) ?? birthtime ?? mtime,
    wordCount: 0,
    excerpt: '',
  };
  const read = await readOverviewBytes(candidate, stillResolves, OVERSIZED_FRONTMATTER_BYTES);
  if (!read) return undefined;
  // Only test complete frontmatter lines in a partial read.
  const bytes = read.oversized ? read.bytes.subarray(0, read.bytes.lastIndexOf(0x0a) + 1) : read.bytes;
  if (bytes.length === 0) return card;
  let content: string;
  try {
    content = decoder.decode(bytes);
  } catch {
    return card;
  }
  const parsed = parseCardFrontmatter(content);
  if (!parsed.yamlError && parsed.metadata.archived) return undefined;
  if (read.oversized) return card;
  const body = parsed.body.replace(/\r\n?/g, '\n');
  card.title = makeExcerpt(extractTitle(body) ?? card.title);
  card.tags = boundedTags(parsed.metadata.tags);
  card.created = parseCreated(parsed.created) ?? parseCreated(parsed.skapad) ?? card.created;
  card.wordCount = countOverviewWords(body);
  card.excerpt = makeExcerpt(body);
  const firstImage = firstLocalImage(body);
  if (firstImage !== undefined) card.firstImage = firstImage;
  return card;
}

export function getCards(
  root: string,
  folderPath: string,
  assetsDir: string,
  resolveTemplatesDir: ResolveTemplatesDir,
): Promise<CardsResponse> {
  return getFolderOverview(root, folderPath, assetsDir, resolveTemplatesDir, {
    limit: MAX_CARDS_FILES,
    directOnly: true,
    forbiddenFolder: () => new HttpError(403, 'forbidden_cards_folder', 'Mappen kan inte öppnas i Kortvy.'),
    readFile: readCard,
  });
}
