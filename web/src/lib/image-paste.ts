import { createTranslator } from '../i18n/translations';
import { getParentDir } from './storage';

export const IMAGE_UPLOAD_PLACEHOLDER = imageUploadPlaceholder(createTranslator('sv').t('imagePaste.uploading'));

export function imageUploadPlaceholder(label: string): string {
  return `![${label}]()`;
}

const englishUploadPlaceholder = imageUploadPlaceholder(createTranslator('en').t('imagePaste.uploading'));

export interface RelativeAssetOptions {
  isDraft?: boolean;
  inboxDir?: string;
}

/**
 * Computes a clean POSIX relative path from the open document's folder (or `inboxDir` for an
 * unsaved quick-inbox draft) to `assetPath` inside `DATA_DIR`, encoding individual path segments
 * if they contain spaces or special characters.
 */
export function computeRelativeAssetPath(
  docPath: string,
  assetPath: string,
  options: RelativeAssetOptions = {},
): string {
  const fromDir = options.isDraft
    ? (options.inboxDir ?? '').trim().replace(/^\/+|\/+$/g, '')
    : getParentDir(docPath);

  const fromParts = fromDir ? fromDir.split('/').filter(Boolean) : [];
  const toParts = assetPath.split('/').filter(Boolean);

  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }

  const upCount = fromParts.length - common;
  const relSegments: string[] = [];
  for (let i = 0; i < upCount; i++) {
    relSegments.push('..');
  }
  for (let i = common; i < toParts.length; i++) {
    relSegments.push(encodeURIComponent(toParts[i]));
  }

  return relSegments.join('/');
}

export function formatMarkdownImageLink(relPath: string): string {
  return `![](${relPath})`;
}

export interface ClipboardItemLike {
  kind: string;
  type: string;
  getAsFile: () => File | null;
}

export interface ClipboardDataLike {
  getData?: (format: string) => string;
  items?: ArrayLike<ClipboardItemLike>;
  files?: ArrayLike<File>;
}

/**
 * Extracts image files from a clipboard paste event ONLY when:
 * - shiftKey was NOT held (Cmd/Ctrl+Shift+V always pastes plain text)
 * - clipboard does NOT contain non-empty `text/plain` (mixed text+image clipboard pastes as text)
 */
export function extractClipboardImages(
  clipboardData: ClipboardDataLike | null | undefined,
  shiftKey = false,
): File[] {
  if (shiftKey || !clipboardData) return [];

  const plainText = clipboardData.getData?.('text/plain') ?? '';
  if (plainText.length > 0) {
    return [];
  }

  const images: File[] = [];
  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item.kind === 'file' && item.type.toLowerCase().startsWith('image/')) {
        const file = item.getAsFile();
        if (file) images.push(file);
      }
    }
  }

  if (images.length === 0 && clipboardData.files) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const file = clipboardData.files[i];
      if (file && file.type.toLowerCase().startsWith('image/')) {
        images.push(file);
      }
    }
  }

  return images;
}

export function isDraftOnlyPlaceholders(content: string): boolean {
  const withoutPlaceholders = content.replaceAll(IMAGE_UPLOAD_PLACEHOLDER, '').replaceAll(englishUploadPlaceholder, '');
  return withoutPlaceholders.trim().length === 0;
}
