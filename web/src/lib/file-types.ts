export type FileCategory = 'markdown' | 'text' | 'log' | 'image' | 'pdf' | 'excalidraw';

export const EXCALIDRAW_JSON_EXTENSION = '.excalidraw';
export const EXCALIDRAW_SVG_EXTENSION = '.excalidraw.svg';
export const EXCALIDRAW_EXTENSION = EXCALIDRAW_JSON_EXTENSION;
export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_EXCALIDRAW_FILE_BYTES = 8 * 1024 * 1024;

const EDITABLE_TEXT_EXTS = new Set(['.txt', '.json', '.yaml', '.yml', '.csv']);
const READONLY_TEXT_EXTS = new Set(['.log']);
const CODE_FONT_TEXT_EXTS = new Set(['.json', '.yaml', '.yml', '.csv', '.log']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
const PDF_EXTS = new Set(['.pdf']);

export function getFileExtension(fileName: string): string {
  const baseIdx = fileName.lastIndexOf('/');
  const base = baseIdx === -1 ? fileName : fileName.slice(baseIdx + 1);
  if (base.startsWith('.')) return '';
  const lower = base.toLowerCase();
  if (
    lower.endsWith(EXCALIDRAW_SVG_EXTENSION) &&
    base.length > EXCALIDRAW_SVG_EXTENSION.length
  ) {
    return base.slice(base.length - EXCALIDRAW_SVG_EXTENSION.length);
  }
  if (
    lower.endsWith(EXCALIDRAW_JSON_EXTENSION) &&
    base.length > EXCALIDRAW_JSON_EXTENSION.length
  ) {
    return base.slice(base.length - EXCALIDRAW_JSON_EXTENSION.length);
  }
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return '';
  return base.slice(dotIdx);
}

export function getFileCategory(fileName: string): FileCategory | null {
  const ext = getFileExtension(fileName).toLowerCase();
  if (ext === EXCALIDRAW_JSON_EXTENSION || ext === EXCALIDRAW_SVG_EXTENSION) return 'excalidraw';
  if (ext === '.md') return 'markdown';
  if (EDITABLE_TEXT_EXTS.has(ext)) return 'text';
  if (READONLY_TEXT_EXTS.has(ext)) return 'log';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (PDF_EXTS.has(ext)) return 'pdf';
  return null;
}

export function isExcalidrawFileName(fileName: string): boolean {
  return getFileCategory(fileName) === 'excalidraw';
}

export function isExcalidrawJsonFileName(fileName: string): boolean {
  return getFileExtension(fileName).toLowerCase() === EXCALIDRAW_JSON_EXTENSION;
}

export function isExcalidrawSvgFileName(fileName: string): boolean {
  return getFileExtension(fileName).toLowerCase() === EXCALIDRAW_SVG_EXTENSION;
}

export function isMarkdownFileName(fileName: string): boolean {
  return getFileCategory(fileName) === 'markdown';
}

export function isPlainTextFileName(fileName: string): boolean {
  const cat = getFileCategory(fileName);
  return cat === 'text' || cat === 'log';
}

export function isImageFileName(fileName: string): boolean {
  return getFileCategory(fileName) === 'image';
}

export function isSvgFileName(fileName: string): boolean {
  return getFileExtension(fileName).toLowerCase() === '.svg';
}

export function isPdfFileName(fileName: string): boolean {
  return getFileCategory(fileName) === 'pdf';
}

export function isCodeFontTextFile(fileName: string): boolean {
  return CODE_FONT_TEXT_EXTS.has(getFileExtension(fileName).toLowerCase());
}

export function formatFileSize(bytes?: number, locale = 'sv-SE'): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const kib = bytes / 1024;
  if (kib < 1024) {
    return `${kib.toLocaleString(locale, { maximumFractionDigits: kib < 10 ? 1 : 0 })} KiB`;
  }
  const mib = kib / 1024;
  return `${mib.toLocaleString(locale, { maximumFractionDigits: 1 })} MiB`;
}

export function getMaxPreviewBytesForCategory(category: FileCategory | null): number | null {
  if (category === 'text' || category === 'log') return MAX_TEXT_FILE_BYTES;
  if (category === 'image') return MAX_IMAGE_FILE_BYTES;
  if (category === 'pdf') return MAX_PDF_FILE_BYTES;
  if (category === 'excalidraw') return MAX_EXCALIDRAW_FILE_BYTES;
  return null;
}

export type LineEndingToken = '\r\n' | '\n' | '\r' | '';

export interface TextFormatMeta {
  hasBom: boolean;
  lineEnding: '\r\n' | '\n';
  mixedLineEndings?: boolean;
  baselineLines?: string[];
  baselineEndings?: LineEndingToken[];
}

function scanLinesWithEndings(text: string): {
  lines: string[];
  endings: LineEndingToken[];
  hasCrlf: boolean;
  hasLf: boolean;
  hasLoneCr: boolean;
} {
  const lines: string[] = [];
  const endings: LineEndingToken[] = [];
  let hasCrlf = false;
  let hasLf = false;
  let hasLoneCr = false;
  let lineStart = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\r' || ch === '\n') {
      lines.push(text.slice(lineStart, i));
      if (ch === '\r' && text[i + 1] === '\n') {
        endings.push('\r\n');
        hasCrlf = true;
        i += 1;
      } else if (ch === '\n') {
        endings.push('\n');
        hasLf = true;
      } else {
        endings.push('\r');
        hasLoneCr = true;
      }
      lineStart = i + 1;
    }
  }
  lines.push(text.slice(lineStart));
  endings.push('');

  return { lines, endings, hasCrlf, hasLf, hasLoneCr };
}

export function extractTextFormatMeta(rawContent: string): TextFormatMeta & {
  normalized: string;
} {
  const hasBom = rawContent.startsWith('\uFEFF');
  const withoutBom = hasBom ? rawContent.slice(1) : rawContent;
  const { lines, endings, hasCrlf, hasLf, hasLoneCr } = scanLinesWithEndings(withoutBom);

  const crlfCount = endings.filter((e) => e === '\r\n').length;
  const lfCount = endings.filter((e) => e === '\n').length;
  const lineEnding: '\r\n' | '\n' = crlfCount > lfCount || (hasCrlf && !hasLf) ? '\r\n' : '\n';
  const mixedLineEndings = (hasCrlf && hasLf) || hasLoneCr;
  const normalized = lines.join('\n');

  return {
    normalized,
    hasBom,
    lineEnding,
    mixedLineEndings,
    baselineLines: lines,
    baselineEndings: endings,
  };
}

export function restoreTextFormat(
  normalizedContent: string,
  meta?: Partial<TextFormatMeta>,
): string {
  const canonical = normalizedContent.replace(/\r\n/g, '\n');
  let body: string;

  if (meta?.mixedLineEndings && meta.baselineLines && meta.baselineEndings) {
    const newLines = canonical.split('\n');
    const baseLines = meta.baselineLines;
    const baseEndings = meta.baselineEndings;
    const newCount = newLines.length;
    const baseCount = baseLines.length;
    const dominant: '\r\n' | '\n' = meta.lineEnding === '\r\n' ? '\r\n' : '\n';

    let prefix = 0;
    while (prefix < newCount && prefix < baseCount && newLines[prefix] === baseLines[prefix]) {
      prefix += 1;
    }

    let suffix = 0;
    while (
      suffix < newCount - prefix &&
      suffix < baseCount - prefix &&
      newLines[newCount - 1 - suffix] === baseLines[baseCount - 1 - suffix]
    ) {
      suffix += 1;
    }

    const midOldCount = baseCount - prefix - suffix;
    const parts: string[] = [];
    for (let k = 0; k < newCount; k++) {
      parts.push(newLines[k]);
      if (k === newCount - 1) continue;

      let ending: LineEndingToken = '';
      if (k < prefix) {
        ending = baseEndings[k] ?? '';
      } else if (k >= newCount - suffix) {
        const baseIdx = baseCount - (newCount - k);
        ending = baseEndings[baseIdx] ?? '';
      } else {
        const rel = k - prefix;
        if (rel < midOldCount) {
          ending = baseEndings[prefix + rel] ?? '';
        }
      }
      parts.push(ending || dominant);
    }
    body = parts.join('');
  } else {
    body = meta?.lineEnding === '\r\n' ? canonical.replace(/\n/g, '\r\n') : canonical;
  }

  return meta?.hasBom ? `\uFEFF${body}` : body;
}
