import { translate } from '../i18n/translations';
import { FormEvent, type Ref, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowSquareOut,
  GitBranch,
  LinkBreak,
  Plus,
  Prohibit,
  Trash,
  Warning,
  X,
} from '@phosphor-icons/react';
import type { FileMeta, MoveRenameResponse } from '../api';
import {
  KANBAN_PRIORITY_OPTIONS,
  type KanbanBoardResponse,
  type KanbanCardItem,
  type KanbanCardMetadataPatch,
  type KanbanCardRelationSummary,
  type KanbanPriority,
  unwrapWikiRef,
  wouldCreateBlockedByCycle,
  wouldCreateParentCycle,
} from '../lib/kanban';
import type { KanbanCardAction, KanbanLeaveAction } from '../lib/kanban-card-actions';
import {
  KanbanQuickSaveQueue,
  type KanbanQuickSaveFlushResult,
  type KanbanQuickSaveSnapshot,
} from '../lib/kanban-quick-save';
import { normalizePathKey, samePath } from '../lib/path-normalize';

export interface KanbanQuickPanelHandle {
  requestCardAction: (action: KanbanCardAction) => void;
  flushPendingSaves: () => Promise<KanbanQuickSaveFlushResult>;
}

interface KanbanQuickPanelProps {
  ref: Ref<KanbanQuickPanelHandle>;
  board: KanbanBoardResponse;
  card: KanbanCardItem;
  relations: KanbanCardRelationSummary | undefined;
  isOnline: boolean;
  boardReadOnly: boolean;
  isOpenDirtyInTab: boolean;
  busyAction: boolean;
  cardExternallyDeleted: boolean;
  onPatchMetadata: (card: KanbanCardItem, patch: KanbanCardMetadataPatch) => Promise<boolean>;
  onSaveCardBody: (path: string, fullContent: string, etag: string) => Promise<FileMeta>;
  onRenameCard: (path: string, newTitle: string) => Promise<MoveRenameResponse>;
  onCardSynced: (update: {
    oldPath: string;
    path: string;
    title: string;
    etag: string;
    body: string;
    content: string;
    renamed?: MoveRenameResponse;
  }) => void;
  onCardExternallyDeleted: () => void;
  onOpenInEditor: (targetPath: string) => Promise<void>;
  onNavigateToCard: (action: KanbanCardAction, fromDialog?: boolean) => Promise<void>;
  onOpenConflictCompare: (card: KanbanCardItem, draftBody: string) => Promise<void>;
  onTrashCard: (card: KanbanCardItem) => Promise<void>;
  onClose: () => void;
}

export function KanbanQuickPanel({
  ref,
  board,
  card,
  relations,
  isOnline,
  boardReadOnly,
  isOpenDirtyInTab,
  busyAction,
  cardExternallyDeleted,
  onPatchMetadata,
  onSaveCardBody,
  onRenameCard,
  onCardSynced,
  onCardExternallyDeleted,
  onOpenInEditor,
  onNavigateToCard,
  onOpenConflictCompare,
  onTrashCard,
  onClose,
}: KanbanQuickPanelProps) {
  const [titleDraft, setTitleDraft] = useState(card.title);
  const [bodyDraft, setBodyDraft] = useState(card.body);
  const [tagInput, setTagInput] = useState('');
  const [blockerSelect, setBlockerSelect] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [pendingBlockedLeave, setPendingBlockedLeave] = useState<KanbanLeaveAction | null>(null);
  const navigationBusyRef = useRef(false);

  const callbacksRef = useRef({
    onSaveCardBody,
    onRenameCard,
    onCardSynced,
    onCardExternallyDeleted,
  });
  callbacksRef.current = {
    onSaveCardBody,
    onRenameCard,
    onCardSynced,
    onCardExternallyDeleted,
  };

  const [saveSnapshot, setSaveSnapshot] = useState<KanbanQuickSaveSnapshot>(() => ({
    status: 'idle',
    errorMessage: null,
    titleError: null,
    conflictError: null,
    externallyDeleted: cardExternallyDeleted,
    path: card.path,
    title: card.title,
    etag: card.etag,
    body: card.body,
    content: card.content,
  }));

  const queueRef = useRef<KanbanQuickSaveQueue | null>(null);
  const queueCardPathRef = useRef<string>(card.path);

  const createQueueForCard = useCallback((targetCard: KanbanCardItem) => {
    const queue = new KanbanQuickSaveQueue(targetCard, {
      saveBody: (path, fullContent, etag) =>
        callbacksRef.current.onSaveCardBody(path, fullContent, etag),
      renameCard: (path, newTitle) =>
        callbacksRef.current.onRenameCard(path, newTitle),
      onStateChange: (snapshot) => {
        setSaveSnapshot(snapshot);
        if (snapshot.externallyDeleted) {
          callbacksRef.current.onCardExternallyDeleted();
        }
      },
      onCardSynced: (update) => {
        queueCardPathRef.current = update.path;
        callbacksRef.current.onCardSynced(update);
      },
    });
    return queue;
  }, []);

  if (!queueRef.current) {
    queueRef.current = createQueueForCard(card);
    queueCardPathRef.current = card.path;
  }

  // Re-initialize queue only when switching to a genuinely different card (NFC-normalized)
  useEffect(() => {
    if (!samePath(queueCardPathRef.current, card.path)) {
      queueRef.current?.dispose();
      const nextQueue = createQueueForCard(card);
      queueRef.current = nextQueue;
      queueCardPathRef.current = card.path;
      setTitleDraft(card.title);
      setBodyDraft(card.body);
      setLocalError(null);
      setPendingBlockedLeave(null);
      setTagInput('');
      setBlockerSelect('');
      setSaveSnapshot(nextQueue.getSnapshot());
    } else if (queueRef.current) {
      queueCardPathRef.current = card.path;
      const synced = queueRef.current.syncFromPoll(card);
      if (synced.updatedTitleDraft !== null) {
        setTitleDraft(synced.updatedTitleDraft);
      }
      if (synced.updatedBodyDraft !== null) {
        setBodyDraft(synced.updatedBodyDraft);
      }
    }
  }, [card, createQueueForCard]);

  const isDeleted = cardExternallyDeleted || saveSnapshot.externallyDeleted;
  const textEditingBlocked =
    !isOnline || boardReadOnly || Boolean(card.yamlError) || card.readOnly || isDeleted;

  useEffect(() => {
    queueRef.current?.setDisabled(textEditingBlocked, isOpenDirtyInTab);
  }, [textEditingBlocked, isOpenDirtyInTab]);

  useEffect(() => {
    if (cardExternallyDeleted) {
      queueRef.current?.markExternallyDeleted();
    } else {
      queueRef.current?.clearExternallyDeleted();
    }
  }, [cardExternallyDeleted]);

  // Best-effort flush on unmount so pending body edits are never silently lost
  useEffect(() => {
    return () => {
      const q = queueRef.current;
      if (q && q.hasPendingBodyChanges()) {
        void q.flush({ includeTitle: false });
      }
      q?.dispose();
    };
  }, []);

  const metadataDisabled =
    !isOnline || boardReadOnly || busyAction || Boolean(card.yamlError) || card.readOnly || isDeleted;
  // Never disable title/body inputs during autosave or busyAction (preserves focus & mobile keyboard).
  // When externally deleted, keep textarea focusable/selectable via readOnly so user can copy draft.
  const titleDisabled = textEditingBlocked;
  const bodyDisabled =
    !isOnline || boardReadOnly || Boolean(card.yamlError) || card.readOnly || isOpenDirtyInTab;
  const trashDisabled = !isOnline || boardReadOnly || busyAction || isDeleted;

  const allBoardTags = useMemo(() => {
    const seen = new Set<string>();
    for (const c of board.cards) {
      for (const t of c.metadata.tags) seen.add(t);
    }
    return Array.from(seen).sort((a, b) => a.localeCompare(b, 'sv'));
  }, [board.cards]);

  const eligibleParents = useMemo(() => {
    return board.cards.filter(
      (cand) =>
        !samePath(cand.name, card.name) &&
        !wouldCreateParentCycle(card.name, cand.name, board.cards),
    );
  }, [board.cards, card.name]);

  const existingBlockerNames = useMemo(() => {
    const set = new Set<string>();
    for (const b of relations?.blockers ?? []) {
      if (b.resolvedCard) set.add(normalizePathKey(b.resolvedCard.name));
    }
    for (const raw of card.metadata.blocked_by) {
      set.add(unwrapWikiRef(raw).toLocaleLowerCase('sv'));
    }
    return set;
  }, [relations, card.metadata.blocked_by]);

  const eligibleBlockers = useMemo(() => {
    return board.cards.filter((cand) => {
      if (samePath(cand.name, card.name)) return false;
      if (existingBlockerNames.has(normalizePathKey(cand.name))) return false;
      if (existingBlockerNames.has(cand.title.normalize('NFC').toLocaleLowerCase('sv'))) return false;
      return !wouldCreateBlockedByCycle(card.name, cand.name, board.cards);
    });
  }, [board.cards, card.name, existingBlockerNames]);

  const matchedStatusCol = useMemo(() => {
    const st = card.metadata.status?.trim() ?? '';
    if (!st) return board.columns[0]?.name ?? '';
    const stLower = st.normalize('NFC').toLocaleLowerCase('sv');
    const found = board.columns.find(
      (c) => c.name.normalize('NFC').toLocaleLowerCase('sv') === stLower,
    );
    return found ? found.name : `__unknown__:${st}`;
  }, [card.metadata.status, board.columns]);

  const handleAddTag = async (e: FormEvent) => {
    e.preventDefault();
    if (metadataDisabled) return;
    const cleaned = tagInput.trim().replace(/^#+/, '').trim();
    if (!cleaned) return;
    const cleanedLower = cleaned.normalize('NFC').toLocaleLowerCase('sv');
    if (
      card.metadata.tags.some(
        (t) => t.normalize('NFC').toLocaleLowerCase('sv') === cleanedLower,
      )
    ) {
      setTagInput('');
      return;
    }
    const ok = await onPatchMetadata(card, { tags: [...card.metadata.tags, cleaned] });
    if (ok) setTagInput('');
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    if (metadataDisabled) return;
    await onPatchMetadata(card, {
      tags: card.metadata.tags.filter((t) => t !== tagToRemove),
    });
  };

  const handleAddBlocker = async (candName: string) => {
    setBlockerSelect('');
    if (!candName || metadataDisabled) return;
    const targetCard = board.cards.find((c) => samePath(c.name, candName));
    if (!targetCard) return;
    if (wouldCreateBlockedByCycle(card.name, targetCard.name, board.cards)) {
      setLocalError(translate('kanbanCard.cannotAddDependencyBecauseItWould'));
      return;
    }
    await onPatchMetadata(card, {
      blocked_by: [...card.metadata.blocked_by, targetCard.title],
    });
  };

  const handleRemoveBlocker = async (rawRef: string) => {
    if (metadataDisabled) return;
    await onPatchMetadata(card, {
      blocked_by: card.metadata.blocked_by.filter((r) => r !== rawRef),
    });
  };

  const flushPendingSaves = useCallback(async (): Promise<KanbanQuickSaveFlushResult> => {
    if (!queueRef.current) {
      return {
        ok: true,
        bodySaved: false,
        titleRenamed: false,
        nextPath: card.path,
        titleError: null,
        conflict: false,
        externallyDeleted: isDeleted,
      };
    }
    const result = await queueRef.current.flush({ includeTitle: true });
    if (result.titleRenamed && !queueRef.current.hasPendingTitleChanges()) {
      setTitleDraft(queueRef.current.getSnapshot().title);
    }
    return result;
  }, [card.path, isDeleted]);

  const handleOpenInEditor = async () => {
    if (navigationBusyRef.current) return;
    navigationBusyRef.current = true;
    try {
      const result = await flushPendingSaves();
      if (!result.ok) {
        if (result.titleError) {
          setPendingBlockedLeave({ destination: 'editor', targetPath: result.nextPath });
        }
        return;
      }
      setPendingBlockedLeave(null);
      await onOpenInEditor(result.nextPath);
    } finally {
      navigationBusyRef.current = false;
    }
  };

  const requestCardAction = useCallback(async (action: KanbanCardAction) => {
    if (navigationBusyRef.current) return;
    if (samePath(action.targetPath, saveSnapshot.path)) {
      if (action.destination === 'editor') {
        await handleOpenInEditor();
      }
      return;
    }
    navigationBusyRef.current = true;
    try {
      if (isDeleted) {
        // Keep panel open with warning until user explicitly closes it after copying draft
        return;
      }
      const result = await flushPendingSaves();
      if (!result.ok) {
        if (result.titleError) {
          setPendingBlockedLeave(action);
        }
        return;
      }
      setPendingBlockedLeave(null);
      await onNavigateToCard(action);
    } finally {
      navigationBusyRef.current = false;
    }
  }, [flushPendingSaves, isDeleted, onNavigateToCard, saveSnapshot.path]);

  useImperativeHandle(ref, () => ({
    requestCardAction: (action) => {
      void requestCardAction(action);
    },
    flushPendingSaves,
  }), [requestCardAction, flushPendingSaves]);

  const requestClose = useCallback(async () => {
    if (navigationBusyRef.current) return;
    if (isDeleted) {
      setPendingBlockedLeave(null);
      onClose();
      return;
    }
    navigationBusyRef.current = true;
    try {
      const result = await flushPendingSaves();
      if (!result.ok) {
        if (result.titleError) {
          setPendingBlockedLeave({ destination: 'close' });
        }
        return;
      }
      setPendingBlockedLeave(null);
      onClose();
    } finally {
      navigationBusyRef.current = false;
    }
  }, [flushPendingSaves, isDeleted, onClose]);

  const handleDiscardTitleAndProceed = async () => {
    const action = pendingBlockedLeave ?? { destination: 'close' as const };
    queueRef.current?.revertTitleDraft();
    setTitleDraft(queueRef.current?.getSnapshot().title ?? card.title);
    setPendingBlockedLeave(null);
    if (action.destination === 'close') {
      onClose();
    } else if (action.destination === 'editor' && samePath(action.targetPath, saveSnapshot.path)) {
      await onOpenInEditor(saveSnapshot.path);
    } else {
      await onNavigateToCard(action, true);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat) return;
      if (!document.querySelector('.modal-backdrop')) {
        e.preventDefault();
        void requestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [requestClose]);

  const currentParentCard = relations?.parentRef.resolvedCard ?? null;
  const currentParentInEligible = currentParentCard
    ? eligibleParents.some((c) => samePath(c.name, currentParentCard.name))
    : false;
  const parentSelectValue = currentParentCard
    ? currentParentCard.name
    : card.metadata.parent
      ? `__broken__:${card.metadata.parent}`
      : '';

  const displayTitle = saveSnapshot.title || card.title;
  const saveStatusText =
    saveSnapshot.status === 'saving'
      ? translate('kanbanCard.saving')
      : saveSnapshot.status === 'saved'
        ? translate('kanbanCard.saved')
        : saveSnapshot.status === 'error' && saveSnapshot.errorMessage
          ? saveSnapshot.errorMessage
          : null;

  return (
    <aside
      className="kanban-quick-panel"
      aria-label={translate('kanbanCard.cardDetailsFor', { value1: displayTitle })}
    >
      <div className="kanban-quick-header">
        <span className="kanban-quick-header-title" title={saveSnapshot.path}>
          {displayTitle}
        </span>
        <div className="kanban-quick-header-actions">
          <button
            type="button"
            className="btn kanban-open-editor-btn"
            disabled={isDeleted}
            onClick={() => void handleOpenInEditor()}
            title={translate('kanbanCard.saveChangesHereBeforeOpeningThe')}
          >
            <ArrowSquareOut size={14} weight="regular" />
            <span>{translate('kanbanCard.openInEditor')}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void requestClose()}
            aria-label={translate('kanbanCard.closeCardPanel')}
            title={translate('aiPromptBar.closeEsc')}
          >
            <X size={15} weight="regular" />
          </button>
        </div>
      </div>

      <div className="kanban-quick-body">
        {!isOnline && (
          <div className="kanban-warning-banner" role="status">
            <Warning size={15} weight="regular" />
            <span>{translate('kanbanCard.youAreOfflineReconnectToEdit')}</span>
          </div>
        )}

        {isDeleted && (
          <div className="kanban-warning-banner kanban-warning-danger" role="alert">
            <Warning size={15} weight="regular" />
            <span>{translate('kanbanCard.externallyDeletedWarning')}</span>
          </div>
        )}

        {card.yamlError && (
          <div className="kanban-warning-banner kanban-warning-danger" role="alert">
            <Warning size={15} weight="regular" />
            <span>
              {translate('kanbanCard.invalidYamlFrontMatter')} {card.yamlError}. {translate('kanbanCard.fixInvalidYaml')}
            </span>
          </div>
        )}

        {isOpenDirtyInTab && (
          <div className="kanban-info-banner" role="status">
            <span>
              <strong>{translate('kanbanCard.openInATab')}</strong> {translate('kanbanCard.theBodyHasUnsavedEditsIn')}
            </span>
          </div>
        )}

        {saveSnapshot.conflictError && (
          <div className="kanban-warning-banner kanban-warning-danger" role="alert">
            <Warning size={15} weight="regular" />
            <div className="kanban-conflict-banner-content">
              <span>{saveSnapshot.conflictError}</span>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => void onOpenConflictCompare(
                  { ...card, path: saveSnapshot.path, content: saveSnapshot.content },
                  bodyDraft,
                )}
              >
                {translate('kanbanCard.openInComparisonView')}
              </button>
            </div>
          </div>
        )}

        {localError && (
          <div className="login-error" role="alert">
            {localError}
          </div>
        )}

        {/* Title & Body (autosave) */}
        <section className="kanban-quick-section">
          <label className="kanban-field-label">
            <span>{translate('kanbanCard.title')}</span>
            <input
              type="text"
              className="text-input"
              value={titleDraft}
              disabled={titleDisabled}
              onChange={(e) => {
                const next = e.target.value;
                setTitleDraft(next);
                setPendingBlockedLeave(null);
                queueRef.current?.setTitleDraft(next);
              }}
              onBlur={() => {
                if (!titleDisabled) {
                  void flushPendingSaves();
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !titleDisabled) {
                  e.preventDefault();
                  void flushPendingSaves();
                }
              }}
            />
          </label>

          {saveSnapshot.titleError && (
            <div className="kanban-title-error-box" role="alert">
              <div className="login-error">{saveSnapshot.titleError}</div>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => void handleDiscardTitleAndProceed()}
              >
                {pendingBlockedLeave && pendingBlockedLeave.destination !== 'close'
                  ? translate('kanbanCard.discardTitleAndSwitch')
                  : translate('kanbanCard.discardTitleAndClose')}
              </button>
            </div>
          )}

          <label className="kanban-field-label">
            <span>{translate('kanbanCard.contentMarkdown')}</span>
            <textarea
              className="text-input kanban-body-textarea"
              rows={7}
              value={bodyDraft}
              disabled={bodyDisabled}
              readOnly={isDeleted}
              onChange={(e) => {
                const next = e.target.value;
                setBodyDraft(next);
                queueRef.current?.setBodyDraft(next);
              }}
              placeholder={translate('kanbanCard.enterNotesForTheCard')}
            />
          </label>

          {saveStatusText && (
            <div
              className={`kanban-save-status ${
                saveSnapshot.status === 'error' ? 'is-error' : ''
              }`}
              role="status"
              aria-live="polite"
            >
              {saveStatusText}
            </div>
          )}
        </section>

        <div className="kanban-quick-divider" />

        {/* Metadata fields (save immediately) */}
        <section className="kanban-quick-section kanban-meta-grid">
          <label className="kanban-field-label">
            <span>{translate('kanbanCard.status')}</span>
            <select
              className="text-input kanban-select"
              value={matchedStatusCol}
              disabled={metadataDisabled}
              onChange={(e) => {
                const val = e.target.value;
                if (val.startsWith('__unknown__:')) return;
                void onPatchMetadata(card, { status: val });
              }}
            >
              {matchedStatusCol.startsWith('__unknown__:') && (
                <option value={matchedStatusCol} disabled>
                  {translate('kanbanCard.unknownStatus')}{card.metadata.status})
                </option>
              )}
              {board.columns.map((col) => (
                <option key={col.name} value={col.name}>
                  {col.name}
                  {col.done ? ' ✓' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="kanban-field-label">
            <span>{translate('kanbanCard.priority')}</span>
            <select
              className="text-input kanban-select"
              value={card.metadata.priority ?? ''}
              disabled={metadataDisabled}
              onChange={(e) => {
                const val = e.target.value as KanbanPriority | '';
                void onPatchMetadata(card, { priority: val ? val : null });
              }}
            >
              {KANBAN_PRIORITY_OPTIONS.map((opt) => (
                <option key={opt.value || 'none'} value={opt.value}>
                  {translate(opt.label)}
                </option>
              ))}
            </select>
          </label>
        </section>

        {/* Tags */}
        <section className="kanban-quick-section">
          <span className="kanban-field-title">{translate('kanbanCard.tags')}</span>
          <div className="kanban-tag-list">
            {card.metadata.tags.map((tag) => (
              <span key={tag} className="kanban-tag-pill">
                <span>#{tag}</span>
                {!metadataDisabled && (
                  <button
                    type="button"
                    className="kanban-tag-remove"
                    aria-label={translate('kanbanCard.removeTag', { value1: tag })}
                    onClick={() => void handleRemoveTag(tag)}
                  >
                    <X size={10} weight="bold" />
                  </button>
                )}
              </span>
            ))}
          </div>
          <form className="kanban-inline-add-form" onSubmit={handleAddTag}>
            <input
              type="text"
              className="text-input"
              list="kanban-board-tags-datalist"
              placeholder={translate('kanbanCard.addTag')}
              value={tagInput}
              disabled={metadataDisabled}
              onChange={(e) => setTagInput(e.target.value)}
            />
            <datalist id="kanban-board-tags-datalist">
              {allBoardTags.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <button
              type="submit"
              className="btn btn-compact"
              disabled={metadataDisabled || !tagInput.trim()}
            >
              <Plus size={13} weight="regular" />
              <span>{translate('kanbanColumnsModal.add')}</span>
            </button>
          </form>
        </section>

        {/* Relations: Parent & Blocked By */}
        <section className="kanban-quick-section">
          <label className="kanban-field-label">
            <span className="kanban-label-with-icon">
              <GitBranch size={13} weight="regular" />
              <span>{translate('kanbanCard.parentCard')}</span>
            </span>
            <select
              className="text-input kanban-select"
              value={parentSelectValue}
              disabled={metadataDisabled}
              onChange={(e) => {
                const chosenName = e.target.value;
                if (chosenName.startsWith('__broken__:')) return;
                if (!chosenName) {
                  void onPatchMetadata(card, { parent: null });
                  return;
                }
                const target = board.cards.find((c) => samePath(c.name, chosenName));
                if (!target) return;
                if (wouldCreateParentCycle(card.name, target.name, board.cards)) {
                  setLocalError(translate('kanbanCard.cannotSelectParentBecauseItWould'));
                  return;
                }
                void onPatchMetadata(card, { parent: target.title });
              }}
            >
              <option value="">{translate('kanbanCard.noParentCard')}</option>
              {currentParentCard && !currentParentInEligible && (
                <option value={currentParentCard.name}>
                  {currentParentCard.title} {translate('kanbanCard.cycle')}
                </option>
              )}
              {!currentParentCard && card.metadata.parent && (
                <option value={`__broken__:${card.metadata.parent}`} disabled>
                  {translate('kanbanCard.brokenReference')}{card.metadata.parent})
                </option>
              )}
              {eligibleParents.map((cand) => (
                <option key={cand.name} value={cand.name}>
                  {cand.title}
                </option>
              ))}
            </select>
          </label>

          {relations?.parentRef.isBroken && card.metadata.parent && (
            <div className="kanban-rel-warning">
              <LinkBreak size={13} weight="regular" />
              <span>{translate('kanbanCard.brokenReference2')}{card.metadata.parent}{translate('kanbanCard.isMissingFromTheBoard')}</span>
              <button
                type="button"
                className="btn-link"
                disabled={metadataDisabled}
                onClick={() => void onPatchMetadata(card, { parent: null })}
              >
                {translate('aiPromptBar.clear')}
              </button>
            </div>
          )}

          {relations?.hasParentCycle && (
            <div className="kanban-rel-warning">
              <Warning size={13} weight="regular" />
              <span>{translate('kanbanCard.circularParentRelationshipDetectedInYaml')}</span>
            </div>
          )}

          {relations && relations.childrenTotal > 0 && (
            <div className="kanban-children-summary">
              {translate('kanbanCard.directChildCards')} <strong>{relations.childrenDone}/{relations.childrenTotal} {translate('kanban.done')}</strong>
            </div>
          )}

          <div className="kanban-field-label" style={{ marginTop: 8 }}>
            <span className="kanban-label-with-icon">
              <Prohibit size={13} weight="regular" />
              <span>{translate('kanbanCard.blockedBy')}</span>
            </span>
            {(relations?.blockers.length ?? 0) > 0 && (
              <ul className="kanban-blocker-list">
                {relations!.blockers.map((b) => (
                  <li key={b.raw} className="kanban-blocker-item">
                    {b.resolvedCard ? (
                      <button
                        type="button"
                        className={`kanban-blocker-link ${b.isUnsolved ? 'is-unsolved' : 'is-solved'}`}
                        onClick={() => void requestCardAction({
                          destination: 'quick-panel',
                          targetPath: b.resolvedCard!.path,
                        })}
                      >
                        <span>{b.resolvedCard.title}</span>
                        <span className="kanban-blocker-state">
                          {b.isUnsolved ? translate('kanbanCard.incomplete') : translate('kanbanCard.done')}
                        </span>
                      </button>
                    ) : (
                      <span className="kanban-blocker-broken">
                        <LinkBreak size={12} weight="regular" />
                        <span>{b.raw} {translate('kanbanCard.missing')}</span>
                      </span>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={metadataDisabled}
                      aria-label={translate('kanbanCard.removeBlocker', { value1: b.raw })}
                      onClick={() => void handleRemoveBlocker(b.raw)}
                    >
                      <X size={12} weight="bold" />
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {relations?.hasBlockedByCycle && (
              <div className="kanban-rel-warning">
                <Warning size={13} weight="regular" />
                <span>{translate('kanbanCard.circularDependencyDetectedBetweenCards')}</span>
              </div>
            )}

            <select
              className="text-input kanban-select"
              value={blockerSelect}
              disabled={metadataDisabled || eligibleBlockers.length === 0}
              onChange={(e) => void handleAddBlocker(e.target.value)}
            >
              <option value="">
                {eligibleBlockers.length === 0
                  ? translate('kanbanCard.noMoreCardsAvailable')
                  : translate('kanbanCard.addBlockingCard')}
              </option>
              {eligibleBlockers.map((cand) => (
                <option key={cand.name} value={cand.name}>
                  {cand.title}
                </option>
              ))}
            </select>
          </div>
        </section>

        <div className="kanban-quick-divider" />

        {/* Archive & Delete */}
        <section className="kanban-quick-footer-actions">
          <button
            type="button"
            className={`btn ${card.metadata.archived ? 'btn-primary' : ''}`}
            disabled={metadataDisabled}
            onClick={() =>
              void onPatchMetadata(card, { archived: !card.metadata.archived })
            }
          >
            <Archive size={14} weight="regular" />
            <span>{card.metadata.archived ? translate('kanbanCard.unarchive') : translate('kanbanCard.archive')}</span>
          </button>

          <button
            type="button"
            className="btn btn-danger"
            disabled={trashDisabled}
            onClick={() => void onTrashCard(card)}
          >
            <Trash size={14} weight="regular" />
            <span>{translate('settings.remove')}</span>
          </button>
        </section>
      </div>
    </aside>
  );
}
