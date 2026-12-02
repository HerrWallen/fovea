import {
  KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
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
  Cpu,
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
import { aiAnswerActions, isCompleteAiResponse, resolveAiModel } from '../lib/ai-prompt';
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
  const [mode, setMode] = useState<AiPromptMode>('ask');
  const [scope, setScope] = useState<AiPromptScope>('document');
  const [hasSelection, setHasSelection] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [responseComplete, setResponseComplete] = useState(false);
  const [abortedOrTruncated, setAbortedOrTruncated] = useState(false);
  const [truncatedReason, setTruncatedReason] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [targetInvalidated, setTargetInvalidated] = useState(false);
  const [appliedReplace, setAppliedReplace] = useState(false);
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
  const snapshotRef = useRef<CapturedRequestSnapshot | null>(null);
  const lastOpenSignalRef = useRef(openSignal);
  const streamBufRef = useRef('');
  const rafIdRef = useRef<number | null>(null);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;

  useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);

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

  const abortActiveStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  // Reset in-memory answer and abort any running request when switching document/tab
  useEffect(() => {
    abortActiveStream();
    cancelScheduledFlush();
    streamBufRef.current = '';
    setStreaming(false);
    setResponseComplete(false);
    setAnswer('');
    setErrorMsg(null);
    setAbortedOrTruncated(false);
    setTruncatedReason(null);
    setTargetInvalidated(false);
    setAppliedReplace(false);
    setIsExpanded(false);
    setModelMenuOpen(false);
    snapshotRef.current = null;
  }, [docKey, abortActiveStream, cancelScheduledFlush]);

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

  const openPill = useCallback(() => {
    const ctx = getEditorContext();
    const selActive = Boolean(ctx && ctx.selectionText.length > 0);
    setHasSelection(selActive);
    if (!streaming) {
      if (readOnly) {
        setMode('ask');
      } else {
        setMode(selActive ? 'edit' : 'ask');
      }
      setScope(selActive ? 'selection' : 'document');
    }
    setIsOpen(true);
    setModelMenuOpen(false);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, [getEditorContext, streaming, readOnly]);

  const closePill = useCallback(() => {
    abortActiveStream();
    cancelScheduledFlush();
    if (streaming) {
      setAnswer(streamBufRef.current);
      setStreaming(false);
      setResponseComplete(false);
      setAbortedOrTruncated(true);
      setTruncatedReason('Avbrutet svar kan bara kopieras.');
    }
    setModelMenuOpen(false);
    setIsOpen(false);
  }, [abortActiveStream, cancelScheduledFlush, streaming]);

  // External shortcut signal (Cmd/Ctrl+.)
  useEffect(() => {
    if (openSignal === lastOpenSignalRef.current) return;
    lastOpenSignalRef.current = openSignal;
    if (isOpen) {
      inputRef.current?.focus();
    } else {
      openPill();
    }
  }, [openSignal, isOpen, openPill]);

  // Close on click outside
  useEffect(() => {
    if (!isOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        closePill();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [isOpen, closePill]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      abortActiveStream();
      cancelScheduledFlush();
      onOpenChange?.(false);
    };
  }, [abortActiveStream, cancelScheduledFlush, onOpenChange]);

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

  const handleSend = useCallback(async () => {
    if (streaming || !activeSelection) return;
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) return;
    if (activeSelection.providerId === 'chatgpt') {
      setSelectedModel(activeSelection);
      if (!configuredProviders.some((provider) => provider.id === 'chatgpt')) {
        setIsExpanded(true);
        setErrorMsg('Logga in med ChatGPT under Inställningar → AI eller välj en annan modell.');
        return;
      }
    }

    const ctx = getEditorContext();
    if (!ctx) return;

    const effectiveMode: AiPromptMode = readOnly ? 'ask' : mode;
    const effectiveScope: AiPromptScope =
      scope === 'selection' && ctx.selectionText.length > 0 ? 'selection' : 'document';
    const targetText =
      effectiveScope === 'selection' ? ctx.selectionText : ctx.content;

    if (targetText.length > MAX_AI_DOCUMENT_CHARS) {
      setIsExpanded(true);
      setErrorMsg(
        `Texten är för stor (${targetText.length.toLocaleString('sv-SE')} tecken, max ${MAX_AI_DOCUMENT_CHARS.toLocaleString('sv-SE')}).`,
      );
      return;
    }

    abortActiveStream();
    cancelScheduledFlush();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    snapshotRef.current = {
      docKey,
      mode: effectiveMode,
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
    setAppliedReplace(false);
    setIsExpanded(true);
    setStreaming(true);

    let receivedFinish = false;
    await streamAiChat(
      {
        providerId: activeSelection.providerId,
        model: activeSelection.model,
        mode: effectiveMode,
        scope: effectiveScope,
        prompt: trimmedPrompt,
        documentText: ctx.content,
        selectionText: effectiveScope === 'selection' ? ctx.selectionText : undefined,
      },
      {
        signal: controller.signal,
        onDelta: (delta) => {
          streamBufRef.current += delta;
          if (rafIdRef.current === null) {
            rafIdRef.current = window.requestAnimationFrame(() => {
              rafIdRef.current = null;
              setAnswer(streamBufRef.current);
            });
          }
        },
        onDone: (finishReason) => {
          receivedFinish = true;
          cancelScheduledFlush();
          setAnswer(streamBufRef.current);
          setStreaming(false);
          if (!isCompleteAiResponse(activeSelection.providerId, finishReason)) {
            setResponseComplete(false);
            setAbortedOrTruncated(true);
            setTruncatedReason(finishReason === 'length'
              ? 'Svaret nådde längdgränsen och kan bara kopieras.'
              : 'Svaret avslutades ofullständigt och kan bara kopieras.');
          } else {
            setResponseComplete(true);
          }
          if (isOpenRef.current) {
            requestAnimationFrame(() => inputRef.current?.focus());
          }
        },
        onError: (message) => {
          receivedFinish = true;
          cancelScheduledFlush();
          setAnswer(streamBufRef.current);
          setStreaming(false);
          setResponseComplete(false);
          setErrorMsg(message);
          if (isOpenRef.current) {
            requestAnimationFrame(() => inputRef.current?.focus());
          }
        },
      },
    );

    if (!receivedFinish && !controller.signal.aborted) {
      cancelScheduledFlush();
      setAnswer(streamBufRef.current);
      setStreaming(false);
      setResponseComplete(false);
      setAbortedOrTruncated(true);
      setTruncatedReason('Svaret avslutades ofullständigt och kan bara kopieras.');
    }
    if (abortControllerRef.current === controller) {
      abortControllerRef.current = null;
    }
  }, [
    streaming,
    activeSelection,
    configuredProviders,
    prompt,
    getEditorContext,
    readOnly,
    mode,
    scope,
    abortActiveStream,
    cancelScheduledFlush,
    docKey,
  ]);

  const handleStopStreaming = useCallback(() => {
    if (!streaming) return;
    abortActiveStream();
    cancelScheduledFlush();
    setAnswer(streamBufRef.current);
    setStreaming(false);
    setResponseComplete(false);
    setAbortedOrTruncated(true);
    setTruncatedReason('Svaret avbröts och kan bara kopieras.');
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [streaming, abortActiveStream, cancelScheduledFlush]);

  const handleCopy = useCallback(async () => {
    if (!answer) return;
    try {
      await navigator.clipboard.writeText(answer);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      onShowToast?.('Kunde inte kopiera till urklipp.');
    }
  }, [answer, onShowToast]);

  const { canCopy, canInsert, canReplace } = aiAnswerActions({
    mode: snapshotRef.current?.mode,
    answer,
    streaming,
    complete: responseComplete && !abortedOrTruncated && !errorMsg,
    readOnly,
    targetInvalidated,
    appliedReplace,
  });

  const handleInsert = useCallback(() => {
    if (!canInsert) return;
    const ok = onInsertAnswer(answer);
    if (ok) {
      onShowToast?.('Svaret infogades i dokumentet');
      closePill();
    }
  }, [canInsert, answer, onInsertAnswer, onShowToast, closePill]);

  const handleReplace = useCallback(() => {
    const snap = snapshotRef.current;
    if (!canReplace || !snap) return;
    const ok = onReplaceTarget({
      from: snap.from,
      to: snap.to,
      expectedText: snap.expectedTargetText,
      nextText: answer,
      expectedMutationCount: snap.expectedMutationCount,
    });
    if (!ok) {
      setTargetInvalidated(true);
      return;
    }
    setAppliedReplace(true);
    onShowToast?.('Ändring applicerad (⌘Z för att ångra)');
    closePill();
  }, [canReplace, onReplaceTarget, answer, onShowToast, closePill]);

  const handleClear = useCallback(() => {
    if (streaming) return;
    streamBufRef.current = '';
    setAnswer('');
    setErrorMsg(null);
    setResponseComplete(false);
    setAbortedOrTruncated(false);
    setTruncatedReason(null);
    setTargetInvalidated(false);
    setAppliedReplace(false);
    setIsExpanded(false);
    snapshotRef.current = null;
    inputRef.current?.focus();
  }, [streaming]);

  // Capture-phase Esc + Cmd/Ctrl+Enter across the whole open pill so Esc stops streaming even if focus is on a button
  useEffect(() => {
    if (!isOpen) return;
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (modelMenuOpen) {
          setModelMenuOpen(false);
          inputRef.current?.focus();
          return;
        }
        if (streaming) {
          handleStopStreaming();
        } else {
          closePill();
        }
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (
        mod &&
        e.key === 'Enter' &&
        containerRef.current &&
        document.activeElement &&
        containerRef.current.contains(document.activeElement)
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (canReplace && snapshotRef.current?.mode === 'edit' && answer) {
          handleReplace();
        } else if (prompt.trim() && !streaming) {
          void handleSend();
        }
      }
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [
    isOpen,
    modelMenuOpen,
    streaming,
    handleStopStreaming,
    closePill,
    canReplace,
    answer,
    handleReplace,
    prompt,
    handleSend,
  ]);

  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      if (!readOnly && !streaming) {
        setMode((m) => (m === 'ask' ? 'edit' : 'ask'));
      }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Enter' && !e.shiftKey && !mod) {
      e.preventDefault();
      if (prompt.trim() && !streaming) {
        void handleSend();
      }
    }
  };

  const activeSnap = snapshotRef.current;
  const showWholeDocDiff = Boolean(
    activeSnap &&
      activeSnap.mode === 'edit' &&
      activeSnap.scope === 'document' &&
      !streaming &&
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

  return (
    <div ref={containerRef} className={`ai-prompt-layer ${isOpen ? 'is-open' : ''}`}>
      {!isOpen && !focusMode && (
        <button
          type="button"
          className="ai-fab-btn"
          title="AI-promptrad (⌘.)"
          aria-label="Öppna AI-promptrad"
          onClick={openPill}
        >
          <Brain size={19} weight="duotone" />
        </button>
      )}

      {isOpen && (
        <div
          className={`ai-pill-shell ${isExpanded ? 'is-expanded' : ''}`}
          role="region"
          aria-label="AI-promptrad"
        >
          {isExpanded && (
            <div className="ai-answer-card">
              <div className="ai-answer-header">
                <div className="ai-answer-meta">
                  <Brain size={14} weight="duotone" />
                  <span>
                    {(activeSnap?.mode ?? mode) === 'edit' ? 'Förhandsgranskning' : 'Svar'}
                    {' · '}
                    {(activeSnap?.scope ?? scope) === 'selection'
                      ? 'Markerad text'
                      : 'Hela dokumentet'}
                  </span>
                  {streaming && <span className="ai-streaming-badge">Genererar…</span>}
                </div>
                <div className="ai-answer-header-actions">
                  {answer && !streaming && (
                    <button
                      type="button"
                      className="ai-mini-btn"
                      onClick={handleClear}
                      title="Rensa svar"
                    >
                      <Trash size={13} weight="regular" />
                      <span>Rensa</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="ai-mini-btn"
                    onClick={() => setIsExpanded(false)}
                    title="Fäll ihop"
                    aria-label="Fäll ihop svarsvy"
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
                      onClick={() => void handleSend()}
                    >
                      Försök igen
                    </button>
                  </div>
                )}

                {!errorMsg && streaming && answer && (
                  <pre className="ai-streaming-plain">{answer}</pre>
                )}

                {!errorMsg && !streaming && showWholeDocDiff && (
                  <div className="ai-diff-view" aria-label="Ändringsjämförelse">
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
                  <div className="ai-placeholder-loading">Tänker…</div>
                )}

                {!errorMsg && !answer && !streaming && (
                  <div className="ai-placeholder-loading">
                    Skriv en fråga eller instruktion nedan.
                  </div>
                )}
              </div>

              {(answer || streaming) && (
                <div className="ai-answer-footer">
                  <div className="ai-answer-notices">
                    {targetInvalidated && activeSnap?.mode === 'edit' && (
                      <span className="ai-notice-warn">
                        Dokumentet ändrades — kopiera svaret i stället
                      </span>
                    )}
                    {!targetInvalidated && truncatedReason && (
                      <span className="ai-notice-warn">{truncatedReason}</span>
                    )}
                  </div>
                  <div className="ai-answer-actions">
                    {streaming ? (
                      <button
                        type="button"
                        className="btn ai-action-btn"
                        onClick={handleStopStreaming}
                      >
                        <Stop size={13} weight="fill" />
                        <span>Stoppa</span>
                      </button>
                    ) : (
                      <>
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
                            <span>{copied ? 'Kopierat' : 'Kopiera'}</span>
                          </button>
                        )}
                        {answer && (activeSnap?.mode ?? mode) === 'ask' && (
                          <button
                            type="button"
                            className="btn btn-primary ai-action-btn"
                            disabled={!canInsert}
                            onClick={handleInsert}
                            title={
                              readOnly
                                ? 'Skrivskyddat läge'
                                : !responseComplete
                                  ? 'Ofullständigt svar kan inte infogas'
                                  : 'Infoga vid markören (eller sist i dokumentet)'
                            }
                          >
                            <span>Infoga</span>
                          </button>
                        )}
                        {answer && activeSnap?.mode === 'edit' && (
                          <button
                            type="button"
                            className="btn btn-primary ai-action-btn"
                            disabled={!canReplace}
                            onClick={handleReplace}
                            title="Ersätt måltexten (⌘Enter)"
                          >
                            <span>Ersätt</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="ai-pill-bar">
            <div className="ai-pill-controls">
              <div className="ai-mode-switch" role="group" aria-label="AI-läge">
                <button
                  type="button"
                  className={`ai-mode-btn ${mode === 'ask' ? 'is-active' : ''}`}
                  onClick={() => setMode('ask')}
                  disabled={streaming}
                  title="Fråga om texten (Tab växlar)"
                >
                  Fråga
                </button>
                <button
                  type="button"
                  className={`ai-mode-btn ${mode === 'edit' ? 'is-active' : ''}`}
                  onClick={() => !readOnly && setMode('edit')}
                  disabled={streaming || readOnly}
                  title={readOnly ? 'Ej tillgängligt i läsläge' : 'Ändra texten (Tab växlar)'}
                >
                  Ändra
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
                    ? 'Klicka för att växla mellan markerad text och hela dokumentet'
                    : 'Markera text i dokumentet för att begränsa omfånget'
                }
              >
                {scope === 'selection' && hasSelection ? 'Markerad text' : 'Hela dokumentet'}
              </button>
            </div>

            <textarea
              ref={inputRef}
              className="ai-prompt-input"
              rows={1}
              value={prompt}
              readOnly={streaming}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder={
                mode === 'edit'
                  ? 'Beskriv ändringen… (Tab = Fråga, ⌘. = stäng)'
                  : 'Ställ en fråga om texten… (Tab = Ändra)'
              }
              aria-label="AI-instruktion"
            />

            <div className="ai-pill-right">
              <div className="ai-model-picker-wrap">
                <button
                  type="button"
                  className="ai-icon-pill-btn"
                  onClick={() => {
                    const next = !modelMenuOpen;
                    setModelMenuOpen(next);
                  }}
                  title={`Modell: ${activeSelection.providerId === 'chatgpt' ? 'ChatGPT · ' : ''}${activeSelection.model}`}
                  aria-label="Välj AI-modell"
                  aria-expanded={modelMenuOpen}
                >
                  <Cpu size={15} weight="regular" />
                </button>

                {modelMenuOpen && (
                  <div className="ai-model-popover" role="menu" aria-label="Tillgängliga modeller">
                    <div className="ai-model-popover-head">
                      <span>Modeller</span>
                      <button
                        type="button"
                        className="ai-mini-btn"
                        disabled={modelsLoading}
                        onClick={() => void loadModels(true)}
                      >
                        {modelsLoading ? 'Hämtar…' : 'Uppdatera'}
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

              {(answer || errorMsg) && !isExpanded && (
                <button
                  type="button"
                  className="ai-icon-pill-btn"
                  onClick={() => setIsExpanded(true)}
                  title="Visa svar"
                  aria-label="Veckla upp svar"
                >
                  <ArrowsOutSimple size={15} weight="regular" />
                </button>
              )}

              {streaming ? (
                <button
                  type="button"
                  className="ai-send-btn is-stop"
                  onClick={handleStopStreaming}
                  title="Stoppa (Esc)"
                  aria-label="Stoppa AI-svar"
                >
                  <Stop size={14} weight="fill" />
                </button>
              ) : (
                <button
                  type="button"
                  className="ai-send-btn"
                  disabled={!prompt.trim()}
                  onClick={() => void handleSend()}
                  title="Skicka (Enter)"
                  aria-label="Skicka prompt"
                >
                  <PaperPlaneRight size={14} weight="fill" />
                </button>
              )}

              <button
                type="button"
                className="ai-icon-pill-btn"
                onClick={closePill}
                title="Stäng (Esc)"
                aria-label="Stäng AI-promptrad"
              >
                <X size={14} weight="regular" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
