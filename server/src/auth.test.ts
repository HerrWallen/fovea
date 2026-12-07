import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import {
  type AuthConfig,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  validateAuthConfig,
} from './auth.js';
import { validateDataDir } from './fs-service.js';

const PASSWORD = 'super-secret-password';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const SECRET_A = 'secret-a-must-be-at-least-32-characters-long-123456';
const SECRET_B = 'secret-b-must-be-at-least-32-characters-long-987654';

function makeAuth(overrides: Partial<AuthConfig> = {}): AuthConfig {
  return {
    username: 'jorgen',
    passwordHash: PASSWORD_HASH,
    sessionSecret: SECRET_A,
    cookieSecure: true,
    ...overrides,
  };
}

describe('validateAuthConfig (fail-closed vid start)', () => {
  it('kastar tydligt fel när AUTH_USERNAME, AUTH_PASSWORD_HASH eller SESSION_SECRET saknas', () => {
    expect(() => validateAuthConfig({})).toThrow(/AUTH_USERNAME.*AUTH_PASSWORD_HASH.*SESSION_SECRET/);
    expect(() =>
      validateAuthConfig({ username: 'jorgen', passwordHash: PASSWORD_HASH }),
    ).toThrow(/SESSION_SECRET/);
    expect(() =>
      validateAuthConfig({ username: 'jorgen', sessionSecret: SECRET_A }),
    ).toThrow(/AUTH_PASSWORD_HASH/);
    expect(() =>
      validateAuthConfig({ passwordHash: PASSWORD_HASH, sessionSecret: SECRET_A }),
    ).toThrow(/AUTH_USERNAME/);
  });

  it('avvisar för kort SESSION_SECRET eller ogiltig lösenordshash', () => {
    expect(() =>
      validateAuthConfig({
        username: 'jorgen',
        passwordHash: 'inte-en-bcrypt-hash',
        sessionSecret: SECRET_A,
      }),
    ).toThrow(/bcrypt/);

    expect(() =>
      validateAuthConfig({
        username: 'jorgen',
        passwordHash: PASSWORD_HASH,
        sessionSecret: 'för-kort',
      }),
    ).toThrow(/32 tecken/);
  });
});

describe('Åtkomst, inloggning, glidande session och rate limiting', () => {
  let tmpBase: string;
  let dataDir: string;
  let staticDir: string;
  let rootRealPath: string;
  let app: FastifyInstance;

  beforeEach(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-auth-'));
    dataDir = path.join(tmpBase, 'vault');
    staticDir = path.join(tmpBase, 'static');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(path.join(dataDir, 'Privat.md'), '# Hemligt\n');
    await fs.writeFile(path.join(staticDir, 'index.html'), '<html><body>app</body></html>');
    await fs.writeFile(path.join(staticDir, 'manifest.webmanifest'), '{"name":"simp-md"}');
    await fs.writeFile(path.join(staticDir, 'icon.svg'), '<svg></svg>');
    await fs.writeFile(path.join(staticDir, 'sw.js'), '// sw');

    rootRealPath = await validateDataDir(dataDir);
    app = await buildApp({
      rootRealPath,
      staticDir,
      auth: makeAuth(),
      trustProxy: true,
      logLevel: 'silent',
    });
  });

  afterEach(async () => {
    await app.close();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });

  it('omdirigerar oinloggade webbsidor till /login och returnerar 401 på skyddade API-anrop', async () => {
    const pageRes = await app.inject({ method: 'GET', url: '/' });
    expect(pageRes.statusCode).toBe(302);
    expect(pageRes.headers.location).toBe('/login');

    const deepRes = await app.inject({ method: 'GET', url: '/dokument/privat' });
    expect(deepRes.statusCode).toBe(302);
    expect(deepRes.headers.location).toBe('/login');

    const treeRes = await app.inject({ method: 'GET', url: '/api/tree' });
    expect(treeRes.statusCode).toBe(401);
    expect(treeRes.json().errorCode).toBe('unauthorized');
    expect(treeRes.body).not.toContain('Privat.md');

    const fileRes = await app.inject({ method: 'GET', url: '/api/file?path=Privat.md' });
    expect(fileRes.statusCode).toBe(401);
    expect(fileRes.body).not.toContain('Hemligt');
  });

  it('tillåter /login, /api/health och publika PWA-resurser utan inloggning', async () => {
    for (const url of ['/login', '/manifest.webmanifest', '/icon.svg', '/sw.js', '/api/health']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(200);
    }
  });

  it('bevarar en bokmärkt tidslinjevy genom omdirigeringarna för inloggning', async () => {
    const search = `?timeline=${encodeURIComponent('Projekt/År & dag#1')}`;
    const page = await app.inject({ method: 'GET', url: `/${search}` });
    expect(page.statusCode).toBe(302);
    expect(page.headers.location).toBe(`/login${search}`);

    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'jorgen', password: PASSWORD },
    });
    const sessionCookie = login.cookies.find((cookie) => cookie.name === SESSION_COOKIE_NAME)!;
    const loginPage = await app.inject({
      method: 'GET',
      url: `/login${search}`,
      cookies: { [SESSION_COOKIE_NAME]: sessionCookie.value },
    });
    expect(loginPage.statusCode).toBe(302);
    expect(loginPage.headers.location).toBe(`/${search}`);
  });

  it('sätter HttpOnly + Secure + SameSite=Lax-cookie med 30 dagars TTL vid inloggning och förlänger glidande', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'jorgen', password: PASSWORD },
    });
    expect(loginRes.statusCode).toBe(200);

    const setCookie = loginRes.headers['set-cookie'];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
    expect(cookieHeader).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('Secure');
    expect(cookieHeader).toContain('SameSite=Lax');
    expect(cookieHeader).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);

    const sessionCookie = loginRes.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!;
    const cookies = { [SESSION_COOKIE_NAME]: sessionCookie.value };

    // Skyddat anrop fungerar och förlänger sessionen (skickar ny Set-Cookie)
    const treeRes = await app.inject({ method: 'GET', url: '/api/tree', cookies });
    expect(treeRes.statusCode).toBe(200);
    expect(treeRes.json().entries.map((e: { name: string }) => e.name)).toEqual(['Privat.md']);
    expect(treeRes.headers['set-cookie']).toBeTruthy();

    // Inloggad användare som besöker /login skickas vidare till /
    const loginPageRes = await app.inject({ method: 'GET', url: '/login', cookies });
    expect(loginPageRes.statusCode).toBe(302);
    expect(loginPageRes.headers.location).toBe('/');
  });

  it('ger neutralt felmeddelande vid fel uppgifter och 429 på 6:e försöket från samma X-Forwarded-For-IP', async () => {
    const badUser = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '203.0.113.10' },
      payload: { username: 'fel-user', password: PASSWORD },
    });
    const badPass = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '203.0.113.10' },
      payload: { username: 'jorgen', password: 'fel-password' },
    });
    expect(badUser.statusCode).toBe(401);
    expect(badPass.statusCode).toBe(401);
    expect(badUser.json().errorCode).toBe('invalid_credentials');
    expect(badPass.json()).toEqual(badUser.json());

    // 3 fler misslyckade försök (totalt 5)
    for (let i = 0; i < 3; i++) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-forwarded-for': '203.0.113.10' },
        payload: { username: 'jorgen', password: 'fel' },
      });
      expect(r.statusCode).toBe(401);
    }

    // 6:e försöket inom 15 minuter → 429 Too Many Requests
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '203.0.113.10' },
      payload: { username: 'jorgen', password: PASSWORD },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().errorCode).toBe('too_many_requests');
    expect(blocked.headers['retry-after']).toBeTruthy();

    // Annan IP är inte blockerad
    const otherIp = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-for': '198.51.100.7' },
      payload: { username: 'jorgen', password: PASSWORD },
    });
    expect(otherIp.statusCode).toBe(200);
  });

  it('rensar cookie vid utloggning och ogiltigförklarar alla sessioner vid byte av SESSION_SECRET eller lösenordshash', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'jorgen', password: PASSWORD },
    });
    const sessionCookie = loginRes.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!;
    const cookies = { [SESSION_COOKIE_NAME]: sessionCookie.value };

    // Utloggning rensar cookien
    const logoutRes = await app.inject({ method: 'POST', url: '/api/auth/logout', cookies });
    expect(logoutRes.statusCode).toBe(200);
    const cleared = logoutRes.cookies.find((c) => c.name === SESSION_COOKIE_NAME);
    expect(cleared?.value).toBe('');

    // Ny instans med ny SESSION_SECRET avvisar gamla cookien direkt
    const appNewSecret = await buildApp({
      rootRealPath,
      staticDir,
      auth: makeAuth({ sessionSecret: SECRET_B }),
      logLevel: 'silent',
    });
    try {
      const res = await appNewSecret.inject({ method: 'GET', url: '/api/tree', cookies });
      expect(res.statusCode).toBe(401);
    } finally {
      await appNewSecret.close();
    }

    // Ny instans med ny AUTH_PASSWORD_HASH avvisar också gamla cookien direkt
    const appNewHash = await buildApp({
      rootRealPath,
      staticDir,
      auth: makeAuth({ passwordHash: bcrypt.hashSync('nytt-losenord', 4) }),
      logLevel: 'silent',
    });
    try {
      const res = await appNewHash.inject({ method: 'GET', url: '/api/tree', cookies });
      expect(res.statusCode).toBe(401);
    } finally {
      await appNewHash.close();
    }
  });
});
