import fs from 'node:fs/promises';
import path from 'node:path';
import {
  EXCALIDRAW_JSON_EXT,
  EXCALIDRAW_SVG_EXT,
  HttpError,
  getFileCategory,
  isAllowedFile,
  isWithinRoot,
  parseRelativePath,
  resolveExistingPath,
  splitFileExt,
  validateRelativeDirPath,
} from './paths.js';

export const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_FILE_BYTES = 50 * 1024 * 1024;
const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024;

export interface ImageAssetResponse {
  realPath: string;
  size: number;
  contentType: string;
  isSvg: boolean;
  isPdf?: boolean;
  fileName?: string;
}

export interface UploadedAssetResponse {
  path: string;
  name: string;
  mime: string;
  size: number;
}

const GENERIC_IMAGE_STEM_RE = /^(?:|blob|image|paste|pasted[-_ ]?image|screenshot)$/i;

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const DOWNLOAD_MIME_TYPES: Record<string, string> = {
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.pdf': 'application/pdf',
  [EXCALIDRAW_JSON_EXT]: 'application/json; charset=utf-8',
  [EXCALIDRAW_SVG_EXT]: 'image/svg+xml',
  ...IMAGE_MIME_TYPES,
};

function formatAssetTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function detectImageFormatFromBuffer(
  buf: Buffer,
): { ext: '.png' | '.jpg' | '.gif' | '.webp'; mime: string } | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }

  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  if (buf.length >= 6) {
    const header6 = buf.subarray(0, 6).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return { ext: '.gif', mime: 'image/gif' };
    }
  }

  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mime: 'image/webp' };
  }

  return null;
}

export function sanitizeAssetStem(rawFileName: string | undefined): string | null {
  if (!rawFileName) return null;
  const baseName = path.posix.basename(rawFileName.replace(/\\/g, '/')).trim();
  if (!baseName) return null;

  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx === 0) return null;
  const rawStem = dotIdx > 0 ? baseName.slice(0, dotIdx) : baseName;
  if (GENERIC_IMAGE_STEM_RE.test(rawStem.trim())) {
    return null;
  }

  const normalized = rawStem
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 80)
    .replace(/[-_.]+$/g, '');

  return normalized.length > 0 ? normalized : null;
}

function getAllowedImageMime(fileName: string): string | null {
  const [, rawExt] = splitFileExt(fileName);
  const ext = rawExt.toLowerCase();
  if (ext === EXCALIDRAW_SVG_EXT) return 'image/svg+xml';
  return IMAGE_MIME_TYPES[ext] ?? null;
}

function getDownloadMime(fileName: string): string {
  const [, rawExt] = splitFileExt(fileName);
  const ext = rawExt.toLowerCase();
  return DOWNLOAD_MIME_TYPES[ext] ?? 'application/octet-stream';
}

async function validatePdfFileHeadTail(realPath: string, size: number): Promise<void> {
  if (size < 10) {
    throw new HttpError(
      422,
      'invalid_pdf',
      'PDF-filen är trasig eller ofullständig och kan inte förhandsvisas.',
      { size },
    );
  }
  const handle = await fs.open(realPath, 'r');
  try {
    const headBuf = Buffer.alloc(5);
    const { bytesRead: headRead } = await handle.read(headBuf, 0, 5, 0);
    if (headRead < 5 || headBuf.toString('latin1') !== '%PDF-') {
      throw new HttpError(
        422,
        'invalid_pdf',
        'PDF-filen är trasig eller ofullständig och kan inte förhandsvisas.',
        { size },
      );
    }
    const tailLen = Math.min(size, 1024);
    const tailBuf = Buffer.alloc(tailLen);
    await handle.read(tailBuf, 0, tailLen, size - tailLen);
    if (!tailBuf.toString('latin1').includes('%%EOF')) {
      throw new HttpError(
        422,
        'invalid_pdf',
        'PDF-filen är trasig eller ofullständig och kan inte förhandsvisas.',
        { size },
      );
    }
  } finally {
    await handle.close();
  }
}

async function findImageByName(rootRealPath: string, targetName: string): Promise<string | null> {
  const lowerTarget = targetName.toLowerCase();
  const visitedDirs = new Set<string>([rootRealPath]);

  const walk = async (dirReal: string): Promise<string | null> => {
    let entries;
    try {
      entries = await fs.readdir(dirReal, { withFileTypes: true });
    } catch {
      return null;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const abs = path.join(dirReal, entry.name);
      let real: string;
      try {
        real = await fs.realpath(abs);
      } catch {
        continue;
      }
      if (!isWithinRoot(rootRealPath, real)) continue;

      let stat;
      try {
        stat = await fs.stat(real);
      } catch {
        continue;
      }

      if (stat.isFile() && entry.name.toLowerCase() === lowerTarget) {
        return real;
      }
      if (stat.isDirectory() && !visitedDirs.has(real)) {
        visitedDirs.add(real);
        const found = await walk(real);
        if (found) return found;
      }
    }
    return null;
  };

  return walk(rootRealPath);
}

/**
 * Read-only image and PDF asset lookup within rootRealPath.
 * Applies the same traversal, hidden-segment, and symlink-containment checks as the file API,
 * and restricts responses strictly to whitelisted image extensions or PDF (or download allowlist).
 */
export async function readImageAsset(
  rootRealPath: string,
  rawPath: string,
  rawFromDir = '',
  options: { download?: boolean } = {},
): Promise<ImageAssetResponse> {
  const segments = parseRelativePath(rawPath, false);
  const fileName = segments[segments.length - 1];
  const download = Boolean(options.download);
  const category = getFileCategory(fileName);

  let contentType: string;
  if (download) {
    if (!isAllowedFile(fileName)) {
      throw new HttpError(403, 'unsupported_asset_type', 'Filtypen tillåts inte för nedladdning.');
    }
    contentType = getDownloadMime(fileName);
  } else if (category === 'pdf') {
    contentType = 'application/pdf';
  } else {
    const imageMime = getAllowedImageMime(fileName);
    if (!imageMime) {
      throw new HttpError(
        403,
        'unsupported_asset_type',
        'Endast tillåtna bildformat (png, jpg, jpeg, gif, webp, svg) och PDF kan visas.',
      );
    }
    contentType = imageMime;
  }

  const fromSegments = rawFromDir ? parseRelativePath(rawFromDir, true) : [];

  // Try: 1) relative to fromDir (if provided), 2) relative to root, 3) recursive basename search for image wikilinks (single segment)
  const candidates: string[][] = [];
  if (fromSegments.length > 0) {
    candidates.push([...fromSegments, ...segments]);
  }
  candidates.push(segments);

  let resolvedRealPath: string | null = null;
  let resolvedSize = 0;
  for (const candidate of candidates) {
    try {
      const { realPath } = await resolveExistingPath(rootRealPath, candidate);
      const stat = await fs.stat(realPath);
      if (stat.isFile()) {
        resolvedRealPath = realPath;
        resolvedSize = stat.size;
        break;
      }
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 404) {
        continue;
      }
      throw err;
    }
  }

  if (!resolvedRealPath && segments.length === 1 && !download && category === 'image') {
    resolvedRealPath = await findImageByName(rootRealPath, fileName);
    if (resolvedRealPath) {
      const stat = await fs.stat(resolvedRealPath);
      resolvedSize = stat.size;
    }
  }

  if (!resolvedRealPath) {
    throw new HttpError(404, 'not_found', 'Filen hittades inte.');
  }

  if (!download) {
    if (category === 'pdf' && resolvedSize > MAX_PDF_FILE_BYTES) {
      throw new HttpError(
        413,
        'file_too_large',
        'PDF-filen är större än 50 MiB och kan inte visas i appen.',
        { size: resolvedSize, maxBytes: MAX_PDF_FILE_BYTES },
      );
    }
    if ((category === 'image' || category === 'excalidraw') && resolvedSize > MAX_IMAGE_FILE_BYTES) {
      throw new HttpError(
        413,
        'file_too_large',
        'Bilden är större än 25 MiB och kan inte visas i appen.',
        { size: resolvedSize, maxBytes: MAX_IMAGE_FILE_BYTES },
      );
    }
  }

  if (!download && category === 'pdf') {
    await validatePdfFileHeadTail(resolvedRealPath, resolvedSize);
  }

  return {
    realPath: resolvedRealPath,
    size: resolvedSize,
    contentType,
    isSvg: contentType === 'image/svg+xml',
    isPdf: contentType === 'application/pdf',
    fileName: path.basename(resolvedRealPath),
  };
}

/**
 * Validates magic bytes, sanitizes/generates filename, and writes an uploaded image
 * exclusively into `assetsDir` within `rootRealPath`.
 */
export async function saveImageAsset(
  rootRealPath: string,
  assetsDir: string,
  data: Buffer,
  rawFileName?: string,
  now = new Date(),
): Promise<UploadedAssetResponse> {
  if (data.byteLength === 0) {
    throw new HttpError(400, 'empty_file', 'Bildfilen är tom.');
  }
  if (data.byteLength > MAX_UPLOAD_IMAGE_BYTES) {
    throw new HttpError(413, 'payload_too_large', 'Bilden är för stor (max 10 MiB).');
  }

  const detected = detectImageFormatFromBuffer(data);
  if (!detected) {
    throw new HttpError(
      415,
      'unsupported_media_type',
      'Endast bildformaten PNG, JPEG, GIF och WebP stöds (SVG tillåts inte).',
    );
  }

  const dirSegments = validateRelativeDirPath(assetsDir || 'attachments', 'ASSETS_DIR');
  if (dirSegments.length === 0) {
    dirSegments.push('attachments');
  }

  const targetDirAbs = path.join(rootRealPath, ...dirSegments);
  await fs.mkdir(targetDirAbs, { recursive: true });
  const targetDirReal = await fs.realpath(targetDirAbs);
  if (!isWithinRoot(rootRealPath, targetDirReal)) {
    throw new HttpError(403, 'forbidden_path', 'ASSETS_DIR pekar utanför rotmappen.');
  }

  const stem = sanitizeAssetStem(rawFileName) ?? `bild-${formatAssetTimestamp(now)}`;
  let fileName = `${stem}${detected.ext}`;
  let targetPath = path.join(targetDirReal, fileName);
  let suffix = 1;

  while (true) {
    let handle;
    try {
      handle = await fs.open(targetPath, 'wx');
      await handle.writeFile(data);
      await handle.close();
      break;
    } catch (err) {
      await handle?.close().catch(() => {});
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        suffix += 1;
        fileName = `${stem}-${suffix}${detected.ext}`;
        targetPath = path.join(targetDirReal, fileName);
        if (suffix > 9999) {
          throw new HttpError(500, 'asset_collision', 'Kunde inte hitta ledigt filnamn för bilden.');
        }
        continue;
      }
      throw err;
    }
  }

  return {
    path: [...dirSegments, fileName].join('/'),
    name: fileName,
    mime: detected.mime,
    size: data.byteLength,
  };
}
