export interface BackgroundSaveSnapshot {
  path: string;
  content: string;
  savedContent: string;
  etag: string;
  isDraft?: boolean;
  blocked?: boolean;
}

export type KeepaliveSender = (path: string, content: string, etag: string) => Promise<unknown>;

/**
 * Sends a keepalive background save ONLY if a real (non-draft) document has unsaved changes
 * and is not currently blocked by conflict (409), missing file (404), or expired session (401).
 * Returns true if a background save request was dispatched.
 */
export function triggerBackgroundSave(
  snapshot: BackgroundSaveSnapshot | null,
  sendKeepalive: KeepaliveSender,
): boolean {
  if (!snapshot) return false;
  if (snapshot.isDraft || snapshot.blocked) return false;
  if (!snapshot.path || !snapshot.etag) return false;
  if (snapshot.content === snapshot.savedContent) return false;

  void sendKeepalive(snapshot.path, snapshot.content, snapshot.etag).catch(() => {
    // Best-effort during app-switch / pagehide; normal autosave/conflict check recovers on resume
  });
  return true;
}
