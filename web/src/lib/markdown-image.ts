import { buildAssetUrl } from '../api';
import { resolveExactExcalidrawTarget, resolveWikiSketchTarget } from './excalidraw';
import {
  isExcalidrawFileName,
  isExcalidrawJsonFileName,
  isExcalidrawSvgFileName,
} from './file-types';
import { getParentDir } from './storage';

export function isExternalUrl(src: string): boolean {
  return /^https?:\/\//i.test(src) || src.startsWith('data:image/');
}

export interface ResolvedImageTarget {
  src: string;
  isExcalidraw: boolean;
  isExcalidrawJson: boolean;
  isExcalidrawSvg: boolean;
  resolvedPath?: string;
  version?: string;
  rawHref: string;
}

export interface ResolveImageSrcOptions {
  isWikiEmbed?: boolean;
  knownFiles?: readonly string[];
}

export function resolveImageSrc(
  rawSrc: string,
  currentFilePath: string,
  excalidrawVersions?: Record<string, string>,
  options?: ResolveImageSrcOptions,
): ResolvedImageTarget | null {
  const cleaned = rawSrc.trim().replace(/^<|>$/g, '');
  if (!cleaned) return null;
  if (isExternalUrl(cleaned)) {
    return {
      src: cleaned,
      isExcalidraw: false,
      isExcalidrawJson: false,
      isExcalidrawSvg: false,
      rawHref: cleaned,
    };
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

  const isExcalidraw = isExcalidrawFileName(decoded);
  if (isExcalidraw) {
    const resolvedSketchPath = options?.isWikiEmbed
      ? resolveWikiSketchTarget(currentFilePath, rawSrc, options.knownFiles)
      : resolveExactExcalidrawTarget(currentFilePath, rawSrc);
    if (!resolvedSketchPath) return null;

    const isJson = isExcalidrawJsonFileName(resolvedSketchPath);
    const isSvg = isExcalidrawSvgFileName(resolvedSketchPath);
    const version = excalidrawVersions?.[resolvedSketchPath];
    return {
      src: isSvg
        ? buildAssetUrl(resolvedSketchPath, '', version ? { version } : undefined)
        : `excalidraw-json://${resolvedSketchPath}${version ? `?v=${encodeURIComponent(version)}` : ''}`,
      isExcalidraw: true,
      isExcalidrawJson: isJson,
      isExcalidrawSvg: isSvg,
      resolvedPath: resolvedSketchPath,
      version,
      rawHref: withoutAlias,
    };
  }

  const fromDir = getParentDir(currentFilePath);
  let targetPath = decoded;
  let fromDirArg = fromDir;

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
  }

  return {
    src: buildAssetUrl(targetPath, fromDirArg),
    isExcalidraw: false,
    isExcalidrawJson: false,
    isExcalidrawSvg: false,
    rawHref: withoutAlias,
  };
}
