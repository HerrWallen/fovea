import fs from 'node:fs/promises';
import path from 'node:path';
import {
  HttpError,
  MAX_TEXT_FILE_BYTES,
  STRICT_UTF8_DECODER,
  isInsideAssetsDir,
  isMarkdownFile,
  isSearchableTextFile,
  isWithinRoot,
  naturalCompare,
  parseRelativePath,
  resolveExistingPath,
  validateRelativeDirPath,
} from './paths.js';

const MAX_SEARCH_FILE_BYTES = MAX_TEXT_FILE_BYTES;
const MAX_SEARCH_FILE_HITS = 50;
const SEARCH_CONCURRENCY = 12;
const DEFAULT_SEARCH_MAX_SNIPPETS = 2;
const MIN_SEARCH_MAX_SNIPPETS = 1;
const MAX_SEARCH_MAX_SNIPPETS = 10;
const DEFAULT_SEARCH_CONTEXT_CHARS = 100;
const MIN_SEARCH_CONTEXT_CHARS = 40;
const MAX_SEARCH_CONTEXT_CHARS = 300;

export interface SearchSnippet {
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchLength: number;
}

export interface ContentSearchFileHit {
  path: string;
  name: string;
  totalMatches: number;
  snippets: SearchSnippet[];
}

export interface ContentSearchResponse {
  query: string;
  hits: ContentSearchFileHit[];
  truncated: boolean;
}

export interface SearchContentOptions {
  maxSnippets?: number;
  contextChars?: number;
  assetsDir?: string;
}

function clampSearchInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  const truncated = Math.trunc(value);
  return Math.max(min, Math.min(max, truncated));
}

function buildSearchSnippet(
  lineText: string,
  matchIndex: number,
  matchLength: number,
  contextChars = DEFAULT_SEARCH_CONTEXT_CHARS,
): Omit<SearchSnippet, 'line' | 'column'> {
  const maxLen = contextChars;
  const contextBefore = Math.floor(maxLen / 3);

  let winStart = Math.max(0, matchIndex - contextBefore);
  if (winStart === 0) {
    while (winStart < matchIndex && /\s/.test(lineText[winStart])) {
      winStart += 1;
    }
  }
  const winEnd = Math.min(lineText.length, winStart + maxLen);
  if (winEnd - winStart < maxLen && winStart > 0) {
    winStart = Math.max(0, winEnd - maxLen);
  }

  const prefix = winStart > 0 ? '…' : '';
  const suffix = winEnd < lineText.length ? '…' : '';
  const slice = lineText.slice(winStart, winEnd);
  const clampedMatchLen = Math.min(matchLength, Math.max(0, winEnd - matchIndex));

  return {
    text: `${prefix}${slice}${suffix}`,
    matchStart: prefix.length + (matchIndex - winStart),
    matchLength: clampedMatchLen,
  };
}

/**
 * Index-free case-insensitive content search across visible Markdown and text files.
 * Skips hidden entries ("."), symlinks outside rootRealPath, non-searchable files, and files > 2 MiB.
 */
export async function searchContent(
  rootRealPath: string,
  rawQuery: string,
  rawDir = '',
  options: SearchContentOptions = {},
): Promise<ContentSearchResponse> {
  const query = rawQuery.trim();
  if (query.length < 2) {
    return { query, hits: [], truncated: false };
  }

  const maxSnippets = clampSearchInt(
    options.maxSnippets,
    DEFAULT_SEARCH_MAX_SNIPPETS,
    MIN_SEARCH_MAX_SNIPPETS,
    MAX_SEARCH_MAX_SNIPPETS,
  );
  const contextChars = clampSearchInt(
    options.contextChars,
    DEFAULT_SEARCH_CONTEXT_CHARS,
    MIN_SEARCH_CONTEXT_CHARS,
    MAX_SEARCH_CONTEXT_CHARS,
  );

  const dirSegments = parseRelativePath(rawDir, true);
  const { realPath: startRealDir } = await resolveExistingPath(rootRealPath, dirSegments);
  const startStat = await fs.stat(startRealDir);
  if (!startStat.isDirectory()) {
    throw new HttpError(400, 'not_a_directory', 'Angiven sökmapp är inte en mapp.');
  }

  const normalizedAssetsDir = validateRelativeDirPath(
    options.assetsDir?.trim() || 'attachments',
    'ASSETS_DIR',
  ).join('/');

  const candidates: Array<{ relPath: string; name: string; realPath: string }> = [];
  const visitedDirs = new Set<string>([startRealDir]);

  const collect = async (dirReal: string, relSegments: string[]): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(dirReal, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;

      const abs = path.join(dirReal, entry.name);
      let real: string;
      try {
        real = await fs.realpath(abs);
      } catch {
        continue;
      }
      if (!isWithinRoot(rootRealPath, real)) continue;

      let stat;
      try {
        stat = await fs.stat(real);
      } catch {
        continue;
      }

      const nextSegments = [...relSegments, entry.name];
      const relPath = nextSegments.join('/');
      const realRelPath = path.relative(rootRealPath, real).split(path.sep).join('/');
      const insideAssets =
        isInsideAssetsDir(relPath, normalizedAssetsDir) ||
        isInsideAssetsDir(realRelPath, normalizedAssetsDir);
      if (stat.isDirectory()) {
        if (visitedDirs.has(real)) continue;
        visitedDirs.add(real);
        await collect(real, nextSegments);
      } else if (
        stat.isFile() &&
        (insideAssets ? isMarkdownFile(entry.name) : isSearchableTextFile(entry.name)) &&
        stat.size <= MAX_SEARCH_FILE_BYTES
      ) {
        candidates.push({
          relPath,
          name: entry.name,
          realPath: real,
        });
      }
    }
  };

  await collect(startRealDir, dirSegments);
  candidates.sort((a, b) => naturalCompare(a.relPath, b.relPath));

  const lowerQuery = query.toLowerCase();
  const hits: ContentSearchFileHit[] = [];
  let truncated = false;

  const scanFile = async (candidate: {
    relPath: string;
    name: string;
    realPath: string;
  }): Promise<ContentSearchFileHit | null> => {
    let text: string;
    try {
      const buf = await fs.readFile(candidate.realPath);
      text = STRICT_UTF8_DECODER.decode(buf);
    } catch {
      return null;
    }
    if (!text.toLowerCase().includes(lowerQuery)) {
      return null;
    }

    const lines = text.split(/\r?\n/);
    const snippets: SearchSnippet[] = [];
    let totalMatches = 0;

    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i];
      const lowerLine = lineText.toLowerCase();
      const idx = lowerLine.indexOf(lowerQuery);
      if (idx === -1) continue;

      totalMatches += 1;
      if (snippets.length < maxSnippets) {
        const snip = buildSearchSnippet(lineText, idx, query.length, contextChars);
        snippets.push({
          line: i + 1,
          column: idx + 1,
          ...snip,
        });
      }
    }

    if (totalMatches === 0) return null;
    return {
      path: candidate.relPath,
      name: candidate.name,
      totalMatches,
      snippets,
    };
  };

  for (let i = 0; i < candidates.length; i += SEARCH_CONCURRENCY) {
    const batch = candidates.slice(i, i + SEARCH_CONCURRENCY);
    const batchResults = await Promise.all(batch.map((c) => scanFile(c)));
    for (const hit of batchResults) {
      if (!hit) continue;
      if (hits.length >= MAX_SEARCH_FILE_HITS) {
        truncated = true;
        break;
      }
      hits.push(hit);
    }
    if (truncated) break;
  }

  return {
    query,
    hits,
    truncated,
  };
}
