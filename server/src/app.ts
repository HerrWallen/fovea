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
import {
  type AiFetchFn,
  type ServerAiConfig,
  ServerAiService,
  validateChatPayload,
} from './ai.js';
import { FsService, HttpError, validateRelativeDirPath } from './fs-service.js';
import type { KanbanCardMetadataPatch, KanbanColumn } from './kanban.js';

export interface BuildAppOptions {
  rootRealPath: string;
  inboxDir?: string;
  assetsDir?: string;
  templatesDir?: string;
  auth: AuthConfig;
  ai?: ServerAiConfig;
  aiFetch?: AiFetchFn;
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
  '/theme-boot.js',
  '/favicon.ico',
]);

function isPublicPath(urlPath: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(urlPath)) return true;
  if (urlPath.startsWith('/assets/')) return true;
  if (urlPath.startsWith('/excalidraw-assets/')) return true;
  return false;
}

function getPathname(rawUrl: string): string {
  const qIndex = rawUrl.indexOf('?');
  return qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
}

function getFolderViewSearch(rawUrl: string, pathname: string): string {
  if (pathname !== '/' && pathname !== '/login') return '';
  const params = new URLSearchParams(rawUrl.slice(pathname.length));
  const search = ['timeline', 'cards'].flatMap((key) => {
    const value = params.get(key);
    return value?.trim() ? [`${key}=${encodeURIComponent(value)}`] : [];
  });
  return search.length ? `?${search.join('&')}` : '';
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
    bodyLimit: 12 * 1024 * 1024, // 12 MiB parity with desktop Rust body cap for escaped 8 MiB SVGs
  });

  await app.register(fastifyCookie, {
    secret: options.auth.sessionSecret,
  });

  const fsService = new FsService(options.rootRealPath);
  const normalizedInboxDir = validateRelativeDirPath(options.inboxDir ?? '', 'INBOX_DIR').join('/');
  const normalizedAssetsDir =
    validateRelativeDirPath(options.assetsDir?.trim() || 'attachments', 'ASSETS_DIR').join('/') ||
    'attachments';
  const templatesDir = validateRelativeDirPath(options.templatesDir, 'TEMPLATES_DIR').join('/');
  const rateLimiter = options.rateLimiter ?? new LoginRateLimiter();
  const aiService = new ServerAiService(options.ai ?? { providers: {} }, options.aiFetch);

  // Accept raw binary image payloads on /api/asset without base64 overhead
  const parseBinaryBody = (
    _request: unknown,
    payload: Buffer,
    done: (err: Error | null, body?: Buffer) => void,
  ) => {
    done(null, payload);
  };
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, parseBinaryBody);
  app.addContentTypeParser(/^image\/.*/, { parseAs: 'buffer' }, parseBinaryBody);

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
        return reply.redirect(`/${getFolderViewSearch(request.url, pathname)}`, 302);
      }
      return;
    }

    if (isPublicPath(pathname)) {
      return;
    }

    if (pathname.startsWith('/api/')) {
      return reply.status(401).send({
        errorCode: 'unauthorized',
        error: 'unauthorized',
        message: 'Inloggning krävs.',
      });
    }

    return reply.redirect(`/login${getFolderViewSearch(request.url, pathname)}`, 302);
  });

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({
        ...(err.details ?? {}),
        errorCode: err.code,
        error: err.code,
        message: err.message,
      });
    }

    app.log.error(err);
    const errCode = (err as { code?: unknown }).code;
    const rawStatus = (err as { statusCode?: unknown }).statusCode;
    const statusCode =
      errCode === 'FST_ERR_CTP_BODY_TOO_LARGE'
        ? 413
        : typeof rawStatus === 'number'
          ? rawStatus
          : 500;
    const errorCode =
      statusCode === 413 ? 'payload_too_large' :
      statusCode === 415 ? 'unsupported_media_type' :
      statusCode >= 500 ? 'internal_error' : 'bad_request';
    return reply.status(statusCode).send({
      errorCode,
      error: errorCode,
      message:
        statusCode === 413
          ? 'Bilden är för stor (max 10 MiB).'
          : statusCode >= 500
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
          errorCode: 'too_many_requests',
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
          errorCode: 'invalid_credentials',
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
    return fsService.listIndex(normalizedInboxDir, normalizedAssetsDir, templatesDir);
  });

  app.get<{
    Querystring: { q?: string; dir?: string; maxSnippets?: string; contextChars?: string };
  }>('/api/search', async (request) => {
    const parseOptInt = (raw?: string): number | undefined => {
      if (typeof raw !== 'string') return undefined;
      const trimmed = raw.trim();
      if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return undefined;
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) ? parsed : undefined;
    };
    return fsService.searchContent(request.query.q ?? '', request.query.dir ?? '', {
      maxSnippets: parseOptInt(request.query.maxSnippets),
      contextChars: parseOptInt(request.query.contextChars),
      assetsDir: normalizedAssetsDir,
    });
  });

  app.get<{ Querystring: { path?: string } }>('/api/tree', async (request) => {
    return fsService.listDirectory(request.query.path ?? '', normalizedAssetsDir);
  });

  app.post<{ Body: { dir?: string; name?: string } }>('/api/folder', async (request, reply) => {
    const body = request.body ?? {};
    const created = await fsService.createFolder(
      body.dir ?? '',
      body.name ?? '',
      normalizedInboxDir,
    );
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

  app.post<{ Body: { trashPath?: string; language?: string } }>('/api/trash/restore', async (request) => {
    const body = request.body ?? {};
    return fsService.restoreTrashFile(body.trashPath ?? '', body.language);
  });

  app.post<{ Body: { content?: string; dir?: string } }>('/api/inbox', async (request, reply) => {
    const body = request.body ?? {};
    if (typeof body.content !== 'string') {
      throw new HttpError(400, 'invalid_body', 'Fältet content krävs och måste vara en textsträng.');
    }
    if (body.dir !== undefined && typeof body.dir !== 'string') {
      throw new HttpError(400, 'invalid_body', 'Fältet dir måste vara en textsträng.');
    }
    const created = body.dir === undefined
      ? await fsService.createInboxFile(normalizedInboxDir, body.content)
      : await fsService.createTargetedInboxFile(body.dir, body.content, normalizedAssetsDir, templatesDir);
    return reply.status(201).send(created);
  });

  app.post<{
    Body: {
      dir?: string;
      name?: string;
      baseName?: string;
      content?: string;
      ext?: '.excalidraw' | '.excalidraw.svg';
    };
  }>(
    '/api/excalidraw',
    async (request, reply) => {
      const body = request.body ?? {};
      if (body.name !== undefined && typeof body.name !== 'string') {
        throw new HttpError(400, 'invalid_body', 'Fältet name måste vara en textsträng.');
      }
      if (body.content !== undefined && typeof body.content !== 'string') {
        throw new HttpError(400, 'invalid_body', 'Fältet content måste vara en textsträng.');
      }
      if (body.ext !== undefined && body.ext !== '.excalidraw' && body.ext !== '.excalidraw.svg') {
        throw new HttpError(
          400,
          'invalid_body',
          'Fältet ext måste vara ".excalidraw" eller ".excalidraw.svg".',
        );
      }
      const created = await fsService.createExcalidraw(
        body.dir ?? '',
        { name: body.name, baseName: body.baseName, ext: body.ext },
        body.content,
        normalizedInboxDir,
      );
      return reply.status(201).send(created);
    },
  );

  app.get<{ Querystring: { path?: string } }>('/api/file', async (request) => {
    return fsService.readFile(request.query.path ?? '');
  });

  app.get<{ Querystring: { path?: string } }>('/api/file/meta', async (request) => {
    return fsService.getFileMeta(request.query.path ?? '');
  });

  app.get<{ Querystring: { path?: string; from?: string; download?: string } }>(
    '/api/asset',
    async (request, reply) => {
      const download = request.query.download === '1' || request.query.download === 'true';
      const asset = await fsService.readImageAsset(
        request.query.path ?? '',
        request.query.from ?? '',
        { download },
      );
      reply.header('Content-Type', asset.contentType);
      reply.header('Content-Length', String(asset.size));
      reply.header('X-Content-Type-Options', 'nosniff');
      reply.header('Cache-Control', 'private, max-age=60');
      if (download && asset.fileName) {
        const asciiName = asset.fileName.replace(/["\\\r\n]/g, '_').replace(/[^\x20-\x7e]/g, '_');
        const encodedName = encodeURIComponent(asset.fileName);
        reply.header(
          'Content-Disposition',
          `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`,
        );
      } else if (asset.isPdf) {
        reply.header('Content-Disposition', 'inline');
      }
      if (asset.isSvg) {
        reply.header(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; sandbox",
        );
      }
      if (request.method === 'HEAD') {
        return reply.send();
      }
      return reply.send(fs.createReadStream(asset.realPath));
    },
  );

  app.post('/api/asset', async (request, reply) => {
    const rawBody = request.body;
    let buffer: Buffer;
    if (Buffer.isBuffer(rawBody)) {
      buffer = rawBody;
    } else if (typeof rawBody === 'string') {
      buffer = Buffer.from(rawBody, 'utf8');
    } else {
      throw new HttpError(400, 'invalid_body', 'Bilddata saknas i förfrågan.');
    }

    const rawNameHeader = request.headers['x-file-name'];
    const rawQueryName = (request.query as Record<string, unknown> | undefined)?.filename;
    const rawNameParam =
      typeof rawNameHeader === 'string'
        ? rawNameHeader
        : typeof rawQueryName === 'string'
          ? rawQueryName
          : '';
    let decodedName = rawNameParam;
    try {
      decodedName = decodeURIComponent(rawNameParam);
    } catch {
      // Keep raw string if malformed encoding
    }

    const saved = await fsService.saveImageAsset(normalizedAssetsDir, buffer, decodedName);
    return reply.status(201).send(saved);
  });

  app.post<{
    Body: { dir?: string; name?: string; content?: string };
  }>('/api/file', async (request, reply) => {
    const body = request.body ?? {};
    if (typeof body.content !== 'undefined' && typeof body.content !== 'string') {
      throw new HttpError(400, 'invalid_body', 'Fältet content måste vara en textsträng.');
    }
    const created = await fsService.createFile(
      body.dir ?? '',
      body.name ?? '',
      body.content ?? '',
      normalizedInboxDir,
    );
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

  app.get<{ Querystring: { path?: string } }>('/api/timeline', async (request) => {
    const folderPath = request.query.path ?? '';
    if (typeof folderPath !== 'string') {
      throw new HttpError(400, 'bad_request', 'Ange en sökväg för tidslinjevyn.');
    }
    return fsService.getTimeline(folderPath, normalizedAssetsDir, templatesDir);
  });

  app.get<{ Querystring: { path?: string } }>('/api/cards', async (request) => {
    const folderPath = request.query.path ?? '';
    if (typeof folderPath !== 'string') {
      throw new HttpError(400, 'bad_request', 'Ange en sökväg för Kortvy.');
    }
    return fsService.getCards(folderPath, normalizedAssetsDir, templatesDir);
  });

  // --- Kanbanbräda ---
  app.get<{
    Querystring: { path?: string };
  }>('/api/board', async (request) => {
    return fsService.getKanbanBoard(request.query.path ?? '', normalizedAssetsDir);
  });

  app.post<{
    Body: { path?: string; createFolder?: boolean; language?: string };
  }>('/api/board', async (request, reply) => {
    const body = request.body ?? {};
    const board = await fsService.createOrConvertKanbanBoard(
      body.path ?? '',
      Boolean(body.createFolder),
      normalizedAssetsDir,
      body.language,
    );
    return reply.status(201).send(board);
  });

  app.post<{
    Body: { path?: string };
  }>('/api/board/deactivate', async (request) => {
    const body = request.body ?? {};
    return fsService.deactivateKanbanBoard(body.path ?? '', normalizedAssetsDir);
  });

  app.put<{
    Body: {
      path?: string;
      expectedEtag?: string;
      description?: string | null;
      columns?: KanbanColumn[];
      order?: Record<string, string[]>;
      renameColumns?: Array<{ from: string; to: string }>;
    };
  }>('/api/board/config', async (request) => {
    const body = request.body ?? {};
    return fsService.updateKanbanConfig({
      path: body.path ?? '',
      expectedEtag: body.expectedEtag ?? '',
      description: body.description,
      columns: body.columns,
      order: body.order,
      renameColumns: body.renameColumns,
      assetsDir: normalizedAssetsDir,
    });
  });

  app.put<{
    Body: {
      path?: string;
      expectedEtag?: string;
      patch?: KanbanCardMetadataPatch;
    };
  }>('/api/board/card-metadata', async (request) => {
    const body = request.body ?? {};
    return fsService.updateKanbanCardMetadata({
      path: body.path ?? '',
      expectedEtag: body.expectedEtag ?? '',
      patch: body.patch ?? {},
      assetsDir: normalizedAssetsDir,
    });
  });

  app.get<{
    Querystring: { path?: string };
  }>('/api/board/card-dependents', async (request) => {
    return fsService.getKanbanCardDependents(request.query.path ?? '', normalizedAssetsDir);
  });

  // --- AI-promptrad (konfiguration, modeller och streamad chatt) ---
  app.get('/api/ai/config', async () => {
    return aiService.getPublicConfig();
  });

  app.get<{
    Querystring: { refresh?: string };
  }>('/api/ai/models', async (request) => {
    const refresh = request.query?.refresh === '1' || request.query?.refresh === 'true';
    const providers = await aiService.getModels(refresh);
    return { providers };
  });

  app.post('/api/ai/chat', async (request, reply) => {
    const validated = validateChatPayload(request.body);
    if (!validated.ok) {
      throw new HttpError(400, 'invalid_ai_request', validated.message);
    }

    const provider = aiService.getProvider(validated.providerId);
    if (!provider) {
      throw new HttpError(400, 'provider_not_configured', 'Vald AI-leverantör är inte konfigurerad.');
    }

    const abortController = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) {
        abortController.abort();
      }
    };
    reply.raw.on('close', onClose);

    reply.hijack();

    const headers: Record<string, string | string[]> = {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    };
    const setCookie = reply.getHeader('set-cookie');
    if (setCookie) {
      headers['Set-Cookie'] = Array.isArray(setCookie)
        ? setCookie.map(String)
        : String(setCookie);
    }
    reply.raw.writeHead(200, headers);

    const writeEvent = (payload: Record<string, unknown>) => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const pingInterval = setInterval(() => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(': ping\n\n');
    }, 15_000);

    try {
      await aiService.streamChat({
        provider,
        model: validated.model,
        mode: validated.mode,
        scope: validated.scope,
        prompt: validated.prompt,
        documentText: validated.documentText,
        selectionText: validated.selectionText,
        signal: abortController.signal,
        onDelta: (delta) => writeEvent({ delta }),
        onDone: (finishReason) => writeEvent({ done: true, finishReason }),
        onError: (message) => writeEvent({ errorCode: 'ai_stream_error', error: message }),
      });
    } finally {
      clearInterval(pingInterval);
      reply.raw.off('close', onClose);
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });

  // Unknown /api/* routes always return JSON 404 (never SPA HTML fallback)
  app.all('/api/*', async (_request, reply) => {
    return reply.status(404).send({
      errorCode: 'not_found',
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
          errorCode: 'not_found',
          error: 'not_found',
          message: 'API-slutpunkten finns inte.',
        });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
