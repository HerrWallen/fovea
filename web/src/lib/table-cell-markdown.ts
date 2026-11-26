import { markdownLanguage } from '@codemirror/lang-markdown';

export type CellInlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: CellInlineNode[] }
  | { type: 'italic'; children: CellInlineNode[] }
  | { type: 'strike'; children: CellInlineNode[] }
  | { type: 'underline'; children: CellInlineNode[] }
  | {
      type: 'link';
      href: string;
      external: boolean;
      title?: string;
      children: CellInlineNode[];
    }
  | { type: 'wikilink'; target: string; display: string }
  | { type: 'lineBreak' };

type SyntaxTree = ReturnType<typeof markdownLanguage.parser.parse>;
type SyntaxNode = SyntaxTree['topNode'];

interface ConfigurableMarkdownParser {
  configure(spec: { remove?: readonly string[] }): {
    parse(input: string): SyntaxTree;
  };
}

const inlineCellParser = (
  markdownLanguage.parser as unknown as ConfigurableMarkdownParser
).configure({
  remove: [
    'IndentedCode',
    'FencedCode',
    'Blockquote',
    'HorizontalRule',
    'BulletList',
    'OrderedList',
    'ATXHeading',
    'SetextHeading',
    'HTMLBlock',
    'CommentBlock',
    'ProcessingInstructionBlock',
    'LinkReference',
    'Table',
    'TaskList',
    'Subscript',
    'Superscript',
    'Emoji',
  ],
});

const OPEN_U_RE = /^<u\s*>$/i;
const CLOSE_U_RE = /^<\/u\s*>$/i;
const BR_TAG_RE = /^<br\s*\/?>$/i;
const EXTERNAL_URL_RE = /^https?:\/\//i;
const UNSAFE_URL_SCHEME_RE = /^(?:javascript|vbscript|data):/i;

function getDirectChildren(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    result.push(child);
  }
  return result;
}

function stripTitleQuotes(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (
      (first === '"' && last === '"') ||
      (first === "'" && last === "'") ||
      (first === '(' && last === ')')
    ) {
      return trimmed.slice(1, -1);
    }
  }
  return trimmed;
}

function appendText(out: CellInlineNode[], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    out.push({ type: 'text', text });
  }
}

function findMatchingUnderlineClose(
  raw: string,
  nodes: SyntaxNode[],
  openIndex: number,
): number {
  let depth = 1;
  for (let j = openIndex + 1; j < nodes.length; j++) {
    const candidate = nodes[j];
    if (candidate.name !== 'HTMLTag') continue;
    const tag = raw.slice(candidate.from, candidate.to);
    if (OPEN_U_RE.test(tag)) {
      depth += 1;
    } else if (CLOSE_U_RE.test(tag)) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function parseLinkNode(
  raw: string,
  node: SyntaxNode,
  pos: number,
  rangeEnd: number,
): { node: CellInlineNode; nextPos: number; consumeFrom: number } | null {
  const children = getDirectChildren(node);
  const openParenIdx = children.findIndex(
    (c) => c.name === 'LinkMark' && raw.slice(c.from, c.to) === '(',
  );

  // Standard [label](url) link
  if (openParenIdx !== -1) {
    const openBracket = children[0];
    const closeBracket = children[openParenIdx - 1];
    const urlNode = children.find((c, idx) => idx > openParenIdx && c.name === 'URL');
    if (
      !openBracket ||
      !closeBracket ||
      openBracket.name !== 'LinkMark' ||
      closeBracket.name !== 'LinkMark' ||
      !urlNode
    ) {
      return null;
    }

    const href = raw.slice(urlNode.from, urlNode.to).trim().replace(/^<|>$/g, '');
    if (!href || UNSAFE_URL_SCHEME_RE.test(href)) {
      return null;
    }

    const labelChildren = renderNodeList(
      raw,
      children.slice(1, openParenIdx - 1),
      openBracket.to,
      closeBracket.from,
    );
    const titleNode = children.find((c, idx) => idx > openParenIdx && c.name === 'LinkTitle');
    const title = titleNode ? stripTitleQuotes(raw.slice(titleNode.from, titleNode.to)) : undefined;

    const linkNode: CellInlineNode = {
      type: 'link',
      href,
      external: EXTERNAL_URL_RE.test(href),
      children: labelChildren.length > 0 ? labelChildren : [{ type: 'text', text: href }],
      ...(title ? { title } : {}),
    };
    return { node: linkNode, nextPos: node.to, consumeFrom: node.from };
  }

  // Obsidian [[target]] or [[target|alias]] / [[target\|alias]]
  const hasOuterBrackets =
    node.from - 1 >= pos &&
    raw[node.from - 1] === '[' &&
    node.to < rangeEnd &&
    raw[node.to] === ']' &&
    !(node.from - 2 >= pos && raw[node.from - 2] === '!');

  if (!hasOuterBrackets) return null;

  const inner = raw.slice(node.from + 1, node.to - 1);
  const pipeMatch = inner.match(/\\?\|/);
  const target = (pipeMatch ? inner.slice(0, pipeMatch.index) : inner).trim();
  const display = (
    pipeMatch ? inner.slice((pipeMatch.index ?? 0) + pipeMatch[0].length) : inner
  ).trim();

  if (!target) return null;

  return {
    node: { type: 'wikilink', target, display: display || target },
    nextPos: node.to + 1,
    consumeFrom: node.from - 1,
  };
}

function renderNodeList(
  raw: string,
  nodes: SyntaxNode[],
  from: number,
  to: number,
): CellInlineNode[] {
  const out: CellInlineNode[] = [];
  let pos = from;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.to <= pos || node.from >= to) continue;

    switch (node.name) {
      case 'Escape': {
        appendText(out, raw.slice(pos, node.from));
        const escaped = raw.slice(node.from, node.to);
        appendText(out, escaped.length >= 2 ? escaped.slice(1) : escaped);
        pos = node.to;
        break;
      }

      case 'HTMLTag': {
        const tag = raw.slice(node.from, node.to);
        if (BR_TAG_RE.test(tag)) {
          appendText(out, raw.slice(pos, node.from));
          out.push({ type: 'lineBreak' });
          pos = node.to;
        } else if (OPEN_U_RE.test(tag)) {
          const closeIdx = findMatchingUnderlineClose(raw, nodes, i);
          if (closeIdx !== -1 && nodes[closeIdx].from > node.to) {
            appendText(out, raw.slice(pos, node.from));
            const inner = renderNodeList(
              raw,
              nodes.slice(i + 1, closeIdx),
              node.to,
              nodes[closeIdx].from,
            );
            out.push({ type: 'underline', children: inner });
            pos = nodes[closeIdx].to;
            i = closeIdx;
          }
        }
        break;
      }

      case 'InlineCode': {
        appendText(out, raw.slice(pos, node.from));
        const children = getDirectChildren(node);
        const openMark = children[0];
        const closeMark = children[children.length - 1];
        if (
          openMark &&
          closeMark &&
          openMark !== closeMark &&
          openMark.name === 'CodeMark' &&
          closeMark.name === 'CodeMark' &&
          closeMark.from >= openMark.to
        ) {
          let code = raw.slice(openMark.to, closeMark.from).replace(/\\\|/g, '|');
          if (
            code.length >= 2 &&
            code.startsWith(' ') &&
            code.endsWith(' ') &&
            /[^ ]/.test(code)
          ) {
            code = code.slice(1, -1);
          }
          out.push({ type: 'code', text: code });
        } else {
          appendText(out, raw.slice(node.from, node.to));
        }
        pos = node.to;
        break;
      }

      case 'StrongEmphasis':
      case 'Emphasis':
      case 'Strikethrough': {
        const children = getDirectChildren(node);
        const markName = node.name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark';
        const openMark = children[0];
        const closeMark = children[children.length - 1];
        if (
          openMark &&
          closeMark &&
          openMark !== closeMark &&
          openMark.name === markName &&
          closeMark.name === markName &&
          closeMark.from > openMark.to
        ) {
          appendText(out, raw.slice(pos, node.from));
          const inner = renderNodeList(
            raw,
            children.slice(1, -1),
            openMark.to,
            closeMark.from,
          );
          const type =
            node.name === 'StrongEmphasis'
              ? 'bold'
              : node.name === 'Emphasis'
                ? 'italic'
                : 'strike';
          out.push({ type, children: inner });
          pos = node.to;
        }
        break;
      }

      case 'Link': {
        const parsed = parseLinkNode(raw, node, pos, to);
        if (parsed) {
          appendText(out, raw.slice(pos, parsed.consumeFrom));
          out.push(parsed.node);
          pos = parsed.nextPos;
        }
        break;
      }

      case 'Autolink': {
        const urlNode = getDirectChildren(node).find((c) => c.name === 'URL');
        if (urlNode) {
          const href = raw.slice(urlNode.from, urlNode.to).trim();
          if (EXTERNAL_URL_RE.test(href)) {
            appendText(out, raw.slice(pos, node.from));
            out.push({
              type: 'link',
              href,
              external: true,
              children: [{ type: 'text', text: href }],
            });
            pos = node.to;
          }
        }
        break;
      }
    }
  }

  if (pos < to) {
    appendText(out, raw.slice(pos, to));
  }

  return out;
}

/**
 * Parses inline Markdown inside a single GFM table cell into a safe AST
 * without running block-level Markdown parsers.
 */
export function parseCellInlineMarkdown(raw: string): CellInlineNode[] {
  if (!raw) return [];
  const tree = inlineCellParser.parse(raw);
  const para = tree.topNode.firstChild;
  const topNodes = para ? getDirectChildren(para) : [];
  return renderNodeList(raw, topNodes, 0, raw.length);
}
