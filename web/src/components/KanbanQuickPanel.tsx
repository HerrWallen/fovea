import { translate } from '../i18n/translations';
import { FormEvent, type Ref, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowSquareOut,
  Check,
  GitBranch,
  LinkBreak,
  Plus,
  Prohibit,
  Trash,
  Warning,
  X,
} from '@phosphor-icons/react';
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
import {
  resolveKanbanLeave,
  type KanbanCardAction,
  type KanbanLeaveAction,
  type KanbanLeaveChoice,
} from '../lib/kanban-card-actions';

export interface KanbanQuickPanelHandle {
  requestCardAction: (action: KanbanCardAction) => void;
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
  textConflictError: string | null;
  onPatchMetadata: (card: KanbanCardItem, patch: KanbanCardMetadataPatch) => Promise<boolean>;
  onSaveTitleAndBody: (
    card: KanbanCardItem,
    nextTitle: string,
    nextBody: string,
  ) => Promise<{ ok: boolean; nextPath: string }>;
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
  textConflictError,
  onPatchMetadata,
  onSaveTitleAndBody,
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
  const [pendingLeave, setPendingLeave] = useState<KanbanLeaveAction | null>(null);
  const [resolvingLeave, setResolvingLeave] = useState(false);
  const navigationBusyRef = useRef(false);
  const lastSyncedCardRef = useRef({
    path: card.path,
    title: card.title,
    body: card.body,
  });

  useEffect(() => {
    const prev = lastSyncedCardRef.current;
    if (prev.path !== card.path) {
      setTitleDraft(card.title);
      setBodyDraft(card.body);
      setLocalError(null);
      setTagInput('');
      setBlockerSelect('');
    } else {
      setTitleDraft((cur) => (cur === prev.title ? card.title : cur));
      setBodyDraft((cur) => (cur === prev.body ? card.body : cur));
    }
    lastSyncedCardRef.current = {
      path: card.path,
      title: card.title,
      body: card.body,
    };
  }, [card.path, card.etag, card.title, card.body]);

  const titleChanged = titleDraft.trim() !== card.title;
  const bodyChanged = !isOpenDirtyInTab && bodyDraft !== card.body;
  const hasUnsavedText = titleChanged || bodyChanged;
  const metadataDisabled =
    !isOnline || boardReadOnly || busyAction || Boolean(card.yamlError) || card.readOnly;
  const titleDisabled =
    !isOnline || boardReadOnly || busyAction || Boolean(card.yamlError) || card.readOnly;
  const bodyDisabled =
    !isOnline ||
    boardReadOnly ||
    busyAction ||
    Boolean(card.yamlError) ||
    card.readOnly ||
    isOpenDirtyInTab;
  const trashDisabled = !isOnline || boardReadOnly || busyAction;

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
        cand.name !== card.name &&
        !wouldCreateParentCycle(card.name, cand.name, board.cards),
    );
  }, [board.cards, card.name]);

  const existingBlockerNames = useMemo(() => {
    const set = new Set<string>();
    for (const b of relations?.blockers ?? []) {
      if (b.resolvedCard) set.add(b.resolvedCard.name);
    }
    for (const raw of card.metadata.blocked_by) {
      set.add(unwrapWikiRef(raw).toLocaleLowerCase('sv'));
    }
    return set;
  }, [relations, card.metadata.blocked_by]);

  const eligibleBlockers = useMemo(() => {
    return board.cards.filter((cand) => {
      if (cand.name === card.name) return false;
      if (existingBlockerNames.has(cand.name)) return false;
      if (existingBlockerNames.has(cand.title.toLocaleLowerCase('sv'))) return false;
      return !wouldCreateBlockedByCycle(card.name, cand.name, board.cards);
    });
  }, [board.cards, card.name, existingBlockerNames]);

  const matchedStatusCol = useMemo(() => {
    const st = card.metadata.status?.trim() ?? '';
    if (!st) return board.columns[0]?.name ?? '';
    const found = board.columns.find(
      (c) => c.name.toLocaleLowerCase('sv') === st.toLocaleLowerCase('sv'),
    );
    return found ? found.name : `__unknown__:${st}`;
  }, [card.metadata.status, board.columns]);

  const handleAddTag = async (e: FormEvent) => {
    e.preventDefault();
    if (metadataDisabled) return;
    const cleaned = tagInput.trim().replace(/^#+/, '').trim();
    if (!cleaned) return;
    if (
      card.metadata.tags.some(
        (t) => t.toLocaleLowerCase('sv') === cleaned.toLocaleLowerCase('sv'),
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
    const targetCard = board.cards.find((c) => c.name === candName);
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

  const handleSaveText = async (trimmedTitle = titleDraft.trim()) => {
    setLocalError(null);
    if (!trimmedTitle) {
      setLocalError(translate('kanbanCard.theCardTitleCannotBeEmpty'));
      return { ok: false, nextPath: card.path };
    }
    const result = await onSaveTitleAndBody(card, trimmedTitle, bodyDraft);
    if (result.ok) {
      setTitleDraft(trimmedTitle);
    }
    return result;
  };

  const handleCancelText = () => {
    setTitleDraft(card.title);
    setBodyDraft(card.body);
    setLocalError(null);
  };

  const handleOpenInEditor = async () => {
    if (busyAction || navigationBusyRef.current || pendingLeave) return;
    navigationBusyRef.current = true;
    try {
      const nextTitle = titleDraft.trim() || card.title;
      let targetPath = card.path;
      if (nextTitle !== card.title || bodyChanged) {
        const result = await handleSaveText(nextTitle);
        if (!result.ok) return;
        targetPath = result.nextPath;
      }
      await onOpenInEditor(targetPath);
    } finally {
      navigationBusyRef.current = false;
    }
  };

  const requestCardAction = (action: KanbanCardAction) => {
    if (busyAction || navigationBusyRef.current || pendingLeave) return;
    if (action.targetPath === card.path) {
      if (action.destination === 'editor') void handleOpenInEditor();
    } else if (hasUnsavedText) {
      setPendingLeave(action);
    } else {
      void onNavigateToCard(action);
    }
  };

  useImperativeHandle(ref, () => ({ requestCardAction }));

  const requestClose = () => {
    if (busyAction || navigationBusyRef.current || pendingLeave) return;
    if (hasUnsavedText) {
      setPendingLeave({ destination: 'close' });
    } else {
      onClose();
    }
  };

  const handleLeaveChoice = async (choice: KanbanLeaveChoice) => {
    if (busyAction || navigationBusyRef.current || !pendingLeave) return;
    navigationBusyRef.current = true;
    setResolvingLeave(true);
    try {
      await resolveKanbanLeave(pendingLeave, choice, {
        save: async () => (await handleSaveText()).ok,
        discard: handleCancelText,
        navigate: (action) => {
          if (action.destination === 'close') onClose();
          else return onNavigateToCard(action, true);
        },
      });
    } finally {
      navigationBusyRef.current = false;
      setPendingLeave(null);
      setResolvingLeave(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat) return;
      if (pendingLeave) {
        e.preventDefault();
        e.stopPropagation();
        void handleLeaveChoice('cancel');
      } else if (!document.querySelector('.modal-backdrop')) {
        e.preventDefault();
        requestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const currentParentCard = relations?.parentRef.resolvedCard ?? null;
  const currentParentInEligible = currentParentCard
    ? eligibleParents.some((c) => c.name === currentParentCard.name)
    : false;
  const parentSelectValue = currentParentCard
    ? currentParentCard.name
    : card.metadata.parent
      ? `__broken__:${card.metadata.parent}`
      : '';

  return (
    <aside
      className="kanban-quick-panel"
      aria-label={translate('kanbanCard.cardDetailsFor', { value1: card.title })}
    >
      <div className="kanban-quick-header">
        <span className="kanban-quick-header-title" title={card.path}>
          {card.title}
        </span>
        <div className="kanban-quick-header-actions">
          <button
            type="button"
            className="btn kanban-open-editor-btn"
            disabled={busyAction}
            onClick={() => void handleOpenInEditor()}
            title={translate('kanbanCard.saveChangesHereBeforeOpeningThe')}
          >
            <ArrowSquareOut size={14} weight="regular" />
            <span>{translate('kanbanCard.openInEditor')}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={requestClose}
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
              <strong>{translate('kanbanCard.openInATab')}</strong> {translate('kanbanCard.theBodyHasUnsavedEditsIn')}</span>
          </div>
        )}

        {textConflictError && (
          <div className="kanban-warning-banner kanban-warning-danger" role="alert">
            <Warning size={15} weight="regular" />
            <div className="kanban-conflict-banner-content">
              <span>{textConflictError}</span>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => void onOpenConflictCompare(card, bodyDraft)}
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

        {/* Title & Body (explicit Spara / Avbryt) */}
        <section className="kanban-quick-section">
          <label className="kanban-field-label">
            <span>{translate('kanbanCard.title')}</span>
            <input
              type="text"
              className="text-input"
              value={titleDraft}
              disabled={titleDisabled}
              onChange={(e) => setTitleDraft(e.target.value)}
            />
          </label>

          <label className="kanban-field-label">
            <span>{translate('kanbanCard.contentMarkdown')}</span>
            <textarea
              className="text-input kanban-body-textarea"
              rows={7}
              value={bodyDraft}
              disabled={bodyDisabled}
              onChange={(e) => setBodyDraft(e.target.value)}
              placeholder={translate('kanbanCard.enterNotesForTheCard')}
            />
          </label>

          {hasUnsavedText && (
            <div className="kanban-text-actions">
              <button
                type="button"
                className="btn"
                disabled={busyAction}
                onClick={handleCancelText}
              >
                {translate('workspace.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!isOnline || boardReadOnly || busyAction || Boolean(card.yamlError)}
                onClick={() => void handleSaveText()}
              >
                <Check size={14} weight="bold" />
                <span>{translate('settings.save')}</span>
              </button>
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
                const target = board.cards.find((c) => c.name === chosenName);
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
                  {currentParentCard.title} {translate('kanbanCard.cycle')}</option>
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
                        onClick={() => requestCardAction({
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

      {pendingLeave && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('kanbanCard.unsavedCardChanges')}
          onClick={(e) => {
            if (e.target === e.currentTarget) void handleLeaveChoice('cancel');
          }}
        >
          <div className="modal-card kanban-confirm-modal kanban-unsaved-modal">
            <div className="modal-header">
              <h2 className="modal-title">{translate('kanbanCard.unsavedChanges')}</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => void handleLeaveChoice('cancel')}
                disabled={busyAction || resolvingLeave}
                aria-label={translate('workspace.close')}
              >
                <X size={15} weight="regular" />
              </button>
            </div>
            <div className="modal-body">
              <p>
                {translate('kanbanCard.unsavedConfirm', {
                  title: card.title,
                  action: translate(pendingLeave.destination === 'close' ? 'kanbanCard.close' : 'kanbanCard.switchCards'),
                })}
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                disabled={busyAction || resolvingLeave}
                onClick={() => void handleLeaveChoice('cancel')}
              >
                {translate('workspace.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busyAction || resolvingLeave}
                onClick={() => void handleLeaveChoice('discard')}
              >
                {translate('kanbanCard.discardChanges')}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!isOnline || boardReadOnly || busyAction || resolvingLeave || Boolean(card.yamlError)}
                onClick={() => void handleLeaveChoice('save')}
                autoFocus
              >
                {pendingLeave.destination === 'close' ? translate('kanbanCard.saveAndClose') : translate('kanbanCard.saveAndSwitch')}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
