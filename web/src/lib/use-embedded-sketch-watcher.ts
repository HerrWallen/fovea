import { useCallback, useEffect, useMemo, useRef } from 'react';
import { ApiError, getFileMeta } from '../api';
import { resolveExactExcalidrawTarget, resolveWikiSketchTarget } from './excalidraw';
import { invalidateExcalidrawPreviewPath } from './excalidraw-preview';

const POLL_INTERVAL_MS = 4000;
const POLL_BATCH_SIZE = 16;
const POLL_CONCURRENCY = 4;

function stripCodeBlocksAndInlineCode(markdown: string): string {
  // Remove fenced code blocks (``` or ~~~) and inline code spans so examples in docs aren't polled
  const withoutFences = markdown.replace(
    /^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?^(?:`{3,}|~{3,})[ \t]*$/gm,
    '',
  );
  return withoutFences.replace(/`[^`\n]+`/g, '');
}

/**
 * Extracts unique, exact resolved local Excalidraw paths (`.excalidraw` and `.excalidraw.svg`)
 * embedded in a Markdown document via `![...](...)` or `![[...]]`.
 */
export function extractEmbeddedSketchPaths(
  docPath: string,
  markdown: string,
  knownFiles?: readonly string[],
): string[] {
  if (!markdown) return [];
  const clean = stripCodeBlocksAndInlineCode(markdown);
  const found = new Set<string>();

  const wikiImgRe = /!\[\[([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = wikiImgRe.exec(clean)) !== null) {
    const resolved = resolveWikiSketchTarget(docPath, match[1], knownFiles);
    if (resolved) {
      found.add(resolved);
    }
  }

  const mdImgRe = /!\[[^\]]*\]\(([^)]+)\)/g;
  while ((match = mdImgRe.exec(clean)) !== null) {
    const resolved = resolveExactExcalidrawTarget(docPath, match[1]);
    if (resolved) {
      found.add(resolved);
    }
  }

  return Array.from(found);
}

interface UseEmbeddedSketchWatcherOptions {
  enabled: boolean;
  rootKey: string;
  docPath: string;
  docContent: string;
  isReadingMode: boolean;
  knownFiles: readonly string[];
  excalidrawVersions: Record<string, string>;
  onPreviewVersionUpdate: (sketchPath: string, versionToken: string) => void;
}

/**
 * Polls `getFileMeta` (ETag) for locally embedded Excalidraw sketches in the active Markdown
 * document on window focus, visibilitychange, Reading Mode re-activation, and the 4s loop.
 *
 * Conflict isolation guarantee: this hook ONLY updates preview version tokens
 * (`excalidrawVersions`) and never touches any open Excalidraw editor's save ETag.
 */
export function useEmbeddedSketchWatcher({
  enabled,
  rootKey,
  docPath,
  docContent,
  isReadingMode,
  knownFiles,
  excalidrawVersions,
  onPreviewVersionUpdate,
}: UseEmbeddedSketchWatcherOptions): void {
  const rawPaths = useMemo(
    () => (enabled ? extractEmbeddedSketchPaths(docPath, docContent, knownFiles) : []),
    [enabled, docPath, docContent, knownFiles],
  );
  // Stabilize list identity by exact serialized paths so ordinary typing does not re-trigger polls
  const sketchPathsKey = rawPaths.join('\0');
  const sketchPaths = useMemo(
    () => (sketchPathsKey ? sketchPathsKey.split('\0') : []),
    [sketchPathsKey],
  );

  const versionsRef = useRef(excalidrawVersions);
  versionsRef.current = excalidrawVersions;
  const onUpdateRef = useRef(onPreviewVersionUpdate);
  onUpdateRef.current = onPreviewVersionUpdate;
  const inFlightRef = useRef(false);
  const missingCounterRef = useRef(0);
  const batchCursorRef = useRef(0);

  useEffect(() => {
    batchCursorRef.current = 0;
  }, [sketchPathsKey]);

  const checkNow = useCallback(async () => {
    if (!enabled || sketchPaths.length === 0 || inFlightRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    inFlightRef.current = true;
    try {
      // Rotate through large documents in bounded batches so every embedded sketch is watched
      let batch: string[];
      if (sketchPaths.length <= POLL_BATCH_SIZE) {
        batch = sketchPaths;
      } else {
        batch = [];
        const start = batchCursorRef.current % sketchPaths.length;
        for (let i = 0; i < POLL_BATCH_SIZE; i += 1) {
          batch.push(sketchPaths[(start + i) % sketchPaths.length]);
        }
        batchCursorRef.current = (start + POLL_BATCH_SIZE) % sketchPaths.length;
      }

      for (let i = 0; i < batch.length; i += POLL_CONCURRENCY) {
        const chunk = batch.slice(i, i + POLL_CONCURRENCY);
        await Promise.all(
          chunk.map(async (sketchPath) => {
            try {
              const meta = await getFileMeta(sketchPath);
              if (!meta?.etag) return;
              const prev = versionsRef.current[sketchPath];
              if (prev !== meta.etag) {
                if (prev && prev.startsWith('missing:')) {
                  invalidateExcalidrawPreviewPath(rootKey, sketchPath);
                }
                onUpdateRef.current(sketchPath, meta.etag);
              }
            } catch (err) {
              if (err instanceof ApiError && err.status === 404) {
                const prev = versionsRef.current[sketchPath];
                if (!prev || !prev.startsWith('missing:')) {
                  invalidateExcalidrawPreviewPath(rootKey, sketchPath);
                  missingCounterRef.current += 1;
                  onUpdateRef.current(sketchPath, `missing:${missingCounterRef.current}`);
                }
              }
            }
          }),
        );
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [enabled, rootKey, sketchPaths]);

  // Run immediately when embedded sketch list actually changes or Reading Mode is activated
  useEffect(() => {
    if (!enabled || sketchPaths.length === 0) return;
    void checkNow();
  }, [enabled, sketchPathsKey, isReadingMode, checkNow, sketchPaths.length]);

  // Poll + window focus / visibilitychange
  useEffect(() => {
    if (!enabled || sketchPaths.length === 0) return;
    const onFocusOrVisible = () => {
      if (document.visibilityState !== 'hidden') {
        void checkNow();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    const timer = window.setInterval(() => {
      void checkNow();
    }, POLL_INTERVAL_MS);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(timer);
    };
  }, [enabled, sketchPathsKey, checkNow, sketchPaths.length]);
}
