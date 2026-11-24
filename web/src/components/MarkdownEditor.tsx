import { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';

interface MarkdownEditorProps {
  /** Path of the currently open file (used to recreate clean editor state on file switch). */
  filePath: string;
  /** Incremented whenever the document is reloaded externally from disk. */
  docVersion: number;
  /** Content to load when filePath or docVersion changes. */
  initialContent: string;
  onChange: (nextContent: string) => void;
  onSave: () => void;
}

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--sm-paper)',
    color: 'var(--sm-text)',
    fontSize: '16px',
  },
  '.cm-scroller': {
    fontFamily:
      'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    lineHeight: '1.7',
    overflow: 'auto',
    padding: '24px 20px 64px',
  },
  '.cm-content': {
    maxWidth: '720px',
    minHeight: '100%',
    margin: '0 auto',
    caretColor: 'var(--sm-accent)',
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
    padding: '0 2px',
  },
});

export function MarkdownEditor({
  filePath,
  docVersion,
  initialContent,
  onChange,
  onSave,
}: MarkdownEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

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

    const state = EditorState.create({
      doc: initialContent,
      extensions: [
        history(),
        saveKeymap,
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown(),
        placeholder('Börja skriv…'),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          spellcheck: 'true',
          lang: 'sv',
          'aria-label': 'Markdown-editor',
        }),
        editorTheme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent: container,
    });
    viewRef.current = view;
    view.focus();

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Recreate state only when docVersion increments (new file opened or reloaded from disk),
    // NOT when a quick-inbox draft gets its real path or the open file is renamed/moved!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docVersion]);

  return (
    <div
      ref={containerRef}
      className="editor-cm-host"
      onClick={() => {
        if (viewRef.current && !viewRef.current.hasFocus) {
          viewRef.current.focus();
        }
      }}
    />
  );
}
