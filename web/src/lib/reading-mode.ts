import { Marked, type Links, type Token, type Tokens } from 'marked';
import { frontmatterEnd } from './templates';

const markdown = new Marked({
  gfm: true,
  extensions: [{
    name: 'wikiLink',
    level: 'inline',
    start(source) {
      return source.search(/!?\[\[/);
    },
    tokenizer(source) {
      const match = /^(!?)\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/.exec(source);
      if (!match) return;
      const [, image, target, alias] = match;
      return image
        ? { type: 'image', raw: match[0], href: target, text: target }
        : { type: 'wikiLink', raw: match[0], href: target, text: alias || target };
    },
  }],
});

export interface ReadingSection {
  id: string;
  heading: Tokens.Heading;
  body: Token[];
}

export function isReadingHeading(token: Token): token is Tokens.Heading {
  return token.type === 'heading';
}

export function readingHeadingId(heading: Tokens.Heading): string {
  const text = heading.tokens.map((token) => 'text' in token ? String(token.text) : token.raw).join('');
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s+/g, '-');
}

export function parseReadingDocument(source: string): {
  intro: Token[];
  sections: ReadingSection[];
  links: Links;
} {
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // Lex the whole document so references can resolve across section boundaries.
  const blocks = markdown.lexer(normalized.slice(frontmatterEnd(normalized) ?? 0));
  const headings = blocks.filter(isReadingHeading);
  const levels = headings.map(({ depth }) => depth);
  const sectionDepth = levels.includes(2) ? 2
    : levels.filter((level) => level === 1).length > 1 ? 1
    : Math.min(...levels.filter((level) => level > 2));
  const intro: Token[] = [];
  const sections: ReadingSection[] = [];
  const headingCounts = new Map<string, number>();
  let body = intro;

  for (const block of blocks) {
    if (!isReadingHeading(block) || block.depth !== sectionDepth ||
        (sectionDepth === 1 && block === headings[0])) {
      body.push(block);
      continue;
    }
    const heading = block;
    const count = (headingCounts.get(heading.text) ?? 0) + 1;
    headingCounts.set(heading.text, count);
    body = [];
    sections.push({ id: JSON.stringify([heading.text, count]), heading, body });
  }

  return { intro, sections, links: blocks.links };
}

export function lexReadingMarkdown(source: string, links: Links): Token[] {
  const lexer = new markdown.Lexer(markdown.defaults);
  Object.assign(lexer.tokens.links, links);
  return lexer.lex(source);
}

// Card excerpts already exclude YAML, so a leading Markdown rule remains visible.
export function lexCardExcerpt(excerpt: string): { tokens: Token[]; links: Links } {
  const tokens = markdown.lexer(excerpt);
  return { tokens, links: tokens.links };
}

export function lexTimelinePreview(excerpt: string): { tokens: Token[]; links: Links } {
  const lines = excerpt.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  if (/^---[ \t]*$/.test(lines[0])) {
    const closing = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
    if (closing >= 0) {
      lines.splice(0, closing + 1);
    } else {
      // Recover at a heading after broken YAML, or preserve prose after a leading rule.
      const heading = lines.findIndex((line) => /^ {0,3}#{1,6}[ \t]+\S/.test(line));
      const firstContent = lines.find((line, index) => index > 0 && /\S/.test(line));
      const looksLikeYaml = firstContent && /^\s*(?:[#\[{]|[-?][ \t]|[^:]+:(?:[ \t]|$))/.test(firstContent);
      if (heading >= 0) lines.splice(0, heading);
      else if (firstContent && !looksLikeYaml) lines.shift();
      else lines.length = 0;
    }
  }

  const source = lines.join('\n');
  const blocks = markdown.lexer(source);
  const headingIndex = blocks.findIndex(isReadingHeading);
  const body = headingIndex < 0 ? source : blocks.slice(headingIndex + 1).map((token) => token.raw).join('');
  const preview = body.replace(/^([ \t]*\n)+/, '').split('\n', 10).join('\n');
  const tokens = [...lexReadingMarkdown(preview, blocks.links)];
  if (headingIndex >= 0) tokens.unshift(blocks[headingIndex]);
  return { tokens, links: blocks.links };
}

export function hasReadingToken(tokens: Token[], match: (token: Token) => boolean): boolean {
  let found = false;
  markdown.walkTokens(tokens, (token) => {
    if (!found && match(token)) found = true;
  });
  return found;
}

export function containsReadingAnchor(tokens: Token[], anchor: string): boolean {
  return hasReadingToken(tokens, (token) => isReadingHeading(token) && readingHeadingId(token) === anchor);
}
