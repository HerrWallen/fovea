import { translate } from '../i18n/translations';
import { ApiError } from '../api';
import { samePath } from './path-normalize';

export const SAVE_QUEUE_KEY = 'fovea:save-queue';
export const RETRY_DELAYS_MS = [5000, 15000, 30000] as const;

export type QueueBlockedReason = 'conflict' | 'missing';

export interface QueuedFileItem {
  kind: 'file';
  path: string;
  content: string;
  baseEtag: string;
  updatedAt: number;
  blocked?: QueueBlockedReason;
}

export interface QueuedInboxItem {
  kind: 'inbox';
  id: string;
  content: string;
  createdAt: number;
}

export type SaveQueueItem = QueuedFileItem | QueuedInboxItem;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface QueueWriteResult {
  items: SaveQueueItem[];
  ok: boolean;
  error?: string;
}

function getDefaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isValidQueueItem(raw: unknown): raw is SaveQueueItem {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'file') {
    const blockedValid =
      obj.blocked === undefined || obj.blocked === 'conflict' || obj.blocked === 'missing';
    return (
      typeof obj.path === 'string' &&
      obj.path.length > 0 &&
      typeof obj.content === 'string' &&
      typeof obj.baseEtag === 'string' &&
      typeof obj.updatedAt === 'number' &&
      blockedValid
    );
  }
  if (obj.kind === 'inbox') {
    return (
      typeof obj.id === 'string' &&
      obj.id.length > 0 &&
      typeof obj.content === 'string' &&
      typeof obj.createdAt === 'number'
    );
  }
  return false;
}

export function loadSaveQueue(storage: StorageLike | null = getDefaultStorage()): SaveQueueItem[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidQueueItem);
  } catch {
    return [];
  }
}

export function persistSaveQueue(
  items: SaveQueueItem[],
  storage: StorageLike | null = getDefaultStorage(),
): QueueWriteResult {
  if (!storage) {
    return {
      items,
      ok: false,
      error: translate('save-queue.localStorageIsUnavailableChangesCannot'),
    };
  }
  try {
    if (items.length === 0) {
      storage.removeItem(SAVE_QUEUE_KEY);
    } else {
      storage.setItem(SAVE_QUEUE_KEY, JSON.stringify(items));
    }
    return { items, ok: true };
  } catch {
    return {
      items,
      ok: false,
      error:
        translate('save-queue.couldNotSaveTheChangeLocally'),
    };
  }
}

export function enqueueFileSave(
  params: { path: string; content: string; baseEtag: string },
  storage: StorageLike | null = getDefaultStorage(),
): QueueWriteResult {
  const current = loadSaveQueue(storage);
  const existingIdx = current.findIndex(
    (item) => item.kind === 'file' && samePath(item.path, params.path),
  );
  const now = Date.now();
  let next: SaveQueueItem[];

  if (existingIdx !== -1) {
    const existing = current[existingIdx] as QueuedFileItem;
    const updated: QueuedFileItem = {
      ...existing,
      content: params.content,
      // Always preserve earliest synced baseEtag so we never silently overwrite external edits
      baseEtag: existing.baseEtag || params.baseEtag,
      updatedAt: now,
    };
    next = [...current];
    next[existingIdx] = updated;
  } else {
    next = [
      ...current,
      {
        kind: 'file',
        path: params.path,
        content: params.content,
        baseEtag: params.baseEtag,
        updatedAt: now,
      },
    ];
  }

  return persistSaveQueue(next, storage);
}

export function generateInboxQueueId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `inbox-${globalThis.crypto.randomUUID()}`;
  }
  return `inbox-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function enqueueInboxSave(
  params: { id?: string; content: string },
  storage: StorageLike | null = getDefaultStorage(),
): QueueWriteResult & { id: string } {
  const id = params.id || generateInboxQueueId();
  const current = loadSaveQueue(storage);
  const existingIdx = current.findIndex((item) => item.kind === 'inbox' && item.id === id);
  let next: SaveQueueItem[];

  if (existingIdx !== -1) {
    const existing = current[existingIdx] as QueuedInboxItem;
    next = [...current];
    next[existingIdx] = {
      ...existing,
      content: params.content,
    };
  } else {
    next = [
      ...current,
      {
        kind: 'inbox',
        id,
        content: params.content,
        createdAt: Date.now(),
      },
    ];
  }

  const res = persistSaveQueue(next, storage);
  return { ...res, id };
}

export function removeQueuedFile(
  filePath: string,
  storage: StorageLike | null = getDefaultStorage(),
): QueueWriteResult {
  const current = loadSaveQueue(storage);
  const next = current.filter((item) => !(item.kind === 'file' && samePath(item.path, filePath)));
  if (next.length === current.length) return { items: current, ok: true };
  return persistSaveQueue(next, storage);
}

export function removeQueuedFileIfUnchanged(
  filePath: string,
  syncedContent: string,
  newEtag?: string,
  storage: StorageLike | null = getDefaultStorage(),
): QueueWriteResult {
  const current = loadSaveQueue(storage);
  const idx = current.findIndex((item) => item.kind === 'file' && samePath(item.path, filePath));
  if (idx === -1) return { items: current, ok: true };
  const existing = current[idx] as QueuedFileItem;
  if (existing.content === syncedContent) {
    const next = current.filter((_, i) => i !== idx);
    return persistSaveQueue(next, storage);
  }
  if (newEtag) {
    const next = [...current];
    next[idx] = { ...existing, baseEtag: newEtag, blocked: undefined };
    return persistSaveQueue(next, storage);
  }
  return { items: current, ok: true };
}

export function removeQueuedInbox(
  id: string,
  storage: StorageLike | null = getDefaultStorage(),
): QueueWriteResult {
  const current = loadSaveQueue(storage);
  const next = current.filter((item) => !(item.kind === 'inbox' && item.id === id));
  if (next.length === current.length) return { items: current, ok: true };
  return persistSaveQueue(next, storage);
}

export function markQueuedFileBlocked(
  filePath: string,
  reason: QueueBlockedReason,
  storage: StorageLike | null = getDefaultStorage(),
): QueueWriteResult {
  const current = loadSaveQueue(storage);
  const idx = current.findIndex((item) => item.kind === 'file' && samePath(item.path, filePath));
  if (idx === -1) return { items: current, ok: true };
  const next = [...current];
  next[idx] = { ...(next[idx] as QueuedFileItem), blocked: reason };
  return persistSaveQueue(next, storage);
}

export function clearSaveQueue(storage: StorageLike | null = getDefaultStorage()): QueueWriteResult {
  return persistSaveQueue([], storage);
}

export function findQueuedFile(items: SaveQueueItem[], filePath: string): QueuedFileItem | undefined {
  return items.find((item): item is QueuedFileItem => item.kind === 'file' && samePath(item.path, filePath));
}

export function getPendingQueueItems(items: SaveQueueItem[]): SaveQueueItem[] {
  return items.filter((item) => item.kind === 'inbox' || !item.blocked);
}

export function getBlockedQueueItems(items: SaveQueueItem[]): QueuedFileItem[] {
  return items.filter((item): item is QueuedFileItem => item.kind === 'file' && Boolean(item.blocked));
}

/**
 * Classifies errors into retryable connectivity/gateway issues (queue & retry)
 * vs deterministic HTTP responses like 401/404/409/400/403 (handled by banners).
 */
export function isRetryableNetworkError(err: unknown, isOnline?: boolean): boolean {
  if (err instanceof ApiError) {
    return err.status === 502 || err.status === 503 || err.status === 504;
  }
  const online =
    isOnline !== undefined
      ? isOnline
      : typeof navigator !== 'undefined'
        ? navigator.onLine
        : true;
  if (!online) return true;
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (
      msg.includes('failed to fetch') ||
      msg.includes('network') ||
      msg.includes('load failed') ||
      msg.includes('fetch')
    ) {
      return true;
    }
  }
  return false;
}

export interface FlushFileResult {
  etag: string;
  mtime: string;
  birthtime?: string;
}

export interface FlushInboxResult extends FlushFileResult {
  path: string;
  name: string;
}

export interface FlushQueueCallbacks {
  storage?: StorageLike | null;
  isOnline?: () => boolean;
  saveFile: (path: string, content: string, baseEtag: string) => Promise<FlushFileResult>;
  readFile: (path: string) => Promise<FlushFileResult & { content: string }>;
  createInboxFile: (content: string) => Promise<FlushInboxResult>;
  onFileSynced?: (item: QueuedFileItem, result: FlushFileResult, contentSynced: string) => void;
  onInboxSynced?: (item: QueuedInboxItem, result: FlushInboxResult) => void;
  onFileBlocked?: (item: QueuedFileItem, reason: QueueBlockedReason) => void;
  onUnauthorized?: () => void;
  onQueueUpdated?: (items: SaveQueueItem[]) => void;
  onStorageError?: (message: string) => void;
}

export interface FlushQueueSummary {
  syncedCount: number;
  pausedByAuth: boolean;
  stoppedByNetwork: boolean;
  remainingItems: SaveQueueItem[];
}

/**
 * Sequentially flushes all non-blocked items in the queue.
 * Never silently overwrites external edits (409) or recreates deleted files (404).
 */
export async function flushSaveQueue(callbacks: FlushQueueCallbacks): Promise<FlushQueueSummary> {
  const storage = callbacks.storage === undefined ? getDefaultStorage() : callbacks.storage;
  const checkOnline =
    callbacks.isOnline ??
    (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

  const initial = loadSaveQueue(storage);
  const pending = getPendingQueueItems(initial);

  let syncedCount = 0;
  let pausedByAuth = false;
  let stoppedByNetwork = false;

  const updateStorage = (res: QueueWriteResult) => {
    if (!res.ok && res.error) {
      callbacks.onStorageError?.(res.error);
    }
    callbacks.onQueueUpdated?.(res.items);
  };

  for (const snapshot of pending) {
    if (!checkOnline()) {
      stoppedByNetwork = true;
      break;
    }

    // Re-read latest version of this item in case user kept typing while previous items flushed
    const latestQueue = loadSaveQueue(storage);
    const currentItem =
      snapshot.kind === 'file'
        ? latestQueue.find((i) => i.kind === 'file' && samePath(i.path, snapshot.path) && !i.blocked)
        : latestQueue.find((i) => i.kind === 'inbox' && i.id === snapshot.id);
    if (!currentItem) continue;

    if (currentItem.kind === 'file') {
      try {
        const result = await callbacks.saveFile(
          currentItem.path,
          currentItem.content,
          currentItem.baseEtag,
        );
        const res = removeQueuedFileIfUnchanged(
          currentItem.path,
          currentItem.content,
          result.etag,
          storage,
        );
        updateStorage(res);
        syncedCount += 1;
        callbacks.onFileSynced?.(currentItem, result, currentItem.content);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          pausedByAuth = true;
          callbacks.onUnauthorized?.();
          break;
        }
        if (err instanceof ApiError && err.status === 409) {
          // Check whether keepalive already saved the exact same content before marking conflict
          let reconciled = false;
          try {
            const disk = await callbacks.readFile(currentItem.path);
            if (disk.content === currentItem.content) {
              const res = removeQueuedFileIfUnchanged(
                currentItem.path,
                currentItem.content,
                disk.etag,
                storage,
              );
              updateStorage(res);
              syncedCount += 1;
              callbacks.onFileSynced?.(currentItem, disk, currentItem.content);
              reconciled = true;
            }
          } catch (readErr) {
            if (readErr instanceof ApiError && readErr.status === 404) {
              const res = markQueuedFileBlocked(currentItem.path, 'missing', storage);
              updateStorage(res);
              callbacks.onFileBlocked?.(currentItem, 'missing');
              continue;
            }
            if (isRetryableNetworkError(readErr, checkOnline())) {
              stoppedByNetwork = true;
              break;
            }
          }
          if (!reconciled) {
            const res = markQueuedFileBlocked(currentItem.path, 'conflict', storage);
            updateStorage(res);
            callbacks.onFileBlocked?.(currentItem, 'conflict');
          }
          continue;
        }
        if (err instanceof ApiError && err.status === 404) {
          const res = markQueuedFileBlocked(currentItem.path, 'missing', storage);
          updateStorage(res);
          callbacks.onFileBlocked?.(currentItem, 'missing');
          continue;
        }
        if (isRetryableNetworkError(err, checkOnline())) {
          stoppedByNetwork = true;
          break;
        }
        // Unexpected non-retryable error (400/403): stop loop without dropping queued item
        break;
      }
    } else {
      try {
        const created = await callbacks.createInboxFile(currentItem.content);
        const res = removeQueuedInbox(currentItem.id, storage);
        updateStorage(res);
        syncedCount += 1;
        callbacks.onInboxSynced?.(currentItem, created);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          pausedByAuth = true;
          callbacks.onUnauthorized?.();
          break;
        }
        if (isRetryableNetworkError(err, checkOnline())) {
          stoppedByNetwork = true;
          break;
        }
        break;
      }
    }
  }

  return {
    syncedCount,
    pausedByAuth,
    stoppedByNetwork,
    remainingItems: loadSaveQueue(storage),
  };
}
