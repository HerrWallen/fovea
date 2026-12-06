import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { type AuthConfig, SESSION_COOKIE_NAME } from './auth.js';
import { validateDataDir } from './fs-service.js';

const TEST_PASSWORD = 'trash-test-password';
const TEST_AUTH: AuthConfig = {
  username: 'admin',
  passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4),
  sessionSecret: 'trash-test-secret-with-at-least-32-characters-long',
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

describe('Papperskorg (.trash/) med ångra API', () => {
  let tmpBase: string;
  let dataDir: string;
  let outsideDir: string;
  let rootRealPath: string;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-trash-'));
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

  it('kräver autentisering (401) på alla /api/trash/*-endpoints', async () => {
    const routes: Array<{ method: 'GET' | 'POST'; url: string; payload?: object }> = [
      { method: 'GET', url: '/api/trash' },
      { method: 'POST', url: '/api/trash/file', payload: { path: 'a.md' } },
      { method: 'POST', url: '/api/trash/folder', payload: { path: 'mapp' } },
      { method: 'POST', url: '/api/trash/restore', payload: { trashPath: 'a.md' } },
    ];

    for (const r of routes) {
      const res = await app.inject({
        method: r.method,
        url: r.url,
        payload: r.payload,
      });
      expect(res.statusCode).toBe(401);
    }
  });

  it('flyttar .md-fil till .trash/ med bevarad mappstruktur och -2/-3 vid krock', async () => {
    await fs.mkdir(path.join(dataDir, 'Projekt', 'simp-md'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'Projekt', 'simp-md', 'test.md'), 'Version 1');

    const first = await app.inject({
      method: 'POST',
      url: '/api/trash/file',
      cookies,
      payload: { path: 'Projekt/simp-md/test.md' },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({
      trashedPath: 'Projekt/simp-md/test.md',
      originalPath: 'Projekt/simp-md/test.md',
      name: 'test.md',
    });
    expect(
      await fs.readFile(path.join(dataDir, '.trash', 'Projekt', 'simp-md', 'test.md'), 'utf8'),
    ).toBe('Version 1');

    // Skapa en ny fil med samma namn och släng igen → ska bli test-2.md
    await fs.writeFile(path.join(dataDir, 'Projekt', 'simp-md', 'test.md'), 'Version 2');
    const second = await app.inject({
      method: 'POST',
      url: '/api/trash/file',
      cookies,
      payload: { path: 'Projekt/simp-md/test.md' },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().trashedPath).toBe('Projekt/simp-md/test-2.md');
    expect(
      await fs.readFile(path.join(dataDir, '.trash', 'Projekt', 'simp-md', 'test-2.md'), 'utf8'),
    ).toBe('Version 2');

    // Skapa en tredje och släng → test-3.md
    await fs.writeFile(path.join(dataDir, 'Projekt', 'simp-md', 'test.md'), 'Version 3');
    const third = await app.inject({
      method: 'POST',
      url: '/api/trash/file',
      cookies,
      payload: { path: 'Projekt/simp-md/test.md' },
    });
    expect(third.statusCode).toBe(200);
    expect(third.json().trashedPath).toBe('Projekt/simp-md/test-3.md');

    // .trash förblir dold i /api/index
    const idx = await app.inject({ method: 'GET', url: '/api/index', cookies });
    expect(idx.json().dirs).not.toContain('.trash');
    expect(idx.json().files).toEqual([]);
  });

  it('avvisar ogiltiga sökvägar, otillåtna filtyper, dolda filer, symlänkar och saknade filer', async () => {
    await fs.writeFile(path.join(dataDir, 'program.exe'), 'exe');
    await fs.mkdir(path.join(dataDir, '.hidden'), { recursive: true });
    await fs.writeFile(path.join(dataDir, '.hidden', 's.md'), 'x');
    await fs.writeFile(path.join(outsideDir, 'ext.md'), 'x');
    await fs.symlink(path.join(outsideDir, 'ext.md'), path.join(dataDir, 'escape.md'));

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trash/file',
          cookies,
          payload: { path: 'program.exe' },
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trash/file',
          cookies,
          payload: { path: '.hidden/s.md' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trash/file',
          cookies,
          payload: { path: '.trash/a.md' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trash/file',
          cookies,
          payload: { path: '../outside/ext.md' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trash/file',
          cookies,
          payload: { path: 'escape.md' },
        })
      ).statusCode,
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/trash/file',
          cookies,
          payload: { path: 'saknas.md' },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('listar papperskorg nyast överst och återställer med krockskydd och städning i .trash/', async () => {
    await fs.mkdir(path.join(dataDir, 'Mapp', 'Under'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'Gammal.md'), 'gammal');
    await fs.writeFile(path.join(dataDir, 'Mapp', 'Under', 'Ny.md'), 'ny');

    await app.inject({
      method: 'POST',
      url: '/api/trash/file',
      cookies,
      payload: { path: 'Gammal.md' },
    });
    // Flytta andra filen med liten fördröjning / utimes så mtime skiljer sig tydligt
    const oldTrashPath = path.join(dataDir, '.trash', 'Gammal.md');
    const past = new Date(Date.now() - 60_000);
    await fs.utimes(oldTrashPath, past, past);

    await app.inject({
      method: 'POST',
      url: '/api/trash/file',
      cookies,
      payload: { path: 'Mapp/Under/Ny.md' },
    });

    const listRes = await app.inject({ method: 'GET', url: '/api/trash', cookies });
    expect(listRes.statusCode).toBe(200);
    const items = listRes.json().items as Array<{ trashPath: string; name: string }>;
    expect(items.map((i) => i.trashPath)).toEqual(['Mapp/Under/Ny.md', 'Gammal.md']);

    // Ta bort tomma föräldramappen Mapp/Under på disk så vi testar att restore återskapar den
    await fs.rmdir(path.join(dataDir, 'Mapp', 'Under'));
    await fs.rmdir(path.join(dataDir, 'Mapp'));

    // Återställ Mapp/Under/Ny.md → föräldramappar återskapas och tomma undermappar i .trash städas
    const restoreNew = await app.inject({
      method: 'POST',
      url: '/api/trash/restore',
      cookies,
      payload: { trashPath: 'Mapp/Under/Ny.md' },
    });
    expect(restoreNew.statusCode).toBe(200);
    expect(restoreNew.json()).toEqual({
      restoredPath: 'Mapp/Under/Ny.md',
      name: 'Ny.md',
      renamed: false,
    });
    expect(await fs.readFile(path.join(dataDir, 'Mapp', 'Under', 'Ny.md'), 'utf8')).toBe('ny');
    await expect(fs.stat(path.join(dataDir, '.trash', 'Mapp'))).rejects.toThrow();

    // Skapa en ny Gammal.md på disk och återställ gamla ur .trash → ska bli Gammal (återställd).md
    await fs.writeFile(path.join(dataDir, 'Gammal.md'), 'behåll mig');
    const restoreCollision = await app.inject({
      method: 'POST',
      url: '/api/trash/restore',
      cookies,
      payload: { trashPath: 'Gammal.md', language: 'sv' },
    });
    expect(restoreCollision.statusCode).toBe(200);
    expect(restoreCollision.json()).toEqual({
      restoredPath: 'Gammal (återställd).md',
      name: 'Gammal (återställd).md',
      renamed: true,
    });
    expect(await fs.readFile(path.join(dataDir, 'Gammal.md'), 'utf8')).toBe('behåll mig');
    expect(await fs.readFile(path.join(dataDir, 'Gammal (återställd).md'), 'utf8')).toBe('gammal');

    // Ogiltig restore-sökväg → 403
    const badRestore = await app.inject({
      method: 'POST',
      url: '/api/trash/restore',
      cookies,
      payload: { trashPath: '../escape.md' },
    });
    expect(badRestore.statusCode).toBe(403);
  });

  it('tar bort helt tom mapp och nekar mapp med .md, bild eller dold fil (.gitkeep) med 409', async () => {
    await fs.mkdir(path.join(dataDir, 'Tom'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'MedBild'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'MedBild', 'foto.png'), 'x');
    await fs.mkdir(path.join(dataDir, 'MedDold'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'MedDold', '.gitkeep'), '');
    await fs.mkdir(path.join(dataDir, 'MedMd'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'MedMd', 'note.md'), 'x');

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/trash/folder',
      cookies,
      payload: { path: 'Tom' },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({ deletedPath: 'Tom' });
    await expect(fs.stat(path.join(dataDir, 'Tom'))).rejects.toThrow();

    for (const nonEmpty of ['MedBild', 'MedDold', 'MedMd']) {
      const failRes = await app.inject({
        method: 'POST',
        url: '/api/trash/folder',
        cookies,
        payload: { path: nonEmpty },
      });
      expect(failRes.statusCode).toBe(409);
      expect(failRes.json().message).toBe('Mappen är inte tom på disk');
    }
  });
});
