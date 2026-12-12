import './excalidraw-asset-path';
import { translate } from '../i18n/translations';
import {
  FONT_FAMILY,
  exportToSvg,
  restore,
  serializeAsJSON,
} from '@excalidraw/excalidraw';
import type { BinaryFiles } from '@excalidraw/excalidraw/types';
import {
  MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES,
  sanitizeLoadedExcalidrawElements,
} from './excalidraw';
import {
  parseRawExcalidrawJson,
  sanitizeExcalidrawFiles,
  type RawExcalidrawJsonErrorReason,
} from './excalidraw-json';
import { decodeExcalidrawSvgFallback } from './excalidraw-svg-fallback';
import { MAX_EXCALIDRAW_FILE_BYTES } from './file-types';

const MAX_PREVIEW_ACTIVE_ELEMENTS = 10_000;

export interface RestoredExcalidrawScene {
  elements: readonly Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: BinaryFiles;
  rescuedByFallback?: boolean;
}

export type LoadExcalidrawSceneResult =
  | { ok: true; scene: RestoredExcalidrawScene }
  | {
      ok: false;
      reason:
        | RawExcalidrawJsonErrorReason
        | 'missing_scene'
        | 'corrupt_payload'
        | 'decompressed_too_large'
        | 'restore_failed';
      message: string;
    };

function estimateSceneBytes(elements: unknown, appState: unknown, files: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify({ elements, appState, files })).byteLength;
  } catch {
    return MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES + 1;
  }
}

const VALID_FONT_FAMILY_VALUES = new Set<number>(Object.values(FONT_FAMILY));

function normalizeMinimalAiElements(
  rawElements: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  return rawElements.map((el) => {
    if (el.type !== 'text') return el;
    const next: Record<string, unknown> = { ...el };
    if (
      typeof next.fontFamily !== 'number' ||
      !VALID_FONT_FAMILY_VALUES.has(next.fontFamily)
    ) {
      next.fontFamily = FONT_FAMILY.Excalifont;
    }
    if (typeof next.fontSize !== 'number' || !Number.isFinite(next.fontSize) || next.fontSize <= 0) {
      next.fontSize = 20;
    }
    if (typeof next.text === 'string' && typeof next.originalText !== 'string') {
      next.originalText = next.text;
    }
    if (
      typeof next.lineHeight !== 'number' ||
      !Number.isFinite(next.lineHeight) ||
      next.lineHeight <= 0
    ) {
      next.lineHeight = 1.25;
    }
    if (typeof next.textAlign !== 'string') {
      next.textAlign = 'left';
    }
    if (typeof next.verticalAlign !== 'string') {
      next.verticalAlign = 'top';
    }
    return next;
  });
}

function normalizeRestoredScene(
  rawElements: readonly Record<string, unknown>[],
  rawAppState: Record<string, unknown>,
  rawFiles: Record<string, Record<string, unknown>>,
  rescuedByFallback = false,
): LoadExcalidrawSceneResult {
  try {
    const preparedElements = normalizeMinimalAiElements(rawElements);
    const expectedActiveCount = preparedElements.filter((el) => !el.isDeleted).length;

    const restored = restore(
      {
        elements: preparedElements as never,
        appState: rawAppState as never,
        files: rawFiles as never,
      },
      null,
      null,
      { repairBindings: true, refreshDimensions: true },
    );

    const sanitizedElements = sanitizeLoadedExcalidrawElements(
      ((restored.elements ?? []) as unknown) as Array<{ type?: string; link?: string | null }>,
    ) as unknown as Record<string, unknown>[];

    // Guard against silent element loss during restore() so corrupt scenes never open editable
    // and risk overwriting the user's file on disk with a reduced scene.
    const restoredActiveCount = sanitizedElements.filter((el) => !el.isDeleted).length;
    if (restoredActiveCount < expectedActiveCount) {
      return {
        ok: false,
        reason: 'invalid_scene',
        message: translate('excalidraw.jsonInvalidElements'),
      };
    }

    const sanitizedFiles = sanitizeExcalidrawFiles(restored.files) as unknown as BinaryFiles;

    if (
      estimateSceneBytes(sanitizedElements, rawAppState, sanitizedFiles) >
      MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES
    ) {
      return {
        ok: false,
        reason: 'decompressed_too_large',
        message: translate('excalidrawEditorPanel.theUnpackedSketchIsTooLarge'),
      };
    }

    const nextAppState: Record<string, unknown> = {
      ...((restored.appState ?? {}) as Record<string, unknown>),
      collaborators: new Map(),
    };

    return {
      ok: true,
      scene: {
        elements: sanitizedElements,
        appState: nextAppState,
        files: sanitizedFiles,
        rescuedByFallback,
      },
    };
  } catch {
    return {
      ok: false,
      reason: 'restore_failed',
      message: translate('excalidraw.brokenJsonEditor'),
    };
  }
}

/**
 * Parses and normalizes a `.excalidraw` JSON file (including minimal AI-written JSON)
 * via Excalidraw's `restore()`, without ever mutating the source file on disk.
 */
export function parseAndRestoreExcalidrawJson(jsonText: string): LoadExcalidrawSceneResult {
  const parsed = parseRawExcalidrawJson(jsonText);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason, message: parsed.message };
  }
  return normalizeRestoredScene(
    parsed.scene.elements,
    parsed.scene.appState,
    parsed.scene.files,
    false,
  );
}

/**
 * Loads a legacy `.excalidraw.svg` scene through our streaming byte-capped decoder first so that
 * both standard Excalidraw SVG payloads and legacy/AI `latin1` `bstring` payloads strictly enforce
 * the 8 MiB raw / 16 MiB streaming decompression limits before any scene restoration occurs.
 * Never rewrites the original file on open.
 */
export async function loadExcalidrawSvgScene(svgText: string): Promise<LoadExcalidrawSceneResult> {
  const decoded = await decodeExcalidrawSvgFallback(svgText);
  if (!decoded.ok) {
    return {
      ok: false,
      reason: decoded.reason,
      message: decoded.message,
    };
  }

  const rescuedByFallback = !decoded.method.startsWith('utf8:bstring+deflate+utf8');
  return normalizeRestoredScene(
    decoded.scene.elements,
    decoded.scene.appState,
    decoded.scene.files,
    rescuedByFallback,
  );
}

/**
 * Serializes an Excalidraw scene as readable, indented standard `.excalidraw` JSON
 * (`JSON.stringify(..., null, 2)`), enforcing the 8 MiB file limit.
 */
export function serializeExcalidrawJson(
  elements: readonly Record<string, unknown>[],
  appState: Record<string, unknown>,
  files: BinaryFiles,
):
  | { ok: true; json: string }
  | { ok: false; reason: 'too_large' | 'serialize_failed'; message: string } {
  try {
    const raw = serializeAsJSON(
      elements as never,
      appState as never,
      files as never,
      'local',
    );
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed.source) {
      parsed.source = 'fovea';
    }
    const formatted = `${JSON.stringify(parsed, null, 2)}\n`;
    const bytes = new TextEncoder().encode(formatted).byteLength;
    if (bytes > MAX_EXCALIDRAW_FILE_BYTES) {
      return {
        ok: false,
        reason: 'too_large',
        message: translate('excalidrawEditorPanel.theSketchExceeds8MibAnd'),
      };
    }
    return { ok: true, json: formatted };
  } catch {
    return {
      ok: false,
      reason: 'serialize_failed',
      message: translate('excalidraw.serializeFailed'),
    };
  }
}

const EMPTY_LIGHT_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240" width="400" height="240">' +
  '<rect x="0" y="0" width="400" height="240" fill="#ffffff"/>' +
  '</svg>\n';

/**
 * Renders an Excalidraw scene to a clean, light-mode display SVG (`exportEmbedScene: false`,
 * `exportWithDarkMode: false`, `exportBackground: true`, `viewBackgroundColor: '#ffffff'`).
 * Never mounts SVG into the DOM; callers should display it via an isolated Blob URL `<img>`.
 */
export async function exportCleanLightSvg(
  elements: readonly Record<string, unknown>[],
  appState: Record<string, unknown>,
  files: BinaryFiles,
  options?: { enforcePreviewBudget?: boolean },
): Promise<string> {
  const sanitizedElements = sanitizeLoadedExcalidrawElements(
    elements as Array<{ type?: string; link?: string | null }>,
  ) as unknown as Record<string, unknown>[];
  const activeElements = sanitizedElements.filter((el) => !el.isDeleted);

  if (options?.enforcePreviewBudget && activeElements.length > MAX_PREVIEW_ACTIVE_ELEMENTS) {
    throw new Error('EXCALIDRAW_SCENE_TOO_HEAVY');
  }

  if (activeElements.length === 0) {
    return EMPTY_LIGHT_SVG;
  }

  const sanitizedFiles = sanitizeExcalidrawFiles(files) as unknown as BinaryFiles;
  const svgEl = await exportToSvg({
    elements: sanitizedElements as never,
    appState: {
      ...appState,
      exportBackground: true,
      exportWithDarkMode: false,
      viewBackgroundColor: '#ffffff',
      exportEmbedScene: false,
    } as never,
    files: sanitizedFiles,
    exportPadding: 16,
  });

  const serializer = new XMLSerializer();
  return `${serializer.serializeToString(svgEl)}\n`;
}

/**
 * Parses a `.excalidraw` JSON string and renders it to a clean light-mode SVG string
 * for read-only client display (Live Preview, Reading Mode, mobile viewer).
 */
export async function renderExcalidrawJsonToLightSvg(
  jsonText: string,
): Promise<
  | { ok: true; svg: string }
  | {
      ok: false;
      reason: 'broken_json' | 'too_large' | 'too_heavy' | 'render_error';
      message: string;
    }
> {
  const restored = parseAndRestoreExcalidrawJson(jsonText);
  if (!restored.ok) {
    if (restored.reason === 'too_large' || restored.reason === 'decompressed_too_large') {
      return { ok: false, reason: 'too_large', message: restored.message };
    }
    return { ok: false, reason: 'broken_json', message: restored.message };
  }

  try {
    const svg = await exportCleanLightSvg(
      restored.scene.elements,
      restored.scene.appState,
      restored.scene.files,
      { enforcePreviewBudget: true },
    );
    return { ok: true, svg };
  } catch (err) {
    if (err instanceof Error && err.message === 'EXCALIDRAW_SCENE_TOO_HEAVY') {
      return {
        ok: false,
        reason: 'too_heavy',
        message: translate('excalidraw.sceneTooHeavy'),
      };
    }
    return {
      ok: false,
      reason: 'render_error',
      message: translate('excalidraw.renderFailed'),
    };
  }
}
