import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { LoginRateLimiter } from './auth.js';
import {
  createEmptyExcalidrawJson,
  createEmptyExcalidrawSvg,
  MAX_EXCALIDRAW_FILE_BYTES,
} from './fs-service.js';
import {
  getFileCategory,
  getFileExtension,
  isExcalidrawFileName,
  isExcalidrawJsonFileName,
  isExcalidrawSvgFileName,
} from '../../web/src/lib/file-types.js';
import {
  formatSketchCopyBaseName,
  formatSketchCopyFileName,
  inspectExcalidrawSvg,
  resolveExactExcalidrawTarget,
  resolveWikiSketchTarget,
  sanitizeLoadedExcalidrawElements,
} from '../../web/src/lib/excalidraw.js';

const TEST_SECRET = '0123456789abcdef0123456789abcdef';
const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-excalidraw-test-'));
  const realDir = await fs.realpath(dir);
  tempDirs.push(realDir);
  return realDir;
}

async function loginCookie(app: Awaited<ReturnType<typeof buildApp>>): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'secret-password' },
  });
  expect(res.statusCode).toBe(200);
  return res.headers['set-cookie'] as string;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('POST /api/excalidraw från Skapa ny', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let dataDir: string;
  let cookie: string;

  beforeEach(async () => {
    dataDir = await makeTempDir();
    await fs.mkdir(path.join(dataDir, 'Projekt', 'Kartor'), { recursive: true });
    app = await buildApp({
      rootRealPath: dataDir,
      inboxDir: 'Inkorg',
      auth: {
        username: 'admin',
        passwordHash: await bcrypt.hash('secret-password', 4),
        sessionSecret: TEST_SECRET,
        cookieSecure: false,
      },
      logLevel: 'silent',
      rateLimiter: new LoginRateLimiter(10, 60_000),
    });
    cookie = await loginCookie(app);
  });

  afterEach(async () => {
    await app.close();
  });

  function createSketch(payload: {
    dir: string;
    name?: string;
    baseName?: string;
    ext?: '.excalidraw' | '.excalidraw.svg';
    content?: string;
  }) {
    return app.inject({ method: 'POST', url: '/api/excalidraw', headers: { cookie }, payload });
  }

  it.each([undefined, '', '  '])('skapar en tom tidsstämplad .excalidraw-skiss i Inkorg för namn %j', async (name) => {
    const res = await createSketch({ dir: 'Inkorg', name });
    expect(res.statusCode).toBe(201);
    const created = res.json();
    expect(created.name).toMatch(/^Skiss-\d{4}-\d{2}-\d{2}-\d{4}\.excalidraw$/);
    expect(created.path).toBe(`Inkorg/${created.name}`);
    const parsed = JSON.parse(created.content);
    expect(parsed).toMatchObject({ type: 'excalidraw', version: 2, elements: [], files: {} });
    expect(created.content).toContain('\n  "type": "excalidraw"');
    expect(await fs.readFile(path.join(dataDir, created.path), 'utf8')).toBe(created.content);
  });

  it.each([
    ['Arkitektur', 'Arkitektur.excalidraw'],
    ['Arkitektur.excalidraw', 'Arkitektur.excalidraw'],
    ['Arkitektur.EXCALIDRAW.SVG', 'Arkitektur.excalidraw'],
    ['År/Plan: v2?\\skiss\0', 'År-Plan- v2--skiss-.excalidraw'],
  ])('skapar skiss med namn %j i vald undermapp', async (name, expectedName) => {
    const res = await createSketch({ dir: 'Projekt/Kartor', name });
    expect(res.statusCode).toBe(201);
    const created = res.json();
    expect(created.path).toBe(`Projekt/Kartor/${expectedName}`);
    expect(created.name).toBe(expectedName);
    expect(await fs.readdir(path.join(dataDir, 'Projekt', 'Kartor'))).toEqual([expectedName]);
  });

  it('ger samma 409-fel som Ny fil efter sanering av ett namn som redan finns', async () => {
    const dir = 'Projekt/Kartor';
    const first = await createSketch({ dir, name: 'Plan-v2' });
    expect(first.statusCode).toBe(201);
    const conflict = await createSketch({ dir, name: 'Plan:v2.excalidraw.svg' });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({
      error: 'already_exists',
      message: 'Filen "Plan-v2.excalidraw" finns redan.',
    });
    expect(await fs.readdir(path.join(dataDir, dir))).toEqual(['Plan-v2.excalidraw']);
    expect(await fs.readFile(path.join(dataDir, first.json().path), 'utf8')).toBe(first.json().content);
  });
});

describe('Excalidraw-integration domänlogik och backend', () => {
  it('kategoriserar .excalidraw och .excalidraw.svg skiftlägesokänsligt före .svg och .json', () => {
    expect(getFileExtension('Skiss.EXCALIDRAW')).toBe('.EXCALIDRAW');
    expect(getFileExtension('Skiss.EXCALIDRAW.SVG')).toBe('.EXCALIDRAW.SVG');
    expect(getFileExtension('vanlig.svg')).toBe('.svg');
    expect(getFileExtension('data.json')).toBe('.json');
    expect(getFileExtension('.excalidraw')).toBe('');
    expect(getFileExtension('.excalidraw.svg')).toBe('');

    expect(getFileCategory('Skiss.EXCALIDRAW')).toBe('excalidraw');
    expect(getFileCategory('Skiss.EXCALIDRAW.SVG')).toBe('excalidraw');
    expect(getFileCategory('vanlig.SVG')).toBe('image');
    expect(getFileCategory('data.json')).toBe('text');
    expect(isExcalidrawFileName('diagram.excalidraw')).toBe(true);
    expect(isExcalidrawFileName('diagram.excalidraw.svg')).toBe(true);
    expect(isExcalidrawJsonFileName('diagram.excalidraw')).toBe(true);
    expect(isExcalidrawJsonFileName('diagram.excalidraw.svg')).toBe(false);
    expect(isExcalidrawSvgFileName('diagram.excalidraw.svg')).toBe(true);
    expect(isExcalidrawSvgFileName('diagram.excalidraw')).toBe(false);
    expect(isExcalidrawFileName('diagram.svg')).toBe(false);

    const emptyJson = JSON.parse(createEmptyExcalidrawJson());
    expect(emptyJson).toMatchObject({ type: 'excalidraw', version: 2, elements: [], files: {} });

    const validSvg = createEmptyExcalidrawSvg();
    expect(inspectExcalidrawSvg(validSvg).ok).toBe(true);
    const missingScene = inspectExcalidrawSvg('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(missingScene.ok).toBe(false);
    if (!missingScene.ok) expect(missingScene.reason).toBe('missing_scene');
    expect(inspectExcalidrawSvg('').ok).toBe(false);

    const sanitized = sanitizeLoadedExcalidrawElements([
      { id: '1', type: 'rectangle', link: 'https://example.com' },
      { id: '2', type: 'iframe' },
      { id: '3', type: 'text', link: 'javascript:alert(1)' },
      { id: '4', type: 'embeddable' },
    ]);
    expect(sanitized.map((el) => el.id)).toEqual(['1', '3']);
    expect(sanitized[0].link).toBe('https://example.com');
    expect(sanitized[1].link).toBeNull();

    expect(formatSketchCopyBaseName('mapp/Skiss-1.excalidraw')).toBe('Skiss-1-kopia');
    expect(formatSketchCopyBaseName('mapp/Skiss-1.excalidraw.svg')).toBe('Skiss-1-kopia');
    expect(formatSketchCopyFileName('mapp/Skiss-1.excalidraw')).toBe('Skiss-1-kopia.excalidraw');
    expect(formatSketchCopyFileName('mapp/Skiss-1.excalidraw.svg')).toBe(
      'Skiss-1-kopia.excalidraw.svg',
    );

    // Exakt sökvägsupplösning utan global fallback eller externa URL:er
    expect(resolveExactExcalidrawTarget('anteckning/dag.md', 'Skiss.excalidraw')).toBe(
      'anteckning/Skiss.excalidraw',
    );
    expect(resolveExactExcalidrawTarget('anteckning/dag.md', 'Skiss.excalidraw.svg')).toBe(
      'anteckning/Skiss.excalidraw.svg',
    );
    expect(resolveExactExcalidrawTarget('anteckning/dag.md', '../bilder/Karta.excalidraw')).toBe(
      'bilder/Karta.excalidraw',
    );
    expect(resolveExactExcalidrawTarget('dag.md', '../escape.excalidraw')).toBeNull();
    expect(resolveExactExcalidrawTarget('dag.md', 'https://example.com/a.excalidraw')).toBeNull();
    expect(resolveExactExcalidrawTarget('dag.md', 'vanlig.svg')).toBeNull();

    // Enhetlig wikilänksupplösning med alias, mellanslag och dubbla filnamn i olika mappar
    const known = ['a/Skiss 1.excalidraw', 'b/Skiss 1.excalidraw', 'c/Unik.excalidraw'];
    expect(resolveWikiSketchTarget('b/notis.md', 'Skiss 1.excalidraw|400', known)).toBe(
      'b/Skiss 1.excalidraw',
    );
    expect(resolveWikiSketchTarget('a/notis.md', 'Unik.excalidraw|min skiss', known)).toBe(
      'c/Unik.excalidraw',
    );
    expect(resolveWikiSketchTarget('a/notis.md', '../b/Skiss 1.excalidraw', known)).toBe(
      'b/Skiss 1.excalidraw',
    );
  });

  it('stöder atomiskt skapande, låst namnbyte, 8 MiB-tak, 409-ETag och avgränsad /api/asset', async () => {
    const dataDir = await makeTempDir();
    const passwordHash = await bcrypt.hash('secret-password', 4);
    const app = await buildApp({
      rootRealPath: dataDir,
      auth: {
        username: 'admin',
        passwordHash,
        sessionSecret: TEST_SECRET,
        cookieSecure: false,
      },
      logLevel: 'silent',
      rateLimiter: new LoginRateLimiter(10, 60_000),
    });
    const cookie = await loginCookie(app);

    // 1. Exklusivt skapande med -2-krock (.excalidraw)
    const c1 = await app.inject({
      method: 'POST',
      url: '/api/excalidraw',
      headers: { cookie },
      payload: { dir: '', baseName: 'Arkitektur' },
    });
    expect(c1.statusCode).toBe(201);
    const d1 = c1.json() as { path: string; name: string; etag: string; content: string };
    expect(d1.name).toBe('Arkitektur.excalidraw');
    expect(JSON.parse(d1.content).type).toBe('excalidraw');

    const c2 = await app.inject({
      method: 'POST',
      url: '/api/excalidraw',
      headers: { cookie },
      payload: { dir: '', baseName: 'Arkitektur' },
    });
    expect(c2.statusCode).toBe(201);
    expect((c2.json() as { name: string }).name).toBe('Arkitektur-2.excalidraw');

    // Konfliktkopia av befintlig .excalidraw.svg bevarar formatet via ext
    const legacyCopy = await app.inject({
      method: 'POST',
      url: '/api/excalidraw',
      headers: { cookie },
      payload: { dir: '', baseName: 'Gammal-kopia', ext: '.excalidraw.svg' },
    });
    expect(legacyCopy.statusCode).toBe(201);
    const legacyData = legacyCopy.json() as { path: string; name: string; etag: string; content: string };
    expect(legacyData.name).toBe('Gammal-kopia.excalidraw.svg');
    expect(inspectExcalidrawSvg(legacyData.content).ok).toBe(true);

    // 2. Låst suffix åt alla håll för både .excalidraw och .excalidraw.svg
    for (const [src, target] of [
      [d1.path, 'Bytt.excalidraw.svg'],
      [d1.path, 'Bytt.svg'],
      [d1.path, 'Bytt.md'],
      [d1.path, 'Bytt.json'],
      [legacyData.path, 'Bytt.excalidraw'],
      [legacyData.path, 'Bytt.svg'],
    ]) {
      const badRename = await app.inject({
        method: 'POST',
        url: '/api/file/rename',
        headers: { cookie },
        payload: { path: src, newName: target },
      });
      expect(badRename.statusCode).toBe(400);
    }

    await fs.writeFile(path.join(dataDir, 'vanlig.svg'), '<svg></svg>', 'utf8');
    const badUpgrade = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      headers: { cookie },
      payload: { path: 'vanlig.svg', newName: 'uppgraderad.excalidraw.svg' },
    });
    expect(badUpgrade.statusCode).toBe(400);

    const goodRename = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      headers: { cookie },
      payload: { path: d1.path, newName: 'Ny-Arkitektur' },
    });
    expect(goodRename.statusCode).toBe(200);
    const renamed = goodRename.json() as { path: string; name: string; etag: string };
    expect(renamed.name).toBe('Ny-Arkitektur.excalidraw');

    const goodLegacyRename = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      headers: { cookie },
      payload: { path: legacyData.path, newName: 'Gammal-omdopt' },
    });
    expect(goodLegacyRename.statusCode).toBe(200);
    const renamedLegacy = goodLegacyRename.json() as { path: string; name: string };
    expect(renamedLegacy.name).toBe('Gammal-omdopt.excalidraw.svg');

    // 3. ETag 409-konflikt och 8 MiB-storleksgräns
    const conflictSave = await app.inject({
      method: 'PUT',
      url: '/api/file',
      headers: { cookie },
      payload: { path: renamed.path, content: d1.content, etag: 'stale-etag' },
    });
    expect(conflictSave.statusCode).toBe(409);

    const tooBigJson = `{"elements":["${'a'.repeat(MAX_EXCALIDRAW_FILE_BYTES + 10)}"]}`;
    const tooBigRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      headers: { cookie },
      payload: { path: renamed.path, content: tooBigJson, etag: renamed.etag },
    });
    expect(tooBigRes.statusCode).toBe(413);

    // Originalfilen ska vara orörd efter 413
    const reread = await app.inject({
      method: 'GET',
      url: `/api/file?path=${encodeURIComponent(renamed.path)}`,
      headers: { cookie },
    });
    expect(reread.statusCode).toBe(200);
    expect((reread.json() as { content: string }).content).toBe(d1.content);

    // 4. /api/asset nekar ren .excalidraw för inline-visning (403), tillåter download,
    // och levererar befintlig .excalidraw.svg med CSP: sandbox + nosniff
    const jsonInline = await app.inject({
      method: 'GET',
      url: `/api/asset?path=${encodeURIComponent(renamed.path)}`,
      headers: { cookie },
    });
    expect(jsonInline.statusCode).toBe(403);

    const jsonDownload = await app.inject({
      method: 'GET',
      url: `/api/asset?path=${encodeURIComponent(renamed.path)}&download=1`,
      headers: { cookie },
    });
    expect(jsonDownload.statusCode).toBe(200);
    expect(jsonDownload.headers['content-type']).toContain('application/json');

    const assetRes = await app.inject({
      method: 'GET',
      url: `/api/asset?path=${encodeURIComponent(renamedLegacy.path)}`,
      headers: { cookie },
    });
    expect(assetRes.statusCode).toBe(200);
    expect(assetRes.headers['content-type']).toContain('image/svg+xml');
    expect(assetRes.headers['x-content-type-options']).toBe('nosniff');
    expect(String(assetRes.headers['content-security-policy'])).toContain('sandbox');
    expect(String(assetRes.headers['content-security-policy'])).toContain('font-src data:');
    expect(String(assetRes.headers['content-security-policy'])).toContain('img-src data:');

    await app.close();
  });
});
