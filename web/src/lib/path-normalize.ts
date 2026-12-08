/**
 * Unicode-normalization-insensitive path comparison helpers for the client.
 *
 * Backends intentionally return exact on-disk paths (NFD on macOS APFS/HFS+,
 * verbatim bytes on Linux/ZFS) so Linux never gets 404 for NFD files synced
 * from macOS. All client-side matching compares NFC-normalized keys while
 * keeping the backend's exact disk path for API requests.
 */

export function normalizePathKey(path: string): string {
  return path.normalize('NFC');
}

export function samePath(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return a != null && b != null && a.normalize('NFC') === b.normalize('NFC');
}

export function buildNormalizedPathMap(paths: Iterable<string>): Map<string, string> {
  const map = new Map<string, string>();
  for (const path of paths) {
    const key = normalizePathKey(path);
    if (!map.has(key)) {
      map.set(key, path);
    }
  }
  return map;
}

export function findMatchingPath(
  paths: Iterable<string>,
  target: string,
): string | undefined {
  const targetKey = normalizePathKey(target);
  let nfcMatch: string | undefined;
  for (const path of paths) {
    if (path === target) {
      return path;
    }
    if (nfcMatch === undefined && normalizePathKey(path) === targetKey) {
      nfcMatch = path;
    }
  }
  return nfcMatch;
}

export function hasNormalizedPath(paths: Iterable<string>, target: string): boolean {
  return findMatchingPath(paths, target) !== undefined;
}

export function isPathInSet(
  set: ReadonlySet<string> | null | undefined,
  target: string,
): boolean {
  if (!set || set.size === 0) return false;
  if (set.has(target)) return true;
  return hasNormalizedPath(set, target);
}

/**
 * Strips `dirPath + "/"` from `fullPath` using NFC-normalized segment comparison,
 * preserving the exact disk bytes of the remaining relative path.
 * Returns `null` if `fullPath` is not strictly inside `dirPath`.
 */
export function stripDirPrefixNormalized(
  fullPath: string,
  dirPath: string,
): string | null {
  if (!dirPath) return fullPath;
  const fullParts = fullPath.split('/');
  const dirParts = dirPath.split('/');
  if (fullParts.length <= dirParts.length) return null;
  for (let i = 0; i < dirParts.length; i += 1) {
    if (!samePath(fullParts[i], dirParts[i])) {
      return null;
    }
  }
  return fullParts.slice(dirParts.length).join('/');
}

export function isSameOrInsideDirNormalized(
  targetPath: string,
  dirPath: string,
): boolean {
  if (!dirPath) return true;
  return samePath(targetPath, dirPath) || stripDirPrefixNormalized(targetPath, dirPath) !== null;
}
