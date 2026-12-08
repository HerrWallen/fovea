import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { type AuthConfig, SESSION_COOKIE_NAME } from './auth.js';
import { validateDataDir } from './fs-service.js';

const TEST_PASSWORD = 'test-password-123';
const TEST_AUTH: AuthConfig = {
  username: 'admin',
  passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4),
  sessionSecret: 'a-very-long-test-session-secret-with-at-least-32-chars',
  cookieSecure: true,
};

async function loginCookie(app: FastifyInstance): Promise<Record<string, string>> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: TEST_AUTH.username, password: TEST_PASSWORD },
  });
  const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE_NAME);
  if (!cookie) throw new Error('Expected session cookie from login');
  return { [SESSION_COOKIE_NAME]: cookie.value };
}

describe('simp-md backend API & filsystemssäkerhet', () => {
  let tmpBase: string;
  let dataDir: string;
  let outsideDir: string;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-test-'));
    dataDir = path.join(tmpBase, 'vault');
    outsideDir = path.join(tmpBase, 'outside');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    const rootRealPath = await validateDataDir(dataDir);
    app = await buildApp({ rootRealPath, auth: TEST_AUTH, logLevel: 'silent' });
    cookies = await loginCookie(app);
  });

  afterEach(async () => {
    await app.close();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('svarar 200 OK på /api/health', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('listar undermappar, .md-filer och tillåtna referens-/textfiler i rätt ordning och döljer dolda/otillåtna filtyper', async () => {
    await fs.mkdir(path.join(dataDir, '.obsidian'));
    await fs.mkdir(path.join(dataDir, '.git'));
    await fs.mkdir(path.join(dataDir, 'Anteckningar'));
    await fs.writeFile(path.join(dataDir, '.DS_Store'), 'junk');
    await fs.writeFile(path.join(dataDir, '.obsidian', 'app.json'), '{}');
    await fs.writeFile(path.join(dataDir, 'program.exe'), 'bin');
    await fs.writeFile(path.join(dataDir, 'bild.png'), 'pngdata');
    await fs.writeFile(path.join(dataDir, 'readme.txt'), 'text');
    await fs.writeFile(path.join(dataDir, 'Hem.md'), '# Hem\n');
    await fs.writeFile(path.join(dataDir, 'Anteckningar', 'Idéer.md'), '- punkt 1\n');

    const rootRes = await app.inject({ method: 'GET', url: '/api/tree', cookies });
    expect(rootRes.statusCode).toBe(200);
    const rootBody = rootRes.json();
    expect(rootBody.path).toBe('');
    expect(rootBody.entries.map((e: { name: string; type: string }) => [e.name, e.type])).toEqual([
      ['Anteckningar', 'dir'],
      ['Hem.md', 'file'],
      ['bild.png', 'file'],
      ['readme.txt', 'file'],
    ]);

    const subRes = await app.inject({
      method: 'GET',
      url: '/api/tree?path=Anteckningar',
      cookies,
    });
    expect(subRes.statusCode).toBe(200);
    expect(subRes.json().entries.map((e: { name: string }) => e.name)).toEqual(['Idéer.md']);
  });

  it('avvisar path traversal, absoluta sökvägar, dolda sökvägar och symlänkar ut ur rotmappen', async () => {
    const secretPath = path.join(outsideDir, 'hemlig.md');
    await fs.writeFile(secretPath, 'HEMLIGT');
    await fs.symlink(secretPath, path.join(dataDir, 'escape.md'));
    await fs.symlink(outsideDir, path.join(dataDir, 'escape-dir'));
    await fs.mkdir(path.join(dataDir, '.obsidian'));
    await fs.writeFile(path.join(dataDir, '.obsidian', 'note.md'), 'hidden');

    // Symlänkar som pekar utanför rotmappen ska döljas i listningen
    const treeRes = await app.inject({ method: 'GET', url: '/api/tree', cookies });
    expect(treeRes.statusCode).toBe(200);
    expect(treeRes.json().entries).toEqual([]);

    // Path traversal
    const traversal = await app.inject({
      method: 'GET',
      url: '/api/file?path=../outside/hemlig.md',
      cookies,
    });
    expect([400, 403]).toContain(traversal.statusCode);

    // Absolut sökväg
    const abs = await app.inject({
      method: 'GET',
      url: `/api/file?path=${encodeURIComponent(secretPath)}`,
      cookies,
    });
    expect([400, 403]).toContain(abs.statusCode);

    // Dold mapp/fil
    const hidden = await app.inject({
      method: 'GET',
      url: '/api/file?path=.obsidian/note.md',
      cookies,
    });
    expect([400, 403]).toContain(hidden.statusCode);

    // Symlänk ut ur rotmappen
    const symlinkFile = await app.inject({
      method: 'GET',
      url: '/api/file?path=escape.md',
      cookies,
    });
    expect(symlinkFile.statusCode).toBe(403);

    const symlinkDir = await app.inject({
      method: 'GET',
      url: '/api/tree?path=escape-dir',
      cookies,
    });
    expect(symlinkDir.statusCode).toBe(403);
  });

  it('skapar nya filer (med och utan .md), avvisar ogiltiga namn med 400 och dubletter med 409', async () => {
    const c1 = await app.inject({
      method: 'POST',
      url: '/api/file',
      cookies,
      payload: { dir: '', name: 'Dagbok', content: '# Dagbok\n' },
    });
    expect(c1.statusCode).toBe(201);
    expect(c1.json().path).toBe('Dagbok.md');

    const c2 = await app.inject({
      method: 'POST',
      url: '/api/file',
      cookies,
      payload: { dir: '', name: 'Lista.md', content: '- [ ] Testa\n' },
    });
    expect(c2.statusCode).toBe(201);
    expect(c2.json().path).toBe('Lista.md');

    const dup = await app.inject({
      method: 'POST',
      url: '/api/file',
      cookies,
      payload: { dir: '', name: 'Dagbok', content: 'ÖVERSKRIVEN' },
    });
    expect(dup.statusCode).toBe(409);
    expect(await fs.readFile(path.join(dataDir, 'Dagbok.md'), 'utf8')).toBe('# Dagbok\n');

    for (const badName of ['', '   ', '.hidden', 'a/b', '..', '../hack']) {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/file',
        cookies,
        payload: { dir: '', name: badName },
      });
      expect(bad.statusCode).toBe(400);
    }
  });

  it('läser och sparar oförvanskad UTF-8 atomärt och hanterar 409-konflikt samt force-överskrivning', async () => {
    const rawContent = '# Rubrik\r\n\r\n| A | B |\r\n| - | - |\r\n| 1 | 2 |\r\n[[Obsidian-länk]]  \r\n';
    await fs.writeFile(path.join(dataDir, 'Notis.md'), rawContent, 'utf8');

    const readRes = await app.inject({ method: 'GET', url: '/api/file?path=Notis.md', cookies });
    expect(readRes.statusCode).toBe(200);
    const initial = readRes.json();
    expect(initial.content).toBe(rawContent);
    expect(initial.etag).toBeTruthy();

    const updatedContent = rawContent + 'Ny rad\n';
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      cookies,
      payload: { path: 'Notis.md', content: updatedContent, etag: initial.etag },
    });
    expect(saveRes.statusCode).toBe(200);
    const saved = saveRes.json();
    expect(saved.etag).not.toBe(initial.etag);
    expect(await fs.readFile(path.join(dataDir, 'Notis.md'), 'utf8')).toBe(updatedContent);

    const diskEntries = await fs.readdir(dataDir);
    expect(diskEntries.filter((n) => n.startsWith('.fovea-tmp'))).toEqual([]);

    await fs.writeFile(path.join(dataDir, 'Notis.md'), 'Ändrad i Obsidian\n', 'utf8');
    const metaRes = await app.inject({
      method: 'GET',
      url: '/api/file/meta?path=Notis.md',
      cookies,
    });
    expect(metaRes.statusCode).toBe(200);
    expect(metaRes.json().etag).not.toBe(saved.etag);

    const conflictRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      cookies,
      payload: { path: 'Notis.md', content: 'Min lokala text', etag: saved.etag },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json()).toMatchObject({
      errorCode: 'conflict',
      currentEtag: metaRes.json().etag,
    });
    expect(await fs.readFile(path.join(dataDir, 'Notis.md'), 'utf8')).toBe('Ändrad i Obsidian\n');

    const forceRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      cookies,
      payload: {
        path: 'Notis.md',
        content: 'Min lokala text',
        etag: saved.etag,
        force: true,
      },
    });
    expect(forceRes.statusCode).toBe(200);
    expect(await fs.readFile(path.join(dataDir, 'Notis.md'), 'utf8')).toBe('Min lokala text');
  });

  it('återskapar aldrig en borttagen/flyttad fil tyst utan returnerar 404 Not Found', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/file',
      cookies,
      payload: { dir: '', name: 'Tillfällig.md', content: 'Hej' },
    });
    const { etag } = createRes.json();

    await fs.unlink(path.join(dataDir, 'Tillfällig.md'));

    const metaRes = await app.inject({
      method: 'GET',
      url: '/api/file/meta?path=Tillf%C3%A4llig.md',
      cookies,
    });
    expect(metaRes.statusCode).toBe(404);

    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/file',
      cookies,
      payload: { path: 'Tillfällig.md', content: 'Ny text', etag, force: true },
    });
    expect(saveRes.statusCode).toBe(404);

    await expect(fs.access(path.join(dataDir, 'Tillfällig.md'))).rejects.toThrow();
  });
});

describe('validateDataDir (startup fail-fast)', () => {
  it('kastar tydligt fel när DATA_DIR saknas eller inte existerar', async () => {
    await expect(validateDataDir('')).rejects.toThrow(/DATA_DIR/);
    await expect(
      validateDataDir(path.join(os.tmpdir(), 'simp-md-nonexistent-dir-xyz')),
    ).rejects.toThrow(/saknas|läsa/);
  });

  it.skipIf(process.platform === 'win32')('kastar tydligt fel när DATA_DIR saknar skrivrättigheter', async () => {
    const roDir = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-ro-'));
    try {
      await fs.chmod(roDir, 0o555);
      if (process.getuid?.() !== 0) {
        await expect(validateDataDir(roDir)).rejects.toThrow(/skriv/);
      }
    } finally {
      await fs.chmod(roDir, 0o755).catch(() => {});
      await fs.rm(roDir, { recursive: true, force: true });
    }
  });
});
