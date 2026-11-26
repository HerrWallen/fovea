import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { computeListIndentTransaction, createAutoPairsExtension } from '../editor/autoPairs';
import {
  computeReplaceContentTransaction,
  externalReloadAnnotation,
  ReplaceContentOptions,
} from '../editor/contentSync';
import { createListHelpersExtension } from '../editor/listHelpers';
import { createLivePreviewExtension } from '../editor/livePreview';
import { createTableWidgetExtension } from '../editor/tableWidget';
import { createWordHighlightExtension } from '../editor/wordHighlight';
import {
  createFocusParagraphExtension,
  createTypewriterExtension,
} from '../editor/writingModes';
import { computeDocumentStats, DocumentStats } from '../lib/editor-stats';
import { applyFormatCommand, FormatCommand } from '../lib/markdown-format';
import type { LineWidthMode } from '../lib/storage';

export interface MarkdownEditorHandle {
  runFormat: (command: FormatCommand) => void;
  indentList: (direction: 'indent' | 'outdent') => void;
  undo: () => void;
  focus: () => void;
  blur: () => void;
  replaceContentPreserveView: (nextContent: string, options?: ReplaceContentOptions) => void;
}

interface MarkdownEditorProps {
  /** Path of the currently open file (used to resolve relative image assets). */
  filePath: string;
  /** Incremented whenever a new file is opened or reloaded externally from disk. */
  docVersion: number;
  /** Content to load when docVersion changes. */
  initialContent: string;
  lineWidth: LineWidthMode;
  focusMode: boolean;
  typewriterMode: boolean;
  /** True on desktop / fine-pointer devices; false on mobile/touch-only to avoid interfering with soft keyboards. */
  desktopHelpers: boolean;
  onChange: (nextContent: string) => void;
  onSave: () => void;
  onStatsChange?: (stats: DocumentStats) => void;
  onOpenWikiLink?: (target: string) => void;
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
  docVersion,
  initialContent,
  lineWidth,
  focusMode,
  typewriterMode,
  desktopHelpers,
  onChange,
  onSave,
  onStatsChange,
  onOpenWikiLink,
  onFocusChange,
  editorHandleRef,
}: MarkdownEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const focusCompartmentRef = useRef<Compartment>(new Compartment());
  const typewriterCompartmentRef = useRef<Compartment>(new Compartment());
  const desktopHelpersCompartmentRef = useRef<Compartment>(new Compartment());

  const filePathRef = useRef(filePath);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onStatsChangeRef = useRef(onStatsChange);
  const onOpenWikiLinkRef = useRef(onOpenWikiLink);
  const onFocusChangeRef = useRef(onFocusChange);

  filePathRef.current = filePath;
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onStatsChangeRef.current = onStatsChange;
  onOpenWikiLinkRef.current = onOpenWikiLink;
  onFocusChangeRef.current = onFocusChange;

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

    const state = EditorState.create({
      doc: initialContent,
      extensions: [
        history(),
        saveKeymap,
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown({ base: markdownLanguage }),
        placeholder('Börja skriv…'),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          spellcheck: 'true',
          autocorrect: 'on',
          autocapitalize: 'sentences',
          lang: 'sv',
          'aria-label': 'Markdown-editor',
        }),
        editorTheme,
        createLivePreviewExtension({
          getFilePath: () => filePathRef.current,
          onOpenWikiLink: (target) => onOpenWikiLinkRef.current?.(target),
        }),
        desktopComp.of([
          createAutoPairsExtension(desktopHelpers),
          createWordHighlightExtension(desktopHelpers),
          createListHelpersExtension(desktopHelpers),
          createTableWidgetExtension(desktopHelpers, (target) => onOpenWikiLinkRef.current?.(target)),
        ]),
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
          if (viewRef.current) {
            applyFormatCommand(viewRef.current, cmd);
          }
        },
        indentList: (direction) => {
          const v = viewRef.current;
          if (!v) return;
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
      effects: desktopHelpersCompartmentRef.current.reconfigure([
        createAutoPairsExtension(desktopHelpers),
        createWordHighlightExtension(desktopHelpers),
        createListHelpersExtension(desktopHelpers),
        createTableWidgetExtension(desktopHelpers, (target) => onOpenWikiLinkRef.current?.(target)),
      ]),
    });
  }, [desktopHelpers]);

  return (
    <div
      ref={containerRef}
      className={`editor-cm-host cm-width-${lineWidth}${typewriterMode ? ' cm-typewriter' : ''}`}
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
