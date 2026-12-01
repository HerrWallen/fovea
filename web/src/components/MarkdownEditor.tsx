import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ApiError, uploadAsset, UploadedAssetResponse } from '../api';
import { computeListIndentTransaction, createAutoPairsExtension } from '../editor/autoPairs';
import {
  computeReplaceContentTransaction,
  externalReloadAnnotation,
  ReplaceContentOptions,
} from '../editor/contentSync';
import {
  computeJumpToLineTransaction,
  computeReplaceAllTransaction,
  computeReplaceCurrentTransaction,
  createDocSearchExtension,
  docSearchField,
  setDocSearchEffect,
  wrapMatchIndex,
} from '../editor/docSearch';
import {
  buildInsertPlaceholdersTransaction,
  buildRemovePlaceholderTransaction,
  buildResolvePlaceholderTransactions,
  createImagePlaceholderExtension,
  uploadPlaceholderField,
} from '../editor/imagePaste';
import { createListHelpersExtension } from '../editor/listHelpers';
import { createLivePreviewExtension } from '../editor/livePreview';
import { createRichCopyExtension } from '../editor/richCopy';
import { createTableWidgetExtension } from '../editor/tableWidget';
import { createWordHighlightExtension } from '../editor/wordHighlight';
import {
  createFocusParagraphExtension,
  createTypewriterExtension,
} from '../editor/writingModes';
import { computeDocumentStats, DocumentStats } from '../lib/editor-stats';
import {
  computeRelativeAssetPath,
  extractClipboardImages,
  formatMarkdownImageLink,
} from '../lib/image-paste';
import { applyFormatCommand, FormatCommand } from '../lib/markdown-format';
import { isRetryableNetworkError } from '../lib/save-queue';
import type { LineWidthMode } from '../lib/storage';

export interface PendingJumpTarget {
  line: number;
  query?: string;
  key: number;
}

export interface MarkdownEditorHandle {
  runFormat: (command: FormatCommand) => void;
  indentList: (direction: 'indent' | 'outdent') => void;
  undo: () => void;
  focus: () => void;
  blur: () => void;
  replaceContentPreserveView: (nextContent: string, options?: ReplaceContentOptions) => void;
  getSelectedSingleLineText: () => string | null;
  setDocSearch: (
    query: string,
    activeIndex: number,
    scrollToActive?: boolean,
  ) => { total: number; activeIndex: number };
  replaceDocSearchCurrent: (
    query: string,
    replacement: string,
    activeIndex: number,
  ) => { total: number; activeIndex: number };
  replaceDocSearchAll: (query: string, replacement: string) => number;
  jumpToLine: (line: number, query?: string) => void;
  uploadImageFiles: (files: File[], coords?: { x: number; y: number }) => void;
  getViewState: () => { scrollTop: number; anchor: number; head: number } | null;
  restoreViewState: (state: { scrollTop?: number; anchor?: number; head?: number }) => void;
}

interface MarkdownEditorProps {
  /** Path of the currently open file (used to resolve relative image assets). */
  filePath: string;
  isDraft?: boolean;
  inboxDir?: string;
  /** Incremented whenever a new file is opened or reloaded externally from disk. */
  docVersion: number;
  /** Content to load when docVersion changes. */
  initialContent: string;
  /** 'markdown' (Live Preview + formatting) or 'plain-text' (raw text without Markdown extensions). */
  mode?: 'markdown' | 'plain-text';
  readOnly?: boolean;
  isCodeFont?: boolean;
  lineWidth: LineWidthMode;
  focusMode: boolean;
  typewriterMode: boolean;
  /** True on desktop / fine-pointer devices; false on mobile/touch-only to avoid interfering with soft keyboards. */
  desktopHelpers: boolean;
  pendingJump?: PendingJumpTarget | null;
  onJumpHandled?: () => void;
  onDocSearchMatchesChange?: (total: number, activeIndex: number) => void;
  onChange: (nextContent: string) => void;
  onSave: () => void;
  onStatsChange?: (stats: DocumentStats) => void;
  onOpenWikiLink?: (target: string) => void;
  onOpenImage?: (src: string, alt: string) => void;
  onImageError?: (message: string) => void;
  onUnauthorized?: () => void;
  onUploadAsset?: (file: File) => Promise<UploadedAssetResponse>;
  onFocusChange?: (focused: boolean) => void;
  editorHandleRef?: React.MutableRefObject<MarkdownEditorHandle | null>;
}

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'transparent',
    color: 'var(--sm-text)',
    fontSize: '16.5px',
  },
  '.cm-scroller': {
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    lineHeight: '1.65',
    overflow: 'auto',
    padding: '36px 46px 96px',
  },
  '.cm-content': {
    minHeight: '100%',
    margin: '0 auto',
    caretColor: 'var(--sm-accent)',
    transition: 'max-width 220ms cubic-bezier(0.22, 1, 0.36, 1)',
  },
  '.cm-placeholder': {
    color: 'var(--sm-muted)',
    opacity: '0.6',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--sm-accent-soft)',
  },
  '.cm-line': {
    padding: '1px 2px',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--sm-accent)',
    borderLeftWidth: '2px',
  },
});

export function MarkdownEditor({
  filePath,
  isDraft = false,
  inboxDir = '',
  docVersion,
  initialContent,
  mode = 'markdown',
  readOnly = false,
  isCodeFont = false,
  lineWidth,
  focusMode,
  typewriterMode,
  desktopHelpers,
  pendingJump,
  onJumpHandled,
  onDocSearchMatchesChange,
  onChange,
  onSave,
  onStatsChange,
  onOpenWikiLink,
  onOpenImage,
  onImageError,
  onUnauthorized,
  onUploadAsset,
  onFocusChange,
  editorHandleRef,
}: MarkdownEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const focusCompartmentRef = useRef<Compartment>(new Compartment());
  const typewriterCompartmentRef = useRef<Compartment>(new Compartment());
  const desktopHelpersCompartmentRef = useRef<Compartment>(new Compartment());
  const uploadSeqRef = useRef(0);
  const lastShiftPasteAtRef = useRef(0);

  const filePathRef = useRef(filePath);
  const isDraftRef = useRef(isDraft);
  const inboxDirRef = useRef(inboxDir);
  const modeRef = useRef(mode);
  const readOnlyRef = useRef(readOnly);
  const desktopHelpersRef = useRef(desktopHelpers);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onStatsChangeRef = useRef(onStatsChange);
  const onOpenWikiLinkRef = useRef(onOpenWikiLink);
  const onOpenImageRef = useRef(onOpenImage);
  const onImageErrorRef = useRef(onImageError);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const onUploadAssetRef = useRef(onUploadAsset);
  const onFocusChangeRef = useRef(onFocusChange);
  const onJumpHandledRef = useRef(onJumpHandled);
  const onDocSearchMatchesChangeRef = useRef(onDocSearchMatchesChange);

  filePathRef.current = filePath;
  isDraftRef.current = isDraft;
  inboxDirRef.current = inboxDir;
  modeRef.current = mode;
  readOnlyRef.current = readOnly;
  desktopHelpersRef.current = desktopHelpers;
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onStatsChangeRef.current = onStatsChange;
  onOpenWikiLinkRef.current = onOpenWikiLink;
  onOpenImageRef.current = onOpenImage;
  onImageErrorRef.current = onImageError;
  onUnauthorizedRef.current = onUnauthorized;
  onUploadAssetRef.current = onUploadAsset;
  onFocusChangeRef.current = onFocusChange;
  onJumpHandledRef.current = onJumpHandled;
  onDocSearchMatchesChangeRef.current = onDocSearchMatchesChange;

  const removePendingPlaceholders = (view: EditorView, tokensToRemove: string[]) => {
    for (const token of tokensToRemove) {
      if (viewRef.current !== view || !view.dom.isConnected) return;
      const span = view.state.field(uploadPlaceholderField, false)?.get(token);
      if (!span) continue;
      view.dispatch(buildRemovePlaceholderTransaction(view.state.doc.toString(), span, token));
    }
  };

  const startImageUploadBatch = async (
    view: EditorView,
    files: File[],
    insertRange: { from: number; to: number },
  ) => {
    if (files.length === 0) return;
    if (viewRef.current !== view || !view.dom.isConnected) return;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      onImageErrorRef.current?.(
        'Kan inte ladda upp bild utan anslutning – försök igen när anslutningen är tillbaka.',
      );
      return;
    }

    const batchId = ++uploadSeqRef.current;
    const tokens = files.map((_, idx) => `img-${batchId}-${idx}`);
    view.dispatch(buildInsertPlaceholdersTransaction(insertRange.from, insertRange.to, tokens));

    const uploader = onUploadAssetRef.current ?? uploadAsset;
    for (let i = 0; i < files.length; i++) {
      if (viewRef.current !== view || !view.dom.isConnected) return;

      const token = tokens[i];
      const preSpan = view.state.field(uploadPlaceholderField, false)?.get(token);
      if (!preSpan) continue;

      try {
        const uploaded = await uploader(files[i]);
        if (viewRef.current !== view || !view.dom.isConnected) return;

        const currentSpan = view.state.field(uploadPlaceholderField, false)?.get(token);
        if (!currentSpan) continue;

        const relPath = computeRelativeAssetPath(filePathRef.current, uploaded.path, {
          isDraft: isDraftRef.current,
          inboxDir: inboxDirRef.current,
        });
        const markdownLink = formatMarkdownImageLink(relPath);
        const { clearPlaceholder, insertLink } = buildResolvePlaceholderTransactions(
          view.state.doc.length,
          currentSpan,
          token,
          markdownLink,
        );
        view.dispatch(clearPlaceholder);
        view.dispatch(insertLink);
      } catch (err) {
        if (viewRef.current !== view || !view.dom.isConnected) return;

        if (err instanceof ApiError && err.status === 401) {
          removePendingPlaceholders(view, tokens.slice(i));
          onUnauthorizedRef.current?.();
          return;
        }

        if (
          isRetryableNetworkError(err) ||
          (typeof navigator !== 'undefined' && navigator.onLine === false)
        ) {
          removePendingPlaceholders(view, tokens.slice(i));
          onImageErrorRef.current?.(
            'Kan inte ladda upp bild utan anslutning – försök igen när anslutningen är tillbaka.',
          );
          return;
        }

        removePendingPlaceholders(view, [token]);
        onImageErrorRef.current?.(
          err instanceof Error && err.message ? err.message : 'Kunde inte ladda upp bilden.',
        );
      }
    }
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const focusComp = focusCompartmentRef.current;
    const typewriterComp = typewriterCompartmentRef.current;
    const desktopComp = desktopHelpersCompartmentRef.current;

    const saveKeymap = keymap.of([
      {
        key: 'Mod-s',
        preventDefault: true,
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
    ]);

    const emitStats = (state: EditorState) => {
      if (!onStatsChangeRef.current) return;
      const sel = state.selection.main;
      onStatsChangeRef.current(
        computeDocumentStats(state.doc.toString(), sel.from, sel.to, sel.head),
      );
    };

    const isMarkdown = mode === 'markdown';

    const state = EditorState.create({
      doc: initialContent,
      extensions: [
        history(),
        saveKeymap,
        keymap.of([...defaultKeymap, ...historyKeymap]),
        ...(readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
        ...(isMarkdown ? [markdown({ base: markdownLanguage })] : []),
        placeholder(isMarkdown ? 'Börja skriv…' : ''),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of(
          isMarkdown
            ? {
                spellcheck: 'true',
                autocorrect: 'on',
                autocapitalize: 'sentences',
                lang: 'sv',
                'aria-label': 'Markdown-editor',
              }
            : {
                spellcheck: !readOnly && !isCodeFont ? 'true' : 'false',
                autocorrect: 'off',
                autocapitalize: 'off',
                lang: 'sv',
                'aria-label': readOnly ? 'Textvisare (läsläge)' : 'Texteditor',
              },
        ),
        editorTheme,
        ...(isMarkdown
          ? [
              createLivePreviewExtension({
                getFilePath: () => filePathRef.current,
                onOpenWikiLink: (target) => onOpenWikiLinkRef.current?.(target),
                onOpenImage: (src, alt) => onOpenImageRef.current?.(src, alt),
              }),
              createImagePlaceholderExtension(),
              createRichCopyExtension(),
            ]
          : []),
        createDocSearchExtension(),
        ...(isMarkdown && !readOnly
          ? [
              EditorView.domEventHandlers({
                keydown: (event) => {
                  if (
                    (event.metaKey || event.ctrlKey) &&
                    event.shiftKey &&
                    event.key.toLowerCase() === 'v'
                  ) {
                    lastShiftPasteAtRef.current = performance.now();
                  }
                  return false;
                },
                paste: (event, editorView) => {
                  const shiftHeld =
                    lastShiftPasteAtRef.current > 0 &&
                    performance.now() - lastShiftPasteAtRef.current < 400;
                  lastShiftPasteAtRef.current = 0;

                  const images = extractClipboardImages(event.clipboardData, shiftHeld);
                  if (images.length === 0) {
                    return false;
                  }
                  event.preventDefault();
                  const sel = editorView.state.selection.main;
                  void startImageUploadBatch(editorView, images, { from: sel.from, to: sel.to });
                  return true;
                },
                dragover: (event) => {
                  if (!desktopHelpersRef.current) return false;
                  const types = Array.from(event.dataTransfer?.types ?? []);
                  if (!types.includes('Files')) return false;
                  event.preventDefault();
                  return true;
                },
                drop: (event, editorView) => {
                  if (!desktopHelpersRef.current) return false;
                  const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
                  if (files.length === 0) return false;
                  event.preventDefault();
                  const dropPos = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
                  const range =
                    dropPos !== null
                      ? { from: dropPos, to: dropPos }
                      : {
                          from: editorView.state.selection.main.from,
                          to: editorView.state.selection.main.to,
                        };
                  editorView.focus();
                  void startImageUploadBatch(editorView, files, range);
                  return true;
                },
              }),
            ]
          : []),
        desktopComp.of(
          isMarkdown
            ? [
                createAutoPairsExtension(desktopHelpers),
                createWordHighlightExtension(desktopHelpers),
                createListHelpersExtension(desktopHelpers),
                createTableWidgetExtension(desktopHelpers, (target) =>
                  onOpenWikiLinkRef.current?.(target),
                ),
              ]
            : [createWordHighlightExtension(desktopHelpers)],
        ),
        focusComp.of(createFocusParagraphExtension(focusMode)),
        typewriterComp.of(createTypewriterExtension(typewriterMode)),
        EditorView.updateListener.of((update) => {
          const isExternalSync = update.transactions.some((tr) =>
            tr.annotation(externalReloadAnnotation),
          );
          if (update.docChanged && !isExternalSync) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.docChanged || update.selectionSet) {
            emitStats(update.state);
          }
          if (update.docChanged) {
            const ds = update.state.field(docSearchField, false);
            if (ds && ds.query) {
              onDocSearchMatchesChangeRef.current?.(ds.matches.length, ds.activeIndex);
            }
          }
          if (update.focusChanged) {
            onFocusChangeRef.current?.(update.view.hasFocus);
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;
    emitStats(view.state);
    // Avoid force-popping the soft keyboard on mobile when opening an existing file to read
    if (desktopHelpers) {
      view.focus();
    }

    if (editorHandleRef) {
      editorHandleRef.current = {
        runFormat: (cmd) => {
          if (viewRef.current && modeRef.current === 'markdown' && !readOnlyRef.current) {
            applyFormatCommand(viewRef.current, cmd);
          }
        },
        indentList: (direction) => {
          const v = viewRef.current;
          if (!v || modeRef.current !== 'markdown' || readOnlyRef.current) return;
          const tr = computeListIndentTransaction(v.state, direction);
          if (tr) {
            v.dispatch(tr);
          }
          v.focus();
        },
        undo: () => {
          const v = viewRef.current;
          if (!v) return;
          undo(v);
          v.focus();
        },
        focus: () => {
          viewRef.current?.focus();
        },
        blur: () => {
          viewRef.current?.contentDOM.blur();
          onFocusChangeRef.current?.(false);
        },
        replaceContentPreserveView: (nextContent, options) => {
          const v = viewRef.current;
          if (!v) return;
          const tr = computeReplaceContentTransaction(v.state, nextContent, options);
          if (!tr) return;
          const prevScrollTop = v.scrollDOM.scrollTop;
          const prevScrollLeft = v.scrollDOM.scrollLeft;
          v.dispatch(tr);
          // Restore scroll position synchronously and after CodeMirror's measure cycle
          v.scrollDOM.scrollTop = prevScrollTop;
          v.scrollDOM.scrollLeft = prevScrollLeft;
          requestAnimationFrame(() => {
            if (!v.dom.isConnected) return;
            v.scrollDOM.scrollTop = prevScrollTop;
            v.scrollDOM.scrollLeft = prevScrollLeft;
          });
        },
        getSelectedSingleLineText: () => {
          const v = viewRef.current;
          if (!v) return null;
          const sel = v.state.selection.main;
          if (sel.from === sel.to) return null;
          const text = v.state.doc.sliceString(sel.from, sel.to);
          if (!text || text.includes('\n')) return null;
          return text;
        },
        setDocSearch: (query, activeIndex, scrollToActive = true) => {
          const v = viewRef.current;
          if (!v) return { total: 0, activeIndex: -1 };
          v.dispatch({
            effects: setDocSearchEffect.of({ query, activeIndex }),
          });
          const nextState = v.state.field(docSearchField);
          const total = nextState.matches.length;
          const nextIdx = total > 0 ? wrapMatchIndex(nextState.activeIndex, total) : -1;
          if (scrollToActive && nextIdx >= 0) {
            const match = nextState.matches[nextIdx];
            v.dispatch({
              selection: { anchor: match.from, head: match.to },
              effects: EditorView.scrollIntoView(match.from, { y: 'center' }),
            });
          }
          return { total, activeIndex: nextIdx };
        },
        replaceDocSearchCurrent: (query, replacement, activeIndex) => {
          const v = viewRef.current;
          if (!v) return { total: 0, activeIndex: -1 };
          const plan = computeReplaceCurrentTransaction(v.state, query, replacement, activeIndex);
          if (!plan) return { total: 0, activeIndex: -1 };
          v.dispatch(plan.tr);
          return { total: plan.nextTotal, activeIndex: plan.nextIndex };
        },
        replaceDocSearchAll: (query, replacement) => {
          const v = viewRef.current;
          if (!v) return 0;
          const plan = computeReplaceAllTransaction(v.state, query, replacement);
          if (!plan) return 0;
          v.dispatch(plan.tr);
          return plan.count;
        },
        jumpToLine: (line, query) => {
          const v = viewRef.current;
          if (!v) return;
          v.dispatch(computeJumpToLineTransaction(v.state, line, query));
        },
        uploadImageFiles: (files, coords) => {
          const v = viewRef.current;
          if (!v || files.length === 0) return;
          const pos = coords ? v.posAtCoords(coords) : null;
          const range =
            pos !== null
              ? { from: pos, to: pos }
              : { from: v.state.selection.main.from, to: v.state.selection.main.to };
          v.focus();
          void startImageUploadBatch(v, files, range);
        },
        getViewState: () => {
          const v = viewRef.current;
          if (!v) return null;
          return {
            scrollTop: v.scrollDOM.scrollTop,
            anchor: v.state.selection.main.anchor,
            head: v.state.selection.main.head,
          };
        },
        restoreViewState: (saved) => {
          const v = viewRef.current;
          if (!v) return;
          const maxPos = v.state.doc.length;
          if (typeof saved.anchor === 'number' && typeof saved.head === 'number') {
            v.dispatch({
              selection: {
                anchor: Math.max(0, Math.min(saved.anchor, maxPos)),
                head: Math.max(0, Math.min(saved.head, maxPos)),
              },
            });
          }
          if (typeof saved.scrollTop === 'number') {
            v.scrollDOM.scrollTop = saved.scrollTop;
          }
        },
      };
    }

    return () => {
      if (editorHandleRef) {
        editorHandleRef.current = null;
      }
      view.destroy();
      viewRef.current = null;
    };
    // Recreate state only when docVersion increments (new file opened or reloaded from disk),
    // NOT when a quick-inbox draft gets its real path, file is renamed/moved, or writing modes toggle!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docVersion]);

  // Dynamically reconfigure focus mode without recreating EditorView or losing undo history
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: focusCompartmentRef.current.reconfigure(
        createFocusParagraphExtension(focusMode),
      ),
    });
  }, [focusMode]);

  // Dynamically reconfigure typewriter scrolling without recreating EditorView
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: typewriterCompartmentRef.current.reconfigure(
        createTypewriterExtension(typewriterMode),
      ),
    });
  }, [typewriterMode]);

  // Dynamically reconfigure desktop writing helpers & table mode when pointer/viewport changes
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: desktopHelpersCompartmentRef.current.reconfigure(
        modeRef.current === 'markdown'
          ? [
              createAutoPairsExtension(desktopHelpers),
              createWordHighlightExtension(desktopHelpers),
              createListHelpersExtension(desktopHelpers),
              createTableWidgetExtension(desktopHelpers, (target) =>
                onOpenWikiLinkRef.current?.(target),
              ),
            ]
          : [createWordHighlightExtension(desktopHelpers)],
      ),
    });
  }, [desktopHelpers]);

  // Execute pending scroll-to-line jump after opening a content-search hit
  useEffect(() => {
    if (!pendingJump) return;
    const view = viewRef.current;
    if (!view) return;
    const rafId = requestAnimationFrame(() => {
      if (!view.dom.isConnected) return;
      view.dispatch(computeJumpToLineTransaction(view.state, pendingJump.line, pendingJump.query));
      onJumpHandledRef.current?.();
    });
    return () => cancelAnimationFrame(rafId);
  }, [docVersion, pendingJump]);

  return (
    <div
      ref={containerRef}
      className={`editor-cm-host cm-width-${lineWidth}${typewriterMode ? ' cm-typewriter' : ''}${
        mode === 'plain-text' ? ' cm-plain-text' : ''
      }${mode === 'plain-text' && isCodeFont ? ' cm-plain-mono' : ''}${
        readOnly ? ' cm-read-only' : ''
      }`}
      onClick={(e) => {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target === containerRef.current || target.classList.contains('cm-scroller')) &&
          viewRef.current &&
          !viewRef.current.hasFocus
        ) {
          viewRef.current.focus();
        }
      }}
    />
  );
}
