import zlib from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { parseRawExcalidrawJson } from '../../web/src/lib/excalidraw-json.js';
import { decodeExcalidrawSvgFallback } from '../../web/src/lib/excalidraw-svg-fallback.js';
import { createExcalidrawPreviewManager } from '../../web/src/lib/excalidraw-preview.js';
import { extractEmbeddedSketchPaths } from '../../web/src/lib/use-embedded-sketch-watcher.js';
import { buildMarkdownSketchEmbedLink } from '../../web/src/lib/markdown-link.js';
import { resolveImageSrc } from '../../web/src/lib/markdown-image.js';
import { ApiError, type FileResponse } from '../../web/src/api.js';

function wrapSvgWithPayload(base64Payload: string): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    `<metadata><!-- payload-type:application/vnd.excalidraw+json --><!-- payload-version:2 --><!-- payload-start -->${base64Payload}<!-- payload-end --></metadata>`,
    '<rect width="100" height="100" fill="#fff"/>',
    '</svg>',
  ].join('');
}

function bytesToBinaryString(buf: Uint8Array): string {
  let out = '';
  for (let i = 0; i < buf.length; i += 1) {
    out += String.fromCharCode(buf[i]);
  }
  return out;
}

describe('parseRawExcalidrawJson – tolerant AI-JSON och säkerhet', () => {
  it('godtar minimal AI-skriven JSON utan seed, versionNonce, appState och files', () => {
    const minimalAiJson = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      elements: [
        { type: 'rectangle', x: 10, y: 20, width: 120, height: 60 },
        { type: 'text', x: 20, y: 35, text: 'Kontroller ÅÄÖ 🚀' },
      ],
    });
    const res = parseRawExcalidrawJson(minimalAiJson);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.scene.elements).toHaveLength(2);
      expect(res.scene.appState).toEqual({});
      expect(res.scene.files).toEqual({});
    }
  });

  it('godtar även JSON där type och version utelämnats men elements är en giltig array', () => {
    const res = parseRawExcalidrawJson(
      JSON.stringify({ elements: [{ type: 'ellipse', x: 0, y: 0, width: 40, height: 40 }] }),
    );
    expect(res.ok).toBe(true);
  });

  it('avvisar tom fil, ogiltig JSON, saknad elements-array och högre/inkompatibel version', () => {
    const empty = parseRawExcalidrawJson('   \n  ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.reason).toBe('empty');

    const badJson = parseRawExcalidrawJson('{ "elements": [');
    expect(badJson.ok).toBe(false);
    if (!badJson.ok) expect(badJson.reason).toBe('invalid_json');

    const noElements = parseRawExcalidrawJson(JSON.stringify({ type: 'excalidraw', version: 2 }));
    expect(noElements.ok).toBe(false);
    if (!noElements.ok) expect(noElements.reason).toBe('invalid_scene');

    const wrongType = parseRawExcalidrawJson(
      JSON.stringify({ type: 'other-format', version: 2, elements: [] }),
    );
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) expect(wrongType.reason).toBe('invalid_scene');

    const futureVersion = parseRawExcalidrawJson(
      JSON.stringify({ type: 'excalidraw', version: 3, elements: [] }),
    );
    expect(futureVersion.ok).toBe(false);
    if (!futureVersion.ok) expect(futureVersion.reason).toBe('unsupported_version');

    const unknownElement = parseRawExcalidrawJson(
      JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ type: 'unknown_future_shape' }] }),
    );
    expect(unknownElement.ok).toBe(false);
    if (!unknownElement.ok) expect(unknownElement.reason).toBe('invalid_scene');
  });

  it('strippar iframe/embeddable, neutraliserar farliga länkscheman och filtrerar osäkra files-URL:er', () => {
    const res = parseRawExcalidrawJson(
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [
          { id: 'r1', type: 'rectangle', link: 'https://fovea.example/docs' },
          { id: 'f1', type: 'iframe', link: 'https://evil.example' },
          { id: 'e1', type: 'embeddable', link: 'https://evil.example' },
          { id: 't1', type: 'text', text: 'Klicka', link: 'javascript:alert(1)' },
          { id: 't2', type: 'text', text: 'Data', link: 'data:text/html,<script>alert(1)</script>' },
        ],
        files: {
          okImg: {
            id: 'okImg',
            mimeType: 'image/png',
            dataURL: 'data:image/png;base64,iVBORw0KGgo=',
          },
          badExternal: {
            id: 'badExternal',
            mimeType: 'image/png',
            dataURL: 'https://tracker.example/pixel.png',
          },
          badJs: {
            id: 'badJs',
            mimeType: 'image/png',
            dataURL: 'javascript:alert(1)',
          },
        },
      }),
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.scene.elements.map((e) => e.id)).toEqual(['r1', 't1', 't2']);
      expect(res.scene.elements[0].link).toBe('https://fovea.example/docs');
      expect(res.scene.elements[1].link).toBeNull();
      expect(res.scene.elements[2].link).toBeNull();
      expect(Object.keys(res.scene.files)).toEqual(['okImg']);
    }
  });
});

describe('decodeExcalidrawSvgFallback – tolerant och storleksbegränsad räddning', () => {
  it('räddar latin1-kodad bstring-wrapper med zlib-komprimering, åäö, emoji och inbäddad bild', async () => {
    const sceneJson = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      elements: [
        { id: 'txt1', type: 'text', text: 'Skiss för åäö ÅÄÖ 🎨🚀' },
        { id: 'img1', type: 'image', fileId: 'img-a' },
      ],
      appState: { viewBackgroundColor: '#ffffff' },
      files: {
        'img-a': {
          id: 'img-a',
          mimeType: 'image/png',
          dataURL: 'data:image/png;base64,iVBORw0KGgo=',
        },
      },
    });
    const deflated = zlib.deflateSync(Buffer.from(sceneJson, 'utf8'));
    const wrapperJson = JSON.stringify({
      encoded: bytesToBinaryString(deflated),
      encoding: 'bstring',
      compressed: true,
      version: '2',
    });
    // Simulate an AI agent encoding the wrapper as latin1 instead of UTF-8
    const latin1Base64 = Buffer.from(wrapperJson, 'latin1').toString('base64');
    const svg = wrapSvgWithPayload(latin1Base64);

    const decoded = await decodeExcalidrawSvgFallback(svg);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.scene.elements).toHaveLength(2);
      expect(decoded.scene.elements[0].text).toBe('Skiss för åäö ÅÄÖ 🎨🚀');
      expect(Object.keys(decoded.scene.files)).toEqual(['img-a']);
    }
  });

  it('räddar okomprimerad bstring-wrapper där UTF-8 bytes hamnat i latin1 (åäö och emoji)', async () => {
    const sceneJson = JSON.stringify({
      type: 'excalidraw',
      version: 2,
      elements: [{ id: '1', type: 'text', text: 'Översikt ✨' }],
    });
    const utf8Bytes = Buffer.from(sceneJson, 'utf8');
    const wrapperJson = JSON.stringify({
      encoded: bytesToBinaryString(utf8Bytes),
      encoding: 'bstring',
      compressed: false,
      version: '2',
    });
    const base64 = Buffer.from(wrapperJson, 'latin1').toString('base64');
    const decoded = await decodeExcalidrawSvgFallback(wrapSvgWithPayload(base64));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.scene.elements[0].text).toBe('Översikt ✨');
    }
  });

  it('avvisar avklippt payload och SVG utan scendata', async () => {
    const missing = await decodeExcalidrawSvgFallback(
      '<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>',
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reason).toBe('missing_scene');

    const truncated = await decodeExcalidrawSvgFallback(wrapSvgWithPayload('eyJ0eXBlIjoiZXhjYWxp'));
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.reason).toBe('corrupt_payload');
  });

  it('avbryter dekomprimering under uppackning om payloaden överstiger 16 MiB (zip-bomb-skydd)', async () => {
    // 18 MiB highly compressible payload compresses to only ~18 KiB
    const hugeJson = `{"type":"excalidraw","version":2,"elements":[{"type":"text","text":"${'A'.repeat(18 * 1024 * 1024)}"}]}`;
    const compressed = zlib.deflateSync(Buffer.from(hugeJson, 'utf8'));
    expect(compressed.byteLength).toBeLessThan(200 * 1024);

    const wrapperJson = JSON.stringify({
      encoded: bytesToBinaryString(compressed),
      encoding: 'bstring',
      compressed: true,
      version: '2',
    });
    const base64 = Buffer.from(wrapperJson, 'utf8').toString('base64');
    const decoded = await decodeExcalidrawSvgFallback(wrapSvgWithPayload(base64));
    expect(decoded.ok).toBe(false);
    if (!decoded.ok) {
      expect(decoded.reason).toBe('decompressed_too_large');
    }
  });
});

describe('createExcalidrawPreviewManager – cacheisolering, LRU, radering och kapplöpning', () => {
  it('isolerar cache per Huvudmapp (rootKey) och återanvänder träff för samma ETag', async () => {
    let urlCounter = 0;
    const revoked: string[] = [];
    const renderCalls: string[] = [];

    const manager = createExcalidrawPreviewManager({
      readFileFn: async (filePath) => ({
        path: filePath,
        name: filePath,
        content: `content:${filePath}`,
        etag: 'etag-1',
        mtime: '2026-12-12T10:00:00Z',
      }),
      renderJsonToSvgFn: async (jsonText) => {
        renderCalls.push(jsonText);
        return { ok: true, svg: `<svg>${jsonText}</svg>` };
      },
      createBlobUrlFn: (svg) => ({ url: `blob:test/${++urlCounter}`, byteSize: svg.length }),
      revokeBlobUrlFn: (url) => revoked.push(url),
    });

    const a1 = await manager.requestPreview({ rootKey: 'root-A', filePath: 'skiss.excalidraw', expectedEtag: 'etag-1' });
    const a2 = await manager.requestPreview({ rootKey: 'root-A', filePath: 'skiss.excalidraw', expectedEtag: 'etag-1' });
    const b1 = await manager.requestPreview({ rootKey: 'root-B', filePath: 'skiss.excalidraw', expectedEtag: 'etag-1' });

    expect(a1.ok && a2.ok && b1.ok).toBe(true);
    if (a1.ok && a2.ok && b1.ok) {
      expect(a1.blobUrl).toBe(a2.blobUrl);
      expect(a1.blobUrl).not.toBe(b1.blobUrl);
      expect(renderCalls).toHaveLength(2);
      a1.release();
      a2.release();
      b1.release();
    }

    manager.clear('root-A');
    expect(revoked).toEqual(['blob:test/1']);
    expect(manager.getStats().entries).toBe(1);
  });

  it('evictar LRU-poster med URL.revokeObjectURL utan att riva aktivt monterade URL:er', async () => {
    let urlCounter = 0;
    const revoked: string[] = [];

    const manager = createExcalidrawPreviewManager({
      readFileFn: async (filePath) => ({
        path: filePath,
        name: filePath,
        content: filePath,
        etag: `etag-${filePath}`,
        mtime: '2026-12-12T10:00:00Z',
      }),
      renderJsonToSvgFn: async (jsonText) => ({ ok: true, svg: `<svg>${jsonText}</svg>` }),
      createBlobUrlFn: (svg) => ({ url: `blob:lru/${++urlCounter}`, byteSize: svg.length }),
      revokeBlobUrlFn: (url) => revoked.push(url),
      maxEntries: 2,
    });

    const r1 = await manager.requestPreview({ rootKey: 'r', filePath: 'a.excalidraw', expectedEtag: 'etag-a.excalidraw' });
    const r2 = await manager.requestPreview({ rootKey: 'r', filePath: 'b.excalidraw', expectedEtag: 'etag-b.excalidraw' });
    expect(r1.ok && r2.ok).toBe(true);
    if (r1.ok && r2.ok) {
      // Release a, keep b mounted
      r1.release();
      const r3 = await manager.requestPreview({ rootKey: 'r', filePath: 'c.excalidraw', expectedEtag: 'etag-c.excalidraw' });
      expect(r3.ok).toBe(true);
      // a was evicted and revoked; b stayed alive because refCount > 0
      expect(revoked).toEqual([r1.blobUrl]);
      r2.release();
      if (r3.ok) r3.release();
    }
  });

  it('kastar sena renderingssvar vid två snabba externa skrivningar (kapplöpningsskydd)', async () => {
    let urlCounter = 0;
    let resolveSlow!: (v: { ok: true; svg: string }) => void;
    let callIdx = 0;

    const manager = createExcalidrawPreviewManager({
      readFileFn: async (filePath) => {
        callIdx += 1;
        return {
          path: filePath,
          name: filePath,
          content: callIdx === 1 ? 'v1' : 'v2',
          etag: callIdx === 1 ? 'etag-v1' : 'etag-v2',
          mtime: '2026-12-12T10:00:00Z',
        };
      },
      renderJsonToSvgFn: async (jsonText) => {
        if (jsonText === 'v1') {
          return new Promise((resolve) => {
            resolveSlow = resolve;
          });
        }
        return { ok: true, svg: '<svg>v2</svg>' };
      },
      createBlobUrlFn: (svg) => ({ url: `blob:race/${++urlCounter}`, byteSize: svg.length }),
      revokeBlobUrlFn: () => {},
      maxConcurrency: 2,
    });

    const p1 = manager.requestPreview({ rootKey: 'r', filePath: 's.excalidraw', expectedEtag: 'etag-v1' });
    // Let p1 enter render
    await Promise.resolve();
    await Promise.resolve();
    const p2 = manager.requestPreview({ rootKey: 'r', filePath: 's.excalidraw', expectedEtag: 'etag-v2' });

    const res2 = await p2;
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.etag).toBe('etag-v2');
      res2.release();
    }

    // Now finish stale v1 render — must be discarded
    resolveSlow({ ok: true, svg: '<svg>v1</svg>' });
    const res1 = await p1;
    expect(res1.ok).toBe(false);
    if (!res1.ok) {
      expect(res1.reason).toBe('aborted');
    }
  });

  it('hanterar radering (404), trasig JSON och automatisk återhämtning vid ny giltig ETag', async () => {
    let urlCounter = 0;
    let state: 'missing' | 'broken' | 'ok' = 'missing';

    const readFileFn = vi.fn(async (filePath: string): Promise<FileResponse> => {
      if (state === 'missing') {
        throw new ApiError(404, 'not_found', 'Filen hittades inte.');
      }
      return {
        path: filePath,
        name: filePath,
        content: state === 'broken' ? '{ broken' : '{"type":"excalidraw","version":2,"elements":[]}',
        etag: state === 'broken' ? 'etag-broken' : 'etag-ok',
        mtime: '2026-12-12T10:00:00Z',
      };
    });

    const manager = createExcalidrawPreviewManager({
      readFileFn,
      renderJsonToSvgFn: async (jsonText) => {
        const parsed = parseRawExcalidrawJson(jsonText);
        if (!parsed.ok) return { ok: false, reason: 'broken_json', message: parsed.message };
        return { ok: true, svg: '<svg/>' };
      },
      createBlobUrlFn: (svg) => ({ url: `blob:rec/${++urlCounter}`, byteSize: svg.length }),
      revokeBlobUrlFn: () => {},
    });

    const rMissing = await manager.requestPreview({ rootKey: 'r', filePath: 'x.excalidraw' });
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) expect(rMissing.reason).toBe('not_found');

    state = 'broken';
    const rBroken = await manager.requestPreview({ rootKey: 'r', filePath: 'x.excalidraw', expectedEtag: 'etag-broken' });
    expect(rBroken.ok).toBe(false);
    if (!rBroken.ok) expect(rBroken.reason).toBe('broken_json');

    state = 'ok';
    const rOk = await manager.requestPreview({ rootKey: 'r', filePath: 'x.excalidraw', expectedEtag: 'etag-ok' });
    expect(rOk.ok).toBe(true);
    if (rOk.ok) rOk.release();
  });

  it('delar pågående jobb vid två samtidiga inbäddningar av samma skiss utan att kasta bort dem', async () => {
    let urlCounter = 0;
    let renderCalls = 0;

    const manager = createExcalidrawPreviewManager({
      readFileFn: async (filePath) => ({
        path: filePath,
        name: filePath,
        content: '{"type":"excalidraw","version":2,"elements":[]}',
        etag: 'etag-same',
        mtime: '2026-12-12T10:00:00Z',
      }),
      renderJsonToSvgFn: async () => {
        renderCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return { ok: true, svg: '<svg/>' };
      },
      createBlobUrlFn: (svg) => ({ url: `blob:dup/${++urlCounter}`, byteSize: svg.length }),
      revokeBlobUrlFn: () => {},
    });

    const [a, b] = await Promise.all([
      manager.requestPreview({ rootKey: 'r', filePath: 'dup.excalidraw', expectedEtag: 'etag-same' }),
      manager.requestPreview({ rootKey: 'r', filePath: 'dup.excalidraw', expectedEtag: 'etag-same' }),
    ]);

    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(a.blobUrl).toBe(b.blobUrl);
      expect(renderCalls).toBe(1);
      a.release();
      b.release();
    }
  });

  it('återställer cachebudget och revokar överflödiga Blob-URL:er när aktiva referenser släpps', async () => {
    let urlCounter = 0;
    const revoked: string[] = [];

    const manager = createExcalidrawPreviewManager({
      readFileFn: async (filePath) => ({
        path: filePath,
        name: filePath,
        content: filePath,
        etag: `etag-${filePath}`,
        mtime: '2026-12-12T10:00:00Z',
      }),
      renderJsonToSvgFn: async (txt) => ({ ok: true, svg: `<svg>${txt}</svg>` }),
      createBlobUrlFn: (svg) => ({ url: `blob:budget/${++urlCounter}`, byteSize: svg.length }),
      revokeBlobUrlFn: (url) => revoked.push(url),
      maxEntries: 2,
    });

    const handles = await Promise.all(
      ['1', '2', '3', '4', '5'].map((n) =>
        manager.requestPreview({ rootKey: 'r', filePath: `s${n}.excalidraw`, expectedEtag: `etag-s${n}.excalidraw` }),
      ),
    );
    expect(handles.every((h) => h.ok)).toBe(true);
    expect(manager.getStats().entries).toBe(5);
    expect(revoked).toHaveLength(0);

    for (const h of handles) {
      if (h.ok) h.release();
    }
    expect(manager.getStats().entries).toBe(2);
    expect(revoked).toHaveLength(3);
  });
});

describe('Inbäddning, wikilänksupplösning och extern skissbevakning', () => {
  it('skapar inbäddad bildlänk för nya och befintliga skisser', () => {
    expect(buildMarkdownSketchEmbedLink('anteckningar/dag.md', 'anteckningar/Skiss-1.excalidraw')).toBe(
      '![Skiss-1](Skiss-1.excalidraw)',
    );
    expect(buildMarkdownSketchEmbedLink('anteckningar/dag.md', 'bilder/Gammal skiss.excalidraw.svg')).toBe(
      '![Gammal skiss](../bilder/Gammal%20skiss.excalidraw.svg)',
    );
  });

  it('löser samma exakta skissfil för ![[...]] med mellanslag, alias och dubbla filnamn i olika mappar', () => {
    const known = ['mapp-a/Kontroller 1.excalidraw', 'mapp-b/Kontroller 1.excalidraw', 'övrigt/Unik.excalidraw'];
    const r1 = resolveImageSrc('Kontroller 1.excalidraw|400', 'mapp-b/spec.md', { 'mapp-b/Kontroller 1.excalidraw': 'v9' }, {
      isWikiEmbed: true,
      knownFiles: known,
    });
    expect(r1?.isExcalidrawJson).toBe(true);
    expect(r1?.resolvedPath).toBe('mapp-b/Kontroller 1.excalidraw');
    expect(r1?.version).toBe('v9');

    const r2 = resolveImageSrc('Unik.excalidraw|alias', 'mapp-a/spec.md', {}, {
      isWikiEmbed: true,
      knownFiles: known,
    });
    expect(r2?.resolvedPath).toBe('övrigt/Unik.excalidraw');
  });

  it('extraherar unika lokala inbäddade skisser ur Markdown men ignorerar kodblock och externa URL:er', () => {
    const md = [
      '# Notis',
      '![Kontroller](skiss.excalidraw)',
      '![[Unik.excalidraw|300]]',
      '![Gammal](../legacy/karta.excalidraw.svg)',
      '![Extern](https://example.com/fake.excalidraw)',
      '```md',
      '![Kod](ignorerad.excalidraw)',
      '```',
      '`![Inline](ignorerad2.excalidraw)`',
    ].join('\n');

    const paths = extractEmbeddedSketchPaths('projekt/notis.md', md, [
      'projekt/skiss.excalidraw',
      'delat/Unik.excalidraw',
      'legacy/karta.excalidraw.svg',
    ]);
    expect(paths).toEqual([
      'delat/Unik.excalidraw',
      'projekt/skiss.excalidraw',
      'legacy/karta.excalidraw.svg',
    ]);
  });
});
