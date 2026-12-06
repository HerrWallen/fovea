import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { type AuthConfig, SESSION_COOKIE_NAME } from './auth.js';
import { loadConfig } from './config.js';
import { sanitizeAssetStem, validateDataDir, validateRelativeDirPath } from './fs-service.js';
import {
  buildInsertPlaceholdersTransaction,
  buildRemovePlaceholderTransaction,
  buildResolvePlaceholderTransactions,
  createImagePlaceholderExtension,
  uploadPlaceholderField,
} from '../../web/src/editor/imagePaste.js';
import {
  computeRelativeAssetPath,
  extractClipboardImages,
  formatMarkdownImageLink,
  IMAGE_UPLOAD_PLACEHOLDER,
  isDraftOnlyPlaceholders,
} from '../../web/src/lib/image-paste.js';

const TEST_PASSWORD = 'assets-test-password';
const TEST_AUTH: AuthConfig = {
  username: 'admin',
  passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4),
  sessionSecret: 'assets-test-secret-with-at-least-32-characters-long',
  cookieSecure: true,
};

async function loginCookie(app: FastifyInstance): Promise<Record<string, string>> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: TEST_AUTH.username, password: TEST_PASSWORD },
  });
  const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!;
  return { [SESSION_COOKIE_NAME]: cookie.value };
}

describe('Bild-endpoint (/api/asset) och filmetadata (mtime/birthtime)', () => {
  let tmpBase: string;
  let dataDir: string;
  let outsideDir: string;
  let rootRealPath: string;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-assets-'));
    dataDir = path.join(tmpBase, 'vault');
    outsideDir = path.join(tmpBase, 'outside');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    rootRealPath = await validateDataDir(dataDir);
    app = await buildApp({
      rootRealPath,
      auth: TEST_AUTH,
      logLevel: 'silent',
    });
    cookies = await loginCookie(app);
  });

  afterEach(async () => {
    await app.close();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('serverar giltiga bilder (PNG & SVG med säker CSP + nosniff) och stöder relativ mapp / wikilänk', async () => {
    await fs.mkdir(path.join(dataDir, 'assets'), { recursive: true });
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await fs.writeFile(path.join(dataDir, 'assets', 'photo.png'), fakePng);
    await fs.writeFile(
      path.join(dataDir, 'assets', 'icon.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      'utf8',
    );

    // Direkt sökväg
    const pngRes = await app.inject({
      method: 'GET',
      url: '/api/asset?path=assets/photo.png',
      cookies,
    });
    expect(pngRes.statusCode).toBe(200);
    expect(pngRes.headers['content-type']).toBe('image/png');
    expect(pngRes.headers['x-content-type-options']).toBe('nosniff');
    expect(pngRes.rawPayload.equals(fakePng)).toBe(true);

    // Wikilänk-uppslag på enbart filnamn
    const wikiRes = await app.inject({
      method: 'GET',
      url: '/api/asset?path=photo.png',
      cookies,
    });
    expect(wikiRes.statusCode).toBe(200);
    expect(wikiRes.headers['content-type']).toBe('image/png');

    // SVG ska få strikt Content-Security-Policy
    const svgRes = await app.inject({
      method: 'GET',
      url: '/api/asset?path=assets/icon.svg',
      cookies,
    });
    expect(svgRes.statusCode).toBe(200);
    expect(svgRes.headers['content-type']).toBe('image/svg+xml');
    expect(svgRes.headers['x-content-type-options']).toBe('nosniff');
    expect(String(svgRes.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(String(svgRes.headers['content-security-policy'])).toContain('sandbox');
  });

  it('blockerar path traversal, dolda .-mappar, symlänkar utanför root och icke-bildfiler', async () => {
    await fs.writeFile(path.join(outsideDir, 'secret.png'), Buffer.from('outside'));
    await fs.mkdir(path.join(dataDir, '.obsidian'), { recursive: true });
    await fs.writeFile(path.join(dataDir, '.obsidian', 'hidden.png'), Buffer.from('hidden'));
    await fs.writeFile(path.join(dataDir, 'notes.md'), '# Hemligt', 'utf8');
    await fs.writeFile(path.join(dataDir, 'script.js'), 'alert(1)', 'utf8');
    await fs.symlink(
      path.join(outsideDir, 'secret.png'),
      path.join(dataDir, 'escape.png'),
    );

    const traversal = await app.inject({
      method: 'GET',
      url: '/api/asset?path=../outside/secret.png',
      cookies,
    });
    expect(traversal.statusCode).toBe(403);

    const hidden = await app.inject({
      method: 'GET',
      url: '/api/asset?path=.obsidian/hidden.png',
      cookies,
    });
    expect(hidden.statusCode).toBe(403);

    const escapedSymlink = await app.inject({
      method: 'GET',
      url: '/api/asset?path=escape.png',
      cookies,
    });
    expect(escapedSymlink.statusCode).toBe(403);

    const nonImageMd = await app.inject({
      method: 'GET',
      url: '/api/asset?path=notes.md',
      cookies,
    });
    expect(nonImageMd.statusCode).toBe(403);

    const nonImageJs = await app.inject({
      method: 'GET',
      url: '/api/asset?path=script.js',
      cookies,
    });
    expect(nonImageJs.statusCode).toBe(403);
  });

  it('returnerar mtime och birthtime från /api/file och /api/file/meta', async () => {
    await fs.writeFile(path.join(dataDir, 'meta.md'), '# Hej', 'utf8');

    const fileRes = await app.inject({
      method: 'GET',
      url: '/api/file?path=meta.md',
      cookies,
    });
    expect(fileRes.statusCode).toBe(200);
    const fileBody = fileRes.json();
    expect(typeof fileBody.mtime).toBe('string');
    expect(Number.isNaN(Date.parse(fileBody.mtime))).toBe(false);
    if (fileBody.birthtime !== undefined) {
      expect(Number.isNaN(Date.parse(fileBody.birthtime))).toBe(false);
    }

    const metaRes = await app.inject({
      method: 'GET',
      url: '/api/file/meta?path=meta.md',
      cookies,
    });
    expect(metaRes.statusCode).toBe(200);
    const metaBody = metaRes.json();
    expect(typeof metaBody.mtime).toBe('string');
  });

  it('POST /api/asset sparar PNG, JPEG, GIF och WebP med automatisk ASSETS_DIR och serverar via GET', async () => {
    const samples: Array<{
      name: string;
      headerName: string;
      contentType: string;
      expectedExt: string;
      expectedMime: string;
      data: Buffer;
    }> = [
      {
        name: 'PNG',
        headerName: 'Arkitektur skiss.png',
        contentType: 'image/png',
        expectedExt: '.png',
        expectedMime: 'image/png',
        data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]),
      },
      {
        name: 'JPEG',
        headerName: 'Årsöversikt 2026.jpg',
        contentType: 'image/jpeg',
        expectedExt: '.jpg',
        expectedMime: 'image/jpeg',
        data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
      },
      {
        name: 'GIF',
        headerName: 'anim.gif',
        contentType: 'image/gif',
        expectedExt: '.gif',
        expectedMime: 'image/gif',
        data: Buffer.from('GIF89a\x01\x00\x01\x00'),
      },
      {
        name: 'WebP',
        headerName: 'foto.webp',
        contentType: 'image/webp',
        expectedExt: '.webp',
        expectedMime: 'image/webp',
        data: Buffer.concat([
          Buffer.from('RIFF'),
          Buffer.from([0x24, 0x00, 0x00, 0x00]),
          Buffer.from('WEBP'),
          Buffer.from('VP8 '),
        ]),
      },
    ];

    for (const sample of samples) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/asset',
        cookies,
        headers: {
          'content-type': sample.contentType,
          'x-file-name': encodeURIComponent(sample.headerName),
        },
        payload: sample.data,
      });

      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.path.startsWith('attachments/')).toBe(true);
      expect(body.name.endsWith(sample.expectedExt)).toBe(true);
      expect(body.mime).toBe(sample.expectedMime);
      expect(body.size).toBe(sample.data.byteLength);

      const diskBytes = await fs.readFile(path.join(dataDir, ...body.path.split('/')));
      expect(diskBytes.equals(sample.data)).toBe(true);

      const getRes = await app.inject({
        method: 'GET',
        url: `/api/asset?path=${encodeURIComponent(body.path)}`,
        cookies,
      });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.headers['content-type']).toBe(sample.expectedMime);
      expect(getRes.rawPayload.equals(sample.data)).toBe(true);
    }

    // Sanerade svenska tecken/mellanslag utan procentkodade tecken
    const filesInAttachments = await fs.readdir(path.join(dataDir, 'attachments'));
    expect(filesInAttachments).toContain('arkitektur-skiss.png');
    expect(filesInAttachments).toContain('arsoversikt-2026.jpg');
  });

  it('POST /api/asset skapar generiskt tidsstämpelnamn, krocksuffix (-2, -3) och respekterar anpassad ASSETS_DIR', async () => {
    const customApp = await buildApp({
      rootRealPath,
      assetsDir: 'attachment',
      auth: TEST_AUTH,
      logLevel: 'silent',
    });
    const customCookies = await loginCookie(customApp);

    try {
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      // Generiskt namn -> bild-YYYY-MM-DD-HHMMSS.png i custom ASSETS_DIR
      const genericRes = await customApp.inject({
        method: 'POST',
        url: '/api/asset',
        cookies: customCookies,
        headers: {
          'content-type': 'image/png',
          'x-file-name': encodeURIComponent('image.png'),
        },
        payload: pngBytes,
      });
      expect(genericRes.statusCode).toBe(201);
      const genericBody = genericRes.json();
      expect(genericBody.path).toMatch(/^attachment\/bild-\d{4}-\d{2}-\d{2}-\d{6}\.png$/);

      // Krockhantering -2 och -3 utan överskrivning
      const payload1 = Buffer.concat([pngBytes, Buffer.from('v1')]);
      const payload2 = Buffer.concat([pngBytes, Buffer.from('v2')]);
      const payload3 = Buffer.concat([pngBytes, Buffer.from('v3')]);

      const c1 = await customApp.inject({
        method: 'POST',
        url: '/api/asset',
        cookies: customCookies,
        headers: { 'content-type': 'image/png', 'x-file-name': 'skiss.png' },
        payload: payload1,
      });
      const c2 = await customApp.inject({
        method: 'POST',
        url: '/api/asset',
        cookies: customCookies,
        headers: { 'content-type': 'image/png', 'x-file-name': 'skiss.png' },
        payload: payload2,
      });
      const c3 = await customApp.inject({
        method: 'POST',
        url: '/api/asset',
        cookies: customCookies,
        headers: { 'content-type': 'image/png', 'x-file-name': 'skiss.png' },
        payload: payload3,
      });

      expect(c1.json().path).toBe('attachment/skiss.png');
      expect(c2.json().path).toBe('attachment/skiss-2.png');
      expect(c3.json().path).toBe('attachment/skiss-3.png');

      expect((await fs.readFile(path.join(dataDir, 'attachment', 'skiss.png'))).equals(payload1)).toBe(true);
      expect((await fs.readFile(path.join(dataDir, 'attachment', 'skiss-2.png'))).equals(payload2)).toBe(true);
      expect((await fs.readFile(path.join(dataDir, 'attachment', 'skiss-3.png'))).equals(payload3)).toBe(true);
    } finally {
      await customApp.close();
    }
  });

  it('POST /api/asset kräver session (401), avvisar SVG/förfalskade magic bytes/okänt format (415) och > 10 MiB (413)', async () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    // Utan session -> 401
    const unauth = await app.inject({
      method: 'POST',
      url: '/api/asset',
      headers: { 'content-type': 'image/png' },
      payload: pngHeader,
    });
    expect(unauth.statusCode).toBe(401);

    // Förfalskad .png (egentligen vanlig text) -> 415
    const fakePng = await app.inject({
      method: 'POST',
      url: '/api/asset',
      cookies,
      headers: { 'content-type': 'image/png', 'x-file-name': 'fake.png' },
      payload: Buffer.from('Det här är inte en bild', 'utf8'),
    });
    expect(fakePng.statusCode).toBe(415);

    // SVG -> 415 (även via application/octet-stream)
    const svgUpload = await app.inject({
      method: 'POST',
      url: '/api/asset',
      cookies,
      headers: { 'content-type': 'image/svg+xml', 'x-file-name': 'icon.svg' },
      payload: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8'),
    });
    expect(svgUpload.statusCode).toBe(415);

    // Okänt binärt format -> 415
    const unknownBytes = await app.inject({
      method: 'POST',
      url: '/api/asset',
      cookies,
      headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'blob.bin' },
      payload: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]), // %PDF-1.7
    });
    expect(unknownBytes.statusCode).toBe(415);

    // För stor fil (> 10 MiB) -> 413
    const tooLarge = Buffer.alloc(10 * 1024 * 1024 + 10);
    pngHeader.copy(tooLarge, 0);
    const tooLargeRes = await app.inject({
      method: 'POST',
      url: '/api/asset',
      cookies,
      headers: { 'content-type': 'image/png', 'x-file-name': 'huge.png' },
      payload: tooLarge,
    });
    expect(tooLargeRes.statusCode).toBe(413);
    expect(String(tooLargeRes.json().message)).toContain('10 MiB');

    // Inget ska ha skrivits till disk
    const attachmentsExists = await fs
      .access(path.join(dataDir, 'attachments'))
      .then(() => true)
      .catch(() => false);
    expect(attachmentsExists).toBe(false);
  });

  it('blockerar ASSETS_DIR symlink utanför DATA_DIR (403) och validerar ogiltiga ASSETS_DIR-värden', async () => {
    await fs.symlink(outsideDir, path.join(dataDir, 'attachments'));
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const escaped = await app.inject({
      method: 'POST',
      url: '/api/asset',
      cookies,
      headers: { 'content-type': 'image/png', 'x-file-name': 'escape.png' },
      payload: pngBytes,
    });
    expect(escaped.statusCode).toBe(403);
    expect(await fs.readdir(outsideDir)).toEqual([]);

    expect(() => validateRelativeDirPath('../outside', 'ASSETS_DIR')).toThrow();
    expect(() => validateRelativeDirPath('/etc', 'ASSETS_DIR')).toThrow();
    expect(() => validateRelativeDirPath('.hidden', 'ASSETS_DIR')).toThrow();

    const defaultCfg = loadConfig({
      AUTH_USERNAME: 'u',
      AUTH_PASSWORD_HASH: TEST_AUTH.passwordHash,
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    });
    expect(defaultCfg.assetsDir).toBe('attachments');
  });

  it('döljer ASSETS_DIR i GET /api/index och GET /api/tree när .md-filer saknas men visar om .md finns', async () => {
    await fs.mkdir(path.join(dataDir, 'attachments', 'sub'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'Projekt'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'attachments', 'photo.png'), Buffer.from([1, 2, 3]));
    await fs.writeFile(path.join(dataDir, 'Projekt', 'anteckning.md'), '# Hej', 'utf8');

    const indexHidden = await app.inject({ method: 'GET', url: '/api/index', cookies });
    expect(indexHidden.statusCode).toBe(200);
    const indexHiddenBody = indexHidden.json();
    expect(indexHiddenBody.assetsDir).toBe('attachments');
    expect(indexHiddenBody.dirs).toEqual(['Projekt']);
    expect(indexHiddenBody.files).toEqual(['Projekt/anteckning.md']);

    const treeHidden = await app.inject({ method: 'GET', url: '/api/tree', cookies });
    expect(treeHidden.statusCode).toBe(200);
    expect(treeHidden.json().entries.map((e: { name: string }) => e.name)).toEqual(['Projekt']);

    // Lägg in en .md-fil djupt under attachments/sub -> nu ska mappen synas
    await fs.writeFile(path.join(dataDir, 'attachments', 'sub', 'info.md'), '# Beskrivning', 'utf8');

    const indexVisible = await app.inject({ method: 'GET', url: '/api/index', cookies });
    expect(indexVisible.json().dirs).toContain('attachments');
    expect(indexVisible.json().dirs).toContain('attachments/sub');
    expect(indexVisible.json().files).toContain('attachments/sub/info.md');

    const treeVisible = await app.inject({ method: 'GET', url: '/api/tree', cookies });
    expect(treeVisible.json().entries.map((e: { name: string }) => e.name)).toContain('attachments');
  });
});

describe('Klienthjälpare för smart bildinklistring (image-paste & CodeMirror imagePaste)', () => {
  it('sanerar filnamn och beräknar korrekta relativa sökvägar för rot, undermappar och snabb-inbox', () => {
    expect(sanitizeAssetStem('Arkitektur skiss.png')).toBe('arkitektur-skiss');
    expect(sanitizeAssetStem('Årsöversikt 2026.JPG')).toBe('arsoversikt-2026');
    expect(sanitizeAssetStem('Screenshot.png')).toBeNull();
    expect(sanitizeAssetStem('image.png')).toBeNull();
    expect(sanitizeAssetStem('blob')).toBeNull();
    expect(sanitizeAssetStem('   .png')).toBeNull();

    // Rotdokument
    expect(
      computeRelativeAssetPath('anteckning.md', 'attachments/bild-2026.png'),
    ).toBe('attachments/bild-2026.png');
    // 1 nivå ner
    expect(
      computeRelativeAssetPath('Projekt/idé.md', 'attachments/bild-2026.png'),
    ).toBe('../attachments/bild-2026.png');
    // 2 nivåer ner
    expect(
      computeRelativeAssetPath('A/B/doc.md', 'attachments/bild-2026.png'),
    ).toBe('../../attachments/bild-2026.png');
    // Snabb-inbox (med och utan INBOX_DIR)
    expect(
      computeRelativeAssetPath('Inbox/__draft__.md', 'attachments/bild-2026.png', {
        isDraft: true,
        inboxDir: 'Inbox',
      }),
    ).toBe('../attachments/bild-2026.png');
    expect(
      computeRelativeAssetPath('__draft__.md', 'attachments/bild-2026.png', {
        isDraft: true,
        inboxDir: '',
      }),
    ).toBe('attachments/bild-2026.png');
    // Användarkonfigurerad ASSETS_DIR med mellanslag kodas korrekt per segment
    expect(
      computeRelativeAssetPath('Projekt/doc.md', 'Mina bilder/skiss.png'),
    ).toBe('../Mina%20bilder/skiss.png');
    expect(formatMarkdownImageLink('../attachments/skiss.png')).toBe('![](../attachments/skiss.png)');
    expect(isDraftOnlyPlaceholders(IMAGE_UPLOAD_PLACEHOLDER)).toBe(true);
    expect(isDraftOnlyPlaceholders(`${IMAGE_UPLOAD_PLACEHOLDER}\n${IMAGE_UPLOAD_PLACEHOLDER}`)).toBe(true);
    expect(isDraftOnlyPlaceholders(`${IMAGE_UPLOAD_PLACEHOLDER}\nHej`)).toBe(false);
  });

  it('klassificerar urklipp korrekt (ren bild vs blandat text+bild vs Shift-inklistring)', () => {
    const fakePngFile = { name: 'image.png', type: 'image/png' } as unknown as File;
    const pureImageClipboard = {
      getData: () => '',
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => fakePngFile }],
    };
    const mixedTextClipboard = {
      getData: (fmt: string) => (fmt === 'text/plain' ? 'Kopierad text från webben' : ''),
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => fakePngFile }],
    };

    expect(extractClipboardImages(pureImageClipboard, false)).toEqual([fakePngFile]);
    expect(extractClipboardImages(pureImageClipboard, true)).toEqual([]);
    expect(extractClipboardImages(mixedTextClipboard, false)).toEqual([]);
  });

  it('spårar platshållare över samtida textredigering och låter ett Cmd/Ctrl+Z ångra infogad bildlänk rent', () => {
    let state = EditorState.create({
      doc: 'Före\n',
      extensions: [history(), createImagePlaceholderExtension()],
    });

    const target = {
      get state() {
        return state;
      },
      dispatch(spec: Parameters<EditorState['update']>[0] | ReturnType<EditorState['update']>) {
        state = 'docChanged' in spec ? spec.state : state.update(spec).state;
      },
    };

    const placeholder = '![Uploading image…]()';
    // Infoga två platshållare vid slutet av "Före\n" (position 5)
    target.dispatch(buildInsertPlaceholdersTransaction(5, 5, ['t1', 't2']));
    expect(state.doc.toString()).toBe(
      `Före\n${placeholder}\n${placeholder}`,
    );

    // Användaren skriver "Ny rad\n" FÖRE platshållarna (pos 0) medan uppladdning pågår
    target.dispatch({ changes: { from: 0, to: 0, insert: 'Ny rad\n' } });

    const span1 = state.field(uploadPlaceholderField).get('t1')!;
    expect(span1).toBeDefined();

    // Första bilden lyckas -> ersätts med länk
    const resolve1 = buildResolvePlaceholderTransactions(
      state.doc.length,
      span1,
      't1',
      '![](../attachments/a.png)',
    );
    target.dispatch(resolve1.clearPlaceholder);
    target.dispatch(resolve1.insertLink);

    // Andra bilden misslyckas -> städas bort rent
    const span2 = state.field(uploadPlaceholderField).get('t2')!;
    expect(span2).toBeDefined();
    target.dispatch(buildRemovePlaceholderTransaction(state.doc.toString(), span2, 't2'));

    expect(state.doc.toString()).toBe('Ny rad\nFöre\n![](../attachments/a.png)');

    // Ett enda Cmd/Ctrl+Z ska ta bort bildlänken utan att ta tillbaka platshållartexten
    undo({
      state,
      dispatch: (tr) => {
        state = tr.state;
      },
    });
    expect(state.doc.toString()).toBe('Ny rad\nFöre\n');
    expect(state.doc.toString()).not.toContain(placeholder);
  });
});
