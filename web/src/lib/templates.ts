import { isMap, parseDocument } from 'yaml';
import type { IndexResponse } from '../api';
import { stripDirPrefixNormalized } from './path-normalize';

export type TemplateIndex = Pick<IndexResponse, 'templatesDir' | 'templatesDirStatus' | 'files'>;

export function templateTitle(fileName: string): string {
  return (fileName.split('/').pop() ?? '').replace(/\.md$/i, '');
}

export function renderTemplate(source: string, fileName: string, now = new Date()): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  const tokens: Record<string, string> = {
    YYYY: pad(now.getFullYear(), 4),
    YY: pad(now.getFullYear() % 100),
    MM: pad(now.getMonth() + 1),
    M: String(now.getMonth() + 1),
    DD: pad(now.getDate()),
    D: String(now.getDate()),
    HH: pad(now.getHours()),
    H: String(now.getHours()),
    mm: pad(now.getMinutes()),
    m: String(now.getMinutes()),
    ss: pad(now.getSeconds()),
    s: String(now.getSeconds()),
  };
  return source.replace(
    /<%[\s\S]*?%>|\{\{(title|date|time)(?::([^{}\r\n]+))?\}\}/g,
    (match, field?: string, format?: string) => {
      if (field === 'title') return format === undefined ? templateTitle(fileName) : match;
      if (field !== 'date' && field !== 'time') return match;
      const pattern = format ?? (field === 'date' ? 'YYYY-MM-DD' : 'HH:mm');
      return pattern.replace(/Y+|M+|D+|H+|m+|s+/g, (token) => tokens[token] ?? token);
    },
  );
}

/** Offset immediately after the closing delimiter and its line ending. */
export function frontmatterEnd(source: string): number | null {
  const opening = /^\uFEFF?---\r?\n/.exec(source);
  if (!opening) return null;
  const rest = source.slice(opening[0].length);
  const closing = /(^|\n)---(?:\r?\n|$)/.exec(rest);
  if (!closing) return null;
  // Expressions can be unquoted in a template. Validate the surrounding YAML.
  const header = rest.slice(0, closing.index + closing[1].length).replace(/\{\{[^{}\r\n]*\}\}/g, 'placeholder');
  const yaml = parseDocument(header, { uniqueKeys: false });
  if (yaml.errors.length || (!isMap(yaml.contents) && header.trim() !== '')) return null;
  return opening[0].length + closing.index + closing[0].length;
}

export function buildTemplateInsertion(
  doc: string,
  from: number,
  to: number,
  template: string,
  fileName: string,
  now = new Date(),
  trigger = false,
) {
  const eol = doc.includes('\r\n') ? '\r\n' : '\n';
  const render = (text: string) => renderTemplate(text, fileName, now).replace(/\r?\n/g, eol);
  const templateEnd = frontmatterEnd(template);
  const cleanDoc = trigger ? doc.slice(0, from) + doc.slice(to) : doc;
  const cleanEnd = frontmatterEnd(cleanDoc);
  const closesAtEof = cleanEnd === cleanDoc.length && !cleanDoc.endsWith('\n');
  const triggerInHeader = trigger && cleanEnd !== null &&
    (from < cleanEnd || (from === cleanEnd && closesAtEof));
  const docEnd = triggerInHeader ? cleanEnd + to - from : cleanEnd;
  const bomOffset = doc.startsWith('\uFEFF') ? 1 : 0;
  let body = render(template.slice(templateEnd ?? 0).replace(/^\uFEFF/, ''));
  const changes: { from: number; to: number; insert: string }[] = [];

  const removedTriggerLength = triggerInHeader ? to - from : 0;
  if (docEnd !== null && (from < docEnd || (from === docEnd && closesAtEof))) {
    // A quick-command trigger is input from the palette, not part of the header.
    if (trigger) changes.push({ from, to, insert: '' });
    from = to = docEnd;
    if (body && closesAtEof) body = eol + body;
  } else {
    from = Math.max(from, bomOffset);
    to = Math.max(to, from);
  }

  let headerBeforeBody = 0;
  if (templateEnd !== null && docEnd === null) {
    let header = render(template.slice(0, templateEnd).replace(/^\uFEFF/, ''));
    if (!header.endsWith('\n') && (body || doc.length > bomOffset + to - from)) header += eol;
    if (from === bomOffset) {
      body = header + body;
    } else {
      changes.push({ from: bomOffset, to: bomOffset, insert: header });
      headerBeforeBody = header.length;
    }
  }

  changes.push({ from, to, insert: body });
  return {
    changes,
    selection: { anchor: from + headerBeforeBody + body.length - removedTriggerLength },
  };
}

export function listTemplates(index: TemplateIndex) {
  if (!index.templatesDir || !['configured', 'autodetected'].includes(index.templatesDirStatus)) {
    return [];
  }
  const templates: Array<{ path: string; name: string; folder: string }> = [];
  for (const path of index.files) {
    if (!/\.md$/i.test(path)) continue;
    const relative = stripDirPrefixNormalized(path, index.templatesDir);
    if (relative === null) continue;
    const slash = relative.lastIndexOf('/');
    const name = templateTitle(relative);
    const folder = slash === -1 ? '' : relative.slice(0, slash);
    templates.push({ path, name, folder });
  }
  return templates;
}
