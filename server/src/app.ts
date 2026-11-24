import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { FsService, HttpError } from './fs-service.js';

export interface BuildAppOptions {
  rootRealPath: string;
  trustProxy?: boolean | string;
  logLevel?: string;
  staticDir?: string;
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

  const fsService = new FsService(options.rootRealPath);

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

  // --- API routes (all under /api/*, ready for auth middleware in next spec) ---

  app.get('/api/health', async () => {
    return { status: 'ok' };
  });

  app.get<{ Querystring: { path?: string } }>('/api/tree', async (request) => {
    return fsService.listDirectory(request.query.path ?? '');
  });

  app.get<{ Querystring: { path?: string } }>('/api/file', async (request) => {
    return fsService.readFile(request.query.path ?? '');
  });

  app.get<{ Querystring: { path?: string } }>('/api/file/meta', async (request) => {
    return fsService.getFileMeta(request.query.path ?? '');
  });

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
