import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { type AuthConfig, SESSION_COOKIE_NAME } from './auth.js';
import { validateDataDir, validateRelativeDirPath } from './fs-service.js';

const TEST_PASSWORD = 'files-test-password';
const TEST_AUTH: AuthConfig = {
  username: 'admin',
  passwordHash: bcrypt.hashSync(TEST_PASSWORD, 4),
  sessionSecret: 'files-test-secret-with-at-least-32-characters-long',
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

describe('Filbläddring & filhantering API', () => {
  let tmpBase: string;
  let dataDir: string;
  let outsideDir: string;
  let rootRealPath: string;
  let app: FastifyInstance;
  let cookies: Record<string, string>;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-files-'));
    dataDir = path.join(tmpBase, 'vault');
    outsideDir = path.join(tmpBase, 'outside');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });

    rootRealPath = await validateDataDir(dataDir);
    app = await buildApp({
      rootRealPath,
      inboxDir: 'Inbox/Snabb',
      auth: TEST_AUTH,
      logLevel: 'silent',
    });
    cookies = await loginCookie(app);
  });

  afterEach(async () => {
    await app.close();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('returnerar rekursivt sorterat index över synliga mappar och tillåtna filer och exkluderar dolda/otillåtna/symlänkar', async () => {
    await fs.mkdir(path.join(dataDir, '.obsidian'), { recursive: true });
    await fs.mkdir(path.join(dataDir, '.git'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'Projekt', 'simp-md', 'spec'), { recursive: true });
    await fs.mkdir(path.join(dataDir, 'Anteckningar'), { recursive: true });
    await fs.writeFile(path.join(dataDir, '.DS_Store'), 'x');
    await fs.writeFile(path.join(dataDir, '.obsidian', 'hidden.md'), 'x');
    await fs.writeFile(path.join(dataDir, 'design.af'), 'x');
    await fs.writeFile(path.join(dataDir, 'foto.png'), 'x');
    await fs.writeFile(path.join(dataDir, 'Hem.md'), '# Hem');
    await fs.writeFile(path.join(dataDir, 'Anteckningar', 'Övrigt.md'), 'x');
    await fs.writeFile(path.join(dataDir, 'Projekt', 'simp-md', 'spec', 'grundstomme.md'), 'x');
    await fs.writeFile(path.join(outsideDir, 'hemlig.md'), 'x');
    await fs.symlink(outsideDir, path.join(dataDir, 'escape-dir'));
    await fs.symlink(path.join(outsideDir, 'hemlig.md'), path.join(dataDir, 'escape.md'));

    const res = await app.inject({ method: 'GET', url: '/api/index', cookies });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.inboxDir).toBe('Inbox/Snabb');
    expect(body.dirs).toEqual(['Anteckningar', 'Projekt', 'Projekt/simp-md', 'Projekt/simp-md/spec']);
    expect(body.files).toEqual([
      'Anteckningar/Övrigt.md',
      'foto.png',
      'Hem.md',
      'Projekt/simp-md/spec/grundstomme.md',
    ]);
  });

  it('skapar nya mappar, avvisar dubletter med 409 och ogiltiga namn med 400/403', async () => {
    const f1 = await app.inject({
      method: 'POST',
      url: '/api/folder',
      cookies,
      payload: { dir: '', name: 'Dagbok' },
    });
    expect(f1.statusCode).toBe(201);
    expect(f1.json()).toEqual({ name: 'Dagbok', path: 'Dagbok' });

    const f2 = await app.inject({
      method: 'POST',
      url: '/api/folder',
      cookies,
      payload: { dir: 'Dagbok', name: '2026' },
    });
    expect(f2.statusCode).toBe(201);
    expect(f2.json()).toEqual({ name: '2026', path: 'Dagbok/2026' });

    const dup = await app.inject({
      method: 'POST',
      url: '/api/folder',
      cookies,
      payload: { dir: '', name: 'Dagbok' },
    });
    expect(dup.statusCode).toBe(409);

    for (const badName of ['', '  ', '.hidden', 'a/b', '..']) {
      const bad = await app.inject({
        method: 'POST',
        url: '/api/folder',
        cookies,
        payload: { dir: '', name: badName },
      });
      expect(bad.statusCode).toBe(400);
    }

    const traversal = await app.inject({
      method: 'POST',
      url: '/api/folder',
      cookies,
      payload: { dir: '../outside', name: 'hack' },
    });
    expect([400, 403]).toContain(traversal.statusCode);
  });

  it('döper om och flyttar .md-filer säkert, lägger till .md vid behov och blockerar krockar med 409', async () => {
    await fs.mkdir(path.join(dataDir, 'Arkiv'), { recursive: true });
    await fs.writeFile(path.join(dataDir, 'Utkast.md'), '# Utkast\n');
    await fs.writeFile(path.join(dataDir, 'Upptagen.md'), '# Upptagen\n');
    await fs.writeFile(path.join(dataDir, 'Arkiv', 'Slutlig.md'), '# Redan här\n');

    // Döp om utan .md-ändelse
    const ren = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      cookies,
      payload: { path: 'Utkast.md', newName: 'Slutlig' },
    });
    expect(ren.statusCode).toBe(200);
    expect(ren.json().path).toBe('Slutlig.md');
    expect(await fs.readFile(path.join(dataDir, 'Slutlig.md'), 'utf8')).toBe('# Utkast\n');

    // Döp om till upptaget namn → 409
    const renConflict = await app.inject({
      method: 'POST',
      url: '/api/file/rename',
      cookies,
      payload: { path: 'Slutlig.md', newName: 'Upptagen' },
    });
    expect(renConflict.statusCode).toBe(409);

    // Flytta till mapp där filnamnet redan finns → 409
    const moveConflict = await app.inject({
      method: 'POST',
      url: '/api/file/move',
      cookies,
      payload: { path: 'Slutlig.md', targetDir: 'Arkiv' },
    });
    expect(moveConflict.statusCode).toBe(409);

    // Flytta Upptagen.md till Arkiv → lyckas
    const moved = await app.inject({
      method: 'POST',
      url: '/api/file/move',
      cookies,
      payload: { path: 'Upptagen.md', targetDir: 'Arkiv' },
    });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().path).toBe('Arkiv/Upptagen.md');
    expect(await fs.readFile(path.join(dataDir, 'Arkiv', 'Upptagen.md'), 'utf8')).toBe(
      '# Upptagen\n',
    );

    // Flytta ut ur rotmappen → 403
    const moveEscape = await app.inject({
      method: 'POST',
      url: '/api/file/move',
      cookies,
      payload: { path: 'Arkiv/Upptagen.md', targetDir: '../outside' },
    });
    expect([400, 403]).toContain(moveEscape.statusCode);
  });

  it('skapar snabb-inbox-filer i INBOX_DIR (auto-skapar mapp + -2 vid krock) och avvisar tomt innehåll', async () => {
    // Tomt innehåll skapar ingen fil
    const empty = await app.inject({
      method: 'POST',
      url: '/api/inbox',
      cookies,
      payload: { content: '' },
    });
    expect(empty.statusCode).toBe(400);

    // Första snabb-inbox-filen skapar Inbox/Snabb/YYYY-MM-DD-HHmm.md
    const first = await app.inject({
      method: 'POST',
      url: '/api/inbox',
      cookies,
      payload: { content: 'Snabb tanke 1' },
    });
    expect(first.statusCode).toBe(201);
    const p1 = first.json().path as string;
    expect(p1).toMatch(/^Inbox\/Snabb\/\d{4}-\d{2}-\d{2}-\d{4}\.md$/);

    // Andra filen samma minut får -2-suffix
    const second = await app.inject({
      method: 'POST',
      url: '/api/inbox',
      cookies,
      payload: { content: 'Snabb tanke 2' },
    });
    expect(second.statusCode).toBe(201);
    const p2 = second.json().path as string;
    expect(p2).toMatch(/^Inbox\/Snabb\/\d{4}-\d{2}-\d{2}-\d{4}-2\.md$/);

    // Rot-fallback när INBOX_DIR är tom
    const rootInboxApp = await buildApp({
      rootRealPath,
      inboxDir: '',
      auth: TEST_AUTH,
      logLevel: 'silent',
    });
    try {
      const rootCookies = await loginCookie(rootInboxApp);
      const r = await rootInboxApp.inject({
        method: 'POST',
        url: '/api/inbox',
        cookies: rootCookies,
        payload: { content: 'I roten' },
      });
      expect(r.statusCode).toBe(201);
      expect(r.json().path).toMatch(/^\d{4}-\d{2}-\d{2}-\d{4}\.md$/);
    } finally {
      await rootInboxApp.close();
    }

    // Ogiltig INBOX_DIR avvisas
    expect(() => validateRelativeDirPath('../outside', 'INBOX_DIR')).toThrow();
    expect(() => validateRelativeDirPath('/etc/passwd', 'INBOX_DIR')).toThrow();
    expect(() => validateRelativeDirPath('.hidden', 'INBOX_DIR')).toThrow();
  });
});
