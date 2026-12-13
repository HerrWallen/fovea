import { readFile as apiReadFile, saveFile as apiSaveFile } from '../api';
import {
  extractTextFormatMeta,
  isMarkdownFileName,
  type TextFormatMeta,
} from './file-types';

interface ScannedLine {
  text: string;
  start: number;
  end: number;
  nextStart: number;
}

function* scanLines(raw: string, fromIndex = 0): Generator<ScannedLine> {
  let start = fromIndex;
  while (start < raw.length) {
    let end = start;
    while (end < raw.length && raw[end] !== '\n' && raw[end] !== '\r') {
      end += 1;
    }
    let nextStart = end;
    if (end < raw.length) {
      nextStart = raw[end] === '\r' && raw[end + 1] === '\n' ? end + 2 : end + 1;
    }
    yield {
      text: raw.slice(start, end),
      start,
      end,
      nextStart,
    };
    start = nextStart;
  }
}

function findBodyStartOffset(raw: string): number | null {
  const start = raw.startsWith('\uFEFF') ? 1 : 0;
  const iter = scanLines(raw, start);
  const first = iter.next();
  if (first.done) return start;
  if (first.value.text.trimEnd() !== '---') return start;

  for (const line of iter) {
    const trimmed = line.text.trimEnd();
    if (trimmed === '---' || trimmed === '...') {
      return line.nextStart;
    }
  }
  return null;
}

function extractAtxH1Text(line: string): string | null {
  if (!/^ {0,3}#[ \t]/.test(line)) return null;
  const heading = line.trimStart().slice(1).trimEnd();
  let end = heading.length;
  while (heading[end - 1] === '#') end -= 1;
  const text =
    end < heading.length && /\s/.test(heading[end - 1] ?? '')
      ? heading.slice(0, end).trim()
      : heading.trim();
  return text || null;
}

function parseFenceOpen(line: string): { marker: string; info: string } | null {
  const unquoted = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
  const unwrapped = unquoted.replace(/^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/, '');
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(unwrapped);
  if (!match) return null;
  const marker = match[1];
  const info = match[2];
  if (marker[0] === '`' && info.includes('`')) return null;
  return { marker, info };
}

function isFenceClose(line: string, fence: string): boolean {
  const unquoted = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
  const match = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(unquoted);
  if (!match) return false;
  const marker = match[1];
  return marker[0] === fence[0] && marker.length >= fence.length;
}

export function stripMarkdownExtension(fileName: string): string {
  const baseIdx = fileName.lastIndexOf('/');
  const base = baseIdx === -1 ? fileName : fileName.slice(baseIdx + 1);
  return base.replace(/\.md$/i, '').trim();
}

export function replaceFirstMarkdownH1(
  raw: string,
  nextTitle: string,
): { content: string; changed: boolean } {
  const cleanTitle = nextTitle.replace(/[\r\n]+/g, ' ').trim();
  if (!cleanTitle) return { content: raw, changed: false };

  const bodyStart = findBodyStartOffset(raw);
  if (bodyStart === null || bodyStart >= raw.length) {
    return { content: raw, changed: false };
  }

  let fence: string | undefined;
  for (const line of scanLines(raw, bodyStart)) {
    if (fence) {
      if (isFenceClose(line.text, fence)) {
        fence = undefined;
      }
      continue;
    }

    const opened = parseFenceOpen(line.text);
    if (opened) {
      fence = opened.marker;
      continue;
    }

    const existingText = extractAtxH1Text(line.text);
    if (existingText === null) continue;

    if (existingText.normalize('NFC') === cleanTitle.normalize('NFC')) {
      return { content: raw, changed: false };
    }
    return {
      content: `${raw.slice(0, line.start)}# ${cleanTitle}${raw.slice(line.end)}`,
      changed: true,
    };
  }

  return { content: raw, changed: false };
}

export interface SyncedCardDocumentMeta {
  etag: string;
  mtime: string;
  birthtime?: string;
  size?: number;
  content: string;
  savedContent: string;
  hasBom: boolean;
  lineEnding: '\r\n' | '\n';
  textFormat: TextFormatMeta;
}

export type SyncCardHeadingResult =
  | { status: 'skipped' }
  | ({ status: 'unchanged' } & SyncedCardDocumentMeta)
  | ({ status: 'updated' } & SyncedCardDocumentMeta)
  | { status: 'error'; error: unknown };

export async function syncRenamedCardHeading(params: {
  path: string;
  name: string;
  readFile?: typeof apiReadFile;
  saveFile?: typeof apiSaveFile;
}): Promise<SyncCardHeadingResult> {
  const { path, name, readFile = apiReadFile, saveFile = apiSaveFile } = params;
  if (!isMarkdownFileName(name) || name.toLowerCase().endsWith('.excalidraw.md')) {
    return { status: 'skipped' };
  }
  const nextTitle = stripMarkdownExtension(name);
  if (!nextTitle) return { status: 'skipped' };

  try {
    const file = await readFile(path);
    const replaced = replaceFirstMarkdownH1(file.content, nextTitle);
    if (!replaced.changed) {
      const { normalized, ...textFormat } = extractTextFormatMeta(file.content);
      return {
        status: 'unchanged',
        etag: file.etag,
        mtime: file.mtime,
        birthtime: file.birthtime,
        size: file.size,
        content: normalized,
        savedContent: normalized,
        hasBom: textFormat.hasBom,
        lineEnding: textFormat.lineEnding,
        textFormat,
      };
    }

    const saved = await saveFile(path, replaced.content, file.etag, false);
    const { normalized, ...textFormat } = extractTextFormatMeta(replaced.content);
    return {
      status: 'updated',
      etag: saved.etag,
      mtime: saved.mtime,
      birthtime: saved.birthtime,
      size: saved.size,
      content: normalized,
      savedContent: normalized,
      hasBom: textFormat.hasBom,
      lineEnding: textFormat.lineEnding,
      textFormat,
    };
  } catch (error) {
    return { status: 'error', error };
  }
}
