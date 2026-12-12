import { translate } from '../i18n/translations';
import { MAX_EXCALIDRAW_FILE_BYTES } from './file-types';
import { sanitizeLoadedExcalidrawElements } from './excalidraw';

export const SUPPORTED_MAX_EXCALIDRAW_VERSION = 2;

const KNOWN_EXCALIDRAW_ELEMENT_TYPES = new Set([
  'rectangle',
  'diamond',
  'ellipse',
  'arrow',
  'line',
  'freedraw',
  'text',
  'image',
  'frame',
  'magicframe',
  // Explicitly stripped during sanitization rather than treated as broken JSON
  'iframe',
  'embeddable',
]);

export type RawExcalidrawJsonErrorReason =
  | 'empty'
  | 'too_large'
  | 'invalid_json'
  | 'invalid_scene'
  | 'unsupported_version';

export interface ParsedRawExcalidrawScene {
  type: 'excalidraw';
  version: number;
  source?: string;
  elements: Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, Record<string, unknown>>;
}

export type ParseRawExcalidrawJsonResult =
  | { ok: true; scene: ParsedRawExcalidrawScene }
  | { ok: false; reason: RawExcalidrawJsonErrorReason; message: string };

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml|bmp|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=\s]+$/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Filters embedded Excalidraw `files` entries so only valid image data URLs are kept,
 * preventing external network fetches or unsafe URL schemes inside rendered previews.
 */
export function sanitizeExcalidrawFiles(
  rawFiles: unknown,
): Record<string, Record<string, unknown>> {
  if (!isPlainRecord(rawFiles)) return {};
  const cleaned: Record<string, Record<string, unknown>> = {};
  for (const [id, entry] of Object.entries(rawFiles)) {
    if (!isPlainRecord(entry)) continue;
    const dataURL = entry.dataURL;
    if (typeof dataURL !== 'string' || !SAFE_IMAGE_DATA_URL_RE.test(dataURL.trim())) {
      continue;
    }
    cleaned[id] = {
      ...entry,
      id: typeof entry.id === 'string' && entry.id ? entry.id : id,
      dataURL: dataURL.trim(),
    };
  }
  return cleaned;
}

/**
 * Validates raw `.excalidraw` JSON (including minimal AI-written JSON without internal fields
 * like `seed`, `versionNonce`, `appState`, or `files`), separating recoverable minimal scenes
 * from genuinely broken or incompatible files.
 */
export function parseRawExcalidrawJson(
  jsonText: string,
  maxBytes = MAX_EXCALIDRAW_FILE_BYTES,
): ParseRawExcalidrawJsonResult {
  const bytes = new TextEncoder().encode(jsonText).byteLength;
  if (bytes > maxBytes) {
    return {
      ok: false,
      reason: 'too_large',
      message: translate('excalidraw.theSketchIsLargerThan8'),
    };
  }

  const trimmed = jsonText.trim();
  if (!trimmed) {
    return {
      ok: false,
      reason: 'empty',
      message: translate('excalidraw.jsonEmpty'),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      reason: 'invalid_json',
      message: translate('excalidraw.jsonInvalidSyntax'),
    };
  }

  if (!isPlainRecord(parsed)) {
    return {
      ok: false,
      reason: 'invalid_scene',
      message: translate('excalidraw.jsonInvalidScene'),
    };
  }

  if (parsed.type !== undefined && parsed.type !== 'excalidraw') {
    return {
      ok: false,
      reason: 'invalid_scene',
      message: translate('excalidraw.jsonInvalidScene'),
    };
  }

  let version = SUPPORTED_MAX_EXCALIDRAW_VERSION;
  if (parsed.version !== undefined) {
    if (
      typeof parsed.version !== 'number' ||
      !Number.isInteger(parsed.version) ||
      parsed.version < 1
    ) {
      return {
        ok: false,
        reason: 'invalid_scene',
        message: translate('excalidraw.jsonInvalidScene'),
      };
    }
    if (parsed.version > SUPPORTED_MAX_EXCALIDRAW_VERSION) {
      return {
        ok: false,
        reason: 'unsupported_version',
        message: translate('excalidraw.jsonUnsupportedVersion', {
          value1: String(parsed.version),
        }),
      };
    }
    version = parsed.version;
  }

  if (!Array.isArray(parsed.elements)) {
    return {
      ok: false,
      reason: 'invalid_scene',
      message: translate('excalidraw.jsonMissingElements'),
    };
  }

  if (parsed.appState !== undefined && !isPlainRecord(parsed.appState)) {
    return {
      ok: false,
      reason: 'invalid_scene',
      message: translate('excalidraw.jsonInvalidScene'),
    };
  }

  if (parsed.files !== undefined && !isPlainRecord(parsed.files)) {
    return {
      ok: false,
      reason: 'invalid_scene',
      message: translate('excalidraw.jsonInvalidScene'),
    };
  }

  const validElements: Record<string, unknown>[] = [];
  for (const item of parsed.elements) {
    if (
      !isPlainRecord(item) ||
      typeof item.type !== 'string' ||
      !KNOWN_EXCALIDRAW_ELEMENT_TYPES.has(item.type)
    ) {
      return {
        ok: false,
        reason: 'invalid_scene',
        message: translate('excalidraw.jsonInvalidElements'),
      };
    }
    validElements.push(item);
  }

  const sanitizedElements = sanitizeLoadedExcalidrawElements(
    validElements as Array<{ type?: string; link?: string | null }>,
  ) as Record<string, unknown>[];

  const appState: Record<string, unknown> = isPlainRecord(parsed.appState)
    ? { ...parsed.appState }
    : {};
  const files = sanitizeExcalidrawFiles(parsed.files);

  return {
    ok: true,
    scene: {
      type: 'excalidraw',
      version,
      ...(typeof parsed.source === 'string' ? { source: parsed.source } : {}),
      elements: sanitizedElements,
      appState,
      files,
    },
  };
}
