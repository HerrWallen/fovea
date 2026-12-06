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
