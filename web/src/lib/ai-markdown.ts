export type SafeInlineNode =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: SafeInlineNode[] }
  | { type: 'em'; children: SafeInlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'link'; label: string; href: string };

export type SafeBlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: SafeInlineNode[] }
  | { type: 'paragraph'; children: SafeInlineNode[] }
  | { type: 'blockquote'; children: SafeInlineNode[] }
  | { type: 'codeblock'; lang: string; text: string }
  | { type: 'list'; ordered: boolean; items: SafeInlineNode[][] }
  | { type: 'hr' };

export function sanitizeAiLinkHref(rawHref: string): string | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  // Strip ASCII control characters and whitespace tricks before checking protocol
  // eslint-disable-next-line no-control-regex
  const normalized = trimmed.replace(/[\u0000-\u0020]+/g, '');
  const lower = normalized.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')) {
    return trimmed;
  }
  return null;
}

export function parseSafeInline(text: string, depth = 0): SafeInlineNode[] {
  if (!text) return [];
  if (depth > 8) return [{ type: 'text', text }];

  const nodes: SafeInlineNode[] = [];
  let i = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = nodes[nodes.length - 1];
    if (prev && prev.type === 'text') {
      prev.text += chunk;
    } else {
      nodes.push({ type: 'text', text: chunk });
    }
  };

  while (i < text.length) {
    // Inline code `...` (bounded search prevents quadratic scanning on unclosed backticks)
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1 && end - i < 2000) {
        nodes.push({ type: 'code', text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Markdown link [label](url) — raw HTML and javascript:/data: links become plain text
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket > i && closeBracket - i < 512 && text[closeBracket + 1] === '(') {
        let depthParens = 1;
        let p = closeBracket + 2;
        const limit = Math.min(text.length, closeBracket + 2050);
        while (p < limit && depthParens > 0) {
          if (text[p] === '(') depthParens++;
          else if (text[p] === ')') depthParens--;
          if (depthParens > 0) p++;
        }
        if (depthParens === 0 && p > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const rawHref = text.slice(closeBracket + 2, p);
          const safeHref = sanitizeAiLinkHref(rawHref);
          if (safeHref) {
            nodes.push({ type: 'link', label, href: safeHref });
          } else {
            pushText(label);
          }
          i = p + 1;
          continue;
        }
      }
    }

    // Strong **...**
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        nodes.push({
          type: 'strong',
          children: parseSafeInline(text.slice(i + 2, end), depth + 1),
        });
        i = end + 2;
        continue;
      }
    }

    // Emphasis *...*
    if (text[i] === '*' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1) {
        nodes.push({
          type: 'em',
          children: parseSafeInline(text.slice(i + 1, end), depth + 1),
        });
        i = end + 1;
        continue;
      }
    }

    pushText(text[i]);
    i++;
  }

  return nodes;
}

/**
 * Parses AI output into structured React-safe block nodes.
 * Raw HTML tags like <img onerror="..."> are never interpreted as HTML and remain plain text.
 */
export function parseSafeAiMarkdown(input: string): SafeBlockNode[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const blocks: SafeBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([a-zA-Z0-9_-]*)/);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'codeblock', lang, text: codeLines.join('\n') });
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, children: parseSafeInline(headingMatch[2]) });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', children: parseSafeInline(quoteLines.join(' ')) });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: SafeInlineNode[][] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(parseSafeInline(lines[i].replace(/^\s*[-*+]\s+/, '')));
        i++;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: SafeInlineNode[][] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(parseSafeInline(lines[i].replace(/^\s*\d+\.\s+/, '')));
        i++;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (collect until blank line or block starter)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i].trim();
      if (
        !next ||
        next.startsWith('```') ||
        /^#{1,6}\s+/.test(next) ||
        next.startsWith('>') ||
        /^[-*+]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(next)
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseSafeInline(paraLines.join('\n')) });
  }

  return blocks;
}
