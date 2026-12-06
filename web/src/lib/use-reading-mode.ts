import { useCallback, useEffect, useState } from 'react';
import { isMarkdownFileName, type FileCategory } from './file-types';
import type { TabsState } from './tabs';

interface ReadingDocument {
  path: string;
  isDraft?: boolean;
  fileCategory?: FileCategory;
  tooLargeError?: unknown;
  readError?: string | null;
}

export function useReadingMode(doc: ReadingDocument | null, tabs: TabsState | null) {
  const [desktopPaths, setDesktopPaths] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [webPath, setWebPath] = useState<string | null>(null);
  const tabId = tabs?.activeTabId;
  const path = doc && (doc.fileCategory ?? 'markdown') === 'markdown' &&
    !doc.isDraft && !doc.tooLargeError && !doc.readError &&
    isMarkdownFileName(doc.path) ? doc.path : null;
  const canRead = Boolean(path && (!tabs || tabId));
  const reading = canRead && path === (tabId ? desktopPaths.get(tabId) : webPath);

  useEffect(() => {
    if (!tabs) return;
    setDesktopPaths((previous) => {
      const current = new Map(previous);
      for (const [id, path] of previous) {
        if (!tabs.tabs.some((tab) => tab.id === id && tab.path === path)) current.delete(id);
      }
      return current.size === previous.size ? previous : current;
    });
  }, [tabs]);

  const setReading = useCallback((enabled: boolean) => {
    if (tabId && path) {
      setDesktopPaths((previous) => {
        const current = new Map(previous);
        if (enabled) current.set(tabId, path);
        else current.delete(tabId);
        return current;
      });
    } else {
      setWebPath(enabled ? path : null);
    }
  }, [path, tabId]);
  const resetWebReading = useCallback(() => setWebPath(null), []);

  return { canRead, reading, setReading, resetWebReading };
}
