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
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { getBaseName } from '../lib/storage';
import { KanbanColumnsModal } from './KanbanColumnsModal';
import { KanbanQuickPanel } from './KanbanQuickPanel';

interface KanbanBoardViewProps {
  folderPath: string;
  isOnline: boolean;
  dirtyTabPaths: Set<string>;
  externalRefreshNonce: number;
  onOpenFileInEditor: (filePath: string) => void | Promise<void>;
  onOpenConflictCompare: (filePath: string, mineContentOverride?: string) => void | Promise<void>;
  onCardRenamed: (oldPath: string, newPath: string, newName: string) => void;
  onTrashCardFile: (cardPath: string) => Promise<void>;
  onBoardIndexRefresh: () => void;
  onDeactivateBoard: (folderPath: string) => void;
}

const PRIORITY_LABELS: Record<KanbanPriority, string> = {
  låg: 'Låg',
  normal: 'Normal',
  hög: 'Hög',
  brådskande: 'Brådskande',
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
  onSelect: (card: KanbanCardItem) => void;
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
            title={`Prioritet: ${PRIORITY_LABELS[card.metadata.priority]}`}
          >
            {PRIORITY_LABELS[card.metadata.priority]}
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
              <span>Ogiltig YAML</span>
            </span>
          )}
          {relations?.isBlocked && (
            <span
              className="kanban-card-chip is-blocked"
              title={`Blockerad av: ${relations.blockers
                .filter((b) => b.isUnsolved)
                .map((b) => b.resolvedCard?.title ?? b.raw)
                .join(', ')}`}
            >
              <Prohibit size={12} weight="bold" />
              <span>Blockerad</span>
            </span>
          )}
          {(relations?.hasParentCycle || relations?.hasBlockedByCycle) && (
            <span
              className="kanban-card-chip is-warning"
              title="Cirkulär relation upptäckt i YAML"
            >
              <Warning size={12} weight="regular" />
              <span>Cykel</span>
            </span>
          )}
          {relations?.hasBrokenRef && (
            <span
              className="kanban-card-chip is-warning"
              title="Bruten referens till saknat kort"
            >
              <LinkBreak size={12} weight="regular" />
              <span>Bruten ref</span>
            </span>
          )}
          {relations && relations.childrenTotal > 0 && (
            <span className="kanban-card-chip is-progress" title="Klara delkort">
              <GitBranch size={12} weight="regular" />
              <span>
                {relations.childrenDone}/{relations.childrenTotal} klara
              </span>
            </span>
          )}
          {card.metadata.archived && (
            <span className="kanban-card-chip is-archived">
              <Archive size={12} weight="regular" />
              <span>Arkiverad</span>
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
  onSelect,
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
      onClick={() => onSelect(card)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(card);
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
  done: boolean;
  isUnknown?: boolean;
  totalCount: number;
  cards: KanbanCardItem[];
  relationsMap: Map<string, KanbanCardRelationSummary>;
  selectedCardPath: string | null;
  dragDisabled: boolean;
  canCreate: boolean;
  onCreateInColumn?: (colName: string) => void;
  onSelectCard: (card: KanbanCardItem) => void;
}

function KanbanColumnContainer({
  colKey,
  title,
  done,
  isUnknown = false,
  totalCount,
  cards,
  relationsMap,
  selectedCardPath,
  dragDisabled,
  canCreate,
  onCreateInColumn,
  onSelectCard,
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
              aria-label="Färdig-kolumn"
            />
          )}
          <h3 className="kanban-column-title">{title}</h3>
          <span className="kanban-column-count" title="Antal kort i kolumnen">
            {totalCount}
          </span>
        </div>
        {!isUnknown && canCreate && onCreateInColumn && (
          <button
            type="button"
            className="sm-icon-btn"
            onClick={() => onCreateInColumn(colKey)}
            title={`Nytt kort i ${title}`}
            aria-label={`Nytt kort i ${title}`}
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
              {isUnknown ? 'Inga kort' : 'Inga kort ännu'}
            </div>
          ) : (
            cards.map((card) => (
              <SortableKanbanCard
                key={card.name}
                card={card}
                relations={relationsMap.get(card.name)}
                isSelected={selectedCardPath === card.path}
                dragDisabled={dragDisabled}
                onSelect={onSelectCard}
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
  const [quickPanelConflictError, setQuickPanelConflictError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Create Card dialog state
  const [createModalCol, setCreateModalCol] = useState<string | null>(null);
  const [createTitle, setCreateTitle] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Columns customization modal state
  const [columnsModalOpen, setColumnsModalOpen] = useState(false);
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
        if (silent && pollEpochRef.current !== startEpoch) {
          return;
        }
        setBoard(next);
        setLoadError(null);
      } catch (err) {
        if (!silent || !board) {
          setLoadError(err instanceof ApiError ? err.message : 'Kunde inte hämta kanbanbrädan.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [folderPath],
  );

  useEffect(() => {
    setSelectedCardPath(null);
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
          message: 'Du är offline. Ändringar på kanbanbrädan kräver anslutning.',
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
                message: `Kortet "${card.title}" ändrades samtidigt på disk (samma fält). Brädan laddades om från disk.`,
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
          message: err instanceof ApiError ? err.message : 'Kunde inte spara kortets metadata.',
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
        message: 'Omordning inom kolumn är pausad medan filter eller sökning är aktivt.',
      });
      return;
    }

    if (!isCrossColumn && (!overCardName || overCardName === draggedName)) {
      return;
    }

    if (draggedCard.yamlError) {
      setActionBanner({
        kind: 'error',
        message: `Kan inte flytta "${draggedCard.title}" eftersom kortets YAML frontmatter är ogiltig.`,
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
                message: `Kortet "${draggedCard.title}" flyttades samtidigt på disk. Brädan uppdaterades från disk.`,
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
        message: err instanceof ApiError ? err.message : 'Kunde inte flytta kortet.',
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
      setCreateError('Ange en titel för kortet.');
      return;
    }
    if (!isOnline) {
      setCreateError('Du är offline.');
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
      setCreateError(err instanceof ApiError ? err.message : 'Kunde inte skapa kort.');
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
          message: 'Du är offline. Ändringar kräver anslutning.',
        });
        return { ok: false, nextPath: card.path };
      }
      setBusyAction(true);
      mutatingRef.current = true;
      pollEpochRef.current += 1;
      setQuickPanelConflictError(null);
      try {
        let activePath = card.path;
        let activeEtag = card.etag;
        let activeContent = card.content;

        // 1. Save body if changed (and not locked by open tab)
        const isOpenDirty = dirtyTabPaths.has(card.path);
        if (!isOpenDirty && nextBody !== card.body) {
          const fmPrefix = getFrontmatterPrefixPreserved(activeContent);
          const nextFullContent = `${fmPrefix}${nextBody}`;
          try {
            const saved = await saveFile(activePath, nextFullContent, activeEtag, false);
            activeEtag = saved.etag;
            activeContent = nextFullContent;
          } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
              setQuickPanelConflictError(
                'Filen har ändrats på disk sedan panelen öppnades.',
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
              message: `Kortet döptes om, men följande refererande kort kunde inte uppdateras automatiskt: ${failedSummary}`,
            });
          }
        }

        await fetchBoard(true);
        setSelectedCardPath(activePath);
        return { ok: true, nextPath: activePath };
      } catch (err) {
        setActionBanner({
          kind: 'error',
          message: err instanceof ApiError ? err.message : 'Kunde inte spara ändringar.',
        });
        return { ok: false, nextPath: card.path };
      } finally {
        setBusyAction(false);
        mutatingRef.current = false;
      }
    },
    [isOnline, dirtyTabPaths, fetchBoard, onCardRenamed, onBoardIndexRefresh],
  );

  const handleOpenInEditor = useCallback(
    async (card: KanbanCardItem, unsavedTitle: string, unsavedBody: string) => {
      const trimmed = unsavedTitle.trim();
      const titleDirty = trimmed.length > 0 && trimmed !== card.title;
      const bodyDirty = !dirtyTabPaths.has(card.path) && unsavedBody !== card.body;
      let targetPath = card.path;

      if (titleDirty || bodyDirty) {
        const res = await handleSaveTitleAndBody(card, trimmed || card.title, unsavedBody);
        if (!res.ok) return;
        targetPath = res.nextPath;
      }
      await onOpenFileInEditor(targetPath);
    },
    [dirtyTabPaths, handleSaveTitleAndBody, onOpenFileInEditor],
  );

  const handleSaveColumns = async (payload: {
    columns: KanbanColumn[];
    renameColumns: Array<{ from: string; to: string }>;
    deletedColumnMoves: Array<{ from: string; to: string }>;
  }) => {
    if (!board || !isOnline) return;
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

      for (const [colKey, names] of Object.entries(board.order)) {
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
        path: board.folderPath,
        expectedEtag: board.etag,
        columns: payload.columns,
        order: nextOrder,
        renameColumns: combinedRenames,
      });

      // 3. Move un-statused cards from the original first column if that first column was deleted
      const failedMovePaths: string[] = [];
      const firstColLower = board.columns[0]?.name.toLocaleLowerCase('sv') ?? '';
      const firstColDest = firstColLower ? deletedFromTo.get(firstColLower) : undefined;
      if (firstColDest) {
        for (const card of board.cards) {
          if (card.metadata.status?.trim()) continue;
          try {
            await updateKanbanCardMetadata({
              path: card.path,
              expectedEtag: card.etag,
              patch: { status: firstColDest },
            });
          } catch (err) {
            failedMovePaths.push(
              `${card.title} (${err instanceof ApiError ? err.message : 'fel'})`,
            );
          }
        }
      }

      await fetchBoard(true);
      setColumnsModalOpen(false);

      const allFailures = [
        ...failedMovePaths,
        ...configRes.failedCards.map((f) => `${getBaseName(f.path)} (${f.error})`),
      ];
      if (allFailures.length > 0) {
        setActionBanner({
          kind: 'warning',
          message: `Kolumner sparades, men vissa kort kunde inte uppdateras: ${allFailures.join(', ')}`,
        });
      }
    } catch (err) {
      setColumnsModalError(
        err instanceof ApiError ? err.message : 'Kunde inte spara kolumninställningarna.',
      );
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
        message: err instanceof ApiError ? err.message : 'Kunde inte flytta kortet till papperskorgen.',
      });
    } finally {
      setBusyAction(false);
      mutatingRef.current = false;
    }
  };

  if (loading && !board) {
    return (
      <div className="kanban-board-shell">
        <div className="empty-state">Laddar kanbanbräda…</div>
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
            Försök igen
          </button>
        </div>
      </div>
    );
  }

  if (!board) return null;

  return (
    <div className="kanban-board-shell">
      <header className="kanban-toolbar">
        <div className="kanban-toolbar-left">
          <div className="kanban-board-heading">
            <Kanban size={18} weight="duotone" className="kanban-board-icon" aria-hidden="true" />
            <h2 className="kanban-board-title" title={board.folderPath}>
              {boardName}
            </h2>
            <span className="kanban-board-count">
              {board.cards.filter((c) => !c.metadata.archived).length} kort
            </span>
          </div>

          <div className="kanban-filter-bar">
            <div className="kanban-search-box">
              <MagnifyingGlass size={13} weight="regular" aria-hidden="true" />
              <input
                type="search"
                className="kanban-search-input"
                placeholder="Filtrera kort och taggar…"
                aria-label="Filtrera kort och taggar"
                value={filter.query}
                onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
              />
            </div>

            <select
              className="text-input kanban-filter-select"
              aria-label="Filtrera efter prioritet"
              value={filter.priority}
              onChange={(e) =>
                setFilter((f) => ({
                  ...f,
                  priority: e.target.value as KanbanFilterState['priority'],
                }))
              }
            >
              <option value="">Alla prioriteter</option>
              <option value="none">Ingen prioritet</option>
              {KANBAN_PRIORITY_OPTIONS.filter((o) => o.value).map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            <select
              className="text-input kanban-filter-select"
              aria-label="Filtrera efter tagg"
              value={filter.tag}
              onChange={(e) => setFilter((f) => ({ ...f, tag: e.target.value }))}
            >
              <option value="">Alla taggar</option>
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
              <span>Visa arkiverade</span>
            </label>

            {filterActive && (
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setFilter((f) => ({ ...DEFAULT_KANBAN_FILTER, showArchived: f.showArchived }))}
              >
                Rensa filter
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
              setCreateModalCol(board.columns[0]?.name ?? 'Obearbetad');
              setCreateTitle('');
              setCreateError(null);
            }}
          >
            <Plus size={14} weight="bold" />
            <span>Nytt kort</span>
          </button>

          <button
            type="button"
            className="btn btn-compact"
            disabled={boardReadOnly}
            onClick={() => {
              setColumnsModalError(null);
              setColumnsModalOpen(true);
            }}
          >
            <Columns size={14} weight="regular" />
            <span>Anpassa kolumner</span>
          </button>

          <button
            type="button"
            className="sm-icon-btn"
            title="Uppdatera bräda"
            aria-label="Uppdatera kanbanbräda"
            onClick={() => void fetchBoard(false)}
          >
            <ArrowsClockwise size={14} weight="regular" />
          </button>

          <button
            type="button"
            className="btn btn-compact"
            disabled={!isOnline}
            onClick={() => onDeactivateBoard(board.folderPath)}
            title="Avaktivera kanbanbräda (tar bort .kanban.md, lämnar alla .md-filer orörda)"
          >
            Avaktivera
          </button>
        </div>
      </header>

      {!isOnline && (
        <div className="kanban-warning-banner" role="status">
          <Warning size={15} weight="regular" />
          <span>
            Anslutning saknas — brädan visas i skrivskyddat läge tills nätverket är tillbaka.
          </span>
        </div>
      )}

      {board.boardError && (
        <div className="kanban-warning-banner kanban-warning-danger" role="alert">
          <Warning size={15} weight="regular" />
          <span>
            {board.boardError} Brädan öppnas skrivskyddad med standardkolumner utan att skriva
            över <code>.kanban.md</code>.
          </span>
        </div>
      )}

      {filterActive && (
        <div className="kanban-info-banner" role="status">
          <span>
            Filter aktivt — sortering inom samma kolumn är pausad för att skydda ordningen på
            dolda kort. Du kan fortfarande dra kort mellan kolumner.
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
            aria-label="Stäng meddelande"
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
            sensors={sensors}
            collisionDetection={closestCorners}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={(e) => void handleDragEnd(e)}
            onDragCancel={() => {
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
                  onSelectCard={(card) => {
                    setQuickPanelConflictError(null);
                    setSelectedCardPath(card.path);
                  }}
                />
              ))}

              {visibleUnknownCards.length > 0 && (
                <KanbanColumnContainer
                  key={UNKNOWN_STATUS_COLUMN_ID}
                  colKey={UNKNOWN_STATUS_COLUMN_ID}
                  title="Okänd status"
                  done={false}
                  isUnknown
                  totalCount={visibleUnknownCards.length}
                  cards={visibleUnknownCards}
                  relationsMap={relationsMap}
                  selectedCardPath={selectedCardPath}
                  dragDisabled={boardReadOnly}
                  canCreate={false}
                  onSelectCard={(card) => {
                    setQuickPanelConflictError(null);
                    setSelectedCardPath(card.path);
                  }}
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
            board={board}
            card={selectedCard}
            relations={relationsMap.get(selectedCard.name)}
            isOnline={isOnline}
            boardReadOnly={boardReadOnly}
            isOpenDirtyInTab={dirtyTabPaths.has(selectedCard.path)}
            busyAction={busyAction}
            textConflictError={quickPanelConflictError}
            onPatchMetadata={handlePatchMetadata}
            onSaveTitleAndBody={async (c, nextTitle, nextBody) => {
              const res = await handleSaveTitleAndBody(c, nextTitle, nextBody);
              return res.ok;
            }}
            onOpenInEditor={handleOpenInEditor}
            onOpenConflictCompare={async (c, draftBody) => {
              const draftFullContent = `${getFrontmatterPrefixPreserved(c.content)}${draftBody}`;
              await onOpenConflictCompare(c.path, draftFullContent);
            }}
            onTrashCard={handleRequestTrashCard}
            onSelectCardByName={(name) => {
              const target = board.cards.find((c) => c.name === name);
              if (target) {
                setQuickPanelConflictError(null);
                setSelectedCardPath(target.path);
              }
            }}
            onClose={() => {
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
          aria-label="Skapa nytt kort"
          onClick={(e) => {
            if (e.target === e.currentTarget && !createBusy) setCreateModalCol(null);
          }}
        >
          <div className="modal-card kanban-create-card-modal">
            <div className="modal-header">
              <h2 className="modal-title">
                <Plus size={16} weight="regular" />
                <span>Nytt kort i {createModalCol}</span>
              </h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setCreateModalCol(null)}
                disabled={createBusy}
                aria-label="Stäng"
              >
                <X size={15} weight="regular" />
              </button>
            </div>
            <form className="modal-form-shell" onSubmit={handleCreateCardSubmit}>
              <div className="modal-body">
                <label className="kanban-field-label">
                  <span>Kortets titel (filnamn)</span>
                  <input
                    type="text"
                    className="text-input"
                    autoFocus
                    placeholder="T.ex. Uppdatera onboarding…"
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
                  Avbryt
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={createBusy || !createTitle.trim()}
                >
                  {createBusy ? 'Skapar…' : 'Skapa kort'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Customize Columns Modal */}
      {columnsModalOpen && (
        <KanbanColumnsModal
          columns={board.columns}
          cards={board.cards}
          busy={columnsBusy}
          error={columnsModalError}
          onSave={handleSaveColumns}
          onCancel={() => {
            if (!columnsBusy) setColumnsModalOpen(false);
          }}
        />
      )}

      {/* Trash Card Confirmation Modal */}
      {trashConfirm && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Ta bort kort"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTrashConfirm(null);
          }}
        >
          <div className="modal-card kanban-confirm-modal">
            <div className="modal-header">
              <h2 className="modal-title">Flytta kort till papperskorg?</h2>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setTrashConfirm(null)}
                aria-label="Stäng"
              >
                <X size={15} weight="regular" />
              </button>
            </div>
            <div className="modal-body">
              <p>
                Är du säker på att du vill flytta <strong>{trashConfirm.card.title}</strong> till
                papperskorgen?
              </p>
              {trashConfirm.dependentCount > 0 && (
                <div className="kanban-warning-banner" role="alert">
                  <Warning size={15} weight="regular" />
                  <span>
                    {trashConfirm.dependentCount}{' '}
                    {trashConfirm.dependentCount === 1
                      ? 'annat kort refererar till det här kortet'
                      : 'andra kort refererar till det här kortet'}
                    . Referenserna lämnas kvar så att allt återställs om du tar tillbaka kortet
                    från papperskorgen.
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
                Avbryt
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void confirmTrashCard()}
              >
                Flytta till papperskorg
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
