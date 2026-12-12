import { getBaseName, getParentDir } from './storage';

/**
 * Encodes a single path segment for use inside a Markdown link target `(...)`,
 * ensuring characters like spaces, `#`, `%`, `(`, `)`, `[` and `]` are safely
 * percent-encoded for both simp-md and Obsidian.
 */
export function encodeMarkdownPathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/\(/g, '%28').replace(/\)/g, '%29');
}

function splitNonEmptyPathParts(path: string): string[] {
  return path.split('/').filter((part) => part.length > 0);
}

/**
 * Computes a relative POSIX Markdown path from `sourceFilePath`'s directory to
 * `targetFilePath`, encoding each segment individually.
 */
export function computeRelativeMarkdownPath(
  sourceFilePath: string,
  targetFilePath: string,
): string {
  const sourceDir = getParentDir(sourceFilePath);
  const sourceParts = splitNonEmptyPathParts(sourceDir);
  const targetParts = splitNonEmptyPathParts(targetFilePath);

  // Never walk above common directory prefix including the file name itself
  const maxCommon = Math.min(sourceParts.length, Math.max(0, targetParts.length - 1));
  let common = 0;
  while (common < maxCommon && sourceParts[common] === targetParts[common]) {
    common++;
  }

  const upCount = sourceParts.length - common;
  const relSegments: string[] = [];
  for (let i = 0; i < upCount; i++) {
    relSegments.push('..');
  }
  for (let i = common; i < targetParts.length; i++) {
    relSegments.push(encodeMarkdownPathSegment(targetParts[i]));
  }

  return relSegments.join('/');
}

/**
 * Escapes selected text so it can safely sit inside `[...]` in a Markdown link
 * without breaking syntax on brackets, backslashes, or line breaks.
 */
export function escapeMarkdownLinkText(text: string): string {
  return text
    .replace(/\r?\n+/g, ' ')
    .trim()
    .replace(/([\\[\]])/g, '\\$1');
}

/**
 * Unescapes Markdown link label characters (`\\`, `\[`, `\]`) for display in Live Preview.
 */
export function unescapeMarkdownLinkText(text: string): string {
  return text.replace(/\\([\\[\]])/g, '$1');
}

/**
 * Builds a standard relative Markdown document link `[label](relative/path.md)`.
 */
export function buildMarkdownDocumentLink(
  sourceFilePath: string,
  targetFilePath: string,
  selectedText?: string,
): string {
  const escapedSelection = selectedText ? escapeMarkdownLinkText(selectedText) : '';
  const defaultLabel = getBaseName(targetFilePath).replace(
    /\.(?:md|excalidraw\.svg|excalidraw)$/i,
    '',
  );
  const label = escapedSelection.length > 0 ? escapedSelection : escapeMarkdownLinkText(defaultLabel);
  const href = computeRelativeMarkdownPath(sourceFilePath, targetFilePath);
  return `[${label}](${href})`;
}

/**
 * Builds an embedded Markdown image link `![label](relative/path.excalidraw)` for sketches.
 */
export function buildMarkdownSketchEmbedLink(
  sourceFilePath: string,
  targetFilePath: string,
  selectedText?: string,
): string {
  return `!${buildMarkdownDocumentLink(sourceFilePath, targetFilePath, selectedText)}`;
}

/**
 * Resolves a relative Markdown link `href` from `sourceFilePath` against `allFiles`.
 * Returns the matched file path relative to the main folder, or `null` if external/invalid/missing.
 */
export function resolveRelativeMarkdownLink(
  sourceFilePath: string,
  href: string,
  allFiles: string[],
): string | null {
  const trimmed = href.trim().replace(/^<|>$/g, '');
  if (!trimmed || trimmed.startsWith('#')) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;

  const withoutAnchor = trimmed.split('#')[0].trim();
  if (!withoutAnchor) return null;

  const isRootRelative = withoutAnchor.startsWith('/');
  const baseParts = isRootRelative ? [] : splitNonEmptyPathParts(getParentDir(sourceFilePath));
  const rawSegments = withoutAnchor.split('/');

  for (const rawSeg of rawSegments) {
    if (!rawSeg || rawSeg === '.') continue;
    let decoded = rawSeg;
    try {
      decoded = decodeURIComponent(rawSeg);
    } catch {
      // Keep raw segment if malformed percent-encoding
    }
    if (decoded === '..') {
      if (baseParts.length === 0) return null;
      baseParts.pop();
    } else if (decoded !== '.') {
      baseParts.push(decoded);
    }
  }

  const resolved = baseParts.join('/');
  if (!resolved) return null;

  const exact = allFiles.find((f) => f === resolved || f === `${resolved}.md`);
  if (exact) return exact;

  const lower = resolved.toLowerCase();
  const lowerWithMd = lower.endsWith('.md') ? lower : `${lower}.md`;
  return (
    allFiles.find((f) => {
      const fl = f.toLowerCase();
      return fl === lower || fl === lowerWithMd;
    }) ?? null
  );
}
