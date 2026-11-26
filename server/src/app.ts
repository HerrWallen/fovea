import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import {
  type AuthConfig,
  LoginRateLimiter,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  createSessionPayload,
  verifyCredentials,
  verifySessionPayload,
} from './auth.js';
import { FsService, HttpError, validateRelativeDirPath } from './fs-service.js';

export interface BuildAppOptions {
  rootRealPath: string;
  inboxDir?: string;
  auth: AuthConfig;
  trustProxy?: boolean | string;
  logLevel?: string;
  staticDir?: string;
  rateLimiter?: LoginRateLimiter;
}

const PUBLIC_EXACT_PATHS = new Set([
  '/login',
  '/api/health',
  '/api/auth/login',
  '/api/auth/logout',
  '/manifest.webmanifest',
  '/icon.svg',
  '/sw.js',
  '/favicon.ico',
]);

function isPublicPath(urlPath: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(urlPath)) return true;
  if (urlPath.startsWith('/assets/')) return true;
  return false;
}

function getPathname(rawUrl: string): string {
  const qIndex = rawUrl.indexOf('?');
  return qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
}

function setSessionCookie(reply: FastifyReply, auth: AuthConfig): void {
  const payload = createSessionPayload(auth);
  reply.setCookie(SESSION_COOKIE_NAME, payload, {
    path: '/',
    httpOnly: true,
    secure: auth.cookieSecure,
    sameSite: 'lax',
    maxAge: SESSION_TTL_SECONDS,
    signed: true,
  });
}

function clearSessionCookie(reply: FastifyReply, auth: AuthConfig): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    secure: auth.cookieSecure,
    sameSite: 'lax',
  });
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      options.logLevel === 'silent'
        ? false
        : {
            level: options.logLevel ?? 'info',
          },
    trustProxy: options.trustProxy ?? false,
    bodyLimit: 10 * 1024 * 1024, // 10 MiB for large Markdown files
  });

  await app.register(fastifyCookie, {
    secret: options.auth.sessionSecret,
  });

  const fsService = new FsService(options.rootRealPath);
  const normalizedInboxDir = validateRelativeDirPath(options.inboxDir ?? '', 'INBOX_DIR').join('/');
  const rateLimiter = options.rateLimiter ?? new LoginRateLimiter();

  // --- Global authentication & sliding session hook ---
  app.addHook('onRequest', async (request, reply) => {
    const pathname = getPathname(request.url);
    const rawCookie = request.cookies[SESSION_COOKIE_NAME];
    let authenticatedUser: string | null = null;

    if (rawCookie) {
      const unsigned = request.unsignCookie(rawCookie);
      if (unsigned.valid && unsigned.value) {
        const session = verifySessionPayload(unsigned.value, options.auth);
        if (session) {
          authenticatedUser = session.username;
        }
      }
    }

    if (authenticatedUser) {
      // Sliding 30-day session renewal on active authenticated use (skip logout)
      if (pathname !== '/api/auth/logout') {
        setSessionCookie(reply, options.auth);
      }

      // Already logged-in user visiting /login → redirect to app
      if (pathname === '/login' && request.method === 'GET') {
        return reply.redirect('/', 302);
      }
      return;
    }

    if (isPublicPath(pathname)) {
      return;
    }

    if (pathname.startsWith('/api/')) {
      return reply.status(401).send({
        error: 'unauthorized',
        message: 'Inloggning krävs.',
      });
    }

    return reply.redirect('/login', 302);
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({
        error: err.code,
        message: err.message,
        ...(err.details ?? {}),
      });
    }

    app.log.error(err);
    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    return reply.status(statusCode).send({
      error: statusCode >= 500 ? 'internal_error' : 'bad_request',
      message:
        statusCode >= 500
          ? 'Ett internt serverfel inträffade.'
          : (err as Error).message,
    });
  });

  // --- Health & Auth routes ---

  app.get('/api/health', async () => {
    return { status: 'ok' };
  });

  app.get('/api/auth/me', async () => {
    // Only reachable when authenticated (hook returns 401 otherwise)
    return { authenticated: true, username: options.auth.username };
  });

  app.post<{ Body: { username?: string; password?: string } }>(
    '/api/auth/login',
    async (request, reply) => {
      const clientIp = request.ip || 'unknown';
      const limit = rateLimiter.check(clientIp);
      if (!limit.allowed) {
        reply.header('Retry-After', String(limit.retryAfterSeconds));
        return reply.status(429).send({
          error: 'too_many_requests',
          message:
            'För många misslyckade inloggningsförsök. Vänta en stund innan du försöker igen.',
          retryAfterSeconds: limit.retryAfterSeconds,
        });
      }

      const body = request.body ?? {};
      const username = typeof body.username === 'string' ? body.username : '';
      const password = typeof body.password === 'string' ? body.password : '';

      const valid = await verifyCredentials(username, password, options.auth);
      if (!valid) {
        rateLimiter.recordFailure(clientIp);
        return reply.status(401).send({
          error: 'invalid_credentials',
          message: 'Felaktigt användarnamn eller lösenord.',
        });
      }

      rateLimiter.reset(clientIp);
      setSessionCookie(reply, options.auth);
      return { ok: true, username: options.auth.username };
    },
  );

  app.post('/api/auth/logout', async (_request, reply) => {
    clearSessionCookie(reply, options.auth);
    return { ok: true };
  });

  // --- Protected File API routes ---

  app.get('/api/index', async () => {
    return fsService.listIndex(normalizedInboxDir);
  });

  app.get<{ Querystring: { q?: string; dir?: string } }>('/api/search', async (request) => {
    return fsService.searchContent(request.query.q ?? '', request.query.dir ?? '');
  });

  app.get<{ Querystring: { path?: string } }>('/api/tree', async (request) => {
    return fsService.listDirectory(request.query.path ?? '');
  });

  app.post<{ Body: { dir?: string; name?: string } }>('/api/folder', async (request, reply) => {
    const body = request.body ?? {};
    const created = await fsService.createFolder(body.dir ?? '', body.name ?? '');
    return reply.status(201).send(created);
  });

  app.post<{ Body: { path?: string; newName?: string } }>('/api/file/rename', async (request) => {
    const body = request.body ?? {};
    return fsService.renameFile(body.path ?? '', body.newName ?? '');
  });

  app.post<{ Body: { path?: string; targetDir?: string } }>('/api/file/move', async (request) => {
    const body = request.body ?? {};
    return fsService.moveFile(body.path ?? '', body.targetDir ?? '');
  });

  app.get('/api/trash', async () => {
    return fsService.listTrash();
  });

  app.post<{ Body: { path?: string } }>('/api/trash/file', async (request) => {
    const body = request.body ?? {};
    return fsService.trashFile(body.path ?? '');
  });

  app.post<{ Body: { path?: string } }>('/api/trash/folder', async (request) => {
    const body = request.body ?? {};
    return fsService.deleteEmptyFolder(body.path ?? '');
  });

  app.post<{ Body: { trashPath?: string } }>('/api/trash/restore', async (request) => {
    const body = request.body ?? {};
    return fsService.restoreTrashFile(body.trashPath ?? '');
  });

  app.post<{ Body: { content?: string } }>('/api/inbox', async (request, reply) => {
    const body = request.body ?? {};
    if (typeof body.content !== 'string') {
      throw new HttpError(400, 'invalid_body', 'Fältet content krävs och måste vara en textsträng.');
    }
    const created = await fsService.createInboxFile(normalizedInboxDir, body.content);
    return reply.status(201).send(created);
  });

  app.get<{ Querystring: { path?: string } }>('/api/file', async (request) => {
    return fsService.readFile(request.query.path ?? '');
  });

  app.get<{ Querystring: { path?: string } }>('/api/file/meta', async (request) => {
    return fsService.getFileMeta(request.query.path ?? '');
  });

  app.get<{ Querystring: { path?: string; from?: string } }>(
    '/api/asset',
    async (request, reply) => {
      const asset = await fsService.readImageAsset(
        request.query.path ?? '',
        request.query.from ?? '',
      );
      reply.header('Content-Type', asset.contentType);
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cache-Control', 'private, max-age=60');
      if (asset.isSvg) {
        reply.header(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        );
      }
      return reply.send(asset.data);
    },
  );

  app.post<{
    Body: { dir?: string; name?: string; content?: string };
  }>('/api/file', async (request, reply) => {
    const body = request.body ?? {};
    if (typeof body.content !== 'undefined' && typeof body.content !== 'string') {
      throw new HttpError(400, 'invalid_body', 'Fältet content måste vara en textsträng.');
    }
    const created = await fsService.createFile(body.dir ?? '', body.name ?? '', body.content ?? '');
    return reply.status(201).send(created);
  });

  app.put<{
    Body: { path?: string; content?: string; etag?: string; force?: boolean };
  }>('/api/file', async (request) => {
    const body = request.body ?? {};
    if (typeof body.content !== 'string') {
      throw new HttpError(400, 'invalid_body', 'Fältet content krävs och måste vara en textsträng.');
    }
    return fsService.saveFile(
      body.path ?? '',
      body.content,
      body.etag,
      Boolean(body.force),
    );
  });

  // Unknown /api/* routes always return JSON 404 (never SPA HTML fallback)
  app.all('/api/*', async (_request, reply) => {
    return reply.status(404).send({
      error: 'not_found',
      message: 'API-slutpunkten finns inte.',
    });
  });

  // Serve built frontend static assets if present
  if (options.staticDir && fs.existsSync(options.staticDir)) {
    await app.register(fastifyStatic, {
      root: path.resolve(options.staticDir),
      prefix: '/',
    });

    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.status(404).send({
          error: 'not_found',
          message: 'API-slutpunkten finns inte.',
        });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
