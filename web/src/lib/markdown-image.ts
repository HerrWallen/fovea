import { buildAssetUrl } from '../api';
import { isExcalidrawFileName } from './file-types';
import { getParentDir } from './storage';

export function isExternalUrl(src: string): boolean {
  return /^https?:\/\//i.test(src) || src.startsWith('data:image/');
}

interface ResolvedImageTarget {
  src: string;
  isExcalidraw: boolean;
  rawHref: string;
}

export function resolveImageSrc(
  rawSrc: string,
  currentFilePath: string,
  excalidrawVersions?: Record<string, string>,
): ResolvedImageTarget | null {
  const cleaned = rawSrc.trim().replace(/^<|>$/g, '');
  if (!cleaned) return null;
  if (isExternalUrl(cleaned)) {
    return { src: cleaned, isExcalidraw: false, rawHref: cleaned };
  }

  // Strip optional Obsidian size/alias suffix (e.g. "photo.png|400")
  const withoutAlias = cleaned.split('|')[0].trim();
  if (!withoutAlias) return null;

  // Decode URI components if markdown encoded spaces (%20)
  let decoded = withoutAlias;
  try {
    decoded = decodeURIComponent(withoutAlias);
  } catch {
    // keep raw
  }

  const fromDir = getParentDir(currentFilePath);
  let targetPath = decoded;
  let fromDirArg = fromDir;
  let exactRelPath: string;

  if (decoded.startsWith('./') || decoded.startsWith('../')) {
    const baseParts = fromDir ? fromDir.split('/') : [];
    const relParts = decoded.split('/');
    for (const part of relParts) {
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (baseParts.length === 0) return null;
        baseParts.pop();
      } else {
        baseParts.push(part);
      }
    }
    targetPath = baseParts.join('/');
    fromDirArg = '';
    exactRelPath = targetPath;
  } else {
    exactRelPath = fromDir ? `${fromDir}/${decoded}` : decoded;
  }

  const isExcalidraw = isExcalidrawFileName(decoded);
  if (isExcalidraw) {
    targetPath = exactRelPath;
    fromDirArg = '';
  }
  const version = isExcalidraw ? excalidrawVersions?.[exactRelPath] : undefined;
  return {
    src: buildAssetUrl(targetPath, fromDirArg, version ? { version } : undefined),
    isExcalidraw,
    rawHref: withoutAlias,
  };
}
