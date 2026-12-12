import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Links, Token, Tokens } from 'marked';
import { translate } from '../i18n/translations';
import { parseCalloutHeader } from '../lib/callout';
import { requestExcalidrawPreview } from '../lib/excalidraw-preview';
import { resolveImageSrc } from '../lib/markdown-image';
import { lexReadingMarkdown, readingHeadingId } from '../lib/reading-mode';

export interface ReadingMarkdownOptions {
  filePath: string;
  rootKey?: string;
  knownFiles?: readonly string[];
  disableImages?: boolean;
  blockExternalImages?: boolean;
  excalidrawVersions: Record<string, string>;
  onOpenImage?: (src: string, alt: string) => void;
  onOpenLink: (href: string) => void;
  onOpenWikiLink: (target: string) => void;
  onOpenAnchor: (hash: string) => void;
  links: Links;
}

const scheme = /^[a-z][a-z\d+.-]*:|^[/\\]{2}/i;

function hasScheme(href: string) {
  return scheme.test(href.replace(/[\u0000-\u0020]/g, ''));
}

// Decode character references only. The resulting text is always escaped by React.
function decodeEntities(value: string) {
  return value.replace(/&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (entity) =>
    new DOMParser().parseFromString(`<body>${entity}</body>`, 'text/html').body.textContent ?? entity,
  );
}

function ReadingImage({
  src,
  alt,
  title,
  isExcalidraw = false,
  onOpenImage,
}: {
  src: string;
  alt: string;
  title?: string;
  isExcalidraw?: boolean;
  onOpenImage?: ReadingMarkdownOptions['onOpenImage'];
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return alt || null;
  const image = (
    <img
      src={src}
      alt={alt}
      className={isExcalidraw ? 'reading-excalidraw-img' : undefined}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
  if (!onOpenImage) return image;
  return (
    <button
      type="button"
      className="reading-image"
      title={title}
      aria-label={alt || translate('imageLightbox.imageViewer')}
      onClick={() => onOpenImage(src, alt)}
    >
      {image}
    </button>
  );
}

function ReadingExcalidrawImage({
  rootKey,
  resolvedPath,
  version,
  alt,
  title,
  onOpenImage,
}: {
  rootKey: string;
  resolvedPath: string;
  version?: string;
  alt: string;
  title?: string;
  onOpenImage?: ReadingMarkdownOptions['onOpenImage'];
}) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const [inView, setInView] = useState(typeof IntersectionObserver === 'undefined');
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'ready'; blobUrl: string }
    | { status: 'error'; message: string }
  >({ status: 'loading' });

  useEffect(() => {
    if (inView) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          setInView(true);
        }
      },
      { rootMargin: '240px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [inView]);

  useEffect(() => {
    if (!inView) return;
    const controller = new AbortController();
    let releaseCurrent: (() => void) | null = null;
    let disposed = false;

    setState({ status: 'loading' });
    void requestExcalidrawPreview({
      rootKey,
      filePath: resolvedPath,
      expectedEtag: version,
      priority: 'high',
      signal: controller.signal,
    }).then((res) => {
      if (disposed || controller.signal.aborted) {
        if (res.ok) res.release();
        return;
      }
      if (!res.ok) {
        if (res.reason === 'aborted') return;
        setState({
          status: 'error',
          message:
            res.message ||
            translate('excalidraw.brokenJsonPreviewNamed', { value1: alt || resolvedPath }),
        });
        return;
      }
      releaseCurrent = res.release;
      setState({ status: 'ready', blobUrl: res.blobUrl });
    });

    return () => {
      disposed = true;
      controller.abort();
      if (releaseCurrent) {
        releaseCurrent();
        releaseCurrent = null;
      }
    };
  }, [inView, rootKey, resolvedPath, version, alt]);

  if (state.status === 'error') {
    return (
      <span className="reading-sketch-error" role="status">
        {state.message}
      </span>
    );
  }

  if (state.status !== 'ready') {
    return (
      <span ref={hostRef} className="reading-sketch-loading">
        {translate('excalidraw.renderingPreview')}
      </span>
    );
  }

  const image = (
    <img
      src={state.blobUrl}
      alt={alt}
      className="reading-excalidraw-img"
      decoding="async"
      onError={() =>
        setState({
          status: 'error',
          message: translate('excalidraw.brokenJsonPreviewNamed', {
            value1: alt || resolvedPath,
          }),
        })
      }
    />
  );

  if (!onOpenImage) return image;
  return (
    <button
      type="button"
      className="reading-image"
      title={title}
      aria-label={alt || translate('imageLightbox.imageViewer')}
      onClick={() => onOpenImage(state.blobUrl, alt)}
    >
      {image}
    </button>
  );
}

export function readingMarkdown(
  tokens: Token[],
  options: ReadingMarkdownOptions,
  inHeading = false,
): ReactNode {
  function render(children: Token[] = []) {
    return readingMarkdown(children, options, inHeading);
  }

  function tableCells(cells: Tokens.TableCell[], Tag: 'th' | 'td') {
    return cells.map((cell, index) => (
      <Tag key={index} style={{ textAlign: cell.align ?? undefined }}>
        {render(cell.tokens)}
      </Tag>
    ));
  }

  function renderToken(token: Token): ReactNode {
    switch (token.type) {
      case 'space':
      case 'def':
        return null;
      case 'html':
        if (/^<br\s*\/?>$/i.test(token.raw)) return <br />;
        return token.raw.startsWith('<!--') ? null : token.raw;
      case 'escape':
        return token.text;
      case 'text':
        return token.tokens
          ? render(token.tokens)
          : token.escaped
            ? token.text
            : decodeEntities(token.text);
      case 'paragraph':
        return <p>{render(token.tokens)}</p>;
      case 'strong':
        return <strong>{render(token.tokens)}</strong>;
      case 'em':
        return <em>{render(token.tokens)}</em>;
      case 'del':
        return <del>{render(token.tokens)}</del>;
      case 'codespan':
        return <code>{token.text}</code>;
      case 'code':
        return (
          <pre>
            <code>{token.text}</code>
          </pre>
        );
      case 'br':
        return <br />;
      case 'hr':
        return <hr />;
      case 'heading': {
        const Tag = `h${token.depth}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        return (
          <Tag data-reading-anchor={readingHeadingId(token as Tokens.Heading)}>
            {render(token.tokens)}
          </Tag>
        );
      }
      case 'list': {
        const list = token as Tokens.List;
        const items = list.items.map((item, index) => (
          <li key={index} className={item.task ? 'reading-task' : undefined}>
            {item.task && <input type="checkbox" checked={Boolean(item.checked)} disabled />}
            {render(item.tokens)}
          </li>
        ));
        return list.ordered ? <ol start={Number(list.start)}>{items}</ol> : <ul>{items}</ul>;
      }
      case 'table': {
        const table = token as Tokens.Table;
        return (
          <div className="reading-table-scroll">
            <table>
              <thead>
                <tr>{tableCells(table.header, 'th')}</tr>
              </thead>
              <tbody>
                {table.rows.map((row, i) => (
                  <tr key={i}>{tableCells(row, 'td')}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case 'blockquote': {
        const newline = token.text.indexOf('\n');
        const header = parseCalloutHeader(token.raw.split('\n', 1)[0]);
        if (!header) return <blockquote>{render(token.tokens)}</blockquote>;
        return (
          <aside className={`cm-md-callout cm-md-callout-${header.family} reading-callout`}>
            <strong className="cm-md-callout-header">{header.title}</strong>
            {newline >= 0 && render(lexReadingMarkdown(token.text.slice(newline + 1), options.links))}
          </aside>
        );
      }
      case 'link':
      case 'wikiLink': {
        const label = token.tokens ? readingMarkdown(token.tokens, options, true) : token.text;
        if (inHeading) return label;
        const href = decodeEntities(String(token.href)).trim();
        if (token.type === 'wikiLink') {
          return (
            <button
              type="button"
              className="reading-link"
              onClick={() => options.onOpenWikiLink(href)}
            >
              {label}
            </button>
          );
        }
        if (/^(https?:\/\/|mailto:)/i.test(href)) {
          return (
            <a href={href} target="_blank" rel="noreferrer" title={token.title ?? undefined}>
              {label}
            </a>
          );
        }
        if (href.startsWith('#')) {
          return (
            <a
              href={href}
              onClick={(event) => {
                event.preventDefault();
                options.onOpenAnchor(href.slice(1));
              }}
            >
              {label}
            </a>
          );
        }
        if (!href || hasScheme(href)) return label;
        return (
          <button
            type="button"
            className="reading-link"
            onClick={() => options.onOpenLink(href)}
          >
            {label}
          </button>
        );
      }
      case 'image': {
        const alt = decodeEntities(String(token.text));
        if (options.disableImages) return alt || null;
        if (inHeading) return alt;
        const href = decodeEntities(String(token.href)).trim();
        const classifiedHref = href.replace(/^<|>$/g, '').trim();
        if (
          hasScheme(classifiedHref) &&
          (options.blockExternalImages || !/^(?:https?:\/\/|data:image\/)/i.test(classifiedHref))
        ) {
          return alt || null;
        }
        const isWikiEmbed = token.raw.startsWith('![[');
        const image = resolveImageSrc(href, options.filePath, options.excalidrawVersions, {
          isWikiEmbed,
          knownFiles: options.knownFiles,
        });
        if (!image) return alt;
        if (image.isExcalidrawJson && image.resolvedPath) {
          return (
            <ReadingExcalidrawImage
              key={`${image.resolvedPath}:${image.version ?? ''}`}
              rootKey={options.rootKey ?? 'default'}
              resolvedPath={image.resolvedPath}
              version={image.version}
              alt={alt}
              title={token.title ?? undefined}
              onOpenImage={options.onOpenImage}
            />
          );
        }
        return (
          <ReadingImage
            key={image.src}
            src={image.src}
            alt={alt}
            title={token.title ?? undefined}
            isExcalidraw={image.isExcalidraw}
            onOpenImage={options.onOpenImage}
          />
        );
      }
      default:
        return token.raw;
    }
  }

  return tokens.map((token, index) => <Fragment key={index}>{renderToken(token)}</Fragment>);
}
