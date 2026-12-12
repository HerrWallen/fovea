import { translate } from '../i18n/translations';
import {
  EXCALIDRAW_JSON_EXTENSION,
  EXCALIDRAW_SVG_EXTENSION,
  MAX_EXCALIDRAW_FILE_BYTES,
  isExcalidrawFileName,
  isExcalidrawSvgFileName,
} from './file-types';
import { normalizePathKey } from './path-normalize';
import { getBaseName, getParentDir } from './storage';

export type ExcalidrawOpenMode = 'modal' | 'tab';

const WEB_OPEN_MODE_KEY = 'fovea:excalidraw-open-mode';
const LIBRARY_STORAGE_KEY = 'fovea:excalidraw-library';
const MAX_PAYLOAD_BASE64_CHARS = 12 * 1024 * 1024;
export const MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES = 16 * 1024 * 1024;
const MAX_LIBRARY_STORAGE_CHARS = 2 * 1024 * 1024;

export function loadWebExcalidrawOpenMode(): ExcalidrawOpenMode {
  try {
    const raw = localStorage.getItem(WEB_OPEN_MODE_KEY);
    return raw === 'tab' ? 'tab' : 'modal';
  } catch {
    return 'modal';
  }
}

export function saveWebExcalidrawOpenMode(mode: ExcalidrawOpenMode): void {
  try {
    localStorage.setItem(WEB_OPEN_MODE_KEY, mode);
  } catch {
    // Ignorera lagringsfel
  }
}

export function loadExcalidrawLibraryItems(): unknown[] {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (!raw || raw.length > MAX_LIBRARY_STORAGE_CHARS) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveExcalidrawLibraryItems(items: readonly unknown[]): void {
  try {
    const serialized = JSON.stringify(items);
    if (serialized.length <= MAX_LIBRARY_STORAGE_CHARS) {
      localStorage.setItem(LIBRARY_STORAGE_KEY, serialized);
    }
  } catch {
    // Ignorera lagringsfel
  }
}

export type SvgSceneInspection =
  | { ok: true }
  | { ok: false; reason: 'too_large' | 'missing_scene' | 'corrupt_payload'; message: string };

/**
 * Validates size and embedded Excalidraw v2 metadata before passing untrusted SVG
 * to heavy scene parsing or decompression.
 */
export function inspectExcalidrawSvg(svgText: string): SvgSceneInspection {
  const bytes = new TextEncoder().encode(svgText).byteLength;
  if (bytes > MAX_EXCALIDRAW_FILE_BYTES) {
    return {
      ok: false,
      reason: 'too_large',
      message: translate('excalidraw.theSketchIsLargerThan8'),
    };
  }
  if (!svgText.includes('payload-type:application/vnd.excalidraw+json')) {
    return {
      ok: false,
      reason: 'missing_scene',
      message:
        translate('excalidraw.thisExcalidrawSvgFileHasNo'),
    };
  }
  const startMarker = '<!-- payload-start -->';
  const endMarker = '<!-- payload-end -->';
  const startIdx = svgText.indexOf(startMarker);
  const endIdx = startIdx === -1 ? -1 : svgText.indexOf(endMarker, startIdx + startMarker.length);
  if (startIdx === -1 || endIdx === -1) {
    return {
      ok: false,
      reason: 'corrupt_payload',
      message:
        translate('excalidraw.theEmbeddedExcalidrawDataIsDamaged'),
    };
  }
  const payloadSlice = svgText.slice(startIdx + startMarker.length, endIdx).trim();
  if (!payloadSlice || payloadSlice.length > MAX_PAYLOAD_BASE64_CHARS) {
    return {
      ok: false,
      reason: 'corrupt_payload',
      message:
        translate('excalidraw.theEmbeddedExcalidrawDataIsInvalid'),
    };
  }
  return { ok: true };
}

/**
 * Resolves a local Markdown/image href against `sourceFilePath` with NO folder-wide fallback.
 * Returns null for external URLs, absolute paths, root-escaping traversal, or non-.excalidraw.svg targets.
 */
export function resolveExactExcalidrawTarget(
  sourceFilePath: string,
  rawHref: string,
): string | null {
  let clean = rawHref.trim();
  if (!clean) return null;
  if (clean.startsWith('<') && clean.endsWith('>')) {
    clean = clean.slice(1, -1).trim();
  }
  // Obsidian image embed syntax may include `|size`
  const pipeIdx = clean.indexOf('|');
  if (pipeIdx !== -1) {
    clean = clean.slice(0, pipeIdx).trim();
  }
  const hashIdx = clean.indexOf('#');
  if (hashIdx !== -1) {
    clean = clean.slice(0, hashIdx);
  }
  const qIdx = clean.indexOf('?');
  if (qIdx !== -1) {
    clean = clean.slice(0, qIdx);
  }
  clean = clean.trim();
  if (
    !clean ||
    clean.startsWith('/') ||
    clean.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)
  ) {
    return null;
  }

  const baseDir = getParentDir(sourceFilePath);
  const stack = baseDir ? baseDir.split('/').filter(Boolean) : [];
  for (const rawSeg of clean.split('/')) {
    if (!rawSeg || rawSeg === '.') continue;
    let decodedSeg: string;
    try {
      decodedSeg = decodeURIComponent(rawSeg);
    } catch {
      return null;
    }
    if (!decodedSeg || decodedSeg === '.' || decodedSeg.includes('/') || decodedSeg.includes('\\')) {
      return null;
    }
    if (decodedSeg === '..') {
      if (stack.length === 0) return null;
      stack.pop();
      continue;
    }
    if (decodedSeg.startsWith('.')) {
      return null;
    }
    stack.push(decodedSeg);
  }

  if (stack.length === 0) return null;
  const resolved = stack.join('/');
  return isExcalidrawFileName(resolved) ? resolved : null;
}

export function getExcalidrawFileExtension(
  fileName: string,
): typeof EXCALIDRAW_JSON_EXTENSION | typeof EXCALIDRAW_SVG_EXTENSION {
  return isExcalidrawSvgFileName(fileName) ? EXCALIDRAW_SVG_EXTENSION : EXCALIDRAW_JSON_EXTENSION;
}

export function stripExcalidrawExtension(fileName: string): string {
  const base = getBaseName(fileName);
  const lower = base.toLowerCase();
  if (
    lower.endsWith(EXCALIDRAW_SVG_EXTENSION) &&
    base.length > EXCALIDRAW_SVG_EXTENSION.length
  ) {
    return base.slice(0, -EXCALIDRAW_SVG_EXTENSION.length);
  }
  if (
    lower.endsWith(EXCALIDRAW_JSON_EXTENSION) &&
    base.length > EXCALIDRAW_JSON_EXTENSION.length
  ) {
    return base.slice(0, -EXCALIDRAW_JSON_EXTENSION.length);
  }
  return base;
}

export function formatSketchCopyBaseName(filePath: string): string {
  const stem = stripExcalidrawExtension(filePath);
  return stem.endsWith('-kopia') ? stem : `${stem}-kopia`;
}

export function formatSketchCopyFileName(filePath: string): string {
  return `${formatSketchCopyBaseName(filePath)}${getExcalidrawFileExtension(filePath)}`;
}

/**
 * Resolves a wikilink target (`[[target|alias]]` or `![[target|alias]]`) to an exact
 * Excalidraw file path so rendering and click handling always target the exact same file.
 */
export function resolveWikiSketchTarget(
  sourceFilePath: string,
  rawTarget: string,
  knownFiles?: readonly string[],
): string | null {
  let clean = rawTarget.trim();
  if (!clean) return null;
  const pipeIdx = clean.indexOf('|');
  if (pipeIdx !== -1) {
    clean = clean.slice(0, pipeIdx).trim();
  }
  const hashIdx = clean.indexOf('#');
  if (hashIdx !== -1) {
    clean = clean.slice(0, hashIdx).trim();
  }
  if (
    !clean ||
    clean.startsWith('/') ||
    clean.startsWith('//') ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)
  ) {
    return null;
  }

  // Decode percent-encoding if present, fall back to literal string for raw Obsidian names with spaces
  let decoded = clean;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    decoded = clean;
  }

  const exactRel = resolveExactExcalidrawTarget(sourceFilePath, clean);
  const fileList = knownFiles && knownFiles.length > 0 ? knownFiles : null;
  if (!fileList) {
    return exactRel;
  }

  const byNormPath = new Map<string, string>();
  for (const file of fileList) {
    if (isExcalidrawFileName(file)) {
      byNormPath.set(normalizePathKey(file), file);
    }
  }

  if (exactRel) {
    const exactMatch = byNormPath.get(normalizePathKey(exactRel));
    if (exactMatch) return exactMatch;
  }

  // Root-relative explicit path (e.g. `![[folder/skiss.excalidraw]]`)
  const rootRel = resolveExactExcalidrawTarget('', clean);
  if (rootRel) {
    const rootMatch = byNormPath.get(normalizePathKey(rootRel));
    if (rootMatch) return rootMatch;
  }

  // Single-segment basename lookup in knownFiles (only when no `/` is present)
  if (!decoded.includes('/') && !decoded.includes('\\') && isExcalidrawFileName(decoded)) {
    const wantedBase = normalizePathKey(decoded);
    const parentDir = getParentDir(sourceFilePath);
    const matches: string[] = [];
    for (const file of fileList) {
      if (!isExcalidrawFileName(file)) continue;
      if (normalizePathKey(getBaseName(file)) === wantedBase) {
        matches.push(file);
      }
    }
    if (matches.length === 1) {
      return matches[0];
    }
    if (matches.length > 1) {
      const sameDirMatch = matches.find((m) => normalizePathKey(getParentDir(m)) === normalizePathKey(parentDir));
      if (sameDirMatch) return sameDirMatch;
      // Deterministic shortest-then-lexicographical tie-breaker so render & click always agree
      const sorted = matches.slice().sort((a, b) => a.length - b.length || a.localeCompare(b));
      return sorted[0];
    }
  }

  return exactRel;
}

const SAFE_EXCALIDRAW_LINK_SCHEME_RE = /^(?:https?|mailto):/i;
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export function isSafeExcalidrawLink(rawLink: unknown): boolean {
  if (typeof rawLink !== 'string') return false;
  // Strip ASCII control characters and whitespace before scheme inspection
  const cleaned = rawLink.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!cleaned) return true;
  if (cleaned.startsWith('//')) return false;
  if (ANY_SCHEME_RE.test(cleaned)) {
    return SAFE_EXCALIDRAW_LINK_SCHEME_RE.test(cleaned);
  }
  return true;
}

/**
 * Filters unsafe embedded frame elements (such as `iframe`) and neutralizes unsafe link URL
 * schemes when restoring an Excalidraw scene from disk, preserving standard drawing, text, and image nodes.
 */
export function sanitizeLoadedExcalidrawElements<
  T extends { type?: string; link?: string | null },
>(elements: readonly T[]): T[] {
  const result: T[] = [];
  for (const el of elements) {
    if (!el || el.type === 'iframe' || el.type === 'embeddable') continue;
    if (typeof el.link === 'string' && !isSafeExcalidrawLink(el.link)) {
      result.push({ ...el, link: null });
    } else {
      result.push(el);
    }
  }
  return result;
}

export function formatNowSketchBaseName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `Skiss-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}
