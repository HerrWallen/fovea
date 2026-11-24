import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { type AuthConfig, SESSION_COOKIE_NAME } from './auth.js';
import { validateDataDir } from './fs-service.js';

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
});
