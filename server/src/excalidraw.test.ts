import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { LoginRateLimiter } from './auth.js';
import { createEmptyExcalidrawSvg, MAX_EXCALIDRAW_FILE_BYTES } from './fs-service.js';
import { getFileCategory, getFileExtension, isExcalidrawFileName } from '../../web/src/lib/file-types.js';
import {
  formatSketchCopyBaseName,
  inspectExcalidrawSvg,
  resolveExactExcalidrawTarget,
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

  function createSketch(payload: { dir: string; name?: string }) {
    return app.inject({ method: 'POST', url: '/api/excalidraw', headers: { cookie }, payload });
  }

  it.each([undefined, '', '  '])('skapar en tom tidsstämplad skiss i Inkorg för namn %j', async (name) => {
    const res = await createSketch({ dir: 'Inkorg', name });
    expect(res.statusCode).toBe(201);
    const created = res.json();
    expect(created.name).toMatch(/^Skiss-\d{4}-\d{2}-\d{2}-\d{4}\.excalidraw\.svg$/);
    expect(created.path).toBe(`Inkorg/${created.name}`);
    expect(inspectExcalidrawSvg(created.content).ok).toBe(true);
    expect(await fs.readFile(path.join(dataDir, created.path), 'utf8')).toBe(created.content);
  });

  it.each([
    ['Arkitektur', 'Arkitektur.excalidraw.svg'],
    ['Arkitektur.EXCALIDRAW.SVG', 'Arkitektur.excalidraw.svg'],
    ['År/Plan: v2?\\skiss\0', 'År-Plan- v2--skiss-.excalidraw.svg'],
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
      message: 'Filen "Plan-v2.excalidraw.svg" finns redan.',
    });
    expect(await fs.readdir(path.join(dataDir, dir))).toEqual(['Plan-v2.excalidraw.svg']);
    expect(await fs.readFile(path.join(dataDir, first.json().path), 'utf8')).toBe(first.json().content);
  });
});

describe('Excalidraw-integration domänlogik och backend', () => {
  it('kategoriserar .excalidraw.svg skiftlägesokänsligt före .svg och validerar scendata', () => {
    expect(getFileExtension('Skiss.EXCALIDRAW.SVG')).toBe('.EXCALIDRAW.SVG');
    expect(getFileExtension('vanlig.svg')).toBe('.svg');
    expect(getFileExtension('.excalidraw.svg')).toBe('');

    expect(getFileCategory('Skiss.EXCALIDRAW.SVG')).toBe('excalidraw');
    expect(getFileCategory('vanlig.SVG')).toBe('image');
    expect(isExcalidrawFileName('diagram.excalidraw.svg')).toBe(true);
    expect(isExcalidrawFileName('diagram.svg')).toBe(false);

    const validSvg = createEmptyExcalidrawSvg();
    expect(inspectExcalidrawSvg(validSvg).ok).toBe(true);
    const missingScene = inspectExcalidrawSvg('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(missingScene.ok).toBe(false);
    if (!missingScene.ok) expect(missingScene.reason).toBe('missing_scene');
    expect(inspectExcalidrawSvg('').ok).toBe(false);

    const sanitized = sanitizeLoadedExcalidrawElements([
      { id: '1', type: 'rectangle' },
      { id: '2', type: 'iframe' },
      { id: '3', type: 'text' },
    ]);
    expect(sanitized.map((el) => el.id)).toEqual(['1', '3']);

    expect(formatSketchCopyBaseName('mapp/Skiss-1.excalidraw.svg')).toBe('Skiss-1-kopia');

    // Exakt sökvägsupplösning utan global fallback eller externa URL:er
    expect(resolveExactExcalidrawTarget('anteckning/dag.md', 'Skiss.excalidraw.svg')).toBe(
      'anteckning/Skiss.excalidraw.svg',
    );
    expect(resolveExactExcalidrawTarget('anteckning/dag.md', '../bilder/Karta.excalidraw.svg')).toBe(
      'bilder/Karta.excalidraw.svg',
    );
    expect(resolveExactExcalidrawTarget('dag.md', '../escape.excalidraw.svg')).toBeNull();
    expect(resolveExactExcalidrawTarget('dag.md', 'https://example.com/a.excalidraw.svg')).toBeNull();
    expect(resolveExactExcalidrawTarget('dag.md', 'vanlig.svg')).toBeNull();
  });

  it('stöder atomiskt skapande, låst namnbyte, 8 MiB-tak, 409-ETag och sandboxad /api/asset', async () => {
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

    // 1. Exklusivt skapande med -2-krock
    const c1 = await app.inject({
      method: 'POST',
      url: '/api/excalidraw',
      headers: { cookie },
      payload: { dir: '', baseName: 'Arkitektur' },
    });
    expect(c1.statusCode).toBe(201);
    const d1 = c1.json() as { path: string; name: string; etag: string; content: string };
    expect(d1.name).toBe('Arkitektur.excalidraw.svg');
    expect(inspectExcalidrawSvg(d1.content).ok).toBe(true);

    const c2 = await app.inject({
      method: 'POST',
      url: '/api/excalidraw',
      headers: { cookie },
      payload: { dir: '', baseName: 'Arkitektur' },
    });
    expect(c2.statusCode).toBe(201);
    expect((c2.json() as { name: string }).name).toBe('Arkitektur-2.excalidraw.svg');

    // 2. Låst suffix åt båda hållen
    const badRename = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      headers: { cookie },
      payload: { path: d1.path, newName: 'Bytt.svg' },
    });
    expect(badRename.statusCode).toBe(400);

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
    expect(renamed.name).toBe('Ny-Arkitektur.excalidraw.svg');

    // 3. ETag 409-konflikt och 8 MiB-storleksgräns
    const conflictSave = await app.inject({
      method: 'PUT',
      url: '/api/file',
      headers: { cookie },
      payload: { path: renamed.path, content: d1.content, etag: 'stale-etag' },
    });
    expect(conflictSave.statusCode).toBe(409);

    const tooBigSvg = `<svg xmlns="http://www.w3.org/2000/svg">${'a'.repeat(MAX_EXCALIDRAW_FILE_BYTES + 10)}</svg>`;
    const tooBigRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      headers: { cookie },
      payload: { path: renamed.path, content: tooBigSvg, etag: renamed.etag },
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

    // 4. /api/asset levererar SVG med CSP: sandbox + nosniff
    const assetRes = await app.inject({
      method: 'GET',
      url: `/api/asset?path=${encodeURIComponent(renamed.path)}`,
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
