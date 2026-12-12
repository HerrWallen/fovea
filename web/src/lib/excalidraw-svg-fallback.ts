import { translate } from '../i18n/translations';
import { MAX_EXCALIDRAW_FILE_BYTES } from './file-types';
import { MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES } from './excalidraw';
import { parseRawExcalidrawJson, type ParsedRawExcalidrawScene } from './excalidraw-json';

const START_MARKER = '<!-- payload-start -->';
const END_MARKER = '<!-- payload-end -->';
const MAX_PAYLOAD_BASE64_CHARS = 12 * 1024 * 1024;
const STREAM_INPUT_CHUNK_BYTES = 64 * 1024;

export type SvgFallbackDecodeResult =
  | { ok: true; scene: ParsedRawExcalidrawScene; method: string }
  | {
      ok: false;
      reason: 'too_large' | 'decompressed_too_large' | 'missing_scene' | 'corrupt_payload';
      message: string;
    };

class DecompressionLimitError extends Error {
  constructor() {
    super('Decompressed Excalidraw payload exceeds 16 MiB limit');
    this.name = 'DecompressionLimitError';
  }
}

function decodeBase64ToBytes(rawBase64: string, maxDecodedBytes: number): Uint8Array | null {
  const compact = rawBase64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!compact || !/^[A-Za-z0-9+/=]+$/.test(compact)) {
    return null;
  }
  const padLen = compact.length % 4;
  if (padLen === 1) return null;
  const padded = padLen === 0 ? compact : compact + '='.repeat(4 - padLen);
  const estimatedBytes = Math.floor((padded.length * 3) / 4);
  if (estimatedBytes > maxDecodedBytes) {
    return null;
  }

  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  if (binary.length > maxDecodedBytes) {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToLatin1(bytes: Uint8Array): string {
  // Chunked conversion avoids call-stack limits on large buffers
  const parts: string[] = [];
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return parts.join('');
}

function bstringToBytes(str: string): Uint8Array | null {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code > 0xff) {
      return null;
    }
    bytes[i] = code;
  }
  return bytes;
}

function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Inflates zlib (`deflate`) or raw deflate (`deflate-raw`) bytes while enforcing an exact
 * streaming output byte cap (`maxBytes`) so compressed bombs abort immediately during inflation.
 */
export async function inflateWithByteLimit(
  input: Uint8Array,
  format: 'deflate' | 'deflate-raw',
  maxBytes = MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES,
): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream is unavailable in this environment');
  }

  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let abortedForLimit = false;

  const writePromise = (async () => {
    try {
      for (let offset = 0; offset < input.byteLength; offset += STREAM_INPUT_CHUNK_BYTES) {
        if (abortedForLimit) return;
        const slice = input.slice(offset, offset + STREAM_INPUT_CHUNK_BYTES);
        await writer.write(slice);
      }
      if (!abortedForLimit) {
        await writer.close();
      }
    } catch {
      // Expected if reader aborted early due to limit or corrupt stream
    }
  })();

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        abortedForLimit = true;
        await reader.cancel().catch(() => {});
        await writer.abort().catch(() => {});
        throw new DecompressionLimitError();
      }
      chunks.push(value);
    }
  } finally {
    await writePromise;
  }

  const combined = new Uint8Array(totalBytes);
  let pos = 0;
  for (const chunk of chunks) {
    combined.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return combined;
}

interface EncodedWrapper {
  encoded: string;
  encoding?: string;
  compressed?: boolean;
  version?: string | number;
}

function isEncodedWrapper(value: unknown): value is EncodedWrapper {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).encoded === 'string'
  );
}

async function decodeWrapperPayload(
  wrapper: EncodedWrapper,
  maxDecompressedBytes: number,
): Promise<
  | { ok: true; jsonText: string; detail: string }
  | { ok: false; limitExceeded?: boolean }
> {
  const encoding = typeof wrapper.encoding === 'string' ? wrapper.encoding.toLowerCase() : 'bstring';
  const compressed = Boolean(wrapper.compressed);

  if (compressed) {
    let compressedBytes: Uint8Array | null = null;
    if (encoding === 'bstring' || encoding === 'latin1' || encoding === 'binary') {
      compressedBytes = bstringToBytes(wrapper.encoded);
    } else if (encoding === 'base64') {
      compressedBytes = decodeBase64ToBytes(wrapper.encoded, maxDecompressedBytes);
    } else {
      compressedBytes = bstringToBytes(wrapper.encoded);
    }

    if (!compressedBytes || compressedBytes.byteLength === 0) {
      return { ok: false };
    }

    for (const format of ['deflate', 'deflate-raw'] as const) {
      try {
        const inflated = await inflateWithByteLimit(compressedBytes, format, maxDecompressedBytes);
        const asUtf8 = decodeUtf8Strict(inflated);
        if (asUtf8 !== null) {
          return { ok: true, jsonText: asUtf8, detail: `${encoding}+${format}+utf8` };
        }
        return { ok: true, jsonText: bytesToLatin1(inflated), detail: `${encoding}+${format}+latin1` };
      } catch (err) {
        if (err instanceof DecompressionLimitError) {
          return { ok: false, limitExceeded: true };
        }
        // Try next format
      }
    }
    return { ok: false };
  }

  // Uncompressed wrapper
  if (encoding === 'bstring' || encoding === 'latin1') {
    const rawBytes = bstringToBytes(wrapper.encoded);
    if (rawBytes) {
      if (rawBytes.byteLength > maxDecompressedBytes) {
        return { ok: false, limitExceeded: true };
      }
      const asUtf8 = decodeUtf8Strict(rawBytes);
      if (asUtf8 !== null) {
        return { ok: true, jsonText: asUtf8, detail: `${encoding}+uncompressed+utf8` };
      }
    }
  } else if (encoding === 'base64') {
    const rawBytes = decodeBase64ToBytes(wrapper.encoded, maxDecompressedBytes);
    if (!rawBytes) return { ok: false };
    const asUtf8 = decodeUtf8Strict(rawBytes);
    return {
      ok: true,
      jsonText: asUtf8 ?? bytesToLatin1(rawBytes),
      detail: 'base64+uncompressed',
    };
  }

  if (new TextEncoder().encode(wrapper.encoded).byteLength > maxDecompressedBytes) {
    return { ok: false, limitExceeded: true };
  }
  return { ok: true, jsonText: wrapper.encoded, detail: `${encoding}+raw` };
}

/**
 * Bounded tolerant fallback decoder for `.excalidraw.svg` files whose embedded `<metadata>`
 * payload fails standard `loadFromBlob` (e.g. `latin1`-encoded `bstring` wrappers produced by
 * external tools/AI agents).
 *
 * Limits:
 * - Raw SVG file size: `MAX_EXCALIDRAW_FILE_BYTES` (8 MiB UTF-8)
 * - Decompressed JSON payload size: `MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES` (16 MiB, enforced
 *   during streaming inflation)
 *
 * Decoding order:
 * 1. Base64 -> UTF-8 JSON (direct scene or Excalidraw v2 wrapper)
 * 2. Base64 -> Latin-1 JSON (recovers `latin1`-encoded wrappers & `bstring` payloads)
 * 3. Base64 -> Raw zlib-compressed UTF-8 JSON
 * Followed by strict scene validation (`parseRawExcalidrawJson`).
 */
export async function decodeExcalidrawSvgFallback(
  svgText: string,
  options?: {
    maxRawBytes?: number;
    maxDecompressedBytes?: number;
  },
): Promise<SvgFallbackDecodeResult> {
  const maxRawBytes = options?.maxRawBytes ?? MAX_EXCALIDRAW_FILE_BYTES;
  const maxDecompressedBytes =
    options?.maxDecompressedBytes ?? MAX_EXCALIDRAW_DECOMPRESSED_JSON_BYTES;

  const rawFileBytes = new TextEncoder().encode(svgText).byteLength;
  if (rawFileBytes > maxRawBytes) {
    return {
      ok: false,
      reason: 'too_large',
      message: translate('excalidraw.theSketchIsLargerThan8'),
    };
  }

  if (!svgText.includes('payload-type:application/vnd.excalidraw+json')) {
    return {
      ok: false,
      reason: 'missing_scene',
      message: translate('excalidraw.thisExcalidrawSvgFileHasNo'),
    };
  }

  const startIdx = svgText.indexOf(START_MARKER);
  const endIdx =
    startIdx === -1 ? -1 : svgText.indexOf(END_MARKER, startIdx + START_MARKER.length);
  if (startIdx === -1 || endIdx === -1) {
    return {
      ok: false,
      reason: 'corrupt_payload',
      message: translate('excalidraw.theEmbeddedExcalidrawDataIsDamaged'),
    };
  }

  const base64Slice = svgText.slice(startIdx + START_MARKER.length, endIdx).trim();
  if (!base64Slice || base64Slice.length > MAX_PAYLOAD_BASE64_CHARS) {
    return {
      ok: false,
      reason: 'corrupt_payload',
      message: translate('excalidraw.theEmbeddedExcalidrawDataIsInvalid'),
    };
  }

  const payloadBytes = decodeBase64ToBytes(base64Slice, maxDecompressedBytes);
  if (!payloadBytes || payloadBytes.byteLength === 0) {
    return {
      ok: false,
      reason: 'corrupt_payload',
      message: translate('excalidraw.theEmbeddedExcalidrawDataIsDamaged'),
    };
  }

  const tryDecodedText = async (
    candidateText: string,
    stageLabel: string,
  ): Promise<SvgFallbackDecodeResult | null> => {
    let outer: unknown;
    try {
      outer = JSON.parse(candidateText);
    } catch {
      return null;
    }

    if (isEncodedWrapper(outer)) {
      const unwrapped = await decodeWrapperPayload(outer, maxDecompressedBytes);
      if (!unwrapped.ok) {
        if (unwrapped.limitExceeded) {
          return {
            ok: false,
            reason: 'decompressed_too_large',
            message: translate('excalidrawEditorPanel.theUnpackedSketchIsTooLarge'),
          };
        }
        return null;
      }
      const validated = parseRawExcalidrawJson(unwrapped.jsonText, maxDecompressedBytes);
      if (validated.ok) {
        return { ok: true, scene: validated.scene, method: `${stageLabel}:${unwrapped.detail}` };
      }
      return null;
    }

    // Direct scene JSON inside base64
    const validated = parseRawExcalidrawJson(candidateText, maxDecompressedBytes);
    if (validated.ok) {
      return { ok: true, scene: validated.scene, method: `${stageLabel}:direct` };
    }
    return null;
  };

  // Stage 1: Strict UTF-8 text from base64 bytes
  const utf8Text = decodeUtf8Strict(payloadBytes);
  if (utf8Text !== null) {
    const res = await tryDecodedText(utf8Text, 'utf8');
    if (res) return res;
  }

  // Stage 2: Latin-1 text from base64 bytes (recovers latin1-encoded bstring wrappers)
  const latin1Text = bytesToLatin1(payloadBytes);
  if (latin1Text !== utf8Text) {
    const res = await tryDecodedText(latin1Text, 'latin1');
    if (res) return res;
  }

  // Stage 3: Raw zlib-compressed JSON directly inside base64
  if (payloadBytes[0] === 0x78) {
    try {
      const inflated = await inflateWithByteLimit(payloadBytes, 'deflate', maxDecompressedBytes);
      const text = decodeUtf8Strict(inflated) ?? bytesToLatin1(inflated);
      const res = await tryDecodedText(text, 'raw-zlib');
      if (res) return res;
    } catch (err) {
      if (err instanceof DecompressionLimitError) {
        return {
          ok: false,
          reason: 'decompressed_too_large',
          message: translate('excalidrawEditorPanel.theUnpackedSketchIsTooLarge'),
        };
      }
    }
  }

  return {
    ok: false,
    reason: 'corrupt_payload',
    message: translate('excalidrawEditorPanel.theExcalidrawSceneCouldNotBe'),
  };
}
