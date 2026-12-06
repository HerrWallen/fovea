import { getActiveLanguage, translate, translateError } from '../i18n/translations';
import {
  KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowsInSimple,
  ArrowsOutSimple,
  Brain,
  Check,
  Copy,
  PaperPlaneRight,
  Stop,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {
  type AiConfigResponse,
  getAiModels,
  streamAiChat,
} from '../api';
import {
  type AiPromptMode,
  type AiPromptScope,
  isAiProviderId,
  computeLineDiff,
  loadPreferredAiModel,
  MAX_AI_DOCUMENT_CHARS,
  savePreferredAiModel,
} from '../lib/ai';
import { parseSafeAiMarkdown, type SafeInlineNode } from '../lib/ai-markdown';
import {
  aiAnswerActions,
  aiPromptShortcutLabel,
  getAiPromptShortcutAction,
  isCompleteAiResponse,
  resolveAiModel,
  shouldRestoreAiPrompt,
  updateAiPromptScope,
  type AiSelection,
} from '../lib/ai-prompt';
import {
  isTauriDesktop,
  loadDesktopAiModelPreference,
  saveDesktopAiModelPreference,
  type DesktopAiModelsGroup,
  type DesktopAiProviderId,
} from '../lib/desktop';
import type { AiEditorContext } from './MarkdownEditor';

interface AiPromptBarProps {
  /** Unique key per open document/tab so switching documents clears memory & aborts active streams. */
  docKey: string;
  aiConfig: AiConfigResponse;
  readOnly: boolean;
  focusMode: boolean;
  openSignal: number;
  aiSelection: AiSelection;
  getEditorSelection: () => AiSelection | null;
  shouldIgnoreGlobalEscape?: () => boolean;
  onFocusEditor: () => void;
  docMutationVersion: number;
  getDocMutationCount: () => number;
  getEditorContext: () => AiEditorContext | null;
  onInsertAnswer: (text: string) => boolean;
  onReplaceTarget: (params: {
    from: number;
    to: number;
    expectedText: string;
    nextText: string;
    expectedMutationCount: number;
  }) => boolean;
  onOpenChange?: (open: boolean) => void;
  onShowToast?: (message: string) => void;
}

interface CapturedRequestSnapshot {
  docKey: string;
  mode: AiPromptMode;
  scope: AiPromptScope;
  from: number;
  to: number;
  expectedTargetText: string;
  expectedMutationCount: number;
}

function renderSafeInlineNodes(nodes: SafeInlineNode[], keyPrefix: string) {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return <span key={key}>{node.text}</span>;
      case 'strong':
        return <strong key={key}>{renderSafeInlineNodes(node.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderSafeInlineNodes(node.children, key)}</em>;
      case 'code':
        return (
          <code key={key} className="ai-inline-code">
            {node.text}
          </code>
        );
      case 'link':
        return (
          <a
            key={key}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer"
            className="ai-safe-link"
          >
            {node.label}
          </a>
        );
    }
  });
}

function SafeAiMarkdownView({ markdown }: { markdown: string }) {
  const blocks = useMemo(() => parseSafeAiMarkdown(markdown), [markdown]);
  return (
    <div className="ai-markdown-body">
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        switch (block.type) {
          case 'heading': {
            const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
            return <Tag key={key}>{renderSafeInlineNodes(block.children, key)}</Tag>;
          }
          case 'paragraph':
            return <p key={key}>{renderSafeInlineNodes(block.children, key)}</p>;
          case 'blockquote':
            return (
              <blockquote key={key}>{renderSafeInlineNodes(block.children, key)}</blockquote>
            );
          case 'codeblock':
            return (
              <pre key={key} className="ai-codeblock">
                <code>{block.text}</code>
              </pre>
            );
          case 'list':
            return block.ordered ? (
              <ol key={key}>
                {block.items.map((item, j) => (
                  <li key={`${key}-${j}`}>{renderSafeInlineNodes(item, `${key}-${j}`)}</li>
                ))}
              </ol>
            ) : (
              <ul key={key}>
                {block.items.map((item, j) => (
                  <li key={`${key}-${j}`}>{renderSafeInlineNodes(item, `${key}-${j}`)}</li>
                ))}
              </ul>
            );
          case 'hr':
            return <hr key={key} />;
        }
      })}
    </div>
  );
}

export function AiPromptBar({
  docKey,
  aiConfig,
  readOnly,
  focusMode,
  openSignal,
  aiSelection,
  getEditorSelection,
  shouldIgnoreGlobalEscape,
  onFocusEditor,
  docMutationVersion,
  getDocMutationCount,
  getEditorContext,
  onInsertAnswer,
  onReplaceTarget,
  onOpenChange,
  onShowToast,
}: AiPromptBarProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [selectedMode, setMode] = useState<AiPromptMode>('ask');
  const mode = readOnly ? 'ask' : selectedMode;
  const [scope, setScope] = useState<AiPromptScope>('document');
  const { hasSelection } = aiSelection;
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [responseComplete, setResponseComplete] = useState(false);
  const [abortedOrTruncated, setAbortedOrTruncated] = useState(false);
  const [truncatedReason, setTruncatedReason] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [targetInvalidated, setTargetInvalidated] = useState(false);
  const [appliedAnswer, setAppliedAnswer] = useState(false);
  const [copied, setCopied] = useState(false);

  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [loadedModels, setLoadedModels] = useState<{
    config: AiConfigResponse;
    groups: DesktopAiModelsGroup[];
  } | null>(null);
  const modelRequest = useRef(0);
  const [modelsLoading, setModelsLoading] = useState(false);
  const desktop = isTauriDesktop();
  const [selectedModel, setSelectedModel] = useState<{
    providerId: DesktopAiProviderId;
    model: string;
  } | null>(() => desktop ? loadDesktopAiModelPreference() : loadPreferredAiModel());

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef(0);
  const promptEditVersionRef = useRef(0);
  const lastSentPromptRef = useRef('');
  const appliedAnswerRef = useRef(false);
  const snapshotRef = useRef<CapturedRequestSnapshot | null>(null);
  const previousSelectionRef = useRef(aiSelection);
  const lastOpenSignalRef = useRef(openSignal);
  const streamBufRef = useRef('');
  const rafIdRef = useRef<number | null>(null);
  const isOpenRef = useRef(false);
  const justOpenedByShortcutRef = useRef(false);

  useLayoutEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);

  useLayoutEffect(() => {
    if (!isOpen) return;
    inputRef.current?.focus();
    justOpenedByShortcutRef.current = false;
  }, [isOpen]);

  useLayoutEffect(() => {
    const previous = previousSelectionRef.current;
    previousSelectionRef.current = aiSelection;
    if (isOpenRef.current) {
      setScope((current) => updateAiPromptScope(current, previous, aiSelection));
    }
  }, [aiSelection]);

  const resizePromptInput = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
  }, []);

  useLayoutEffect(() => {
    resizePromptInput();
  }, [isOpen, prompt, resizePromptInput]);

  useLayoutEffect(() => {
    const bar = inputRef.current?.parentElement;
    if (!bar) return;
    let width = bar.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === bar.clientWidth) return;
      width = bar.clientWidth;
      resizePromptInput();
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, [isOpen, resizePromptInput]);

  const cancelScheduledFlush = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const configuredProviders = useMemo(
    () => aiConfig.providers.filter((p) => p.configured && (desktop || isAiProviderId(p.id))),
    [aiConfig.providers, desktop],
  );

  useEffect(() => {
    if (
      selectedModel?.providerId === 'chatgpt' &&
      !configuredProviders.some((p) => p.id === 'chatgpt')
    ) {
      setSelectedModel(null);
    }
  }, [selectedModel, configuredProviders]);

  const effectiveGroups = useMemo<DesktopAiModelsGroup[]>(() => {
    const groups = loadedModels?.config === aiConfig ? loadedModels.groups : [];
    return configuredProviders.map((p) => groups.find((group) => group.providerId === p.id) ?? {
      providerId: p.id,
      label: p.label,
      models: p.fallbackModels,
      source: 'fallback',
    });
  }, [loadedModels, aiConfig, configuredProviders]);

  const activeSelection = useMemo(() => {
    const model = resolveAiModel(configuredProviders, selectedModel, desktop);
    if (model?.providerId === 'chatgpt' && !selectedModel) {
      const firstChatGptModel = effectiveGroups.find((group) => group.providerId === 'chatgpt')?.models[0];
      if (firstChatGptModel) return { ...model, model: firstChatGptModel };
    }
    return model;
  }, [configuredProviders, selectedModel, desktop, effectiveGroups]);

  const invalidateActiveRequest = useCallback(() => {
    const requestId = ++activeRequestIdRef.current;
    const controller = abortControllerRef.current;
    abortControllerRef.current = null;
    cancelScheduledFlush();
    controller?.abort();
    return requestId;
  }, [cancelScheduledFlush]);

  // Reset in-memory answer and abort any running request when switching document/tab
  useLayoutEffect(() => {
    invalidateActiveRequest();
    streamBufRef.current = '';
    lastSentPromptRef.current = '';
    appliedAnswerRef.current = false;
    setAppliedAnswer(false);
    setStreaming(false);
    setResponseComplete(false);
    setAnswer('');
    setErrorMsg(null);
    setAbortedOrTruncated(false);
    setTruncatedReason(null);
    setTargetInvalidated(false);
    setIsExpanded(false);
    setModelMenuOpen(false);
    snapshotRef.current = null;
  }, [docKey, invalidateActiveRequest]);

  // Pure mutation-count check (no blur, no doc.toString) so active table cells never lose focus
  useEffect(() => {
    const snap = snapshotRef.current;
    if (!snap) return;
    if (snap.docKey !== docKey) {
      setTargetInvalidated(true);
      return;
    }
    const currentMutation = getDocMutationCount();
    if (currentMutation !== snap.expectedMutationCount) {
      setTargetInvalidated(true);
    }
  }, [docMutationVersion, docKey, getDocMutationCount]);

  const loadModels = useCallback(async (refresh = false) => {
    const request = ++modelRequest.current;
    setModelsLoading(true);
    try {
      const res = await getAiModels(refresh);
      if (request === modelRequest.current) {
        setLoadedModels({ config: aiConfig, groups: res.providers });
      }
    } catch {
      // Fallback groups remain active.
    } finally {
      if (request === modelRequest.current) setModelsLoading(false);
    }
  }, [aiConfig]);

  useEffect(() => {
    if (!isOpen) return;
    void loadModels();
    return () => { ++modelRequest.current; };
  }, [isOpen, loadModels]);

  const openPill = useCallback((openedByShortcut = false) => {
    if (!activeSelection || isOpenRef.current) return;
    const selection = getEditorSelection() ?? aiSelection;
    previousSelectionRef.current = selection;
    isOpenRef.current = true;
    justOpenedByShortcutRef.current = openedByShortcut;
    setMode(selection.hasSelection && !readOnly ? 'edit' : 'ask');
    setScope(selection.hasSelection ? 'selection' : 'document');
    setIsOpen(true);
  }, [activeSelection, aiSelection, getEditorSelection, readOnly]);

  const cancelRequest = useCallback(() => {
    const wasStreaming = abortControllerRef.current !== null;
    invalidateActiveRequest();
    if (wasStreaming) {
      setAnswer(streamBufRef.current);
      setStreaming(false);
      setResponseComplete(false);
      setAbortedOrTruncated(true);
      setTruncatedReason(translate('aiPromptBar.theResponseWasInterruptedAndCan'));
    }
  }, [invalidateActiveRequest]);

  const closePill = useCallback(() => {
    if (!isOpenRef.current) return;
    isOpenRef.current = false;
    justOpenedByShortcutRef.current = false;
    cancelRequest();
    setPrompt('');
    setModelMenuOpen(false);
    setIsOpen(false);
    onFocusEditor();
  }, [cancelRequest, onFocusEditor]);

  // External shortcut signal (Cmd/Ctrl+.)
  useLayoutEffect(() => {
    if (openSignal === lastOpenSignalRef.current) return;
    lastOpenSignalRef.current = openSignal;
    if (isOpenRef.current) closePill();
    else openPill(true);
  }, [openSignal, openPill, closePill]);

  // Cleanup on unmount
  useLayoutEffect(() => {
    return () => {
      invalidateActiveRequest();
      onOpenChange?.(false);
    };
  }, [invalidateActiveRequest, onOpenChange]);

  const handleSelectModel = (providerId: DesktopAiProviderId, model: string) => {
    if (desktop) {
      saveDesktopAiModelPreference({ providerId, model });
    } else if (isAiProviderId(providerId)) {
      savePreferredAiModel({ providerId, model });
    } else {
      return;
    }
    setSelectedModel({ providerId, model });
    setModelMenuOpen(false);
  };

  const handleSend = useCallback(async (promptText = prompt) => {
    if (!isOpenRef.current || abortControllerRef.current || !activeSelection) return;
    const trimmedPrompt = promptText.trim();
    if (!trimmedPrompt) return;
    lastSentPromptRef.current = promptText;
    if (activeSelection.providerId === 'chatgpt') {
      setSelectedModel(activeSelection);
      if (!configuredProviders.some((provider) => provider.id === 'chatgpt')) {
        setIsExpanded(true);
        setErrorMsg(translate('aiPromptBar.signInWithChatgptUnderSettings'));
        return;
      }
    }

    const ctx = getEditorContext();
    if (!ctx) return;

    const effectiveScope: AiPromptScope =
      scope === 'selection' && ctx.selectionText.length > 0 ? 'selection' : 'document';
    const targetText =
      effectiveScope === 'selection' ? ctx.selectionText : ctx.content;

    if (targetText.length > MAX_AI_DOCUMENT_CHARS) {
      setIsExpanded(true);
      setErrorMsg(
        translate('aiPromptBar.theTextIsTooLongCharacters', { value1: targetText.length.toLocaleString(getActiveLanguage()), value2: MAX_AI_DOCUMENT_CHARS.toLocaleString(getActiveLanguage()) }),
      );
      return;
    }

    const requestId = invalidateActiveRequest();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const sentEditVersion = promptEditVersionRef.current;
    const clearedPrompt = !prompt || prompt === promptText;
    if (clearedPrompt) setPrompt('');
    inputRef.current?.focus();

    snapshotRef.current = {
      docKey,
      mode,
      scope: effectiveScope,
      from: effectiveScope === 'selection' ? ctx.selectionFrom : 0,
      to: effectiveScope === 'selection' ? ctx.selectionTo : ctx.content.length,
      expectedTargetText: targetText,
      expectedMutationCount: ctx.docMutationCount,
    };

    streamBufRef.current = '';
    setAnswer('');
    setErrorMsg(null);
    setResponseComplete(false);
    setAbortedOrTruncated(false);
    setTruncatedReason(null);
    setTargetInvalidated(false);
    appliedAnswerRef.current = false;
    setAppliedAnswer(false);
    setIsExpanded(true);
    setStreaming(true);

    const isCurrentRequest = () =>
      requestId === activeRequestIdRef.current && abortControllerRef.current === controller;
    const finishRequest = () => {
      abortControllerRef.current = null;
      cancelScheduledFlush();
      setAnswer(streamBufRef.current);
      setStreaming(false);
    };
    const failRequest = (message: string) => {
      if (!isCurrentRequest()) return;
      finishRequest();
      setErrorMsg(message);
      if (clearedPrompt && shouldRestoreAiPrompt({
        requestId,
        activeRequestId: activeRequestIdRef.current,
        isOpen: isOpenRef.current,
        sentEditVersion,
        currentEditVersion: promptEditVersionRef.current,
      })) {
        setPrompt(promptText);
      }
    };

    try {
      await streamAiChat(
        {
          providerId: activeSelection.providerId,
          model: activeSelection.model,
          mode,
          scope: effectiveScope,
          prompt: trimmedPrompt,
          documentText: ctx.content,
          selectionText: effectiveScope === 'selection' ? ctx.selectionText : undefined,
        },
        {
          signal: controller.signal,
          onDelta: (delta) => {
            if (!isCurrentRequest()) return;
            streamBufRef.current += delta;
            if (rafIdRef.current === null) {
              rafIdRef.current = window.requestAnimationFrame(() => {
                if (!isCurrentRequest()) return;
                rafIdRef.current = null;
                setAnswer(streamBufRef.current);
              });
            }
          },
          onDone: (finishReason) => {
            if (!isCurrentRequest()) return;
            finishRequest();
            if (isCompleteAiResponse(activeSelection.providerId, finishReason)) {
              setResponseComplete(true);
            } else {
              setAbortedOrTruncated(true);
              setTruncatedReason(finishReason === 'length'
                ? translate('aiPromptBar.theResponseReachedTheLengthLimit')
                : translate('aiPromptBar.theResponseIsIncompleteAndCan'));
            }
          },
          onError: failRequest,
        },
      );
      if (isCurrentRequest()) {
        finishRequest();
        setAbortedOrTruncated(true);
        setTruncatedReason(translate('aiPromptBar.theResponseIsIncompleteAndCan'));
      }
    } catch (error) {
      failRequest(translateError(error, translate('aiPromptBar.theAiRequestFailed')));
    }
  }, [
    activeSelection,
    configuredProviders,
    prompt,
    getEditorContext,
    mode,
    scope,
    invalidateActiveRequest,
    cancelScheduledFlush,
    docKey,
  ]);

  const handleStopStreaming = useCallback(() => {
    if (!abortControllerRef.current) return;
    cancelRequest();
    setIsExpanded(true);
    setModelMenuOpen(false);
    if (containerRef.current?.contains(document.activeElement)) inputRef.current?.focus();
  }, [cancelRequest]);

  const handleCopy = useCallback(async () => {
    if (!answer) return;
    try {
      await navigator.clipboard.writeText(answer);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      onShowToast?.(translate('aiPromptBar.couldNotCopyToClipboard'));
    }
  }, [answer, onShowToast]);

  const activeSnap = snapshotRef.current;
  const { canCopy, canInsert, canReplace } = aiAnswerActions({
    mode: activeSnap?.mode,
    answer,
    streaming,
    complete: responseComplete && !abortedOrTruncated && !errorMsg,
    readOnly,
    targetInvalidated,
    applied: appliedAnswer,
  });

  const handleInsert = useCallback(() => {
    if (!canInsert || appliedAnswerRef.current) return;
    appliedAnswerRef.current = true;
    if (!onInsertAnswer(answer)) {
      appliedAnswerRef.current = false;
      return;
    }
    setAppliedAnswer(true);
    onShowToast?.(translate('aiPromptBar.insertedTheResponseIntoTheDocument'));
  }, [canInsert, answer, onInsertAnswer, onShowToast]);

  const handleReplace = useCallback(() => {
    const snap = snapshotRef.current;
    if (!canReplace || !snap || appliedAnswerRef.current) return;
    appliedAnswerRef.current = true;
    const ok = onReplaceTarget({
      from: snap.from,
      to: snap.to,
      expectedText: snap.expectedTargetText,
      nextText: answer,
      expectedMutationCount: snap.expectedMutationCount,
    });
    if (!ok) {
      appliedAnswerRef.current = false;
      setTargetInvalidated(true);
      return;
    }
    setAppliedAnswer(true);
    onShowToast?.(translate('aiPromptBar.appliedChangesZToUndo'));
  }, [canReplace, onReplaceTarget, answer, onShowToast]);

  const handleClear = useCallback(() => {
    if (streaming) return;
    streamBufRef.current = '';
    setAnswer('');
    setErrorMsg(null);
    setResponseComplete(false);
    setAbortedOrTruncated(false);
    setTruncatedReason(null);
    setTargetInvalidated(false);
    appliedAnswerRef.current = false;
    setAppliedAnswer(false);
    lastSentPromptRef.current = '';
    setIsExpanded(false);
    snapshotRef.current = null;
    inputRef.current?.focus();
  }, [streaming]);

  useLayoutEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (!isOpenRef.current || !aiConfig.enabled || !activeSelection || e.isComposing) return;

      const activeElement = document.activeElement;
      const container = containerRef.current;
      const inPromptBar = container?.contains(activeElement);
      if (e.key === 'Escape') {
        if (!inPromptBar && shouldIgnoreGlobalEscape?.()) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        if (abortControllerRef.current) {
          handleStopStreaming();
        } else if (modelMenuOpen) {
          setModelMenuOpen(false);
          inputRef.current?.focus();
        } else {
          closePill();
        }
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (
        e.key === 'Tab' && !e.shiftKey && !e.altKey && !mod &&
        !modelMenuOpen && !readOnly && !abortControllerRef.current &&
        ((inputRef.current && activeElement === inputRef.current) ||
          (justOpenedByShortcutRef.current && !activeElement?.closest('.editor-cm-wrapper')))
      ) {
        e.preventDefault();
        e.stopPropagation();
        setMode((current) => current === 'ask' ? 'edit' : 'ask');
        return;
      }

      const inEditor = activeElement?.closest('.editor-cm-wrapper .cm-content') &&
        container?.parentElement?.contains(activeElement);
      if (e.key !== 'Enter' || !mod || e.shiftKey || e.altKey || (!inPromptBar && !inEditor)) return;

      const action = getAiPromptShortcutAction({
        prompt,
        streaming: Boolean(abortControllerRef.current),
        answerMode: snapshotRef.current?.mode,
        canInsert,
        canReplace,
      });
      if (!action && !inPromptBar) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (action === 'send') void handleSend();
      if (action === 'insert') handleInsert();
      if (action === 'replace') handleReplace();
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [
    aiConfig.enabled,
    activeSelection,
    shouldIgnoreGlobalEscape,
    modelMenuOpen,
    readOnly,
    handleStopStreaming,
    closePill,
    canInsert,
    canReplace,
    handleInsert,
    handleReplace,
    prompt,
    handleSend,
  ]);

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (
      e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      if (!e.repeat) void handleSend();
    }
  };

  const showWholeDocDiff = Boolean(
    activeSnap &&
      activeSnap.mode === 'edit' &&
      activeSnap.scope === 'document' &&
      responseComplete &&
      answer.length > 0 &&
      !errorMsg,
  );
  const diffLines = useMemo(() => {
    if (!showWholeDocDiff || !activeSnap) return [];
    return computeLineDiff(activeSnap.expectedTargetText, answer);
  }, [showWholeDocDiff, activeSnap, answer]);

  if (!aiConfig.enabled || !activeSelection) {
    return null;
  }

  const shortcutLabel = aiPromptShortcutLabel(
    typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent,
  );
  const modelName = effectiveGroups.find((group) => group.providerId === activeSelection.providerId)
    ?.displayNames?.[activeSelection.model] ?? activeSelection.model;
  const modelLabel = activeSelection.providerId === 'chatgpt' ? `ChatGPT · ${modelName}` : modelName;

  return (
    <div ref={containerRef} className={`ai-prompt-layer ${isOpen ? 'is-open' : ''}`}>
      {!isOpen && !focusMode && (
        <button
          type="button"
          className="ai-fab-btn"
          title={`AI-promptrad (${shortcutLabel.replace('↵', '.')})`}
          aria-label={translate('aiPromptBar.openAiPromptBar')}
          onClick={() => openPill()}
        >
          <Brain size={19} weight="duotone" />
        </button>
      )}

      {isOpen && (
        <div
          className={`ai-pill-shell ${isExpanded ? 'is-expanded' : ''}`}
          role="region"
          aria-label={translate('aiPromptBar.label')}
        >
          {isExpanded && (
            <div className="ai-answer-card">
              <div className="ai-answer-header">
                <div className="ai-answer-meta">
                  <Brain size={14} weight="duotone" />
                  <span>
                    {(activeSnap?.mode ?? mode) === 'edit' ? translate('aiPromptBar.preview') : translate('aiPromptBar.response')}
                    {' · '}
                    {(activeSnap?.scope ?? scope) === 'selection'
                      ? translate('aiPromptBar.selectedText')
                      : translate('aiPromptBar.entireDocument')}
                  </span>
                  {streaming && <span className="ai-streaming-badge">{translate('aiPromptBar.generating')}</span>}
                </div>
                <div className="ai-answer-header-actions">
                  {answer && !streaming && (
                    <button
                      type="button"
                      className="ai-mini-btn"
                      onClick={handleClear}
                      title={translate('aiPromptBar.clearResponse')}
                    >
                      <Trash size={13} weight="regular" />
                      <span>{translate('aiPromptBar.clear')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="ai-mini-btn"
                    onClick={() => {
                      setIsExpanded(false);
                      inputRef.current?.focus();
                    }}
                    title={translate('aiPromptBar.collapse')}
                    aria-label={translate('aiPromptBar.collapseResponsePanel')}
                  >
                    <ArrowsInSimple size={13} weight="regular" />
                  </button>
                </div>
              </div>

              <div className="ai-answer-scroll">
                {errorMsg && (
                  <div className="ai-error-box" role="alert">
                    <WarningCircle size={15} weight="duotone" />
                    <span>{errorMsg}</span>
                    <button
                      type="button"
                      className="btn ai-retry-btn"
                      onClick={() => void handleSend(lastSentPromptRef.current || prompt)}
                    >
                      {translate('aiPromptBar.tryAgain')}
                    </button>
                  </div>
                )}

                {!errorMsg && streaming && answer && (
                  <pre className="ai-streaming-plain">{answer}</pre>
                )}

                {!errorMsg && !streaming && showWholeDocDiff && (
                  <div className="ai-diff-view" aria-label={translate('aiPromptBar.compareChanges')}>
                    {diffLines.map((line, idx) => (
                      <div key={idx} className={`ai-diff-line is-${line.type}`}>
                        <span className="ai-diff-sign" aria-hidden="true">
                          {line.type === 'added' ? '+' : line.type === 'removed' ? '−' : ' '}
                        </span>
                        <span className="ai-diff-text">{line.text || '\u00A0'}</span>
                      </div>
                    ))}
                  </div>
                )}

                {!errorMsg && !streaming && !showWholeDocDiff && answer && (
                  <SafeAiMarkdownView markdown={answer} />
                )}

                {!errorMsg && !answer && streaming && (
                  <div className="ai-placeholder-loading">{translate('aiPromptBar.thinking')}</div>
                )}

                {!errorMsg && !answer && !streaming && (
                  <div className="ai-placeholder-loading">
                    {translate('aiPromptBar.enterAQuestionOrInstructionBelow')}
                  </div>
                )}
              </div>

              {!streaming && (answer || truncatedReason) && (
                <div className="ai-answer-footer">
                  <div className="ai-answer-notices">
                    {targetInvalidated && !appliedAnswer && activeSnap?.mode === 'edit' && (
                      <span className="ai-notice-warn">
                        {translate('aiPromptBar.theDocumentChangedCopyTheResponse')}
                      </span>
                    )}
                    {!targetInvalidated && truncatedReason && (
                      <span className="ai-notice-warn">{truncatedReason}</span>
                    )}
                  </div>
                  <div className="ai-answer-actions">
                    {canCopy && (
                      <button
                        type="button"
                        className="btn ai-action-btn"
                        onClick={() => void handleCopy()}
                      >
                        {copied ? (
                          <Check size={13} weight="bold" />
                        ) : (
                          <Copy size={13} weight="regular" />
                        )}
                        <span>{copied ? translate('aiPromptBar.copied') : translate('aiPromptBar.copy')}</span>
                      </button>
                    )}
                    {answer && activeSnap?.mode === 'ask' && (
                      <button
                        type="button"
                        className="btn btn-primary ai-action-btn"
                        disabled={!canInsert}
                        onClick={handleInsert}
                          aria-keyshortcuts="Meta+Enter Control+Enter"
                        title={
                          readOnly
                            ? translate('aiPromptBar.readOnlyMode')
                            : !responseComplete
                              ? translate('aiPromptBar.anIncompleteResponseCannotBeInserted')
                              : translate('aiPromptBar.insertAtTheCursorOrAt')
                        }
                      >
                        <span>{translate('aiPromptBar.insert')}</span>
                        <kbd className="ai-action-shortcut" aria-hidden="true">{shortcutLabel}</kbd>
                      </button>
                    )}
                    {answer && activeSnap?.mode === 'edit' && (
                      <button
                        type="button"
                        className="btn btn-primary ai-action-btn"
                        disabled={!canReplace}
                        onClick={handleReplace}
                          aria-keyshortcuts="Meta+Enter Control+Enter"
                        title={translate('aiPromptBar.replaceTargetText')}
                      >
                        <span>{translate('aiPromptBar.replace')}</span>
                        <kbd className="ai-action-shortcut" aria-hidden="true">{shortcutLabel}</kbd>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="ai-pill-bar">
            <textarea
              ref={inputRef}
              className="ai-prompt-input"
              rows={1}
              value={prompt}
              onChange={(e) => {
                promptEditVersionRef.current += 1;
                setPrompt(e.target.value);
              }}
              onKeyDown={handleInputKeyDown}
              placeholder={
                mode === 'edit'
                  ? translate('aiPromptBar.describeTheChange')
                  : translate('aiPromptBar.askAQuestionAboutTheText')
              }
              aria-label={translate('aiPromptBar.instruction')}
            />

            <div className="ai-pill-control-row">
              <div className="ai-pill-controls">
                <div className="ai-mode-switch" role="group" aria-label={translate('aiPromptBar.aiMode')}>
                  <button
                    type="button"
                    className={`ai-mode-btn ${mode === 'ask' ? 'is-active' : ''}`}
                    onClick={() => setMode('ask')}
                    disabled={streaming}
                    title={translate('aiPromptBar.askAboutTheTextTabTo')}
                  >
                    {translate('aiPromptBar.ask')}
                  </button>
                  <button
                    type="button"
                    className={`ai-mode-btn ${mode === 'edit' ? 'is-active' : ''}`}
                    onClick={() => !readOnly && setMode('edit')}
                    disabled={streaming || readOnly}
                    title={readOnly ? translate('aiPromptBar.unavailableInReadingMode') : translate('aiPromptBar.editTheTextTabToSwitch')}
                  >
                    {translate('aiPromptBar.edit')}
                  </button>
                </div>

                <button
                  type="button"
                  className="ai-scope-badge"
                  disabled={!hasSelection || streaming}
                  onClick={() =>
                    setScope((s) => (s === 'selection' ? 'document' : 'selection'))
                  }
                  title={
                    hasSelection
                      ? translate('aiPromptBar.clickToSwitchBetweenTheSelection')
                      : translate('aiPromptBar.selectTextInTheDocumentTo')
                  }
                >
                  {scope === 'selection' && hasSelection ? translate('aiPromptBar.selectedText') : translate('aiPromptBar.entireDocument')}
                </button>
              </div>

              <div className="ai-pill-right">
                <div className="ai-model-picker-wrap">
                  <button
                    type="button"
                    className="ai-model-trigger"
                    onClick={() => setModelMenuOpen((open) => !open)}
                    title={modelLabel}
                    aria-label={translate('aiPromptBar.chooseAiModel', { value1: modelLabel })}
                    aria-expanded={modelMenuOpen}
                  >
                    {modelLabel}
                  </button>

                  {modelMenuOpen && (
                    <div className="ai-model-popover" role="menu" aria-label={translate('aiPromptBar.availableModels')}>
                      <div className="ai-model-popover-head">
                        <span>{translate('aiPromptBar.models')}</span>
                        <button
                          type="button"
                          className="ai-mini-btn"
                          disabled={modelsLoading}
                          onClick={() => void loadModels(true)}
                        >
                          {modelsLoading ? translate('workspace.loading2') : translate('aiPromptBar.refresh')}
                        </button>
                      </div>
                      <div className="ai-model-popover-list">
                        {effectiveGroups.map((group) => (
                          <div key={group.providerId} className="ai-model-group">
                            <div className="ai-model-group-label">{group.label}</div>
                            {group.models.map((modelId) => {
                              const selected =
                                activeSelection.providerId === group.providerId &&
                                activeSelection.model === modelId;
                              return (
                                <button
                                  key={`${group.providerId}:${modelId}`}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={selected}
                                  className={`ai-model-option ${selected ? 'is-active' : ''}`}
                                  onClick={() => handleSelectModel(group.providerId, modelId)}
                                >
                                  <span className="ai-model-option-name">{group.displayNames?.[modelId] ?? modelId}</span>
                                  {selected && <Check size={12} weight="bold" />}
                                </button>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {(streaming || answer || errorMsg || truncatedReason) && !isExpanded && (
                  <button
                    type="button"
                    className="ai-icon-pill-btn"
                    onClick={() => {
                      setIsExpanded(true);
                      inputRef.current?.focus();
                    }}
                    title={translate('aiPromptBar.showResponse')}
                    aria-label={translate('aiPromptBar.expandResponse')}
                  >
                    <ArrowsOutSimple size={15} weight="regular" />
                  </button>
                )}

                {streaming ? (
                  <button
                    type="button"
                    className="ai-send-btn is-stop"
                    onClick={handleStopStreaming}
                    title={translate('aiPromptBar.stop')}
                    aria-label={translate('aiPromptBar.stopAiResponse')}
                  >
                    <Stop size={14} weight="fill" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ai-send-btn"
                    disabled={!prompt.trim()}
                    onClick={() => void handleSend()}
                    title={translate('aiPromptBar.send')}
                    aria-label={translate('aiPromptBar.sendPrompt')}
                  >
                    <PaperPlaneRight size={14} weight="fill" />
                  </button>
                )}

                <button
                  type="button"
                  className="ai-icon-pill-btn"
                  onClick={closePill}
                  title={translate('aiPromptBar.closeEsc')}
                  aria-label={translate('aiPromptBar.closeAiPromptBar')}
                >
                  <X size={14} weight="regular" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
