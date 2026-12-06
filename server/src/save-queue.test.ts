import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../web/src/api.js';
import {
  clearSaveQueue,
  enqueueFileSave,
  enqueueInboxSave,
  findQueuedFile,
  flushSaveQueue,
  getBlockedQueueItems,
  getPendingQueueItems,
  isRetryableNetworkError,
  loadSaveQueue,
  StorageLike,
} from '../../web/src/lib/save-queue.js';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe('Sparningskö vid tappad anslutning (save-queue.ts)', () => {
  it('klassificerar nätverksfel och 502/503/504 för köning, men INTE 401/404/409/400/403', () => {
    expect(isRetryableNetworkError(new TypeError('Failed to fetch'), true)).toBe(true);
    expect(isRetryableNetworkError(new Error('offline'), false)).toBe(true);
    expect(isRetryableNetworkError(new ApiError(502, 'bad_gateway', '502'), true)).toBe(true);
    expect(isRetryableNetworkError(new ApiError(503, 'unavailable', '503'), true)).toBe(true);
    expect(isRetryableNetworkError(new ApiError(504, 'timeout', '504'), true)).toBe(true);

    expect(isRetryableNetworkError(new ApiError(401, 'unauthorized', '401'), false)).toBe(false);
    expect(isRetryableNetworkError(new ApiError(404, 'not_found', '404'), false)).toBe(false);
    expect(isRetryableNetworkError(new ApiError(409, 'conflict', '409'), false)).toBe(false);
    expect(isRetryableNetworkError(new ApiError(400, 'bad_request', '400'), true)).toBe(false);
    expect(isRetryableNetworkError(new ApiError(403, 'forbidden', '403'), true)).toBe(false);
  });

  it('deduplicerar per filväg och behåller ursprunglig bas-etag samt senaste innehåll', () => {
    const storage = createMemoryStorage();

    enqueueFileSave({ path: 'notes/a.md', content: 'Första offline', baseEtag: 'etag-1' }, storage);
    const res = enqueueFileSave(
      { path: 'notes/a.md', content: 'Andra offline', baseEtag: 'etag-2-borde-ej-skriva-over' },
      storage,
    );

    expect(res.ok).toBe(true);
    expect(res.items).toHaveLength(1);
    const item = findQueuedFile(res.items, 'notes/a.md');
    expect(item).toBeDefined();
    expect(item?.content).toBe('Andra offline');
    expect(item?.baseEtag).toBe('etag-1');
  });

  it('stöder flera samtidiga snabb-inbox-utkast och befintliga filer i sekvens', async () => {
    const storage = createMemoryStorage();
    enqueueFileSave({ path: 'a.md', content: 'Uppdaterad A', baseEtag: 'e1' }, storage);
    const inbox1 = enqueueInboxSave({ content: 'Snabbtanke 1' }, storage);
    enqueueInboxSave({ id: inbox1.id, content: 'Snabbtanke 1 (uppdaterad)' }, storage);
    enqueueInboxSave({ content: 'Snabbtanke 2' }, storage);

    expect(loadSaveQueue(storage)).toHaveLength(3);

    const calls: string[] = [];
    const summary = await flushSaveQueue({
      storage,
      isOnline: () => true,
      saveFile: async (path, content, baseEtag) => {
        calls.push(`file:${path}:${content}:${baseEtag}`);
        return { etag: 'e2', mtime: '2026-11-26T22:00:00Z' };
      },
      readFile: async () => ({ etag: 'e1', mtime: '', content: '' }),
      createInboxFile: async (content) => {
        calls.push(`inbox:${content}`);
        return {
          path: `Inbox/${calls.length}.md`,
          name: `${calls.length}.md`,
          etag: 'ei',
          mtime: '2026-11-26T22:00:00Z',
        };
      },
    });

    expect(summary.syncedCount).toBe(3);
    expect(summary.remainingItems).toHaveLength(0);
    expect(calls).toEqual([
      'file:a.md:Uppdaterad A:e1',
      'inbox:Snabbtanke 1 (uppdaterad)',
      'inbox:Snabbtanke 2',
    ]);
  });

  it('markerar 409 och 404 som blockerade utan att kasta bort posten eller blockera övriga poster', async () => {
    const storage = createMemoryStorage();
    enqueueFileSave({ path: 'konflikt.md', content: 'Min text', baseEtag: 'e1' }, storage);
    enqueueFileSave({ path: 'borta.md', content: 'Saknad fil', baseEtag: 'e2' }, storage);
    enqueueInboxSave({ content: 'Ska ändå synkas' }, storage);

    const blockedEvents: Array<{ path: string; reason: string }> = [];
    const summary = await flushSaveQueue({
      storage,
      isOnline: () => true,
      saveFile: async (path) => {
        if (path === 'konflikt.md') throw new ApiError(409, 'conflict', '409', 'e-ny');
        throw new ApiError(404, 'not_found', '404');
      },
      readFile: async (path) => {
        if (path === 'konflikt.md') {
          return { etag: 'e-ny', mtime: '', content: 'Ändrad utifrån på disk' };
        }
        throw new ApiError(404, 'not_found', '404');
      },
      createInboxFile: async () => ({
        path: 'Inbox/ok.md',
        name: 'ok.md',
        etag: 'e3',
        mtime: '2026-11-26T22:00:00Z',
      }),
      onFileBlocked: (item, reason) => blockedEvents.push({ path: item.path, reason }),
    });

    expect(summary.syncedCount).toBe(1);
    expect(blockedEvents).toEqual([
      { path: 'konflikt.md', reason: 'conflict' },
      { path: 'borta.md', reason: 'missing' },
    ]);
    expect(getPendingQueueItems(summary.remainingItems)).toHaveLength(0);
    const blocked = getBlockedQueueItems(summary.remainingItems);
    expect(blocked).toHaveLength(2);
    expect(blocked.find((b) => b.path === 'konflikt.md')?.content).toBe('Min text');
  });

  it('stämmer av 409 mot disk om exakt samma innehåll redan sparades via keepalive', async () => {
    const storage = createMemoryStorage();
    enqueueFileSave({ path: 'keepalive.md', content: 'Samma innehåll', baseEtag: 'e1' }, storage);

    const summary = await flushSaveQueue({
      storage,
      isOnline: () => true,
      saveFile: async () => {
        throw new ApiError(409, 'conflict', '409', 'e2');
      },
      readFile: async () => ({
        etag: 'e2',
        mtime: '2026-11-26T22:00:00Z',
        content: 'Samma innehåll',
      }),
      createInboxFile: async () => {
        throw new Error('unexpected');
      },
    });

    expect(summary.syncedCount).toBe(1);
    expect(summary.remainingItems).toHaveLength(0);
  });

  it('pausar tömning vid 401 utan dataförlust och rensar kön vid clearSaveQueue', async () => {
    const storage = createMemoryStorage();
    enqueueFileSave({ path: 'a.md', content: 'Text A', baseEtag: 'e1' }, storage);
    enqueueInboxSave({ content: 'Utkast B' }, storage);

    const onUnauthorized = vi.fn();
    const summary = await flushSaveQueue({
      storage,
      isOnline: () => true,
      saveFile: async () => {
        throw new ApiError(401, 'unauthorized', '401');
      },
      readFile: async () => ({ etag: 'e1', mtime: '', content: '' }),
      createInboxFile: async () => {
        throw new Error('should not reach second item after 401');
      },
      onUnauthorized,
    });

    expect(summary.pausedByAuth).toBe(true);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(summary.remainingItems).toHaveLength(2);

    const cleared = clearSaveQueue(storage);
    expect(cleared.ok).toBe(true);
    expect(loadSaveQueue(storage)).toHaveLength(0);
  });

  it('rapporterar tydligt fel vid QuotaExceededError utan att krascha', () => {
    const throwingStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
      removeItem: () => undefined,
    };

    const res = enqueueFileSave(
      { path: 'stor.md', content: 'Text', baseEtag: 'e1' },
      throwingStorage,
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Could not save the change locally');
  });
});
