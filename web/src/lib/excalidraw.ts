import { EXCALIDRAW_EXTENSION, MAX_EXCALIDRAW_FILE_BYTES, isExcalidrawFileName } from './file-types';
import { getBaseName, getParentDir } from './storage';

export type ExcalidrawOpenMode = 'modal' | 'tab';

const WEB_OPEN_MODE_KEY = 'simp-md:excalidraw-open-mode';
const LIBRARY_STORAGE_KEY = 'simp-md:excalidraw-library';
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
      message: 'Skissfilen är större än 8 MiB och kan inte öppnas i editorn.',
    };
  }
  if (!svgText.includes('payload-type:application/vnd.excalidraw+json')) {
    return {
      ok: false,
      reason: 'missing_scene',
      message:
        'Den här .excalidraw.svg-filen saknar läsbar Excalidraw-scendata och öppnas i skrivskyddat bildläge.',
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
        'Skissens inbäddade Excalidraw-scendata är skadad. Filen öppnas i skrivskyddat bildläge.',
    };
  }
  const payloadSlice = svgText.slice(startIdx + startMarker.length, endIdx).trim();
  if (!payloadSlice || payloadSlice.length > MAX_PAYLOAD_BASE64_CHARS) {
    return {
      ok: false,
      reason: 'corrupt_payload',
      message:
        'Skissens inbäddade Excalidraw-scendata är ogiltig eller för stor. Filen öppnas i skrivskyddat bildläge.',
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

export function stripExcalidrawExtension(fileName: string): string {
  const base = getBaseName(fileName);
  if (
    base.toLowerCase().endsWith(EXCALIDRAW_EXTENSION) &&
    base.length > EXCALIDRAW_EXTENSION.length
  ) {
    return base.slice(0, -EXCALIDRAW_EXTENSION.length);
  }
  return base;
}

export function formatSketchCopyBaseName(filePath: string): string {
  const stem = stripExcalidrawExtension(filePath);
  return stem.endsWith('-kopia') ? stem : `${stem}-kopia`;
}

/**
 * Filters unsafe embedded frame elements (such as `iframe`) when restoring an
 * Excalidraw scene from disk, preserving standard drawing, text, and image nodes.
 */
export function sanitizeLoadedExcalidrawElements<T extends { type?: string }>(
  elements: readonly T[],
): T[] {
  return elements.filter((el) => el && el.type !== 'iframe');
}

export function formatNowSketchBaseName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `Skiss-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}
