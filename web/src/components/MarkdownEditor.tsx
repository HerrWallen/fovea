import { useI18n } from '../i18n';
import { setEditorLanguage } from '../editor/uiLanguage';
import { translate, translateError } from '../i18n/translations';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, isolateHistory, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ApiError, uploadAsset, UploadedAssetResponse } from '../api';
import { aiSelectionIndicator, setAiPromptOpenEffect } from '../editor/aiSelectionIndicator';
import { computeListIndentTransaction, createAutoPairsExtension } from '../editor/autoPairs';
import { createBulletThreadsExtension } from '../editor/bulletThreads';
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
import { createLivePreviewExtension, setExcalidrawVersionsEffect } from '../editor/livePreview';
import { createRichCopyExtension } from '../editor/richCopy';
import '../editor/smoothCursor.css';
import {
  createSmoothCursorExtension,
  suppressCursorTransitionAnnotation,
  type CursorStyle,
  type SmoothCursorMode,
} from '../editor/smoothCursor';
import { createTableWidgetExtension } from '../editor/tableWidget';
import { createWordHighlightExtension } from '../editor/wordHighlight';
import {
  createFocusParagraphExtension,
  createTypewriterExtension,
} from '../editor/writingModes';
import type { AiSelection } from '../lib/ai-prompt';
import { computeDocumentStats, DocumentStats } from '../lib/editor-stats';
import {
  computeRelativeAssetPath,
  extractClipboardImages,
  formatMarkdownImageLink,
} from '../lib/image-paste';
import { applyFormatCommand, FormatCommand } from '../lib/markdown-format';
import { buildMarkdownDocumentLink, buildMarkdownSketchEmbedLink } from '../lib/markdown-link';
import {
  applyQuickCommandToDoc,
  canTriggerAtQuickCommand,
  extractAtFilter,
  filterQuickCommands,
  commandForShortcut,
  QuickCommandId,
  QuickCommandMode,
  remapQuickSessionRange,
} from '../lib/quick-commands';
import { buildTemplateInsertion } from '../lib/templates';
import { isRetryableNetworkError } from '../lib/save-queue';
import type { LineWidthMode } from '../lib/storage';
import { DocumentLinkPickerModal } from './DocumentLinkPickerModal';
import { AnchorCoords, QuickCommandPalette } from './QuickCommandPalette';

export interface PendingJumpTarget {
  line: number;
  query?: string;
  key: number;
}

export interface AiEditorContext {
  content: string;
  selectionFrom: number;
  selectionTo: number;
  selectionText: string;
  docMutationCount: number;
}

export interface SketchInsertContext {
  mode: QuickCommandMode;
  docVersion: number;
  externalReloadCount: number;
  docMutationCount: number;
  sourceFilePath: string;
  from: number;
  to: number;
  expectedSlice: string;
  selectedText: string;
}

export type TemplateInsertion = (template: string) => boolean;

export interface MarkdownEditorHandle {
  captureTemplateInsertion: () => TemplateInsertion | null;
  runFormat: (command: FormatCommand) => void;
  indentList: (direction: 'indent' | 'outdent') => void;
  undo: () => void;
  focus: () => void;
  blur: () => void;
  replaceContentPreserveView: (nextContent: string, options?: ReplaceContentOptions) => void;
  getSelectedSingleLineText: () => string | null;
  getDocMutationCount: () => number;
  getAiContext: () => AiEditorContext | null;
  getAiSelection: () => AiSelection | null;
  applyAiInsert: (text: string) => boolean;
  applyAiReplace: (params: {
    from: number;
    to: number;
    expectedText: string;
    nextText: string;
    expectedMutationCount: number;
  }) => boolean;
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
  hasPendingImageUploads: () => boolean;
  uploadImageFiles: (files: File[], coords?: { x: number; y: number }) => void;
  captureSketchInsertContext: () => SketchInsertContext | null;
  insertSketchLink: (params: {
    targetPath: string;
    context?: SketchInsertContext | null;
  }) => boolean;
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
  bulletThreadsEnabled?: boolean;
  bulletThreadsHover?: boolean;
  smoothCursorMode?: SmoothCursorMode;
  cursorStyle?: CursorStyle;
  isCodeFont?: boolean;
  lineWidth: LineWidthMode;
  focusMode: boolean;
  typewriterMode: boolean;
  /** True on desktop / fine-pointer devices; false on mobile/touch-only to avoid interfering with soft keyboards. */
  desktopHelpers: boolean;
  /** True only in the desktop editor surface (disables quick commands and internal link clicks on mobile/tablet/PWA). */
  quickCommandsEnabled?: boolean;
  onRequestTemplateInsert?: (insert: TemplateInsertion) => void;
  missingOnDisk?: boolean;
  pendingJump?: PendingJumpTarget | null;
  onJumpHandled?: () => void;
  onDocSearchMatchesChange?: (total: number, activeIndex: number) => void;
  onChange: (nextContent: string) => void;
  onSave: () => void;
  onStatsChange?: (stats: DocumentStats) => void;
  onOpenWikiLink?: (target: string) => void;
  onOpenMarkdownLink?: (href: string) => void;
  onOpenExcalidrawPath?: (resolvedPath: string) => void;
  onValidateLinkTarget?: (sourceFilePath: string, targetFilePath: string) => Promise<boolean>;
  onOpenImage?: (src: string, alt: string) => void;
  onImageError?: (message: string) => void;
  onUnauthorized?: () => void;
  onUploadAsset?: (file: File) => Promise<UploadedAssetResponse>;
  onFocusChange?: (focused: boolean) => void;
  onQuickOverlayOpenChange?: (open: boolean) => void;
  onDocMutation?: () => void;
  aiPromptOpen?: boolean;
  onAiSelectionChange?: (selection: AiSelection) => void;
  onRequestNewSketchInsert?: (ctx: SketchInsertContext) => void;
  onRequestExistingSketchInsert?: (ctx: SketchInsertContext) => void;
  excalidrawVersions?: Record<string, string>;
  rootKey?: string;
  files?: string[];
  zoomedDir?: string | null;
  rootLabel?: string;
  editorHandleRef?: React.MutableRefObject<MarkdownEditorHandle | null>;
}

interface PaletteSession {
  mode: QuickCommandMode;
  docVersion: number;
  externalReloadCount: number;
  docMutationCount: number;
  filePath: string;
  from: number;
  to: number;
  expectedSlice: string;
  query: string;
  activeIndex: number;
  anchorCoords: AnchorCoords;
}

interface LinkPickerSession {
  mode: QuickCommandMode;
  docVersion: number;
  externalReloadCount: number;
  docMutationCount: number;
  sourceFilePath: string;
  from: number;
  to: number;
  expectedSlice: string;
  selectedText: string;
}

function readAiSelection(view: EditorView): AiSelection {
  const { from, to, empty } = view.state.selection.main;
  return { from, to, hasSelection: !empty };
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
  bulletThreadsEnabled = true,
  bulletThreadsHover = false,
  smoothCursorMode = 'off',
  cursorStyle = 'line',
  isCodeFont = false,
  lineWidth,
  focusMode,
  typewriterMode,
  desktopHelpers,
  quickCommandsEnabled = false,
  onRequestTemplateInsert,
  missingOnDisk = false,
  pendingJump,
  onJumpHandled,
  onDocSearchMatchesChange,
  onChange,
  onSave,
  onStatsChange,
  onOpenWikiLink,
  onOpenMarkdownLink,
  onOpenExcalidrawPath,
  onValidateLinkTarget,
  onOpenImage,
  onImageError,
  onUnauthorized,
  onUploadAsset,
  onFocusChange,
  onQuickOverlayOpenChange,
  onDocMutation,
  aiPromptOpen = false,
  onAiSelectionChange,
  onRequestNewSketchInsert,
  onRequestExistingSketchInsert,
  excalidrawVersions,
  rootKey = 'default',
  files = [],
  zoomedDir = null,
  rootLabel = translate('workspace.mainFolder'),
  editorHandleRef,
}: MarkdownEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const { language, t } = useI18n();
  const languageCompartmentRef = useRef(new Compartment());
  const editorLanguageExtensions = [
    placeholder(mode === 'markdown' ? t('markdownEditor.startWriting') : ''),
    EditorView.contentAttributes.of({
      lang: '',
      'aria-label': t(mode === 'markdown'
        ? 'markdownEditor.markdownEditor'
        : readOnly ? 'markdownEditor.textViewerReadingMode' : 'markdownEditor.textEditor'),
    }),
  ];
  const focusCompartmentRef = useRef<Compartment>(new Compartment());
  const typewriterCompartmentRef = useRef<Compartment>(new Compartment());
  const desktopHelpersCompartmentRef = useRef<Compartment>(new Compartment());
  const bulletThreadsCompartmentRef = useRef(new Compartment());
  const smoothCursorCompartmentRef = useRef(new Compartment());
  const smoothCursorModeRef = useRef<SmoothCursorMode>(smoothCursorMode);
  smoothCursorModeRef.current = smoothCursorMode;
  const cursorStyleRef = useRef<CursorStyle>(cursorStyle);
  cursorStyleRef.current = cursorStyle;
  const uploadSeqRef = useRef(0);
  const lastShiftPasteAtRef = useRef(0);
  const externalReloadCountRef = useRef(0);
  const docMutationCountRef = useRef(0);
  const userPlacedCursorRef = useRef(false);
  const suppressedDigitRef = useRef<{ char: string; expiresAt: number } | null>(null);

  const [paletteSession, setPaletteSession] = useState<PaletteSession | null>(null);
  const [linkPickerSession, setLinkPickerSession] = useState<LinkPickerSession | null>(null);
  const paletteSessionRef = useRef<PaletteSession | null>(null);
  const linkPickerSessionRef = useRef<LinkPickerSession | null>(null);

  const setPaletteSessionSync = useCallback(
    (
      next:
        | PaletteSession
        | null
        | ((prev: PaletteSession | null) => PaletteSession | null),
    ) => {
      const resolved = typeof next === 'function' ? next(paletteSessionRef.current) : next;
      paletteSessionRef.current = resolved;
      setPaletteSession(resolved);
    },
    [],
  );

  const setLinkPickerSessionSync = useCallback((next: LinkPickerSession | null) => {
    linkPickerSessionRef.current = next;
    setLinkPickerSession(next);
  }, []);

  const docVersionRef = useRef(docVersion);
  const filePathRef = useRef(filePath);
  const rootKeyRef = useRef(rootKey);
  rootKeyRef.current = rootKey;
  const knownFilesRef = useRef(files);
  knownFilesRef.current = files;
  const onOpenExcalidrawPathRef = useRef(onOpenExcalidrawPath);
  onOpenExcalidrawPathRef.current = onOpenExcalidrawPath;
  const isDraftRef = useRef(isDraft);
  const inboxDirRef = useRef(inboxDir);
  const modeRef = useRef(mode);
  const readOnlyRef = useRef(readOnly);
  const desktopHelpersRef = useRef(desktopHelpers);
  const quickCommandsEnabledRef = useRef(quickCommandsEnabled);
  const onRequestTemplateInsertRef = useRef(onRequestTemplateInsert);
  const missingOnDiskRef = useRef(missingOnDisk);
  const filesRef = useRef(files);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onStatsChangeRef = useRef(onStatsChange);
  const onOpenWikiLinkRef = useRef(onOpenWikiLink);
  const onOpenMarkdownLinkRef = useRef(onOpenMarkdownLink);
  const onValidateLinkTargetRef = useRef(onValidateLinkTarget);
  const onOpenImageRef = useRef(onOpenImage);
  const onImageErrorRef = useRef(onImageError);
  const onUnauthorizedRef = useRef(onUnauthorized);
  const onUploadAssetRef = useRef(onUploadAsset);
  const onFocusChangeRef = useRef(onFocusChange);
  const onQuickOverlayOpenChangeRef = useRef(onQuickOverlayOpenChange);
  const onDocMutationRef = useRef(onDocMutation);
  const aiPromptOpenRef = useRef(aiPromptOpen);
  const onAiSelectionChangeRef = useRef(onAiSelectionChange);
  const onRequestNewSketchInsertRef = useRef(onRequestNewSketchInsert);
  const onRequestExistingSketchInsertRef = useRef(onRequestExistingSketchInsert);
  const onJumpHandledRef = useRef(onJumpHandled);
  const onDocSearchMatchesChangeRef = useRef(onDocSearchMatchesChange);

  docVersionRef.current = docVersion;
  filePathRef.current = filePath;
  isDraftRef.current = isDraft;
  inboxDirRef.current = inboxDir;
  modeRef.current = mode;
  readOnlyRef.current = readOnly;
  desktopHelpersRef.current = desktopHelpers;
  quickCommandsEnabledRef.current = quickCommandsEnabled;
  onRequestTemplateInsertRef.current = onRequestTemplateInsert;
  missingOnDiskRef.current = missingOnDisk;
  filesRef.current = files;
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onStatsChangeRef.current = onStatsChange;
  onOpenWikiLinkRef.current = onOpenWikiLink;
  onOpenMarkdownLinkRef.current = onOpenMarkdownLink;
  onValidateLinkTargetRef.current = onValidateLinkTarget;
  onOpenImageRef.current = onOpenImage;
  onImageErrorRef.current = onImageError;
  onUnauthorizedRef.current = onUnauthorized;
  onUploadAssetRef.current = onUploadAsset;
  onFocusChangeRef.current = onFocusChange;
  onQuickOverlayOpenChangeRef.current = onQuickOverlayOpenChange;
  onDocMutationRef.current = onDocMutation;
  aiPromptOpenRef.current = aiPromptOpen;
  onAiSelectionChangeRef.current = onAiSelectionChange;
  onRequestNewSketchInsertRef.current = onRequestNewSketchInsert;
  onRequestExistingSketchInsertRef.current = onRequestExistingSketchInsert;
  onJumpHandledRef.current = onJumpHandled;
  onDocSearchMatchesChangeRef.current = onDocSearchMatchesChange;

  const getCoordsForPos = useCallback((view: EditorView, pos: number): AnchorCoords => {
    try {
      const coords = view.coordsAtPos(pos);
      if (coords) {
        return { left: coords.left, top: coords.top, bottom: coords.bottom };
      }
    } catch {
      // Ignore unmeasured layout
    }
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      return { left: rect.left + 48, top: rect.top + 48, bottom: rect.top + 70 };
    }
    return { left: 100, top: 100, bottom: 122 };
  }, []);

  const isQuickSessionValid = useCallback(
    (session: {
      docVersion: number;
      externalReloadCount: number;
      docMutationCount: number;
      filePath: string;
      from: number;
      to: number;
      expectedSlice: string;
    }): boolean => {
      const view = viewRef.current;
      if (!view || !view.dom.isConnected) return false;
      if (docVersionRef.current !== session.docVersion) return false;
      if (externalReloadCountRef.current !== session.externalReloadCount) return false;
      if (docMutationCountRef.current !== session.docMutationCount) return false;
      if (filePathRef.current !== session.filePath) return false;
      if (
        !quickCommandsEnabledRef.current ||
        missingOnDiskRef.current ||
        modeRef.current !== 'markdown' ||
        readOnlyRef.current
      ) {
        return false;
      }
      if (session.from < 0 || session.to > view.state.doc.length || session.from > session.to) {
        return false;
      }
      return view.state.doc.sliceString(session.from, session.to) === session.expectedSlice;
    },
    [],
  );

  const captureTemplateInsertion = useCallback((session?: PaletteSession): TemplateInsertion | null => {
    const view = viewRef.current;
    if (!view || !onRequestTemplateInsertRef.current) return null;
    const { from, to } = session ?? view.state.selection.main;
    const doc = view.state.doc;
    const path = filePathRef.current;
    const version = docVersionRef.current;
    const reloadCount = externalReloadCountRef.current;
    const mutationCount = docMutationCountRef.current;
    const title = isDraftRef.current ? '' : path;

    return (template) => {
      if (
        viewRef.current !== view ||
        !view.dom.isConnected ||
        !onRequestTemplateInsertRef.current ||
        filePathRef.current !== path ||
        docVersionRef.current !== version ||
        externalReloadCountRef.current !== reloadCount ||
        docMutationCountRef.current !== mutationCount ||
        view.state.doc !== doc ||
        readOnlyRef.current ||
        missingOnDiskRef.current
      ) {
        return false;
      }
      const edit = buildTemplateInsertion(
        doc.toString(), from, to, template, title, new Date(), session?.mode === 'at',
      );
      view.dispatch({
        ...edit,
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      });
      view.focus();
      return true;
    };
  }, []);

  const executeQuickCommand = useCallback(
    (commandId: QuickCommandId) => {
      const session = paletteSessionRef.current;
      if (!session) return;

      if (!isQuickSessionValid(session)) {
        setPaletteSessionSync(null);
        return;
      }

      const view = viewRef.current!;
      if (commandId === 'insertTemplate') {
        const insert = captureTemplateInsertion(session);
        setPaletteSessionSync(null);
        if (insert) onRequestTemplateInsertRef.current?.(insert);
        return;
      }
      if (commandId === 'link') {
        const selectedText =
          session.mode === 'shortcut' ? view.state.doc.sliceString(session.from, session.to) : '';
        setPaletteSessionSync(null);
        setLinkPickerSessionSync({
          mode: session.mode,
          docVersion: session.docVersion,
          externalReloadCount: session.externalReloadCount,
          docMutationCount: session.docMutationCount,
          sourceFilePath: session.filePath,
          from: session.from,
          to: session.to,
          expectedSlice: session.expectedSlice,
          selectedText,
        });
        return;
      }

      if (commandId === 'newSketch' || commandId === 'existingSketch') {
        const selectedText =
          session.mode === 'shortcut' ? view.state.doc.sliceString(session.from, session.to) : '';
        const ctx: SketchInsertContext = {
          mode: session.mode,
          docVersion: session.docVersion,
          externalReloadCount: session.externalReloadCount,
          docMutationCount: session.docMutationCount,
          sourceFilePath: session.filePath,
          from: session.from,
          to: session.to,
          expectedSlice: session.expectedSlice,
          selectedText,
        };
        setPaletteSessionSync(null);
        if (commandId === 'newSketch') {
          onRequestNewSketchInsertRef.current?.(ctx);
        } else {
          onRequestExistingSketchInsertRef.current?.(ctx);
        }
        return;
      }

      const docStr = view.state.doc.toString();
      const edit = applyQuickCommandToDoc(
        docStr,
        session.from,
        session.to,
        commandId,
        session.mode,
      );
      setPaletteSessionSync(null);
      if (!edit) return;

      view.dispatch({
        changes: { from: edit.from, to: edit.to, insert: edit.insert },
        selection: { anchor: edit.selectionFrom, head: edit.selectionTo },
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      });
      view.focus();
    },
    [captureTemplateInsertion, isQuickSessionValid, setLinkPickerSessionSync, setPaletteSessionSync],
  );

  const handleClosePalette = useCallback(() => {
    setPaletteSessionSync(null);
    requestAnimationFrame(() => {
      const view = viewRef.current;
      if (view && view.dom.isConnected) {
        view.focus();
      }
    });
  }, [setPaletteSessionSync]);

  const handleSelectLinkTarget = useCallback(
    async (targetFilePath: string) => {
      const session = linkPickerSessionRef.current;
      setLinkPickerSessionSync(null);
      if (!session) return;

      const checkSession = (): boolean =>
        isQuickSessionValid({
          docVersion: session.docVersion,
          externalReloadCount: session.externalReloadCount,
          docMutationCount: session.docMutationCount,
          filePath: session.sourceFilePath,
          from: session.from,
          to: session.to,
          expectedSlice: session.expectedSlice,
        });

      if (!checkSession() || !filesRef.current.includes(targetFilePath)) {
        requestAnimationFrame(() => viewRef.current?.focus());
        return;
      }

      if (onValidateLinkTargetRef.current) {
        const targetValid = await onValidateLinkTargetRef.current(
          session.sourceFilePath,
          targetFilePath,
        );
        if (!targetValid) {
          requestAnimationFrame(() => viewRef.current?.focus());
          return;
        }
      }

      // Re-read the latest mapped session if position was updated during async validation,
      // or verify original session still matches without unmapped mutations.
      if (!checkSession() || !filesRef.current.includes(targetFilePath)) {
        requestAnimationFrame(() => viewRef.current?.focus());
        return;
      }

      const view = viewRef.current!;
      const linkMarkdown = buildMarkdownDocumentLink(
        session.sourceFilePath,
        targetFilePath,
        session.selectedText,
      );
      view.dispatch({
        changes: { from: session.from, to: session.to, insert: linkMarkdown },
        selection: { anchor: session.from + linkMarkdown.length },
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      });
      view.focus();
    },
    [isQuickSessionValid, setLinkPickerSessionSync],
  );

  const handleCancelLinkPicker = useCallback(() => {
    setLinkPickerSessionSync(null);
    requestAnimationFrame(() => {
      const view = viewRef.current;
      if (view && view.dom.isConnected) {
        view.focus();
      }
    });
  }, [setLinkPickerSessionSync]);

  // Close active quick command overlays when document, file, mode, missing status, or desktop eligibility changes
  useEffect(() => {
    setPaletteSessionSync(null);
    setLinkPickerSessionSync(null);
  }, [
    docVersion,
    filePath,
    mode,
    readOnly,
    quickCommandsEnabled,
    missingOnDisk,
    setLinkPickerSessionSync,
    setPaletteSessionSync,
  ]);

  // Notify parent (e.g. Focus mode Escape guard) whenever palette or link picker is open
  useEffect(() => {
    onQuickOverlayOpenChangeRef.current?.(Boolean(paletteSession || linkPickerSession));
  }, [paletteSession, linkPickerSession]);

  // Capture-phase keyboard shortcuts for Cmd/Ctrl+J and active '@'-mode navigation
  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (!e.repeat) {
        suppressedDigitRef.current = null;
      }

      if (
        !quickCommandsEnabledRef.current ||
        missingOnDiskRef.current ||
        modeRef.current !== 'markdown' ||
        readOnlyRef.current
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'j') {
        if (linkPickerSessionRef.current) return;
        const view = viewRef.current;
        const container = containerRef.current;
        if (!view || !container) return;
        const activeEl = document.activeElement;
        const editorHasFocus =
          view.hasFocus || (activeEl ? container.contains(activeEl) : false);
        if (!editorHasFocus && !paletteSessionRef.current) return;

        e.preventDefault();
        e.stopPropagation();

        const sel = view.state.selection.main;
        const from = sel.from;
        const to = sel.to;
        const expectedSlice = view.state.doc.sliceString(from, to);
        const anchorCoords = getCoordsForPos(view, from);

        setPaletteSessionSync({
          mode: 'shortcut',
          docVersion: docVersionRef.current,
          externalReloadCount: externalReloadCountRef.current,
          docMutationCount: docMutationCountRef.current,
          filePath: filePathRef.current,
          from,
          to,
          expectedSlice,
          query: '',
          activeIndex: 0,
          anchorCoords,
        });
        return;
      }

      const session = paletteSessionRef.current;
      if (!session || session.mode !== 'at') return;

      const commands = filterQuickCommands(session.query, {
        includeSketches: quickCommandsEnabledRef.current,
        includeTemplates: Boolean(onRequestTemplateInsertRef.current),
      });

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPaletteSessionSync(null);
        return;
      }

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        if (commands.length > 0) {
          setPaletteSessionSync((prev) =>
            prev
              ? { ...prev, activeIndex: (prev.activeIndex + 1) % commands.length }
              : prev,
          );
        }
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (commands.length > 0) {
          setPaletteSessionSync((prev) =>
            prev
              ? {
                  ...prev,
                  activeIndex: (prev.activeIndex - 1 + commands.length) % commands.length,
                }
              : prev,
          );
        }
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (commands.length > 0) {
          const idx = Math.max(0, Math.min(session.activeIndex, commands.length - 1));
          executeQuickCommand(commands[idx].id);
        }
        return;
      }

      if (
        session.query === '' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        /^[0-9]$/.test(e.key)
      ) {
        const match = commandForShortcut(e.key);
        if (match) {
          suppressedDigitRef.current = { char: e.key, expiresAt: performance.now() + 150 };
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          executeQuickCommand(match.id);
        }
      }
    };

    const onWindowKeyPress = (e: KeyboardEvent) => {
      const suppressed = suppressedDigitRef.current;
      if (!suppressed) return;
      if (performance.now() > suppressed.expiresAt) {
        suppressedDigitRef.current = null;
        return;
      }
      if (e.key === suppressed.char) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };

    const onWindowBeforeInput = (e: InputEvent) => {
      const suppressed = suppressedDigitRef.current;
      if (!suppressed) return;
      if (performance.now() > suppressed.expiresAt) {
        suppressedDigitRef.current = null;
        return;
      }
      if (e.data === suppressed.char) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        suppressedDigitRef.current = null;
      }
    };

    const onWindowTextInput = (e: Event) => {
      const suppressed = suppressedDigitRef.current;
      if (!suppressed) return;
      if (performance.now() > suppressed.expiresAt) {
        suppressedDigitRef.current = null;
        return;
      }
      const data = (e as { data?: string }).data;
      if (data === suppressed.char) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    };

    const onWindowKeyUp = (e: KeyboardEvent) => {
      const suppressed = suppressedDigitRef.current;
      if (suppressed && e.key === suppressed.char) {
        suppressedDigitRef.current = null;
      }
    };

    window.addEventListener('keydown', onWindowKeyDown, true);
    window.addEventListener('keypress', onWindowKeyPress, true);
    window.addEventListener('beforeinput', onWindowBeforeInput, true);
    window.addEventListener('textInput', onWindowTextInput, true);
    window.addEventListener('keyup', onWindowKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onWindowKeyDown, true);
      window.removeEventListener('keypress', onWindowKeyPress, true);
      window.removeEventListener('beforeinput', onWindowBeforeInput, true);
      window.removeEventListener('textInput', onWindowTextInput, true);
      window.removeEventListener('keyup', onWindowKeyUp, true);
    };
  }, [executeQuickCommand, getCoordsForPos, setPaletteSessionSync]);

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
        translate('markdownEditor.reconnectToUploadTheImage'),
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
            translate('markdownEditor.reconnectToUploadTheImage'),
          );
          return;
        }

        removePendingPlaceholders(view, [token]);
        onImageErrorRef.current?.(
          translateError(err, translate('markdownEditor.couldNotUploadTheImage')),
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
        languageCompartmentRef.current.of(editorLanguageExtensions),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of(
          isMarkdown
            ? {
                spellcheck: 'true',
                autocorrect: 'on',
                autocapitalize: 'sentences',
              }
            : {
                spellcheck: !readOnly && !isCodeFont ? 'true' : 'false',
                autocorrect: 'off',
                autocapitalize: 'off',
              },
        ),
        editorTheme,
        smoothCursorCompartmentRef.current.of(
          createSmoothCursorExtension(smoothCursorModeRef.current, cursorStyleRef.current),
        ),
        aiSelectionIndicator,
        ...(isMarkdown
          ? [
              createLivePreviewExtension({
                getFilePath: () => filePathRef.current,
                getRootKey: () => rootKeyRef.current,
                getKnownFiles: () => knownFilesRef.current,
                onOpenWikiLink: (target) => onOpenWikiLinkRef.current?.(target),
                onOpenMarkdownLink: (href) => onOpenMarkdownLinkRef.current?.(href),
                onOpenExcalidrawPath: (resolvedPath) => onOpenExcalidrawPathRef.current?.(resolvedPath),
                canOpenMarkdownLink: () => Boolean(onOpenMarkdownLinkRef.current),
                onOpenImage: (src, alt) => onOpenImageRef.current?.(src, alt),
              }),
              createImagePlaceholderExtension(),
              createRichCopyExtension(),
            ]
          : []),
        bulletThreadsCompartmentRef.current.of(createBulletThreadsExtension(
          isMarkdown && bulletThreadsEnabled,
          bulletThreadsHover && !readOnly,
        )),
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
          if (isExternalSync) {
            externalReloadCountRef.current += 1;
            if (paletteSessionRef.current) setPaletteSessionSync(null);
            if (linkPickerSessionRef.current) setLinkPickerSessionSync(null);
          }
          if (update.docChanged) {
            docMutationCountRef.current += 1;
            onDocMutationRef.current?.();
          }
          if (update.selectionSet && !isExternalSync) {
            userPlacedCursorRef.current = true;
          }
          if (aiPromptOpenRef.current && update.selectionSet && !isExternalSync && !update.docChanged) {
            onAiSelectionChangeRef.current?.(readAiSelection(update.view));
          }
          if (update.docChanged && !isExternalSync) {
            const docStr = update.state.doc.toString();
            onChangeRef.current(docStr);

            if (linkPickerSessionRef.current) {
              const curLink = linkPickerSessionRef.current;
              const mapped = remapQuickSessionRange(
                update.changes,
                docStr,
                curLink.from,
                curLink.to,
                curLink.expectedSlice,
              );
              if (!mapped) {
                setLinkPickerSessionSync(null);
              } else {
                setLinkPickerSessionSync({
                  ...curLink,
                  from: mapped.from,
                  to: mapped.to,
                  docMutationCount: docMutationCountRef.current,
                });
              }
            }

            const sel = update.state.selection.main;
            const activePalette = paletteSessionRef.current;
            if (activePalette && activePalette.mode === 'shortcut') {
              const mapped = remapQuickSessionRange(
                update.changes,
                docStr,
                activePalette.from,
                activePalette.to,
                activePalette.expectedSlice,
              );
              if (!mapped) {
                setPaletteSessionSync(null);
              } else {
                setPaletteSessionSync({
                  ...activePalette,
                  from: mapped.from,
                  to: mapped.to,
                  docMutationCount: docMutationCountRef.current,
                });
              }
            } else if (activePalette && activePalette.mode === 'at') {
              if (!sel.empty) {
                setPaletteSessionSync(null);
              } else {
                const filter = extractAtFilter(docStr, activePalette.from, sel.head);
                if (
                  !filter.active ||
                  filterQuickCommands(filter.query, {
                    includeSketches: quickCommandsEnabledRef.current,
                    includeTemplates: Boolean(onRequestTemplateInsertRef.current),
                  }).length === 0
                ) {
                  setPaletteSessionSync(null);
                } else {
                  setPaletteSessionSync((prev) =>
                    prev && prev.mode === 'at'
                      ? {
                          ...prev,
                          to: sel.head,
                          expectedSlice: docStr.slice(prev.from, sel.head),
                          docMutationCount: docMutationCountRef.current,
                          query: filter.query,
                          activeIndex: prev.query !== filter.query ? 0 : prev.activeIndex,
                        }
                      : prev,
                  );
                }
              }
            } else if (
              !activePalette &&
              !linkPickerSessionRef.current &&
              quickCommandsEnabledRef.current &&
              !missingOnDiskRef.current &&
              modeRef.current === 'markdown' &&
              !readOnlyRef.current &&
              !update.transactions.some(
                (transaction) => transaction.isUserEvent('undo') || transaction.isUserEvent('redo'),
              )
            ) {
              let changeCount = 0;
              let insertedAtPos: number | null = null;
              update.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
                changeCount++;
                if (fromA === toA && inserted.toString() === '@') {
                  insertedAtPos = fromB;
                }
              });
              if (
                changeCount === 1 &&
                insertedAtPos !== null &&
                sel.empty &&
                sel.head === insertedAtPos + 1 &&
                canTriggerAtQuickCommand(docStr, insertedAtPos)
              ) {
                const atPos = insertedAtPos;
                const initialCoords = getCoordsForPos(update.view, atPos);
                setPaletteSessionSync({
                  mode: 'at',
                  docVersion: docVersionRef.current,
                  externalReloadCount: externalReloadCountRef.current,
                  docMutationCount: docMutationCountRef.current,
                  filePath: filePathRef.current,
                  from: atPos,
                  to: atPos + 1,
                  expectedSlice: '@',
                  query: '',
                  activeIndex: 0,
                  anchorCoords: initialCoords,
                });
                requestAnimationFrame(() => {
                  const curView = viewRef.current;
                  const curSession = paletteSessionRef.current;
                  if (
                    !curView ||
                    !curView.dom.isConnected ||
                    !curSession ||
                    curSession.mode !== 'at' ||
                    curSession.from !== atPos
                  ) {
                    return;
                  }
                  const refined = getCoordsForPos(curView, atPos);
                  setPaletteSessionSync((prev) =>
                    prev && prev.mode === 'at' && prev.from === atPos
                      ? { ...prev, anchorCoords: refined }
                      : prev,
                  );
                });
              }
            }
          } else if (update.selectionSet && !isExternalSync) {
            const activePalette = paletteSessionRef.current;
            if (activePalette && activePalette.mode === 'at') {
              const sel = update.state.selection.main;
              if (!sel.empty || sel.head < activePalette.from + 1 || sel.head > activePalette.to) {
                setPaletteSessionSync(null);
              }
            }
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
        getDocMutationCount: () => docMutationCountRef.current,
        getAiSelection: () => {
          const v = viewRef.current;
          return v ? readAiSelection(v) : null;
        },
        getAiContext: () => {
          const v = viewRef.current;
          if (!v) return null;
          const active = document.activeElement;
          if (
            active instanceof HTMLElement &&
            v.dom.contains(active) &&
            active !== v.contentDOM
          ) {
            active.blur();
          }
          const sel = v.state.selection.main;
          return {
            content: v.state.doc.toString(),
            selectionFrom: sel.from,
            selectionTo: sel.to,
            selectionText: sel.from === sel.to ? '' : v.state.doc.sliceString(sel.from, sel.to),
            docMutationCount: docMutationCountRef.current,
          };
        },
        applyAiInsert: (text: string) => {
          const v = viewRef.current;
          if (!v || readOnlyRef.current || !text) return false;
          const active = document.activeElement;
          if (
            active instanceof HTMLElement &&
            v.dom.contains(active) &&
            active !== v.contentDOM
          ) {
            active.blur();
          }
          const docLen = v.state.doc.length;
          const sel = v.state.selection.main;
          const useCursor = userPlacedCursorRef.current && sel.head >= 0 && sel.head <= docLen;
          const insertPos = useCursor ? sel.head : docLen;
          const prefix =
            !useCursor && docLen > 0 && !v.state.doc.sliceString(docLen - 1, docLen).endsWith('\n')
              ? '\n\n'
              : '';
          const inserted = `${prefix}${text}`;
          v.dispatch({
            changes: { from: insertPos, to: insertPos, insert: inserted },
            selection: { anchor: insertPos + inserted.length },
            annotations: isolateHistory.of('full'),
          });
          v.focus();
          return true;
        },
        applyAiReplace: ({ from, to, expectedText, nextText, expectedMutationCount }) => {
          const v = viewRef.current;
          if (!v || readOnlyRef.current) return false;
          if (docMutationCountRef.current !== expectedMutationCount) return false;
          if (from < 0 || to > v.state.doc.length || from > to) return false;
          if (v.state.doc.sliceString(from, to) !== expectedText) return false;
          v.dispatch({
            changes: { from, to, insert: nextText },
            selection: { anchor: from, head: from + nextText.length },
            annotations: isolateHistory.of('full'),
          });
          v.focus();
          return true;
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
        hasPendingImageUploads: () =>
          Boolean(viewRef.current?.state.field(uploadPlaceholderField, false)?.size),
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
        captureSketchInsertContext: () => {
          const v = viewRef.current;
          if (!v || !v.dom.isConnected) return null;
          if (missingOnDiskRef.current || modeRef.current !== 'markdown' || readOnlyRef.current) {
            return null;
          }
          const sel = v.state.selection.main;
          return {
            mode: 'shortcut',
            docVersion: docVersionRef.current,
            externalReloadCount: externalReloadCountRef.current,
            docMutationCount: docMutationCountRef.current,
            sourceFilePath: filePathRef.current,
            from: sel.from,
            to: sel.to,
            expectedSlice: v.state.doc.sliceString(sel.from, sel.to),
            selectedText: v.state.doc.sliceString(sel.from, sel.to),
          };
        },
        insertSketchLink: ({ targetPath, context }) => {
          const v = viewRef.current;
          if (!v || !v.dom.isConnected) return false;
          if (missingOnDiskRef.current || modeRef.current !== 'markdown' || readOnlyRef.current) {
            return false;
          }
          let from = v.state.selection.main.from;
          let to = v.state.selection.main.to;
          let selectedText = '';
          let sourcePath = filePathRef.current;

          if (context) {
            sourcePath = context.sourceFilePath;
            if (filePathRef.current !== context.sourceFilePath) {
              return false;
            }
            const validSession =
              docVersionRef.current === context.docVersion &&
              externalReloadCountRef.current === context.externalReloadCount &&
              docMutationCountRef.current === context.docMutationCount &&
              context.from >= 0 &&
              context.to <= v.state.doc.length &&
              context.from <= context.to &&
              v.state.doc.sliceString(context.from, context.to) === context.expectedSlice;
            if (validSession) {
              from = context.from;
              to = context.to;
              selectedText = context.selectedText;
            } else {
              from = v.state.selection.main.from;
              to = v.state.selection.main.to;
              selectedText = '';
            }
          }

          const linkMarkdown = buildMarkdownSketchEmbedLink(sourcePath, targetPath, selectedText);
          v.dispatch({
            changes: { from, to, insert: linkMarkdown },
            selection: { anchor: from + linkMarkdown.length },
            annotations: isolateHistory.of('full'),
            scrollIntoView: true,
          });
          v.focus();
          return true;
        },
        captureTemplateInsertion,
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
              annotations: suppressCursorTransitionAnnotation.of(true),
            });
          }
          if (typeof saved.scrollTop === 'number') {
            v.scrollDOM.scrollTop = saved.scrollTop;
          }
        },
      };
    }

    return () => {
      userPlacedCursorRef.current = false;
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

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: [
        languageCompartmentRef.current.reconfigure(editorLanguageExtensions),
        setEditorLanguage.of(language),
      ],
    });
    // Language changes update labels without rebuilding editor history or selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, mode, readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setAiPromptOpenEffect.of(aiPromptOpen) });
    if (aiPromptOpen) {
      onAiSelectionChangeRef.current?.(readAiSelection(view));
    }
  }, [aiPromptOpen, docVersion]);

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

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: bulletThreadsCompartmentRef.current.reconfigure(createBulletThreadsExtension(
        mode === 'markdown' && bulletThreadsEnabled,
        bulletThreadsHover && !readOnly,
      )),
    });
  }, [mode, readOnly, bulletThreadsEnabled, bulletThreadsHover]);

  // Dynamically reconfigure smooth cursor & cursor style without recreating EditorView
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: smoothCursorCompartmentRef.current.reconfigure(
        createSmoothCursorExtension(smoothCursorMode, cursorStyle),
      ),
    });
  }, [smoothCursorMode, cursorStyle]);

  // Execute pending scroll-to-line jump after opening a content-search hit
  useEffect(() => {
    if (!pendingJump) return;
    const view = viewRef.current;
    if (!view) return;
    const rafId = requestAnimationFrame(() => {
      if (!view.dom.isConnected) return;
      view.dispatch({
        ...computeJumpToLineTransaction(view.state, pendingJump.line, pendingJump.query),
        annotations: suppressCursorTransitionAnnotation.of(true),
      });
      onJumpHandledRef.current?.();
    });
    return () => cancelAnimationFrame(rafId);
  }, [docVersion, pendingJump]);

  // Update Live Preview cache-busting versions when an .excalidraw.svg is saved
  useEffect(() => {
    const view = viewRef.current;
    if (!view || modeRef.current !== 'markdown') return;
    view.dispatch({
      effects: setExcalidrawVersionsEffect.of(excalidrawVersions ?? {}),
    });
  }, [excalidrawVersions, docVersion]);

  const paletteCommands = useMemo(
    () =>
      paletteSession
        ? filterQuickCommands(paletteSession.query, {
            includeSketches: quickCommandsEnabled,
            includeTemplates: Boolean(onRequestTemplateInsert),
          })
        : [],
    [paletteSession, quickCommandsEnabled, onRequestTemplateInsert],
  );

  return (
    <>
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

      {paletteSession && (
        <QuickCommandPalette
          mode={paletteSession.mode}
          anchorCoords={paletteSession.anchorCoords}
          query={paletteSession.query}
          onQueryChange={(nextQuery) => {
            setPaletteSessionSync((prev) =>
              prev && prev.mode === 'shortcut' ? { ...prev, query: nextQuery } : prev,
            );
          }}
          commands={paletteCommands}
          activeIndex={paletteSession.activeIndex}
          onActiveIndexChange={(nextIndex) => {
            setPaletteSessionSync((prev) => (prev ? { ...prev, activeIndex: nextIndex } : prev));
          }}
          onSelect={executeQuickCommand}
          onDigitShortcutTriggered={(digit) => {
            suppressedDigitRef.current = { char: digit, expiresAt: performance.now() + 150 };
          }}
          onClose={handleClosePalette}
        />
      )}

      {linkPickerSession && (
        <DocumentLinkPickerModal
          files={files}
          sourceFilePath={linkPickerSession.sourceFilePath}
          zoomedDir={zoomedDir}
          rootLabel={rootLabel}
          selectedText={linkPickerSession.selectedText}
          onSelect={handleSelectLinkTarget}
          onCancel={handleCancelLinkPicker}
        />
      )}
    </>
  );
}
