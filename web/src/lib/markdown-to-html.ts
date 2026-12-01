import { markdownLanguage } from '@codemirror/lang-markdown';

type SyntaxTree = ReturnType<typeof markdownLanguage.parser.parse>;
type SyntaxNode = SyntaxTree['topNode'];

interface LinkDefinition {
  href: string;
  title?: string;
}

const MAX_RENDER_DEPTH = 64;

const EXTERNAL_LINK_RE = /^(?:https?:\/\/|mailto:)/i;
const EXTERNAL_IMAGE_RE = /^https?:\/\//i;
const EMAIL_AUTOLINK_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const UNSAFE_URL_SCHEME_RE = /^(?:javascript|vbscript|data):/i;
const BR_TAG_RE = /^<br\s*\/?>$/i;
const OPEN_U_RE = /^<u\s*>$/i;
const CLOSE_U_RE = /^<\/u\s*>$/i;
const HTML_ENTITY_RE = /^&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);$/;
const MARKDOWN_ESCAPE_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
const ENTITY_REF_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]+));/g;

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeHtmlEntities(text: string): string {
  return text.replace(ENTITY_REF_RE, (full, dec, hex, named) => {
    if (dec !== undefined) {
      const cp = Number.parseInt(dec, 10);
      if (cp === 0) return '\uFFFD';
      if (cp > 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    if (hex !== undefined) {
      const cp = Number.parseInt(hex, 16);
      if (cp === 0) return '\uFFFD';
      if (cp > 0 && cp <= 0x10ffff) {
        return String.fromCodePoint(cp);
      }
      return full;
    }
    if (named !== undefined) {
      return NAMED_HTML_ENTITIES[named.toLowerCase()] ?? full;
    }
    return full;
  });
}

function decodeMarkdownUrlOrTitle(rawValue: string): string {
  const unescaped = rawValue.replace(MARKDOWN_ESCAPE_RE, '$1');
  return decodeHtmlEntities(unescaped);
}

function getDirectChildren(node: SyntaxNode): SyntaxNode[] {
  const children: SyntaxNode[] = [];
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    children.push(child);
  }
  return children;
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

function normalizeRefLabel(rawLabel: string): string {
  return rawLabel.trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeUrlSchemeCandidate(url: string): string {
  // Strip ASCII control chars & whitespace when checking schemes so obfuscated schemes cannot bypass
  return url.replace(/[\u0000-\u0020]+/g, '');
}

function isExternalLinkHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  const schemeCheck = normalizeUrlSchemeCandidate(trimmed);
  if (UNSAFE_URL_SCHEME_RE.test(schemeCheck)) return false;
  return EXTERNAL_LINK_RE.test(schemeCheck);
}

function isExternalImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  const schemeCheck = normalizeUrlSchemeCandidate(trimmed);
  if (UNSAFE_URL_SCHEME_RE.test(schemeCheck)) return false;
  return EXTERNAL_IMAGE_RE.test(schemeCheck);
}

function collectLinkDefinitions(
  raw: string,
  node: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth = 0,
): void {
  if (depth >= MAX_RENDER_DEPTH) return;

  if (node.name === 'LinkReference') {
    const children = getDirectChildren(node);
    const labelNode = children.find((c) => c.name === 'LinkLabel');
    const urlNode = children.find((c) => c.name === 'URL');
    const titleNode = children.find((c) => c.name === 'LinkTitle');
    if (labelNode && urlNode) {
      const labelRaw = raw.slice(labelNode.from, labelNode.to).replace(/^\[|\]$/g, '');
      const key = normalizeRefLabel(labelRaw);
      const rawHref = raw.slice(urlNode.from, urlNode.to).trim().replace(/^<|>$/g, '');
      const href = decodeMarkdownUrlOrTitle(rawHref);
      if (key && href && !defs.has(key)) {
        const title = titleNode
          ? decodeMarkdownUrlOrTitle(stripTitleQuotes(raw.slice(titleNode.from, titleNode.to)))
          : undefined;
        defs.set(key, title ? { href, title } : { href });
      }
    }
    return;
  }

  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    collectLinkDefinitions(raw, child, defs, depth + 1);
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

function extractInlinePlainText(
  raw: string,
  nodes: SyntaxNode[],
  from: number,
  to: number,
  depth = 0,
): string {
  if (depth >= MAX_RENDER_DEPTH) {
    return raw.slice(from, to);
  }

  let out = '';
  let pos = from;

  for (const node of nodes) {
    if (node.to <= pos || node.from >= to) continue;
    if (node.from > pos) {
      out += raw.slice(pos, node.from);
    }
    switch (node.name) {
      case 'Escape': {
        const esc = raw.slice(node.from, node.to);
        out += esc.length >= 2 ? esc.slice(1) : esc;
        break;
      }
      case 'InlineCode': {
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
          out += raw.slice(openMark.to, closeMark.from);
        } else {
          out += raw.slice(node.from, node.to);
        }
        break;
      }
      case 'StrongEmphasis':
      case 'Emphasis':
      case 'Strikethrough': {
        const children = getDirectChildren(node);
        const openMark = children[0];
        const closeMark = children[children.length - 1];
        if (openMark && closeMark && openMark !== closeMark) {
          out += extractInlinePlainText(
            raw,
            children.slice(1, -1),
            openMark.to,
            closeMark.from,
            depth + 1,
          );
        } else {
          out += raw.slice(node.from, node.to);
        }
        break;
      }
      case 'Image': {
        const children = getDirectChildren(node);
        const closeBracket = children.find(
          (c) => c.name === 'LinkMark' && raw.slice(c.from, c.to) === ']',
        );
        const openBracket = children[0];
        if (openBracket && closeBracket && closeBracket.from > openBracket.to) {
          out += extractInlinePlainText(
            raw,
            children,
            openBracket.to,
            closeBracket.from,
            depth + 1,
          );
        }
        break;
      }
      case 'QuoteMark':
        break;
      default:
        out += raw.slice(node.from, node.to);
        break;
    }
    pos = node.to;
  }

  if (pos < to) {
    out += raw.slice(pos, to);
  }
  return out;
}

function renderLinkNode(
  raw: string,
  node: SyntaxNode,
  pos: number,
  rangeEnd: number,
  defs: Map<string, LinkDefinition>,
  depth: number,
): { html: string; nextPos: number; consumeFrom: number } | null {
  const children = getDirectChildren(node);
  const openBracket = children[0];
  if (!openBracket || openBracket.name !== 'LinkMark') return null;

  // Obsidian [[target]] or [[target|alias]] / [[target\|alias]]
  const hasOuterBrackets =
    node.from - 1 >= pos &&
    raw[node.from - 1] === '[' &&
    node.to < rangeEnd &&
    raw[node.to] === ']' &&
    !(node.from - 2 >= pos && raw[node.from - 2] === '!');

  if (hasOuterBrackets) {
    const inner = raw.slice(node.from + 1, node.to - 1);
    const pipeMatch = inner.match(/\\?\|/);
    const target = (pipeMatch ? inner.slice(0, pipeMatch.index) : inner).trim();
    const display = (
      pipeMatch ? inner.slice((pipeMatch.index ?? 0) + pipeMatch[0].length) : inner
    ).trim();
    if (!target) return null;
    // Internal wikilink -> plain text only (no broken <a>)
    return {
      html: escapeHtmlText(display || target),
      nextPos: node.to + 1,
      consumeFrom: node.from - 1,
    };
  }

  const openParenIdx = children.findIndex(
    (c) => c.name === 'LinkMark' && raw.slice(c.from, c.to) === '(',
  );

  // Standard inline link: [label](url "title")
  if (openParenIdx !== -1) {
    const closeBracket = children[openParenIdx - 1];
    const urlNode = children.find((c, idx) => idx > openParenIdx && c.name === 'URL');
    if (!closeBracket || closeBracket.name !== 'LinkMark' || !urlNode) {
      return null;
    }

    const rawHref = raw.slice(urlNode.from, urlNode.to).trim().replace(/^<|>$/g, '');
    const href = decodeMarkdownUrlOrTitle(rawHref);
    const labelHtml = renderInlineNodes(
      raw,
      children.slice(1, openParenIdx - 1),
      openBracket.to,
      closeBracket.from,
      defs,
      undefined,
      depth + 1,
    );

    if (!isExternalLinkHref(href)) {
      return {
        html: labelHtml || escapeHtmlText(href),
        nextPos: node.to,
        consumeFrom: node.from,
      };
    }

    const titleNode = children.find((c, idx) => idx > openParenIdx && c.name === 'LinkTitle');
    const title = titleNode
      ? decodeMarkdownUrlOrTitle(stripTitleQuotes(raw.slice(titleNode.from, titleNode.to)))
      : undefined;
    const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : '';
    const inner = labelHtml || escapeHtmlText(href);
    return {
      html: `<a href="${escapeHtmlAttr(href)}"${titleAttr}>${inner}</a>`,
      nextPos: node.to,
      consumeFrom: node.from,
    };
  }

  // Reference link: [label][ref] or [label][] or [shortcut]
  const closeBracketIdx = children.findIndex(
    (c, idx) => idx > 0 && c.name === 'LinkMark' && raw.slice(c.from, c.to) === ']',
  );
  if (closeBracketIdx === -1) return null;

  const closeBracket = children[closeBracketIdx];
  const refLabelNode = children.find((c, idx) => idx > closeBracketIdx && c.name === 'LinkLabel');
  const rawRefKey = refLabelNode
    ? raw.slice(refLabelNode.from, refLabelNode.to).replace(/^\[|\]$/g, '')
    : raw.slice(openBracket.to, closeBracket.from);
  const def = defs.get(normalizeRefLabel(rawRefKey));
  if (!def) return null;

  const labelHtml = renderInlineNodes(
    raw,
    children.slice(1, closeBracketIdx),
    openBracket.to,
    closeBracket.from,
    defs,
    undefined,
    depth + 1,
  );
  if (!isExternalLinkHref(def.href)) {
    return {
      html: labelHtml || escapeHtmlText(def.href),
      nextPos: node.to,
      consumeFrom: node.from,
    };
  }

  const titleAttr = def.title ? ` title="${escapeHtmlAttr(def.title)}"` : '';
  return {
    html: `<a href="${escapeHtmlAttr(def.href)}"${titleAttr}>${labelHtml || escapeHtmlText(def.href)}</a>`,
    nextPos: node.to,
    consumeFrom: node.from,
  };
}

function renderImageNode(
  raw: string,
  node: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string {
  const children = getDirectChildren(node);
  const openBracket = children[0];
  const closeBracketIdx = children.findIndex(
    (c, idx) => idx > 0 && c.name === 'LinkMark' && raw.slice(c.from, c.to) === ']',
  );
  if (!openBracket || closeBracketIdx === -1) {
    // Obsidian ![[local.png]] or malformed image -> omit
    return '';
  }

  const closeBracket = children[closeBracketIdx];
  const openParenIdx = children.findIndex(
    (c, idx) => idx > closeBracketIdx && c.name === 'LinkMark' && raw.slice(c.from, c.to) === '(',
  );

  let src = '';
  let title: string | undefined;

  if (openParenIdx !== -1) {
    const urlNode = children.find((c, idx) => idx > openParenIdx && c.name === 'URL');
    if (!urlNode) return '';
    const rawSrc = raw.slice(urlNode.from, urlNode.to).trim().replace(/^<|>$/g, '');
    src = decodeMarkdownUrlOrTitle(rawSrc);
    const titleNode = children.find((c, idx) => idx > openParenIdx && c.name === 'LinkTitle');
    if (titleNode) {
      title = decodeMarkdownUrlOrTitle(stripTitleQuotes(raw.slice(titleNode.from, titleNode.to)));
    }
  } else {
    const refLabelNode = children.find((c, idx) => idx > closeBracketIdx && c.name === 'LinkLabel');
    const rawRefKey = refLabelNode
      ? raw.slice(refLabelNode.from, refLabelNode.to).replace(/^\[|\]$/g, '')
      : raw.slice(openBracket.to, closeBracket.from);
    const def = defs.get(normalizeRefLabel(rawRefKey));
    if (!def) return '';
    src = def.href;
    title = def.title;
  }

  if (!isExternalImageSrc(src)) {
    // Local or non-http(s) image -> omit from text/html
    return '';
  }

  const alt = extractInlinePlainText(
    raw,
    children.slice(1, closeBracketIdx),
    openBracket.to,
    closeBracket.from,
    depth + 1,
  );
  const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : '';
  return `<img src="${escapeHtmlAttr(src)}" alt="${escapeHtmlAttr(alt)}"${titleAttr}>`;
}

function renderInlineNodes(
  raw: string,
  nodes: SyntaxNode[],
  from: number,
  to: number,
  defs: Map<string, LinkDefinition>,
  options?: { unescapeTablePipes?: boolean },
  depth = 0,
): string {
  if (depth >= MAX_RENDER_DEPTH) {
    let slice = raw.slice(from, to);
    if (options?.unescapeTablePipes) {
      slice = slice.replace(/\\\|/g, '|');
    }
    return escapeHtmlText(slice);
  }

  let out = '';
  let pos = from;

  const pushRawSlice = (sliceFrom: number, sliceTo: number) => {
    if (sliceTo <= sliceFrom) return;
    let slice = raw.slice(sliceFrom, sliceTo);
    if (options?.unescapeTablePipes) {
      slice = slice.replace(/\\\|/g, '|');
    }
    out += escapeHtmlText(slice);
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.to <= pos || node.from >= to) continue;

    switch (node.name) {
      case 'QuoteMark': {
        pushRawSlice(pos, node.from);
        pos = node.to;
        if (pos < to && raw[pos] === ' ') {
          pos += 1;
        }
        break;
      }

      case 'HardBreak': {
        pushRawSlice(pos, node.from);
        out += '<br>';
        pos = node.to;
        break;
      }

      case 'Escape': {
        pushRawSlice(pos, node.from);
        const esc = raw.slice(node.from, node.to);
        out += escapeHtmlText(esc.length >= 2 ? esc.slice(1) : esc);
        pos = node.to;
        break;
      }

      case 'Entity': {
        pushRawSlice(pos, node.from);
        const entity = raw.slice(node.from, node.to);
        out += HTML_ENTITY_RE.test(entity) ? entity : escapeHtmlText(entity);
        pos = node.to;
        break;
      }

      case 'HTMLTag': {
        const tag = raw.slice(node.from, node.to);
        if (BR_TAG_RE.test(tag)) {
          pushRawSlice(pos, node.from);
          out += '<br>';
          pos = node.to;
        } else if (OPEN_U_RE.test(tag)) {
          const closeIdx = findMatchingUnderlineClose(raw, nodes, i);
          if (closeIdx !== -1 && nodes[closeIdx].from > node.to) {
            pushRawSlice(pos, node.from);
            const inner = renderInlineNodes(
              raw,
              nodes.slice(i + 1, closeIdx),
              node.to,
              nodes[closeIdx].from,
              defs,
              options,
              depth + 1,
            );
            out += `<u>${inner}</u>`;
            pos = nodes[closeIdx].to;
            i = closeIdx;
          }
        }
        break;
      }

      case 'InlineCode': {
        pushRawSlice(pos, node.from);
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
          let code = raw.slice(openMark.to, closeMark.from);
          if (options?.unescapeTablePipes) {
            code = code.replace(/\\\|/g, '|');
          }
          if (
            code.length >= 2 &&
            code.startsWith(' ') &&
            code.endsWith(' ') &&
            /[^ ]/.test(code)
          ) {
            code = code.slice(1, -1);
          }
          out += `<code>${escapeHtmlText(code)}</code>`;
        } else {
          out += escapeHtmlText(raw.slice(node.from, node.to));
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
          pushRawSlice(pos, node.from);
          const inner = renderInlineNodes(
            raw,
            children.slice(1, -1),
            openMark.to,
            closeMark.from,
            defs,
            options,
            depth + 1,
          );
          const tag =
            node.name === 'StrongEmphasis'
              ? 'strong'
              : node.name === 'Emphasis'
                ? 'em'
                : 'del';
          out += `<${tag}>${inner}</${tag}>`;
          pos = node.to;
        }
        break;
      }

      case 'Link': {
        const rendered = renderLinkNode(raw, node, pos, to, defs, depth);
        if (rendered) {
          pushRawSlice(pos, rendered.consumeFrom);
          out += rendered.html;
          pos = rendered.nextPos;
        }
        break;
      }

      case 'Image': {
        pushRawSlice(pos, node.from);
        out += renderImageNode(raw, node, defs, depth);
        pos = node.to;
        break;
      }

      case 'Autolink': {
        const urlNode = getDirectChildren(node).find((c) => c.name === 'URL');
        if (urlNode) {
          const rawUrl = raw.slice(urlNode.from, urlNode.to).trim();
          const decodedUrl = decodeHtmlEntities(rawUrl);
          const href = EMAIL_AUTOLINK_RE.test(decodedUrl) ? `mailto:${decodedUrl}` : decodedUrl;
          if (isExternalLinkHref(href)) {
            pushRawSlice(pos, node.from);
            out += `<a href="${escapeHtmlAttr(href)}">${escapeHtmlText(decodedUrl)}</a>`;
            pos = node.to;
          }
        }
        break;
      }

      case 'URL': {
        const rawUrl = raw.slice(node.from, node.to).trim();
        const decodedUrl = decodeHtmlEntities(rawUrl);
        if (isExternalLinkHref(decodedUrl)) {
          pushRawSlice(pos, node.from);
          out += `<a href="${escapeHtmlAttr(decodedUrl)}">${escapeHtmlText(decodedUrl)}</a>`;
          pos = node.to;
        }
        break;
      }
    }
  }

  pushRawSlice(pos, to);
  return out;
}

function renderHeading(
  raw: string,
  node: SyntaxNode,
  level: number,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string {
  const children = getDirectChildren(node);
  const marks = children.filter((c) => c.name === 'HeaderMark');
  let contentFrom = node.from;
  let contentTo = node.to;

  if (node.name.startsWith('ATXHeading')) {
    if (marks[0]) {
      contentFrom = marks[0].to;
    }
    if (marks.length > 1) {
      contentTo = marks[marks.length - 1].from;
    }
  } else {
    // SetextHeading1 / SetextHeading2: trailing HeaderMark (=== / ---)
    const lastMark = marks[marks.length - 1];
    if (lastMark) {
      contentTo = lastMark.from;
    }
  }

  const inlineChildren = children.filter(
    (c) => c.name !== 'HeaderMark' && c.from >= contentFrom && c.to <= contentTo,
  );
  const inner = renderInlineNodes(
    raw,
    inlineChildren,
    contentFrom,
    contentTo,
    defs,
    undefined,
    depth + 1,
  ).trim();
  return `<h${level}>${inner}</h${level}>`;
}

function renderParagraph(
  raw: string,
  node: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string {
  const children = getDirectChildren(node);
  const inner = renderInlineNodes(
    raw,
    children,
    node.from,
    node.to,
    defs,
    undefined,
    depth + 1,
  ).trim();
  if (!inner) return '';
  return `<p>${inner}</p>`;
}

function renderListItem(
  raw: string,
  node: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string {
  const children = getDirectChildren(node).filter((c) => c.name !== 'ListMark');
  const blockChildren = children.filter(
    (c) =>
      c.name !== 'Task' &&
      c.name !== 'Paragraph' &&
      c.name !== 'BulletList' &&
      c.name !== 'OrderedList',
  );
  const paragraphCount = children.filter((c) => c.name === 'Paragraph').length;
  const hasTask = children.some((c) => c.name === 'Task');
  const isTightSingleParagraph =
    !hasTask && paragraphCount === 1 && blockChildren.length === 0;

  const parts: string[] = [];

  for (const child of children) {
    if (child.name === 'Task') {
      const taskChildren = getDirectChildren(child);
      const marker = taskChildren.find((c) => c.name === 'TaskMarker');
      const markerText = marker ? raw.slice(marker.from, marker.to) : '[ ]';
      const checked = /^\[[xX]\]$/.test(markerText);
      const box = checked ? '☑' : '☐';
      const textFrom = marker ? marker.to : child.from;
      const inlineNodes = taskChildren.filter((c) => c.name !== 'TaskMarker');
      const taskHtml = renderInlineNodes(
        raw,
        inlineNodes,
        textFrom,
        child.to,
        defs,
        undefined,
        depth + 1,
      ).trimStart();
      parts.push(taskHtml ? `${box} ${taskHtml}` : box);
    } else if (child.name === 'Paragraph' && isTightSingleParagraph) {
      const inlineHtml = renderInlineNodes(
        raw,
        getDirectChildren(child),
        child.from,
        child.to,
        defs,
        undefined,
        depth + 1,
      ).trim();
      if (inlineHtml) parts.push(inlineHtml);
    } else {
      const rendered = renderBlockNode(raw, child, defs, depth + 1);
      if (rendered) parts.push(rendered);
    }
  }

  return `<li>${parts.join('')}</li>`;
}

function renderList(
  raw: string,
  node: SyntaxNode,
  ordered: boolean,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string {
  const items = getDirectChildren(node).filter((c) => c.name === 'ListItem');
  let startAttr = '';
  if (ordered && items.length > 0) {
    const firstMark = getDirectChildren(items[0]).find((c) => c.name === 'ListMark');
    if (firstMark) {
      const numMatch = raw.slice(firstMark.from, firstMark.to).match(/^(\d+)[.)]$/);
      if (numMatch) {
        const start = Number.parseInt(numMatch[1], 10);
        if (Number.isFinite(start) && start !== 1) {
          startAttr = ` start="${start}"`;
        }
      }
    }
  }

  const tag = ordered ? 'ol' : 'ul';
  const renderedItems = items.map((item) => renderListItem(raw, item, defs, depth + 1)).join('');
  return `<${tag}${startAttr}>${renderedItems}</${tag}>`;
}

function joinCodeTextNodes(raw: string, codeTextNodes: SyntaxNode[]): string {
  if (codeTextNodes.length === 0) return '';
  let code = '';
  for (let i = 0; i < codeTextNodes.length; i++) {
    const curr = codeTextNodes[i];
    if (i > 0) {
      const prev = codeTextNodes[i - 1];
      const prevText = raw.slice(prev.from, prev.to);
      if (!prevText.endsWith('\n')) {
        const gap = raw.slice(prev.to, curr.from);
        const gapNewlines = (gap.match(/\n/g) ?? []).length;
        code += gapNewlines > 0 ? '\n'.repeat(gapNewlines) : '\n';
      }
    }
    code += raw.slice(curr.from, curr.to);
  }
  return code;
}

function renderFencedCode(raw: string, node: SyntaxNode): string {
  const codeTextNodes = getDirectChildren(node).filter((c) => c.name === 'CodeText');
  const code = joinCodeTextNodes(raw, codeTextNodes);
  return `<pre><code>${escapeHtmlText(code)}</code></pre>`;
}

function renderIndentedCode(raw: string, node: SyntaxNode): string {
  const codeNodes = getDirectChildren(node).filter((c) => c.name === 'CodeText');
  const code =
    codeNodes.length > 0 ? joinCodeTextNodes(raw, codeNodes) : raw.slice(node.from, node.to);
  return `<pre><code>${escapeHtmlText(code)}</code></pre>`;
}

function extractTableRowCellsHtml(
  raw: string,
  rowNode: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string[] {
  const children = getDirectChildren(rowNode);
  const delimiters = children.filter((c) => c.name === 'TableDelimiter');
  const cells = children.filter((c) => c.name === 'TableCell');

  if (delimiters.length === 0) {
    return cells.map((cell) =>
      renderInlineNodes(
        raw,
        getDirectChildren(cell),
        cell.from,
        cell.to,
        defs,
        { unescapeTablePipes: true },
        depth + 1,
      ).trim(),
    );
  }

  const hasLeading = raw.slice(rowNode.from, delimiters[0].from).trim() === '';
  const hasTrailing =
    delimiters.length > (hasLeading ? 1 : 0) &&
    raw.slice(delimiters[delimiters.length - 1].to, rowNode.to).trim() === '';

  const startPos = hasLeading ? delimiters[0].to : rowNode.from;
  const endPos = hasTrailing ? delimiters[delimiters.length - 1].from : rowNode.to;
  const innerDelims = delimiters.slice(
    hasLeading ? 1 : 0,
    hasTrailing ? delimiters.length - 1 : delimiters.length,
  );

  const slots: Array<{ from: number; to: number }> = [];
  let cursor = startPos;
  for (const delim of innerDelims) {
    slots.push({ from: cursor, to: delim.from });
    cursor = delim.to;
  }
  slots.push({ from: cursor, to: endPos });

  return slots.map((slot) => {
    const cell = cells.find((c) => c.from >= slot.from && c.to <= slot.to);
    if (!cell) return '';
    return renderInlineNodes(
      raw,
      getDirectChildren(cell),
      cell.from,
      cell.to,
      defs,
      { unescapeTablePipes: true },
      depth + 1,
    ).trim();
  });
}

function normalizeTableRowCells(cells: string[], colCount: number): string[] {
  if (colCount <= 0) return cells;
  const normalized = cells.slice(0, colCount);
  while (normalized.length < colCount) {
    normalized.push('');
  }
  return normalized;
}

function renderTable(
  raw: string,
  node: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string {
  const children = getDirectChildren(node);
  const headerNode = children.find((c) => c.name === 'TableHeader');
  const rows = children.filter((c) => c.name === 'TableRow');

  const headerCells = headerNode
    ? extractTableRowCellsHtml(raw, headerNode, defs, depth)
    : [];
  const colCount = headerCells.length;

  const thead = headerNode
    ? `<thead><tr>${headerCells.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`
    : '';
  const tbody =
    rows.length > 0
      ? `<tbody>${rows
          .map((row) => {
            const rowCells = normalizeTableRowCells(
              extractTableRowCellsHtml(raw, row, defs, depth),
              colCount,
            );
            return `<tr>${rowCells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
          })
          .join('')}</tbody>`
      : '';
  return `<table>${thead}${tbody}</table>`;
}

function renderBlockquote(
  raw: string,
  node: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth: number,
): string {
  if (depth >= MAX_RENDER_DEPTH) {
    const text = raw.slice(node.from, node.to).trim();
    return text ? `<blockquote><p>${escapeHtmlText(text)}</p></blockquote>` : '';
  }

  const children = getDirectChildren(node).filter((c) => c.name !== 'QuoteMark');
  const inner = children
    .map((child) => renderBlockNode(raw, child, defs, depth + 1))
    .filter(Boolean)
    .join('\n');
  return inner ? `<blockquote>${inner}</blockquote>` : '';
}

function renderBlockNode(
  raw: string,
  node: SyntaxNode,
  defs: Map<string, LinkDefinition>,
  depth = 0,
): string {
  if (depth >= MAX_RENDER_DEPTH) {
    const text = raw.slice(node.from, node.to).trim();
    return text ? `<p>${escapeHtmlText(text)}</p>` : '';
  }

  switch (node.name) {
    case 'ATXHeading1':
    case 'ATXHeading2':
    case 'ATXHeading3':
    case 'ATXHeading4':
    case 'ATXHeading5':
    case 'ATXHeading6': {
      const level = Number.parseInt(node.name.slice('ATXHeading'.length), 10);
      return renderHeading(raw, node, level, defs, depth);
    }

    case 'SetextHeading1':
      return renderHeading(raw, node, 1, defs, depth);

    case 'SetextHeading2':
      return renderHeading(raw, node, 2, defs, depth);

    case 'Paragraph':
      return renderParagraph(raw, node, defs, depth);

    case 'BulletList':
      return renderList(raw, node, false, defs, depth);

    case 'OrderedList':
      return renderList(raw, node, true, defs, depth);

    case 'Blockquote':
      return renderBlockquote(raw, node, defs, depth);

    case 'HorizontalRule':
      return '<hr>';

    case 'FencedCode':
      return renderFencedCode(raw, node);

    case 'CodeBlock':
      return renderIndentedCode(raw, node);

    case 'Table':
      return renderTable(raw, node, defs, depth);

    case 'HTMLBlock': {
      const blockText = raw.slice(node.from, node.to).trim();
      if (!blockText) return '';
      if (BR_TAG_RE.test(blockText)) return '<br>';
      return `<p>${escapeHtmlText(blockText)}</p>`;
    }

    case 'LinkReference':
    case 'CommentBlock':
    case 'ProcessingInstructionBlock':
      return '';

    default: {
      const text = raw.slice(node.from, node.to).trim();
      return text ? `<p>${escapeHtmlText(text)}</p>` : '';
    }
  }
}

/**
 * Converts a Markdown selection into clean semantic HTML without inline theme styles,
 * turning internal/wikilinks into plain text, checklists into Unicode boxes, and omitting local images.
 */
export function markdownToSemanticHtml(markdown: string): string {
  if (!markdown) return '';
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const tree = markdownLanguage.parser.parse(normalized);
  const defs = new Map<string, LinkDefinition>();
  collectLinkDefinitions(normalized, tree.topNode, defs, 0);

  const blocks = getDirectChildren(tree.topNode)
    .map((child) => renderBlockNode(normalized, child, defs, 0))
    .filter(Boolean);

  return blocks.join('\n');
}
