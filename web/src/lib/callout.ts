export type CalloutFamily = 'info' | 'tip' | 'warning' | 'danger' | 'important' | 'neutral';

export interface ParsedCalloutHeader {
  type: string;
  family: CalloutFamily;
  title: string;
  foldModifier?: '+' | '-';
}

const CALLOUT_HEADER_RE = /^\s*>\s*\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+(.*))?$/;

const TYPE_TO_FAMILY: Record<string, CalloutFamily> = {
  // Blue (info)
  note: 'info',
  info: 'info',
  abstract: 'info',
  summary: 'info',
  todo: 'info',
  // Green (tip / success)
  tip: 'tip',
  hint: 'tip',
  success: 'tip',
  check: 'tip',
  done: 'tip',
  // Amber (warning / question)
  warning: 'warning',
  caution: 'warning',
  attention: 'warning',
  question: 'warning',
  help: 'warning',
  faq: 'warning',
  // Red (danger / error)
  danger: 'danger',
  error: 'danger',
  failure: 'danger',
  fail: 'danger',
  bug: 'danger',
  // Purple / neutral highlight (important / quote / example)
  important: 'important',
  example: 'important',
  quote: 'important',
  cite: 'important',
};

export function getCalloutFamily(rawType: string): CalloutFamily {
  return TYPE_TO_FAMILY[rawType.toLowerCase()] ?? 'neutral';
}

export function formatDefaultCalloutTitle(rawType: string): string {
  const lower = rawType.toLowerCase();
  if (!lower) return '';
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Parses the first line of a Markdown blockquote as an Obsidian/GitHub callout header.
 * Returns null for ordinary blockquotes (e.g. "> text" or "> [link](url)").
 */
export function parseCalloutHeader(lineText: string): ParsedCalloutHeader | null {
  const match = lineText.match(CALLOUT_HEADER_RE);
  if (!match) return null;

  const rawType = match[1];
  const type = rawType.toLowerCase();
  const foldModifier = match[2] === '+' || match[2] === '-' ? match[2] : undefined;
  const customTitle = (match[3] ?? '').trim();

  return {
    type,
    family: getCalloutFamily(type),
    title: customTitle.length > 0 ? customTitle : formatDefaultCalloutTitle(type),
    foldModifier,
  };
}
