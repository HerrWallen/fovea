import { type TranslationKey } from '../i18n/translations';
import { normalizePathKey, samePath } from './path-normalize';
export const KANBAN_POLL_INTERVAL_MS = 4000;
export const UNKNOWN_STATUS_COLUMN_ID = '__unknown_status__';

export type KanbanPriority = 'låg' | 'normal' | 'hög' | 'brådskande';

export const KANBAN_PRIORITY_OPTIONS: Array<{ value: KanbanPriority | ''; label: TranslationKey }> = [
  { value: '', label: 'kanban.noPriority' },
  { value: 'låg', label: 'kanban.low' },
  { value: 'normal', label: 'kanban.normal' },
  { value: 'hög', label: 'kanban.high' },
  { value: 'brådskande', label: 'kanban.urgent' },
];

export interface KanbanColumn {
  name: string;
  done: boolean;
  description?: string;
}

export interface KanbanCardMetadata {
  status: string | null;
  priority: KanbanPriority | null;
  tags: string[];
  parent: string | null;
  blocked_by: string[];
  archived: boolean;
}

export interface KanbanCardMetadataPatch {
  status?: string | null;
  priority?: KanbanPriority | null;
  tags?: string[];
  parent?: string | null;
  blocked_by?: string[];
  archived?: boolean;
}

export interface KanbanCardItem {
  path: string;
  name: string;
  title: string;
  etag: string;
  mtime: string;
  birthtime?: string;
  size: number;
  metadata: KanbanCardMetadata;
  body: string;
  content: string;
  yamlError: string | null;
  readOnly: boolean;
  encodingWarning: boolean;
  tooLargeError?: { size: number; maxBytes: number } | null;
}

export interface KanbanBoardResponse {
  folderPath: string;
  etag: string;
  version: number;
  description?: string;
  columns: KanbanColumn[];
  order: Record<string, string[]>;
  boardError: string | null;
  cards: KanbanCardItem[];
}

export interface KanbanConfigUpdateResponse {
  etag: string;
  description?: string;
  columns: KanbanColumn[];
  order: Record<string, string[]>;
  updatedCards: string[];
  failedCards: Array<{ path: string; error: string }>;
}

export interface KanbanCardDependentsResponse {
  isKanbanCard: boolean;
  dependentPaths: string[];
}

export interface KanbanBlockerStatus {
  raw: string;
  resolvedCard: KanbanCardItem | null;
  isUnsolved: boolean;
  isBroken: boolean;
  ambiguous: boolean;
}

export interface KanbanCardRelationSummary {
  isBlocked: boolean;
  blockers: KanbanBlockerStatus[];
  parentRef: {
    raw: string | null;
    resolvedCard: KanbanCardItem | null;
    isBroken: boolean;
    ambiguous: boolean;
  };
  childrenTotal: number;
  childrenDone: number;
  hasBrokenRef: boolean;
  hasParentCycle: boolean;
  hasBlockedByCycle: boolean;
}

export interface KanbanFilterState {
  query: string;
  priority: '' | 'none' | KanbanPriority;
  tag: string;
  showArchived: boolean;
}

export const DEFAULT_KANBAN_FILTER: KanbanFilterState = {
  query: '',
  priority: '',
  tag: '',
  showArchived: false,
};

export function isFilterActive(filter: KanbanFilterState): boolean {
  return Boolean(filter.query.trim() || filter.priority || filter.tag);
}

export function unwrapWikiRef(raw: string): string {
  let value = raw.trim();
  if (value.startsWith('[[') && value.endsWith(']]') && value.length >= 4) {
    value = value.slice(2, -2).trim();
  }
  const pipeIndex = value.indexOf('|');
  if (pipeIndex !== -1) {
    value = value.slice(0, pipeIndex).trim();
  }
  if (/\.md$/i.test(value)) {
    value = value.slice(0, -3).trim();
  }
  return value.normalize('NFC');
}

export function resolveCardByRef(
  rawRef: string,
  cards: KanbanCardItem[],
): { card: KanbanCardItem | null; ambiguous: boolean } {
  const targetStem = unwrapWikiRef(rawRef);
  if (!targetStem) return { card: null, ambiguous: false };

  const entries = cards.map((card) => ({
    card,
    stem: card.name.replace(/\.md$/i, '').normalize('NFC'),
  }));

  const exact = entries.filter((e) => e.stem === targetStem);
  if (exact.length === 1) return { card: exact[0].card, ambiguous: false };
  if (exact.length > 1) return { card: null, ambiguous: true };

  const lower = targetStem.toLocaleLowerCase('sv');
  const ciMatches = entries.filter((e) => e.stem.toLocaleLowerCase('sv') === lower);
  if (ciMatches.length === 1) return { card: ciMatches[0].card, ambiguous: false };
  if (ciMatches.length > 1) return { card: null, ambiguous: true };

  return { card: null, ambiguous: false };
}

export function formatYamlScalarForCard(value: string): string {
  const needsQuotes =
    value.length === 0 ||
    value.trim() !== value ||
    /^(?:true|false|yes|no|on|off|null|~)$/i.test(value) ||
    /^-?\d+(?:\.\d+)?$/.test(value) ||
    /^[-?:,\[\]{}#&*!|>'"%@`]/.test(value) ||
    value.includes(': ') ||
    value.endsWith(':') ||
    value.includes(' #') ||
    value.startsWith('#') ||
    value.includes('\n') ||
    value.includes('\r') ||
    value.includes('[[');
  return needsQuotes ? JSON.stringify(value) : value;
}

export function buildNewKanbanCardContent(status: string): string {
  return `---\nstatus: ${formatYamlScalarForCard(status)}\n---\n\n`;
}

export function resolveCardColumnKey(
  card: KanbanCardItem,
  columns: KanbanColumn[],
): string {
  const rawStatus = card.metadata.status?.trim() ?? '';
  if (!rawStatus) {
    return columns[0]?.name ?? UNKNOWN_STATUS_COLUMN_ID;
  }
  const lowered = rawStatus.normalize('NFC').toLocaleLowerCase('sv');
  const matched = columns.find((col) => col.name.normalize('NFC').toLocaleLowerCase('sv') === lowered);
  return matched ? matched.name : UNKNOWN_STATUS_COLUMN_ID;
}

export function isCardInDoneColumn(card: KanbanCardItem, columns: KanbanColumn[]): boolean {
  const colKey = resolveCardColumnKey(card, columns);
  if (colKey === UNKNOWN_STATUS_COLUMN_ID) return false;
  const col = columns.find((c) => samePath(c.name, colKey));
  return Boolean(col?.done);
}

function getCardTimestampMs(card: KanbanCardItem): number {
  const iso = card.birthtime || card.mtime;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

function getColumnOrderList(order: Record<string, string[]>, colName: string): string[] {
  if (Array.isArray(order[colName])) {
    return order[colName];
  }
  const lower = colName.normalize('NFC').toLocaleLowerCase('sv');
  for (const [k, list] of Object.entries(order)) {
    if (k.normalize('NFC').toLocaleLowerCase('sv') === lower && Array.isArray(list)) {
      return list;
    }
  }
  return [];
}

/**
 * Groups all cards by column key and sorts within each column using `.kanban.md`'s order first,
 * followed by newly-discovered cards sorted oldest-first with deterministic filename tie-breaker.
 */
export function organizeBoardColumns(board: KanbanBoardResponse): {
  byColumn: Record<string, KanbanCardItem[]>;
  unknownCards: KanbanCardItem[];
} {
  const byColumn: Record<string, KanbanCardItem[]> = {};
  for (const col of board.columns) {
    byColumn[col.name] = [];
  }
  const unknownCards: KanbanCardItem[] = [];

  for (const card of board.cards) {
    const colKey = resolveCardColumnKey(card, board.columns);
    if (colKey === UNKNOWN_STATUS_COLUMN_ID) {
      unknownCards.push(card);
    } else {
      byColumn[colKey].push(card);
    }
  }

  for (const col of board.columns) {
    const cardsInCol = byColumn[col.name];
    const orderList = getColumnOrderList(board.order, col.name);
    const rankMap = new Map<string, number>();
    orderList.forEach((name, idx) => {
      const key = normalizePathKey(name);
      if (!rankMap.has(key)) rankMap.set(key, idx);
    });

    cardsInCol.sort((a, b) => {
      const rankA = rankMap.get(normalizePathKey(a.name));
      const rankB = rankMap.get(normalizePathKey(b.name));
      if (rankA !== undefined && rankB !== undefined) return rankA - rankB;
      if (rankA !== undefined) return -1;
      if (rankB !== undefined) return 1;

      const timeDiff = getCardTimestampMs(a) - getCardTimestampMs(b);
      if (timeDiff !== 0) return timeDiff;
      return a.name.localeCompare(b.name, 'sv', { numeric: true, sensitivity: 'base' });
    });
  }

  unknownCards.sort((a, b) =>
    a.name.localeCompare(b.name, 'sv', { numeric: true, sensitivity: 'base' }),
  );

  return { byColumn, unknownCards };
}

/**
 * Checks whether setting `candidateParentName` as `cardName`'s parent would create a cycle or self-loop.
 */
export function wouldCreateParentCycle(
  cardName: string,
  candidateParentName: string,
  cards: KanbanCardItem[],
): boolean {
  if (cardName === candidateParentName) return true;
  const byName = new Map(cards.map((c) => [c.name, c]));
  const visited = new Set<string>([cardName]);
  let cursorName: string | null = candidateParentName;

  while (cursorName) {
    if (visited.has(cursorName)) return true;
    visited.add(cursorName);
    const card = byName.get(cursorName);
    if (!card || !card.metadata.parent) break;
    const res = resolveCardByRef(card.metadata.parent, cards);
    cursorName = res.card ? res.card.name : null;
  }
  return false;
}

/**
 * Checks whether adding `candidateBlockerName` to `cardName`'s `blocked_by` list would create a cycle or self-loop.
 */
export function wouldCreateBlockedByCycle(
  cardName: string,
  candidateBlockerName: string,
  cards: KanbanCardItem[],
): boolean {
  if (cardName === candidateBlockerName) return true;
  const byName = new Map(cards.map((c) => [c.name, c]));
  const visited = new Set<string>();
  const stack: string[] = [candidateBlockerName];

  while (stack.length > 0) {
    const currentName = stack.pop()!;
    if (currentName === cardName) return true;
    if (visited.has(currentName)) continue;
    visited.add(currentName);

    const card = byName.get(currentName);
    if (!card) continue;
    for (const ref of card.metadata.blocked_by) {
      const res = resolveCardByRef(ref, cards);
      if (res.card) {
        stack.push(res.card.name);
      }
    }
  }
  return false;
}

function detectDirectedCycleMembers(
  edges: Map<string, string[]>,
): Set<string> {
  const inCycle = new Set<string>();
  const indexMap = new Map<string, number>();
  const lowlinkMap = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  let currentIndex = 0;

  const strongConnect = (node: string) => {
    indexMap.set(node, currentIndex);
    lowlinkMap.set(node, currentIndex);
    currentIndex += 1;
    stack.push(node);
    onStack.add(node);

    for (const next of edges.get(node) ?? []) {
      if (!indexMap.has(next)) {
        strongConnect(next);
        lowlinkMap.set(node, Math.min(lowlinkMap.get(node)!, lowlinkMap.get(next)!));
      } else if (onStack.has(next)) {
        lowlinkMap.set(node, Math.min(lowlinkMap.get(node)!, indexMap.get(next)!));
      }
    }

    if (lowlinkMap.get(node) === indexMap.get(node)) {
      const component: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
        if (w === node) break;
      }
      if (component.length >= 2) {
        for (const member of component) {
          inCycle.add(member);
        }
      } else if (component.length === 1) {
        const single = component[0];
        if ((edges.get(single) ?? []).includes(single)) {
          inCycle.add(single);
        }
      }
    }
  };

  for (const node of edges.keys()) {
    if (!indexMap.has(node)) {
      strongConnect(node);
    }
  }
  return inCycle;
}

export function buildCardRelationsMap(
  board: KanbanBoardResponse,
): Map<string, KanbanCardRelationSummary> {
  const parentEdges = new Map<string, string[]>();
  const blockedEdges = new Map<string, string[]>();

  for (const card of board.cards) {
    const pList: string[] = [];
    if (card.metadata.parent) {
      const res = resolveCardByRef(card.metadata.parent, board.cards);
      if (res.card) pList.push(res.card.name);
    }
    parentEdges.set(card.name, pList);

    const bList: string[] = [];
    for (const ref of card.metadata.blocked_by) {
      const res = resolveCardByRef(ref, board.cards);
      if (res.card) bList.push(res.card.name);
    }
    blockedEdges.set(card.name, bList);
  }

  const parentCycles = detectDirectedCycleMembers(parentEdges);
  const blockedCycles = detectDirectedCycleMembers(blockedEdges);

  // Direct children progress per parent card name (all cards, including archived!)
  const childrenStats = new Map<string, { total: number; done: number }>();
  for (const card of board.cards) {
    if (!card.metadata.parent) continue;
    const res = resolveCardByRef(card.metadata.parent, board.cards);
    if (!res.card) continue;
    const current = childrenStats.get(res.card.name) ?? { total: 0, done: 0 };
    current.total += 1;
    if (isCardInDoneColumn(card, board.columns)) {
      current.done += 1;
    }
    childrenStats.set(res.card.name, current);
  }

  const result = new Map<string, KanbanCardRelationSummary>();
  for (const card of board.cards) {
    let parentRef: KanbanCardRelationSummary['parentRef'] = {
      raw: null,
      resolvedCard: null,
      isBroken: false,
      ambiguous: false,
    };
    if (card.metadata.parent) {
      const res = resolveCardByRef(card.metadata.parent, board.cards);
      parentRef = {
        raw: card.metadata.parent,
        resolvedCard: res.card,
        isBroken: !res.card,
        ambiguous: res.ambiguous,
      };
    }

    const blockers: KanbanBlockerStatus[] = card.metadata.blocked_by.map((raw) => {
      const res = resolveCardByRef(raw, board.cards);
      const isBroken = !res.card;
      const isUnsolved = res.card ? !isCardInDoneColumn(res.card, board.columns) : false;
      return {
        raw,
        resolvedCard: res.card,
        isUnsolved,
        isBroken,
        ambiguous: res.ambiguous,
      };
    });

    const cStats = childrenStats.get(card.name) ?? { total: 0, done: 0 };
    const isBlocked = blockers.some((b) => b.isUnsolved);
    const hasBrokenRef = parentRef.isBroken || blockers.some((b) => b.isBroken);

    result.set(card.name, {
      isBlocked,
      blockers,
      parentRef,
      childrenTotal: cStats.total,
      childrenDone: cStats.done,
      hasBrokenRef,
      hasParentCycle: parentCycles.has(card.name),
      hasBlockedByCycle: blockedCycles.has(card.name),
    });
  }

  return result;
}

export function cardMatchesFilter(card: KanbanCardItem, filter: KanbanFilterState): boolean {
  if (!filter.showArchived && card.metadata.archived) {
    return false;
  }

  if (filter.priority === 'none') {
    if (card.metadata.priority !== null) return false;
  } else if (filter.priority) {
    if (card.metadata.priority !== filter.priority) return false;
  }

  if (filter.tag) {
    const tagLower = filter.tag.normalize('NFC').toLocaleLowerCase('sv');
    if (!card.metadata.tags.some((t) => t.normalize('NFC').toLocaleLowerCase('sv') === tagLower)) {
      return false;
    }
  }

  const q = filter.query.trim().normalize('NFC').toLocaleLowerCase('sv');
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    const hay = `${card.title} ${card.metadata.tags.join(' ')}`.normalize('NFC').toLocaleLowerCase('sv');
    if (!terms.every((t) => hay.includes(t))) {
      return false;
    }
  }

  return true;
}

export function collectBoardTags(cards: KanbanCardItem[]): string[] {
  const seen = new Map<string, string>();
  for (const card of cards) {
    for (const tag of card.metadata.tags) {
      const key = tag.normalize('NFC').toLocaleLowerCase('sv');
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return Array.from(seen.values()).sort((a, b) =>
    a.localeCompare(b, 'sv', { numeric: true, sensitivity: 'base' }),
  );
}

/**
 * Rebuilds a full explicit `order` dictionary matching current visual column buckets
 * after a local reorder or cross-column move, keeping unknown/archived entries deterministic.
 */
export function buildUpdatedOrderMap(
  columns: KanbanColumn[],
  byColumn: Record<string, KanbanCardItem[]>,
): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const col of columns) {
    const list = (byColumn[col.name] ?? []).map((c) => c.name);
    if (list.length > 0) {
      next[col.name] = list;
    }
  }
  return next;
}

export interface KanbanOrderMoveDelta {
  cardName: string;
  toCol: string;
  beforeCard: string | null;
  afterCard: string | null;
}

/**
 * Merges a locally-changed column ordering on top of an updated `.kanban.md` order map after HTTP 409.
 */
export function mergeBoardOrderAfterConflict(
  diskOrder: Record<string, string[]>,
  updatedCols: Partial<Record<string, string[]>>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = { ...diskOrder };
  for (const [col, list] of Object.entries(updatedCols)) {
    if (!list || list.length === 0) {
      delete merged[col];
    } else {
      merged[col] = list;
    }
  }
  return merged;
}

/**
 * Applies a single card move delta onto the latest disk `order` map so concurrent
 * card additions/reorders in the same column are preserved on HTTP 409 retry.
 */
export function mergeColumnOrderDelta(
  diskOrder: Record<string, string[]>,
  delta: KanbanOrderMoveDelta,
): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const [col, list] of Object.entries(diskOrder)) {
    const filtered = list.filter((name) => !samePath(name, delta.cardName));
    if (filtered.length > 0) {
      merged[col] = filtered;
    }
  }
  const targetList = [...(merged[delta.toCol] ?? [])];
  let insertIdx = targetList.length;
  if (delta.beforeCard) {
    const idx = targetList.findIndex((n) => samePath(n, delta.beforeCard!));
    if (idx !== -1) insertIdx = idx;
  } else if (delta.afterCard) {
    const idx = targetList.findIndex((n) => samePath(n, delta.afterCard!));
    if (idx !== -1) insertIdx = idx + 1;
  }
  targetList.splice(insertIdx, 0, delta.cardName);
  merged[delta.toCol] = targetList;
  return merged;
}
