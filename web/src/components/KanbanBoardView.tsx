import { translate, translateError, type TranslationKey } from '../i18n/translations';
import {
  DndContext,
  DragEndEvent,
  DragOverEvent,
  DragOverlay,
  DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Archive,
  ArrowsClockwise,
  CheckCircle,
  Columns,
  GitBranch,
  Kanban,
  LinkBreak,
  MagnifyingGlass,
  Plus,
  Prohibit,
  Warning,
  X,
} from '@phosphor-icons/react';
import { FormEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  createFile,
  getKanbanBoard,
  getKanbanCardDependents,
  renameFile,
  saveFile,
  updateKanbanCardMetadata,
  updateKanbanConfig,
} from '../api';
import {
  buildCardRelationsMap,
  buildNewKanbanCardContent,
  cardMatchesFilter,
  collectBoardTags,
  DEFAULT_KANBAN_FILTER,
  isFilterActive,
  KANBAN_POLL_INTERVAL_MS,
  KANBAN_PRIORITY_OPTIONS,
  type KanbanBoardResponse,
  type KanbanCardItem,
  type KanbanCardMetadata,
  type KanbanCardMetadataPatch,
  type KanbanCardRelationSummary,
  type KanbanColumn,
  type KanbanFilterState,
  type KanbanOrderMoveDelta,
  type KanbanPriority,
  mergeBoardOrderAfterConflict,
  mergeColumnOrderDelta,
  organizeBoardColumns,
  resolveCardColumnKey,
  UNKNOWN_STATUS_COLUMN_ID,
} from '../lib/kanban';
import { createKanbanCardClicks, type KanbanCardAction } from '../lib/kanban-card-actions';
import { getBaseName } from '../lib/storage';
import { KanbanColumnsModal } from './KanbanColumnsModal';
import { KanbanQuickPanel, type KanbanQuickPanelHandle } from './KanbanQuickPanel';

interface KanbanBoardViewProps {
  folderPath: string;
  isOnline: boolean;
  dirtyTabPaths: Set<string>;
  externalRefreshNonce: number;
  onOpenFileInEditor: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  onOpenConflictCompare: (filePath: string, mineContentOverride?: string) => void | Promise<void>;
  onCardRenamed: (oldPath: string, newPath: string, newName: string) => void;
  onTrashCardFile: (cardPath: string) => Promise<void>;
  onBoardIndexRefresh: () => void;
  onDeactivateBoard: (folderPath: string) => void;
}

const PRIORITY_LABELS: Record<KanbanPriority, TranslationKey> = {
  låg: 'kanban.low',
  normal: 'kanban.normal',
  hög: 'kanban.high',
  brådskande: 'kanban.urgent',
};

function columnDroppableId(colKey: string): string {
  return `col:${colKey}`;
}

function parseColumnDroppableId(id: string): string | null {
  return id.startsWith('col:') ? id.slice(4) : null;
}

function getFrontmatterPrefixPreserved(content: string): string {
  const withoutBom = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const hasBom = content.startsWith('\uFEFF');
  const firstBreak = withoutBom.search(/\r?\n/);
  if (firstBreak === -1) return '';
  const firstLine = withoutBom.slice(0, firstBreak);
  if (firstLine.trimEnd() !== '---') return '';
  const nlLen =
    withoutBom[firstBreak] === '\r' && withoutBom[firstBreak + 1] === '\n' ? 2 : 1;
  let cursor = firstBreak + nlLen;
  while (cursor <= withoutBom.length) {
    const nextBreak = withoutBom.slice(cursor).search(/\r?\n/);
    const lineEnd = nextBreak === -1 ? withoutBom.length : cursor + nextBreak;
    const line = withoutBom.slice(cursor, lineEnd);
    const trimmed = line.trimEnd();
    if (trimmed === '---' || trimmed === '...') {
      const closeNl =
        nextBreak === -1
          ? 0
          : withoutBom[lineEnd] === '\r' && withoutBom[lineEnd + 1] === '\n'
            ? 2
            : 1;
      const prefix = withoutBom.slice(0, lineEnd + closeNl);
      return `${hasBom ? '\uFEFF' : ''}${prefix}`;
    }
    if (nextBreak === -1) break;
    const curNl =
      withoutBom[lineEnd] === '\r' && withoutBom[lineEnd + 1] === '\n' ? 2 : 1;
    cursor = lineEnd + curNl;
  }
  return '';
}

function havePatchedFieldsChangedOnDisk(
  base: KanbanCardMetadata,
  disk: KanbanCardMetadata,
  patch: KanbanCardMetadataPatch,
): boolean {
  if (patch.status !== undefined && (base.status ?? null) !== (disk.status ?? null)) {
    return true;
  }
  if (patch.priority !== undefined && (base.priority ?? null) !== (disk.priority ?? null)) {
    return true;
  }
  if (patch.parent !== undefined && (base.parent ?? null) !== (disk.parent ?? null)) {
    return true;
  }
  if (patch.archived !== undefined && Boolean(base.archived) !== Boolean(disk.archived)) {
    return true;
  }
  if (patch.tags !== undefined && JSON.stringify(base.tags) !== JSON.stringify(disk.tags)) {
    return true;
  }
  if (
    patch.blocked_by !== undefined &&
    JSON.stringify(base.blocked_by) !== JSON.stringify(disk.blocked_by)
  ) {
    return true;
  }
  return false;
}

interface SortableKanbanCardProps {
  card: KanbanCardItem;
  relations: KanbanCardRelationSummary | undefined;
  isSelected: boolean;
  dragDisabled: boolean;
  onActivate: (cardPath: string, source: 'pointer' | 'keyboard') => void;
}

function CardContentInner({
  card,
  relations,
}: {
  card: KanbanCardItem;
  relations: KanbanCardRelationSummary | undefined;
}) {
  return (
    <>
      <div className="kanban-card-top">
        <span className="kanban-card-title">{card.title}</span>
        {card.metadata.priority && (
          <span
            className={`kanban-priority-badge is-${card.metadata.priority}`}
            title={translate('kanban.priorityBadge', { priority: translate(PRIORITY_LABELS[card.metadata.priority]) })}
          >
            {translate(PRIORITY_LABELS[card.metadata.priority])}
          </span>
        )}
      </div>

      {card.metadata.tags.length > 0 && (
        <div className="kanban-card-tags">
          {card.metadata.tags.map((tag) => (
            <span key={tag} className="kanban-card-tag">
              #{tag}
            </span>
          ))}
        </div>
      )}

      {(card.yamlError ||
        card.metadata.archived ||
        relations?.isBlocked ||
        relations?.hasBrokenRef ||
        relations?.hasParentCycle ||
        relations?.hasBlockedByCycle ||
        (relations && relations.childrenTotal > 0)) && (
        <div className="kanban-card-meta-row">
          {card.yamlError && (
            <span className="kanban-card-chip is-danger" title={card.yamlError}>
              <Warning size={12} weight="bold" />
              <span>{translate('kanban.invalidYaml')}</span>
            </span>
          )}
          {relations?.isBlocked && (
            <span
              className="kanban-card-chip is-blocked"
              title={translate('kanban.blockedBy', { value1: relations.blockers
                .filter((b) => b.isUnsolved)
                .map((b) => b.resolvedCard?.title ?? b.raw)
                .join(', ') })}
            >
              <Prohibit size={12} weight="bold" />
              <span>{translate('kanban.blocked')}</span>
            </span>
          )}
          {(relations?.hasParentCycle || relations?.hasBlockedByCycle) && (
            <span
              className="kanban-card-chip is-warning"
              title={translate('kanban.circularRelationshipDetectedInYaml')}
            >
              <Warning size={12} weight="regular" />
              <span>{translate('kanban.cycle')}</span>
            </span>
          )}
          {relations?.hasBrokenRef && (
            <span
              className="kanban-card-chip is-warning"
              title={translate('kanban.brokenReferenceToAMissingCard')}
            >
              <LinkBreak size={12} weight="regular" />
              <span>{translate('kanban.brokenRef')}</span>
            </span>
          )}
          {relations && relations.childrenTotal > 0 && (
            <span className="kanban-card-chip is-progress" title={translate('kanban.completedSubtasks')}>
              <GitBranch size={12} weight="regular" />
              <span>
                {relations.childrenDone}/{relations.childrenTotal} {translate('kanban.done')}</span>
            </span>
          )}
          {card.metadata.archived && (
            <span className="kanban-card-chip is-archived">
              <Archive size={12} weight="regular" />
              <span>{translate('kanban.archived')}</span>
            </span>
          )}
        </div>
      )}
    </>
  );
}

function SortableKanbanCard({
  card,
  relations,
  isSelected,
  dragDisabled,
  onActivate,
}: SortableKanbanCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: card.name,
    disabled: dragDisabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      className={`kanban-card ${isSelected ? 'is-selected' : ''} ${
        isDragging ? 'is-dragging' : ''
      } ${card.metadata.archived ? 'is-archived' : ''}`}
      onClick={(e) => onActivate(card.path, e.detail === 0 ? 'keyboard' : 'pointer')}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!e.repeat) onActivate(card.path, 'keyboard');
        }
      }}
    >
      <CardContentInner card={card} relations={relations} />
    </div>
  );
}

interface DroppableColumnProps {
  colKey: string;
  title: string;
  description?: string;
  done: boolean;
  isUnknown?: boolean;
  totalCount: number;
  cards: KanbanCardItem[];
  relationsMap: Map<string, KanbanCardRelationSummary>;
  selectedCardPath: string | null;
  dragDisabled: boolean;
  canCreate: boolean;
  onCreateInColumn?: (colName: string) => void;
  onActivateCard: SortableKanbanCardProps['onActivate'];
}

function KanbanColumnContainer({
  colKey,
  title,
  description,
  done,
  isUnknown = false,
  totalCount,
  cards,
  relationsMap,
  selectedCardPath,
  dragDisabled,
  canCreate,
  onCreateInColumn,
  onActivateCard,
}: DroppableColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: columnDroppableId(colKey),
    disabled: isUnknown,
  });

  return (
    <section
      className={`kanban-column ${isUnknown ? 'is-unknown-column' : ''} ${
        isOver && !isUnknown ? 'is-drop-over' : ''
      }`}
      aria-label={title}
    >
      <header className="kanban-column-header">
        <div className="kanban-column-title-wrap">
          {done && (
            <CheckCircle
              size={14}
              weight="fill"
              className="kanban-column-done-icon"
              aria-label={translate('kanban.doneColumn')}
            />
          )}
          <h3 className="kanban-column-title" title={description || undefined}>
            {title}
          </h3>
          <span className="kanban-column-count" title={translate('kanban.cardsInColumn')}>
            {totalCount}
          </span>
        </div>
        {!isUnknown && canCreate && onCreateInColumn && (
          <button
            type="button"
            className="sm-icon-btn"
            onClick={() => onCreateInColumn(colKey)}
            title={translate('kanban.newCardIn', { value1: title })}
            aria-label={translate('kanban.newCardIn', { value1: title })}
          >
            <Plus size={14} weight="regular" />
          </button>
        )}
      </header>

      <div ref={setNodeRef} className="kanban-column-cards">
        <SortableContext
          items={cards.map((c) => c.name)}
          strategy={verticalListSortingStrategy}
        >
          {cards.length === 0 ? (
            <div className="kanban-column-empty">
              {isUnknown ? translate('kanban.noCards') : translate('kanban.noCardsYet')}
            </div>
          ) : (
            cards.map((card) => (
              <SortableKanbanCard
                key={card.name}
                card={card}
                relations={relationsMap.get(card.name)}
                isSelected={selectedCardPath === card.path}
                dragDisabled={dragDisabled}
                onActivate={onActivateCard}
              />
            ))
          )}
        </SortableContext>
      </div>
    </section>
  );
}

export function KanbanBoardView({
  folderPath,
  isOnline,
  dirtyTabPaths,
  externalRefreshNonce,
  onOpenFileInEditor,
  onOpenConflictCompare,
  onCardRenamed,
  onTrashCardFile,
  onBoardIndexRefresh,
  onDeactivateBoard,
}: KanbanBoardViewProps) {
  const [board, setBoard] = useState<KanbanBoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    kind: 'error' | 'warning' | 'info';
    message: string;
  } | null>(null);
  const [filter, setFilter] = useState<KanbanFilterState>(DEFAULT_KANBAN_FILTER);
  const [selectedCardPath, setSelectedCardPath] = useState<string | null>(null);
  const quickPanelRef = useRef<KanbanQuickPanelHandle>(null);
  const openingEditorRef = useRef(false);
  const activeFolderRef = useRef<string | null>(null);
  const latestBoardRef = useRef<KanbanBoardResponse | null>(null);
  const requestCardActionRef = useRef<(action: KanbanCardAction) => void>(null);
  const [cardClicks] = useState(() =>
    createKanbanCardClicks((action) => requestCardActionRef.current?.(action)),
  );
  const [quickPanelConflictError, setQuickPanelConflictError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Create Card dialog state
  const [createModalCol, setCreateModalCol] = useState<string | null>(null);
  const [createTitle, setCreateTitle] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Board customization modal state (snapshots ETag & config at open so polling cannot mask 409 conflicts)
  const [columnsModalSnapshot, setColumnsModalSnapshot] = useState<KanbanBoardResponse | null>(null);
  const [columnsModalError, setColumnsModalError] = useState<string | null>(null);
  const [columnsBusy, setColumnsBusy] = useState(false);

  // Delete confirmation modal state (shows dependent card count!)
  const [trashConfirm, setTrashConfirm] = useState<{
    card: KanbanCardItem;
    dependentCount: number;
  } | null>(null);

  // Active dragged card
  const [activeDragCard, setActiveDragCard] = useState<KanbanCardItem | null>(null);
  const dragOriginColRef = useRef<string | null>(null);

  const mutatingRef = useRef(false);
  const pollEpochRef = useRef(0);
  const boardName = getBaseName(folderPath) || folderPath;

  const fetchBoard = useCallback(
    async (silent = false) => {
      const startEpoch = pollEpochRef.current;
      if (!silent) setLoading(true);
      try {
        const next = await getKanbanBoard(folderPath);
        if (activeFolderRef.current !== folderPath || (silent && pollEpochRef.current !== startEpoch)) {
          return null;
        }
        latestBoardRef.current = next;
        setBoard(next);
        setLoadError(null);
        return next;
      } catch (err) {
        if (!silent || !board) {
          setLoadError(translateError(err, translate('kanban.couldNotLoadTheKanbanBoard')));
        }
        return null;
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [folderPath],
  );

  useLayoutEffect(() => {
    activeFolderRef.current = folderPath;
    return () => {
      cardClicks.cancel();
      activeFolderRef.current = null;
      latestBoardRef.current = null;
    };
  }, [cardClicks, folderPath]);

  useLayoutEffect(() => {
    latestBoardRef.current = board?.folderPath === folderPath ? board : null;
  }, [board, folderPath]);

  useEffect(() => {
    setSelectedCardPath(null);
    setColumnsModalSnapshot(null);
    setFilter(DEFAULT_KANBAN_FILTER);
    setActionBanner(null);
    setQuickPanelConflictError(null);
    void fetchBoard(false);
  }, [folderPath, fetchBoard]);

  useEffect(() => {
    if (externalRefreshNonce > 0) {
      void fetchBoard(true);
    }
  }, [externalRefreshNonce, fetchBoard]);

  // Polling ~4 s + focus sync
  useEffect(() => {
    const triggerPoll = () => {
      if (!isOnline || mutatingRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchBoard(true);
    };

    const intervalId = window.setInterval(triggerPoll, KANBAN_POLL_INTERVAL_MS);
    const onFocus = () => triggerPoll();
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [fetchBoard, isOnline]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const filterActive = isFilterActive(filter);
  const boardReadOnly = !isOnline || Boolean(board?.boardError);

  const { byColumn, unknownCards } = useMemo(() => {
    if (!board) return { byColumn: {} as Record<string, KanbanCardItem[]>, unknownCards: [] };
    return organizeBoardColumns(board);
  }, [board]);

  const relationsMap = useMemo(() => {
    if (!board) return new Map<string, KanbanCardRelationSummary>();
    return buildCardRelationsMap(board);
  }, [board]);

  const boardTags = useMemo(() => {
    return board ? collectBoardTags(board.cards) : [];
  }, [board]);

  const selectedCard = useMemo(() => {
    if (!board || !selectedCardPath) return null;
    return board.cards.find((c) => c.path === selectedCardPath) ?? null;
  }, [board, selectedCardPath]);

  const visibleByColumn = useMemo(() => {
    const out: Record<string, KanbanCardItem[]> = {};
    for (const [col, list] of Object.entries(byColumn)) {
      out[col] = list.filter((c) => cardMatchesFilter(c, filter));
    }
    return out;
  }, [byColumn, filter]);

  const visibleUnknownCards = useMemo(
    () => unknownCards.filter((c) => cardMatchesFilter(c, filter)),
    [unknownCards, filter],
  );

  const handlePatchMetadata = useCallback(
    async (card: KanbanCardItem, patch: KanbanCardMetadataPatch): Promise<boolean> => {
      if (!isOnline) {
        setActionBanner({
          kind: 'error',
          message: translate('kanban.youAreOfflineReconnectToEdit'),
        });
        return false;
      }
      setBusyAction(true);
      mutatingRef.current = true;
      pollEpochRef.current += 1;
      try {
        const tryPatch = async (expectedEtag: string, baselineMeta: KanbanCardMetadata) => {
          try {
            return await updateKanbanCardMetadata({
              path: card.path,
              expectedEtag,
              patch,
            });
          } catch (err) {
            if (err instanceof ApiError && err.status === 409 && err.details?.currentCard) {
              const diskCard = err.details.currentCard as KanbanCardItem;
              if (!havePatchedFieldsChangedOnDisk(baselineMeta, diskCard.metadata, patch)) {
                return await updateKanbanCardMetadata({
                  path: card.path,
                  expectedEtag: diskCard.etag,
                  patch,
                });
              }
              setActionBanner({
                kind: 'warning',
                message: translate('kanban.cardChangedOnDiskInThe', { value1: card.title }),
              });
              await fetchBoard(true);
              return null;
            }
            throw err;
          }
        };

        const updatedCard = await tryPatch(card.etag, card.metadata);
        if (!updatedCard) return false;

        setBoard((prev) =>
          prev
            ? {
                ...prev,
                cards: prev.cards.map((c) => (c.path === updatedCard.path ? updatedCard : c)),
              }
            : prev,
        );
        setActionBanner(null);
        return true;
      } catch (err) {
        setActionBanner({
          kind: 'error',
          message: translateError(err, translate('kanban.couldNotSaveCardMetadata')),
        });
        return false;
      } finally {
        setBusyAction(false);
        mutatingRef.current = false;
      }
    },
    [isOnline, fetchBoard],
  );

  const persistColumnOrderDelta = useCallback(
    async (
      boardSnapshot: KanbanBoardResponse,
      updatedCols: Partial<Record<string, string[]>>,
      delta: KanbanOrderMoveDelta,
    ) => {
      const nextOrder = mergeBoardOrderAfterConflict(boardSnapshot.order, updatedCols);
      try {
        const res = await updateKanbanConfig({
          path: boardSnapshot.folderPath,
          expectedEtag: boardSnapshot.etag,
          order: nextOrder,
        });
        setBoard((prev) =>
          prev ? { ...prev, etag: res.etag, columns: res.columns, order: res.order } : prev,
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          const fresh = await getKanbanBoard(boardSnapshot.folderPath);
          const mergedOrder = mergeColumnOrderDelta(fresh.order, delta);
          const retried = await updateKanbanConfig({
            path: fresh.folderPath,
            expectedEtag: fresh.etag,
            order: mergedOrder,
          });
          setBoard((prev) =>
            prev
              ? { ...fresh, etag: retried.etag, columns: retried.columns, order: retried.order }
              : prev,
          );
          return;
        }
        throw err;
      }
    },
    [],
  );

  const handleDragStart = (event: DragStartEvent) => {
    cardClicks.cancel();
    if (!board || boardReadOnly) return;
    const cardName = String(event.active.id);
    const card = board.cards.find((c) => c.name === cardName) ?? null;
    setActiveDragCard(card);
    dragOriginColRef.current = card ? resolveCardColumnKey(card, board.columns) : null;
  };

  const handleDragOver = (_event: DragOverEvent) => {
    // Visual drop-over highlight handled via useDroppable; state commits on DragEnd.
  };

  const handleDragEnd = async (event: DragEndEvent) => {
    const draggedName = String(event.active.id);
    setActiveDragCard(null);
    const originCol = dragOriginColRef.current;
    dragOriginColRef.current = null;

    if (!board || boardReadOnly || !event.over || !originCol) return;
    const draggedCard = board.cards.find((c) => c.name === draggedName);
    if (!draggedCard) return;

    const overId = String(event.over.id);
    let targetCol = parseColumnDroppableId(overId);
    let overCardName: string | null = null;
    if (!targetCol) {
      const overCard = board.cards.find((c) => c.name === overId);
      if (!overCard) return;
      targetCol = resolveCardColumnKey(overCard, board.columns);
      overCardName = overCard.name;
    }

    if (targetCol === UNKNOWN_STATUS_COLUMN_ID) {
      // Cannot drop into the synthetic Unknown Status bucket
      return;
    }

    const isCrossColumn = originCol !== targetCol;
    if (!isCrossColumn && filterActive) {
      setActionBanner({
        kind: 'info',
        message: translate('kanban.reorderingWithinAColumnIsPaused'),
      });
      return;
    }

    if (!isCrossColumn && (!overCardName || overCardName === draggedName)) {
      return;
    }

    if (draggedCard.yamlError) {
      setActionBanner({
        kind: 'error',
        message: translate('kanban.cannotMoveBecauseTheCardHas', { value1: draggedCard.title }),
      });
      return;
    }

    const prevSourceNames = (byColumn[originCol] ?? []).map((c) => c.name);
    const prevTargetNames = (byColumn[targetCol] ?? []).map((c) => c.name);

    const updatedCols: Partial<Record<string, string[]>> = {};
    if (!isCrossColumn) {
      const oldIdx = prevSourceNames.indexOf(draggedName);
      const newIdx = overCardName ? prevSourceNames.indexOf(overCardName) : -1;
      if (oldIdx === -1 || newIdx === -1 || oldIdx === newIdx) return;
      updatedCols[originCol] = arrayMove(prevSourceNames, oldIdx, newIdx);
    } else {
      if (originCol !== UNKNOWN_STATUS_COLUMN_ID) {
        updatedCols[originCol] = prevSourceNames.filter((n) => n !== draggedName);
      }
      const nextTarget = prevTargetNames.filter((n) => n !== draggedName);
      if (overCardName) {
        const idx = nextTarget.indexOf(overCardName);
        if (idx >= 0) {
          nextTarget.splice(idx, 0, draggedName);
        } else {
          nextTarget.push(draggedName);
        }
      } else {
        nextTarget.push(draggedName);
      }
      updatedCols[targetCol] = nextTarget;
    }

    const nextTargetList = updatedCols[targetCol] ?? [];
    const movedIdx = nextTargetList.indexOf(draggedName);
    const orderDelta: KanbanOrderMoveDelta = {
      cardName: draggedName,
      toCol: targetCol,
      beforeCard:
        movedIdx >= 0 && movedIdx + 1 < nextTargetList.length
          ? nextTargetList[movedIdx + 1]
          : null,
      afterCard: movedIdx > 0 ? nextTargetList[movedIdx - 1] : null,
    };

    mutatingRef.current = true;
    pollEpochRef.current += 1;
    setActionBanner(null);

    try {
      // 1. Cross-column move writes card's status in frontmatter FIRST (source of truth)
      if (isCrossColumn) {
        const baselineStatus = draggedCard.metadata.status ?? null;
        let updatedCard: KanbanCardItem;
        try {
          updatedCard = await updateKanbanCardMetadata({
            path: draggedCard.path,
            expectedEtag: draggedCard.etag,
            patch: { status: targetCol },
          });
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && err.details?.currentCard) {
            const diskCard = err.details.currentCard as KanbanCardItem;
            if ((diskCard.metadata.status ?? null) === baselineStatus) {
              updatedCard = await updateKanbanCardMetadata({
                path: draggedCard.path,
                expectedEtag: diskCard.etag,
                patch: { status: targetCol },
              });
            } else {
              setActionBanner({
                kind: 'warning',
                message: translate('kanban.cardWasMovedOnDiskThe', { value1: draggedCard.title }),
              });
              await fetchBoard(true);
              return;
            }
          } else {
            throw err;
          }
        }

        setBoard((prev) =>
          prev
            ? {
                ...prev,
                cards: prev.cards.map((c) => (c.path === updatedCard.path ? updatedCard : c)),
              }
            : prev,
        );
      }

      // 2. Persist `.kanban.md` order (with 409 delta merge-and-retry)
      await persistColumnOrderDelta(board, updatedCols, orderDelta);
    } catch (err) {
      setActionBanner({
        kind: 'error',
        message: translateError(err, translate('kanban.couldNotMoveTheCard')),
      });
      await fetchBoard(true);
    } finally {
      mutatingRef.current = false;
    }
  };

  const handleCreateCardSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!createModalCol || !board) return;
    const trimmed = createTitle.trim();
    if (!trimmed) {
      setCreateError(translate('kanban.enterACardTitle'));
      return;
    }
    if (!isOnline) {
      setCreateError(translate('kanban.youAreOffline'));
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    mutatingRef.current = true;
    pollEpochRef.current += 1;
    try {
      const content = buildNewKanbanCardContent(createModalCol);
      const created = await createFile(board.folderPath, trimmed, content);
      await fetchBoard(true);
      onBoardIndexRefresh();
      setCreateModalCol(null);
      setCreateTitle('');
      setSelectedCardPath(created.path);
    } catch (err) {
      setCreateError(translateError(err, translate('kanban.couldNotCreateTheCard')));
    } finally {
      setCreateBusy(false);
      mutatingRef.current = false;
    }
  };

  const handleSaveTitleAndBody = useCallback(
    async (
      card: KanbanCardItem,
      nextTitle: string,
      nextBody: string,
    ): Promise<{ ok: boolean; nextPath: string }> => {
      if (!isOnline) {
        setActionBanner({
          kind: 'error',
          message: translate('kanban.youAreOfflineReconnectToMake'),
        });
        return { ok: false, nextPath: card.path };
      }
      setBusyAction(true);
      mutatingRef.current = true;
      pollEpochRef.current += 1;
      setQuickPanelConflictError(null);
      let bodySaved = false;
      try {
        let activePath = card.path;

        // 1. Save body if changed (and not locked by open tab)
        const isOpenDirty = dirtyTabPaths.has(card.path);
        if (!isOpenDirty && nextBody !== card.body) {
          const fmPrefix = getFrontmatterPrefixPreserved(card.content);
          const nextFullContent = `${fmPrefix}${nextBody}`;
          try {
            await saveFile(activePath, nextFullContent, card.etag, false);
            bodySaved = true;
          } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
              setQuickPanelConflictError(
                translate('kanban.theFileChangedOnDiskAfter'),
              );
              return { ok: false, nextPath: activePath };
            }
            throw err;
          }
        }

        // 2. Rename file if title changed
        if (nextTitle.trim() && nextTitle.trim() !== card.title) {
          const renamed = await renameFile(activePath, nextTitle.trim());
          activePath = renamed.path;
          onCardRenamed(renamed.oldPath, renamed.path, renamed.name);
          onBoardIndexRefresh();

          if (renamed.kanbanRefUpdates && renamed.kanbanRefUpdates.failedCards.length > 0) {
            const failedSummary = renamed.kanbanRefUpdates.failedCards
              .map((f) => `${getBaseName(f.path)} (${f.error})`)
              .join(', ');
            setActionBanner({
              kind: 'warning',
              message: translate('kanban.theCardWasRenamedButThese', { value1: failedSummary }),
            });
          }
        }

        await fetchBoard(true);
        setSelectedCardPath(activePath);
        return { ok: true, nextPath: activePath };
      } catch (err) {
        if (bodySaved) await fetchBoard(true);
        setActionBanner({
          kind: 'error',
          message: translateError(err, translate('kanban.couldNotSaveChanges')),
        });
        return { ok: false, nextPath: card.path };
      } finally {
        setBusyAction(false);
        mutatingRef.current = false;
      }
    },
    [isOnline, dirtyTabPaths, fetchBoard, onCardRenamed, onBoardIndexRefresh],
  );

  const openCardInEditor = async (targetPath: string) => {
    if (openingEditorRef.current || activeFolderRef.current !== folderPath) return;
    openingEditorRef.current = true;
    try {
      const result = await onOpenFileInEditor(targetPath);
      if (!result.ok) {
        setActionBanner({ kind: 'error', message: result.error ?? translate('kanban.couldNotOpenTheCard') });
      }
    } catch (err) {
      setActionBanner({
        kind: 'error',
        message: translateError(err, translate('kanban.couldNotOpenTheCard')),
      });
    } finally {
      openingEditorRef.current = false;
    }
  };

  const handleSaveColumns = async (payload: {
    description: string;
    columns: KanbanColumn[];
    renameColumns: Array<{ from: string; to: string }>;
    deletedColumnMoves: Array<{ from: string; to: string }>;
  }) => {
    const snapshot = columnsModalSnapshot;
    if (!snapshot || !isOnline) return;
    setColumnsBusy(true);
    setColumnsModalError(null);
    mutatingRef.current = true;
    pollEpochRef.current += 1;
    try {
      // 1. Remap order keys for renamed / deleted columns
      const nextOrder: Record<string, string[]> = {};
      const renameFromTo = new Map(
        payload.renameColumns.map((r) => [r.from.toLocaleLowerCase('sv'), r.to]),
      );
      const deletedFromTo = new Map(
        payload.deletedColumnMoves.map((m) => [m.from.toLocaleLowerCase('sv'), m.to]),
      );

      for (const [colKey, names] of Object.entries(snapshot.order)) {
        const keyLower = colKey.toLocaleLowerCase('sv');
        const destName = renameFromTo.get(keyLower) ?? deletedFromTo.get(keyLower) ?? colKey;
        const stillExists = payload.columns.some(
          (c) => c.name.toLocaleLowerCase('sv') === destName.toLocaleLowerCase('sv'),
        );
        if (!stillExists) continue;
        const canonical =
          payload.columns.find(
            (c) => c.name.toLocaleLowerCase('sv') === destName.toLocaleLowerCase('sv'),
          )?.name ?? destName;
        nextOrder[canonical] = [...(nextOrder[canonical] ?? []), ...names];
      }

      // 2. Save `.kanban.md` + update explicit card statuses (renames & deleted-column moves) atomically after ETag check
      const combinedRenames = [...payload.renameColumns, ...payload.deletedColumnMoves];
      const configRes = await updateKanbanConfig({
        path: snapshot.folderPath,
        expectedEtag: snapshot.etag,
        description: payload.description,
        columns: payload.columns,
        order: nextOrder,
        renameColumns: combinedRenames,
      });

      // 3. Move un-statused cards from the original first column if that first column was deleted
      const failedMovePaths: string[] = [];
      const firstColLower = snapshot.columns[0]?.name.toLocaleLowerCase('sv') ?? '';
      const firstColDest = firstColLower ? deletedFromTo.get(firstColLower) : undefined;
      if (firstColDest) {
        for (const card of snapshot.cards) {
          if (card.metadata.status?.trim()) continue;
          try {
            await updateKanbanCardMetadata({
              path: card.path,
              expectedEtag: card.etag,
              patch: { status: firstColDest },
            });
          } catch (err) {
            failedMovePaths.push(
              `${card.title} (${translateError(err)})`,
            );
          }
        }
      }

      await fetchBoard(true);
      setColumnsModalSnapshot(null);

      const allFailures = [
        ...failedMovePaths,
        ...configRes.failedCards.map((f) => `${getBaseName(f.path)} (${f.error})`),
      ];
      if (allFailures.length > 0) {
        setActionBanner({
          kind: 'warning',
          message: translate('kanban.boardSettingsWereSavedButSome', { value1: allFailures.join(', ') }),
        });
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        void fetchBoard(true);
        setColumnsModalError(
          translate('kanban.theBoardConfigurationChangedOnDisk'),
        );
      } else {
        setColumnsModalError(
          translateError(err, translate('kanban.couldNotSaveBoardSettings')),
        );
      }
    } finally {
      setColumnsBusy(false);
      mutatingRef.current = false;
    }
  };

  const handleRequestTrashCard = useCallback(async (card: KanbanCardItem) => {
    try {
      const deps = await getKanbanCardDependents(card.path);
      setTrashConfirm({ card, dependentCount: deps.dependentPaths.length });
    } catch {
      setTrashConfirm({ card, dependentCount: 0 });
    }
  }, []);

  const confirmTrashCard = async () => {
    if (!trashConfirm) return;
    const { card } = trashConfirm;
    setTrashConfirm(null);
    setBusyAction(true);
    mutatingRef.current = true;
    pollEpochRef.current += 1;
    try {
      await onTrashCardFile(card.path);
      setSelectedCardPath(null);
      await fetchBoard(true);
    } catch (err) {
      setActionBanner({
        kind: 'error',
        message: translateError(err, translate('kanban.couldNotMoveTheCardTo')),
      });
    } finally {
      setBusyAction(false);
      mutatingRef.current = false;
    }
  };

  const navigateToCard = async (action: KanbanCardAction, fromDialog = false) => {
    const { destination, targetPath } = action;
    const currentBoard = fromDialog && destination === 'editor' && isOnline
      ? await fetchBoard(true)
      : latestBoardRef.current;
    if (activeFolderRef.current !== folderPath) return;
    if (!currentBoard) {
      setActionBanner({ kind: 'error', message: translate('kanban.couldNotCheckWhetherTheTarget') });
      return;
    }
    if (!currentBoard.cards.some((card) => card.path === targetPath)) {
      setActionBanner({
        kind: 'warning',
        message: translate('kanban.cardIsNoLongerOnThe', { value1: getBaseName(targetPath) }),
      });
      return;
    }
    if (destination === 'editor') {
      await openCardInEditor(targetPath);
    } else {
      setQuickPanelConflictError(null);
      setSelectedCardPath(targetPath);
    }
  };

  useLayoutEffect(() => {
    requestCardActionRef.current = (action) => {
      if (board?.folderPath !== folderPath || activeDragCard || busyAction || openingEditorRef.current) return;
      if (quickPanelRef.current) {
        quickPanelRef.current.requestCardAction(action);
      } else {
        void navigateToCard(action);
      }
    };
  });

  if (loading && !board) {
    return (
      <div className="kanban-board-shell">
        <div className="empty-state">{translate('kanban.loadingKanbanBoard')}</div>
      </div>
    );
  }

  if (loadError && !board) {
    return (
      <div className="kanban-board-shell">
        <div className="kanban-error-state">
          <Warning size={22} weight="regular" />
          <p>{loadError}</p>
          <button type="button" className="btn" onClick={() => void fetchBoard(false)}>
            {translate('aiPromptBar.tryAgain')}
          </button>
        </div>
      </div>
    );
  }

  if (!board) return null;

  const dragLabel = (id: string | number) =>
    board.cards.find((card) => card.path === id)?.title ??
    board.columns.find((column) => columnDroppableId(column.name) === id)?.name ??
    String(id);

  return (
    <div className="kanban-board-shell">
      <header className="kanban-toolbar">
        <div className="kanban-toolbar-left">
          <div className="kanban-board-heading">
            <Kanban size={18} weight="duotone" className="kanban-board-icon" aria-hidden="true" />
            <h2 className="kanban-board-title" title={board.description || board.folderPath}>
              {boardName}
            </h2>
            <span className="kanban-board-count">
              {board.cards.filter((c) => !c.metadata.archived).length} {translate('kanban.cards')}</span>
          </div>

          <div className="kanban-filter-bar">
            <div className="kanban-search-box">
              <MagnifyingGlass size={13} weight="regular" aria-hidden="true" />
              <input
                type="search"
                className="kanban-search-input"
                placeholder={translate('kanban.filterCardsAndTags')}
                aria-label={translate('kanban.filterCardsAndTags2')}
                value={filter.query}
                onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
              />
            </div>

            <select
              className="text-input kanban-filter-select"
              aria-label={translate('kanban.filterByPriority')}
              value={filter.priority}
              onChange={(e) =>
                setFilter((f) => ({
                  ...f,
                  priority: e.target.value as KanbanFilterState['priority'],
                }))
              }
            >
              <option value="">{translate('kanban.allPriorities')}</option>
              <option value="none">{translate('kanban.noPriority')}</option>
              {KANBAN_PRIORITY_OPTIONS.filter((o) => o.value).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {translate(opt.label)}
                </option>
              ))}
            </select>

            <select
              className="text-input kanban-filter-select"
              aria-label={translate('kanban.filterByTag')}
              value={filter.tag}
              onChange={(e) => setFilter((f) => ({ ...f, tag: e.target.value }))}
            >
              <option value="">{translate('kanban.allTags')}</option>
              {boardTags.map((t) => (
                <option key={t} value={t}>
                  #{t}
                </option>
              ))}
            </select>

            <label className="kanban-archived-toggle">
              <input
                type="checkbox"
                checked={filter.showArchived}
                onChange={(e) =>
                  setFilter((f) => ({ ...f, showArchived: e.target.checked }))
                }
              />
              <span>{translate('kanban.showArchived')}</span>
            </label>

            {filterActive && (
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setFilter((f) => ({ ...DEFAULT_KANBAN_FILTER, showArchived: f.showArchived }))}
              >
                {translate('folderPicker.clearFilters')}
              </button>
            )}
          </div>
        </div>

        <div className="kanban-toolbar-actions">
          <button
            type="button"
            className="btn btn-primary btn-compact"
            disabled={boardReadOnly}
            onClick={() => {
              setCreateModalCol(board.columns[0]?.name ?? translate('kanban.unprocessed'));
              setCreateTitle('');
              setCreateError(null);
            }}
          >
            <Plus size={14} weight="bold" />
            <span>{translate('kanban.newCard')}</span>
          </button>

          <button
            type="button"
            className="btn btn-compact"
            disabled={boardReadOnly}
            onClick={() => {
              setColumnsModalError(null);
              setColumnsModalSnapshot(board);
            }}
          >
            <Columns size={14} weight="regular" />
            <span>{translate('kanban.customizeBoard')}</span>
          </button>

          <button
            type="button"
            className="sm-icon-btn"
            title={translate('kanban.refreshBoard')}
            aria-label={translate('kanban.refreshKanbanBoard')}
            onClick={() => void fetchBoard(false)}
          >
            <ArrowsClockwise size={14} weight="regular" />
          </button>

          <button
            type="button"
            className="btn btn-compact"
            disabled={!isOnline}
            onClick={() => onDeactivateBoard(board.folderPath)}
            title={translate('kanban.disableKanbanBoardDeletesKanbanMd')}
          >
            {translate('workspace.disable')}
          </button>
        </div>
      </header>

      {!isOnline && (
        <div className="kanban-warning-banner" role="status">
          <Warning size={15} weight="regular" />
          <span>
            {translate('kanban.youAreOfflineTheBoardIs')}
          </span>
        </div>
      )}

      {board.boardError && (
        <div className="kanban-warning-banner kanban-warning-danger" role="alert">
          <Warning size={15} weight="regular" />
          <span>
            {board.boardError} {translate('kanban.theBoardOpensReadOnlyWith')}<code>.kanban.md</code>.
          </span>
        </div>
      )}

      {filterActive && (
        <div className="kanban-info-banner" role="status">
          <span>
            {translate('kanban.aFilterIsActiveReorderingWithin')}
          </span>
        </div>
      )}

      {actionBanner && (
        <div
          className={`kanban-warning-banner ${
            actionBanner.kind === 'error' ? 'kanban-warning-danger' : ''
          }`}
          role="alert"
        >
          <Warning size={15} weight="regular" />
          <span>{actionBanner.message}</span>
          <button
            type="button"
            className="icon-btn"
            aria-label={translate('kanban.dismissMessage')}
            onClick={() => setActionBanner(null)}
            style={{ marginLeft: 'auto' }}
          >
            <X size={13} weight="bold" />
          </button>
        </div>
      )}

      <div className="kanban-workspace">
        <div className="kanban-columns-scroll">
          <DndContext
            accessibility={{
              screenReaderInstructions: { draggable: translate('kanban.dragInstructions') },
              announcements: {
                onDragStart: ({ active }) => translate('kanban.dragStart', { card: dragLabel(active.id) }),
                onDragOver: ({ active, over }) => over
                  ? translate('kanban.dragOver', { card: dragLabel(active.id), target: dragLabel(over.id) })
                  : translate('kanban.dragOutside', { card: dragLabel(active.id) }),
                onDragEnd: ({ active, over }) => over
                  ? translate('kanban.dragEnd', { card: dragLabel(active.id), target: dragLabel(over.id) })
                  : translate('kanban.dragCancel', { card: dragLabel(active.id) }),
                onDragCancel: ({ active }) => translate('kanban.dragCancel', { card: dragLabel(active.id) }),
              },
            }}
            sensors={sensors}
            collisionDetection={closestCorners}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={(e) => void handleDragEnd(e)}
            onDragCancel={() => {
              cardClicks.cancel();
              setActiveDragCard(null);
              dragOriginColRef.current = null;
            }}
          >
            <div className="kanban-columns-track">
              {board.columns.map((col) => (
                <KanbanColumnContainer
                  key={col.name}
                  colKey={col.name}
                  title={col.name}
                  description={col.description}
                  done={col.done}
                  totalCount={(visibleByColumn[col.name] ?? []).length}
                  cards={visibleByColumn[col.name] ?? []}
                  relationsMap={relationsMap}
                  selectedCardPath={selectedCardPath}
                  dragDisabled={boardReadOnly}
                  canCreate={!boardReadOnly}
                  onCreateInColumn={(colName) => {
                    setCreateModalCol(colName);
                    setCreateTitle('');
                    setCreateError(null);
                  }}
                  onActivateCard={cardClicks.activate}
                />
              ))}

              {visibleUnknownCards.length > 0 && (
                <KanbanColumnContainer
                  key={UNKNOWN_STATUS_COLUMN_ID}
                  colKey={UNKNOWN_STATUS_COLUMN_ID}
                  title={translate('kanban.unknownStatus')}
                  done={false}
                  isUnknown
                  totalCount={visibleUnknownCards.length}
                  cards={visibleUnknownCards}
                  relationsMap={relationsMap}
                  selectedCardPath={selectedCardPath}
                  dragDisabled={boardReadOnly}
                  canCreate={false}
                  onActivateCard={cardClicks.activate}
                />
              )}
            </div>

            <DragOverlay>
              {activeDragCard ? (
                <div className="kanban-card kanban-card-overlay">
                  <CardContentInner
                    card={activeDragCard}
                    relations={relationsMap.get(activeDragCard.name)}
                  />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        </div>

        {selectedCard && (
          <KanbanQuickPanel
            ref={quickPanelRef}
            board={board}
            card={selectedCard}
            relations={relationsMap.get(selectedCard.name)}
            isOnline={isOnline}
            boardReadOnly={boardReadOnly}
            isOpenDirtyInTab={dirtyTabPaths.has(selectedCard.path)}
            busyAction={busyAction}
            textConflictError={quickPanelConflictError}
            onPatchMetadata={handlePatchMetadata}
            onSaveTitleAndBody={handleSaveTitleAndBody}
            onOpenInEditor={openCardInEditor}
            onNavigateToCard={navigateToCard}
            onOpenConflictCompare={async (c, draftBody) => {
              const draftFullContent = `${getFrontmatterPrefixPreserved(c.content)}${draftBody}`;
              await onOpenConflictCompare(c.path, draftFullContent);
            }}
            onTrashCard={handleRequestTrashCard}
            onClose={() => {
              cardClicks.cancel();
              setSelectedCardPath(null);
              setQuickPanelConflictError(null);
            }}
          />
        )}
      </div>

      {/* Create Card Dialog */}
      {createModalCol && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('kanban.createNewCard')}
          onClick={(e) => {
            if (e.target === e.currentTarget && !createBusy) setCreateModalCol(null);
          }}
        >
          <div className="modal-card kanban-create-card-modal">
            <div className="modal-header">
              <h2 className="modal-title">
                <Plus size={16} weight="regular" />
                <span>{translate('kanban.newCardIn2')} {createModalCol}</span>
              </h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setCreateModalCol(null)}
                disabled={createBusy}
                aria-label={translate('workspace.close')}
              >
                <X size={15} weight="regular" />
              </button>
            </div>
            <form className="modal-form-shell" onSubmit={handleCreateCardSubmit}>
              <div className="modal-body">
                <label className="kanban-field-label">
                  <span>{translate('kanban.cardTitleFilename')}</span>
                  <input
                    type="text"
                    className="text-input"
                    autoFocus
                    placeholder={translate('kanban.eGUpdateOnboarding')}
                    value={createTitle}
                    disabled={createBusy}
                    onChange={(e) => setCreateTitle(e.target.value)}
                  />
                </label>
                {createError && (
                  <div className="login-error" role="alert">
                    {createError}
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button
                  type="button"
                  className="btn"
                  disabled={createBusy}
                  onClick={() => setCreateModalCol(null)}
                >
                  {translate('workspace.cancel')}
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={createBusy || !createTitle.trim()}
                >
                  {createBusy ? translate('createItemModal.creating') : translate('kanban.createCard')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Customize Board Modal */}
      {columnsModalSnapshot && (
        <KanbanColumnsModal
          description={columnsModalSnapshot.description}
          columns={columnsModalSnapshot.columns}
          cards={columnsModalSnapshot.cards}
          busy={columnsBusy}
          error={columnsModalError}
          onSave={handleSaveColumns}
          onCancel={() => {
            if (!columnsBusy) setColumnsModalSnapshot(null);
          }}
        />
      )}

      {/* Trash Card Confirmation Modal */}
      {trashConfirm && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('kanban.deleteCard')}
          onClick={(e) => {
            if (e.target === e.currentTarget) setTrashConfirm(null);
          }}
        >
          <div className="modal-card kanban-confirm-modal">
            <div className="modal-header">
              <h2 className="modal-title">{translate('kanban.moveCardToTrash')}</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setTrashConfirm(null)}
                aria-label={translate('workspace.close')}
              >
                <X size={15} weight="regular" />
              </button>
            </div>
            <div className="modal-body">
              <p>
                {translate('kanban.move')} <strong>{trashConfirm.card.title}</strong> {translate('kanban.toTheTrash')}
              </p>
              {trashConfirm.dependentCount > 0 && (
                <div className="kanban-warning-banner" role="alert">
                  <Warning size={15} weight="regular" />
                  <span>
                    {trashConfirm.dependentCount}{' '}
                    {trashConfirm.dependentCount === 1
                      ? translate('kanban.otherCardReferencesThisCard')
                      : translate('kanban.otherCardsReferenceThisCard')}
                    . {translate('kanban.referencesRemain')}
                  </span>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={() => setTrashConfirm(null)}
              >
                {translate('workspace.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void confirmTrashCard()}
              >
                {translate('desktopSidebar.moveToTrash')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
