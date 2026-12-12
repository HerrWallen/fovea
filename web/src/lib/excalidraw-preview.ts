import { translate } from '../i18n/translations';
import { ApiError, readFile, type FileResponse } from '../api';
import { MAX_EXCALIDRAW_FILE_BYTES } from './file-types';
import { normalizePathKey } from './path-normalize';

export type ExcalidrawPreviewErrorReason =
  | 'broken_json'
  | 'too_large'
  | 'too_heavy'
  | 'not_found'
  | 'render_error'
  | 'aborted';

export type ExcalidrawPreviewResult =
  | {
      ok: true;
      blobUrl: string;
      etag: string;
      release: () => void;
    }
  | {
      ok: false;
      reason: ExcalidrawPreviewErrorReason;
      message: string;
      etag?: string;
    };

export interface ExcalidrawPreviewRequest {
  rootKey: string;
  filePath: string;
  expectedEtag?: string;
  priority?: 'high' | 'normal';
  signal?: AbortSignal;
}

export interface ExcalidrawPreviewManagerDeps {
  readFileFn: (filePath: string, signal?: AbortSignal) => Promise<FileResponse>;
  renderJsonToSvgFn: (
    jsonText: string,
  ) => Promise<
    | { ok: true; svg: string }
    | {
        ok: false;
        reason: 'broken_json' | 'too_large' | 'too_heavy' | 'render_error';
        message: string;
      }
  >;
  createBlobUrlFn: (svgText: string) => { url: string; byteSize: number };
  revokeBlobUrlFn: (url: string) => void;
  maxEntries?: number;
  maxBytes?: number;
  maxConcurrency?: number;
  renderTimeoutMs?: number;
}

interface CacheEntry {
  cacheKey: string;
  rootKey: string;
  pathKey: string;
  etag: string;
  blobUrl: string;
  byteSize: number;
  refCount: number;
  evicted: boolean;
  lastUsed: number;
}

interface QueuedRenderJob {
  priority: 'high' | 'normal';
  run: () => void;
}

const DEFAULT_MAX_ENTRIES = 40;
const DEFAULT_MAX_BYTES = 24 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENCY = 1;
const DEFAULT_RENDER_TIMEOUT_MS = 15_000;

function buildCacheKey(rootKey: string, pathKey: string, etag: string): string {
  return `${rootKey}\0${pathKey}\0${etag}`;
}

function buildPathScopeKey(rootKey: string, pathKey: string): string {
  return `${rootKey}\0${pathKey}`;
}

export function createExcalidrawPreviewManager(deps: ExcalidrawPreviewManagerDeps) {
  const maxEntries = deps.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxConcurrency = Math.max(1, deps.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
  const renderTimeoutMs = deps.renderTimeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;

  const cache = new Map<string, CacheEntry>();
  const latestEtagByPath = new Map<string, string>();
  const latestGenerationByPath = new Map<string, number>();
  type InternalWorkResult =
    | { ok: true; entry: CacheEntry }
    | { ok: false; reason: ExcalidrawPreviewErrorReason; message: string; etag?: string };
  const inFlight = new Map<string, Promise<InternalWorkResult>>();

  let activeRenders = 0;
  const queue: QueuedRenderJob[] = [];
  let totalCachedBytes = 0;
  let tick = 0;

  function acquireEntry(entry: CacheEntry): ExcalidrawPreviewResult {
    entry.refCount += 1;
    entry.lastUsed = ++tick;
    let released = false;
    return {
      ok: true,
      blobUrl: entry.blobUrl,
      etag: entry.etag,
      release: () => {
        if (released) return;
        released = true;
        entry.refCount = Math.max(0, entry.refCount - 1);
        if (entry.evicted && entry.refCount === 0) {
          deps.revokeBlobUrlFn(entry.blobUrl);
        } else if (entry.refCount === 0) {
          enforceBudget();
        }
      },
    };
  }

  function evictEntry(entry: CacheEntry): void {
    if (cache.get(entry.cacheKey) === entry) {
      cache.delete(entry.cacheKey);
      totalCachedBytes = Math.max(0, totalCachedBytes - entry.byteSize);
    }
    entry.evicted = true;
    if (entry.refCount === 0) {
      deps.revokeBlobUrlFn(entry.blobUrl);
    }
  }

  function enforceBudget(keepCacheKey?: string): void {
    while (cache.size > maxEntries || totalCachedBytes > maxBytes) {
      let victim: CacheEntry | null = null;
      for (const entry of cache.values()) {
        if (entry.cacheKey === keepCacheKey) continue;
        if (entry.refCount > 0) continue;
        if (!victim || entry.lastUsed < victim.lastUsed) {
          victim = entry;
        }
      }
      if (!victim) break;
      evictEntry(victim);
    }
  }

  function scheduleRender<T>(
    priority: 'high' | 'normal',
    task: () => Promise<T>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        activeRenders += 1;
        task()
          .then(resolve, reject)
          .finally(() => {
            activeRenders = Math.max(0, activeRenders - 1);
            drainQueue();
          });
      };

      if (activeRenders < maxConcurrency) {
        start();
        return;
      }

      const job: QueuedRenderJob = { priority, run: start };
      if (priority === 'high') {
        const firstNormalIdx = queue.findIndex((q) => q.priority !== 'high');
        if (firstNormalIdx === -1) {
          queue.push(job);
        } else {
          queue.splice(firstNormalIdx, 0, job);
        }
      } else {
        queue.push(job);
      }
    });
  }

  function drainQueue(): void {
    while (activeRenders < maxConcurrency && queue.length > 0) {
      const next = queue.shift();
      next?.run();
    }
  }

  function withTimeout<T>(promise: Promise<T>): Promise<T> {
    if (renderTimeoutMs <= 0) return promise;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('EXCALIDRAW_PREVIEW_TIMEOUT'));
      }, renderTimeoutMs);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  async function requestPreview(req: ExcalidrawPreviewRequest): Promise<ExcalidrawPreviewResult> {
    if (req.signal?.aborted) {
      return { ok: false, reason: 'aborted', message: 'Avbruten.' };
    }

    const rootKey = req.rootKey || 'default';
    const pathKey = normalizePathKey(req.filePath);
    const scopeKey = buildPathScopeKey(rootKey, pathKey);
    const wantedEtag = req.expectedEtag || latestEtagByPath.get(scopeKey) || '';

    // Immediate cache hit when we already know the exact ETag
    if (wantedEtag) {
      const hit = cache.get(buildCacheKey(rootKey, pathKey, wantedEtag));
      if (hit && !hit.evicted) {
        return acquireEntry(hit);
      }
    }

    // Deduplicate identical concurrent in-flight requests BEFORE bumping generation so two
    // simultaneous embeds of the same sketch share the work instead of invalidating each other.
    const flightKey = `${scopeKey}\0${wantedEtag || '__latest__'}`;
    const existingFlight = inFlight.get(flightKey);
    if (existingFlight) {
      const res = await existingFlight;
      if (req.signal?.aborted) {
        return { ok: false, reason: 'aborted', message: translate('excalidraw.renderAborted') };
      }
      if (res.ok) {
        const entry = cache.get(res.entry.cacheKey);
        if (entry && !entry.evicted) {
          return acquireEntry(entry);
        }
        return acquireEntry(res.entry);
      }
      return res;
    }

    const generation = (latestGenerationByPath.get(scopeKey) ?? 0) + 1;
    latestGenerationByPath.set(scopeKey, generation);

    const workPromise = (async (): Promise<InternalWorkResult> => {
      let fileRes: FileResponse;
      try {
        fileRes = await deps.readFileFn(req.filePath);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return { ok: false, reason: 'aborted', message: translate('excalidraw.renderAborted') };
        }
        if (err instanceof ApiError) {
          if (err.status === 404) {
            latestEtagByPath.delete(scopeKey);
            return { ok: false, reason: 'not_found', message: err.message };
          }
          if (err.status === 413) {
            return { ok: false, reason: 'too_large', message: err.message };
          }
        }
        return {
          ok: false,
          reason: 'render_error',
          message: err instanceof Error ? err.message : translate('excalidraw.renderFailed'),
        };
      }

      const actualEtag = fileRes.etag || wantedEtag || 'no-etag';
      const exactCacheKey = buildCacheKey(rootKey, pathKey, actualEtag);
      const existingAfterRead = cache.get(exactCacheKey);
      if (existingAfterRead && !existingAfterRead.evicted) {
        if (latestGenerationByPath.get(scopeKey) === generation) {
          latestEtagByPath.set(scopeKey, actualEtag);
        }
        return { ok: true, entry: existingAfterRead };
      }

      if (
        typeof fileRes.size === 'number' &&
        fileRes.size > MAX_EXCALIDRAW_FILE_BYTES
      ) {
        return {
          ok: false,
          reason: 'too_large',
          message: translate('excalidraw.theSketchIsLargerThan8'),
          etag: actualEtag,
        };
      }

      let rendered: Awaited<ReturnType<ExcalidrawPreviewManagerDeps['renderJsonToSvgFn']>>;
      try {
        rendered = await scheduleRender(req.priority ?? 'normal', () =>
          withTimeout(deps.renderJsonToSvgFn(fileRes.content)),
        );
      } catch (err) {
        if (err instanceof Error && err.message === 'EXCALIDRAW_PREVIEW_TIMEOUT') {
          return {
            ok: false,
            reason: 'too_heavy',
            message: translate('excalidraw.sceneTooHeavy'),
            etag: actualEtag,
          };
        }
        return {
          ok: false,
          reason: 'render_error',
          message: translate('excalidraw.renderFailed'),
          etag: actualEtag,
        };
      }

      // Discard stale render results if a newer request for the same path superseded us
      const isStale = (latestGenerationByPath.get(scopeKey) ?? 0) > generation;
      if (isStale) {
        return {
          ok: false,
          reason: 'aborted',
          message: translate('excalidraw.renderAborted'),
          etag: actualEtag,
        };
      }

      if (!rendered.ok) {
        latestEtagByPath.set(scopeKey, actualEtag);
        return {
          ok: false,
          reason: rendered.reason,
          message: rendered.message,
          etag: actualEtag,
        };
      }

      const { url, byteSize } = deps.createBlobUrlFn(rendered.svg);

      // Evict older cached ETags for the exact same (rootKey, pathKey)
      for (const existing of Array.from(cache.values())) {
        if (
          existing.rootKey === rootKey &&
          existing.pathKey === pathKey &&
          existing.cacheKey !== exactCacheKey
        ) {
          evictEntry(existing);
        }
      }

      // If another render raced and populated exactCacheKey first, revoke ours and reuse
      const raced = cache.get(exactCacheKey);
      if (raced && !raced.evicted) {
        deps.revokeBlobUrlFn(url);
        latestEtagByPath.set(scopeKey, actualEtag);
        return { ok: true, entry: raced };
      }

      const entry: CacheEntry = {
        cacheKey: exactCacheKey,
        rootKey,
        pathKey,
        etag: actualEtag,
        blobUrl: url,
        byteSize,
        refCount: 0,
        evicted: false,
        lastUsed: ++tick,
      };
      cache.set(exactCacheKey, entry);
      totalCachedBytes += byteSize;
      latestEtagByPath.set(scopeKey, actualEtag);

      enforceBudget(exactCacheKey);
      return { ok: true, entry };
    })();

    inFlight.set(flightKey, workPromise);
    workPromise.finally(() => {
      if (inFlight.get(flightKey) === workPromise) {
        inFlight.delete(flightKey);
      }
    });

    const finalRes = await workPromise;
    if (req.signal?.aborted) {
      return { ok: false, reason: 'aborted', message: translate('excalidraw.renderAborted') };
    }
    if (finalRes.ok) {
      return acquireEntry(finalRes.entry);
    }
    return finalRes;
  }

  function invalidatePath(rootKey: string, filePath: string): void {
    const rk = rootKey || 'default';
    const pathKey = normalizePathKey(filePath);
    const scopeKey = buildPathScopeKey(rk, pathKey);
    latestEtagByPath.delete(scopeKey);
    latestGenerationByPath.set(scopeKey, (latestGenerationByPath.get(scopeKey) ?? 0) + 1);
    for (const entry of Array.from(cache.values())) {
      if (entry.rootKey === rk && entry.pathKey === pathKey) {
        evictEntry(entry);
      }
    }
  }

  function clear(rootKey?: string): void {
    for (const entry of Array.from(cache.values())) {
      if (!rootKey || entry.rootKey === rootKey) {
        evictEntry(entry);
      }
    }
    if (!rootKey) {
      latestEtagByPath.clear();
      latestGenerationByPath.clear();
    } else {
      const prefix = `${rootKey}\0`;
      for (const key of Array.from(latestEtagByPath.keys())) {
        if (key.startsWith(prefix)) latestEtagByPath.delete(key);
      }
      for (const key of Array.from(latestGenerationByPath.keys())) {
        if (key.startsWith(prefix)) latestGenerationByPath.delete(key);
      }
    }
  }

  function getStats() {
    return {
      entries: cache.size,
      totalCachedBytes,
      activeRenders,
      queuedRenders: queue.length,
    };
  }

  return {
    requestPreview,
    invalidatePath,
    clear,
    getStats,
  };
}

let lazySceneModulePromise: Promise<typeof import('./excalidraw-scene')> | null = null;

function loadExcalidrawSceneModule(): Promise<typeof import('./excalidraw-scene')> {
  if (!lazySceneModulePromise) {
    lazySceneModulePromise = import('./excalidraw-scene');
  }
  return lazySceneModulePromise;
}

const defaultPreviewManager = createExcalidrawPreviewManager({
  readFileFn: (filePath, signal) => readFile(filePath, signal),
  renderJsonToSvgFn: async (jsonText) => {
    const mod = await loadExcalidrawSceneModule();
    return mod.renderExcalidrawJsonToLightSvg(jsonText);
  },
  createBlobUrlFn: (svgText) => {
    const blob = new Blob([svgText], { type: 'image/svg+xml' });
    return {
      url: URL.createObjectURL(blob),
      byteSize: blob.size,
    };
  },
  revokeBlobUrlFn: (url) => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  },
});

export function requestExcalidrawPreview(
  req: ExcalidrawPreviewRequest,
): Promise<ExcalidrawPreviewResult> {
  return defaultPreviewManager.requestPreview(req);
}

export function invalidateExcalidrawPreviewPath(rootKey: string, filePath: string): void {
  defaultPreviewManager.invalidatePath(rootKey, filePath);
}

export function clearExcalidrawPreviewCache(rootKey?: string): void {
  defaultPreviewManager.clear(rootKey);
}
