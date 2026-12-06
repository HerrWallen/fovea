import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadAiConfig } from './ai.js';
import { LoginRateLimiter } from './auth.js';
import { computeLineDiff, MAX_AI_DOCUMENT_CHARS } from '../../web/src/lib/ai.js';
import { parseSafeAiMarkdown, sanitizeAiLinkHref } from '../../web/src/lib/ai-markdown.js';

const TEST_SECRET = '0123456789abcdef0123456789abcdef';
const tempDirs: string[] = [];

async function makeTempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-ai-test-'));
  tempDirs.push(dir);
  return dir;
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
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('AI-promptrad backend och säkerhet', () => {
  it('laddar Gemini-förinställning och lokal Ollama utan nyckel, men avvisar ogiltig URL', () => {
    const empty = loadAiConfig({});
    expect(Object.keys(empty.providers)).toHaveLength(0);

    const cfg = loadAiConfig({
      AI_GEMINI_API_KEY: 'gem-secret-123',
      AI_OLLAMA_BASE_URL: 'http://localhost:11434/v1/',
      AI_OLLAMA_MODEL: 'qwen2.5',
    });
    expect(cfg.providers.gemini?.baseUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai',
    );
    expect(cfg.providers.ollama?.baseUrl).toBe('http://localhost:11434/v1');
    expect(cfg.providers.ollama?.apiKey).toBeUndefined();
    expect(cfg.providers.ollama?.defaultModel).toBe('qwen2.5');

    expect(() =>
      loadAiConfig({
        AI_OLLAMA_BASE_URL: 'file:///etc/passwd',
      }),
    ).toThrow();
  });

  it('kräver inloggning, läcker aldrig API-nycklar och avvisar klientstyrd baseUrl (SSRF)', async () => {
    const dataDir = await makeTempDir();
    const passwordHash = await bcrypt.hash('secret-password', 4);
    const secretKey = 'sk-secret-gemini-never-leak';
    let upstreamCalls = 0;

    const app = await buildApp({
      rootRealPath: dataDir,
      auth: {
        username: 'admin',
        passwordHash,
        sessionSecret: TEST_SECRET,
        cookieSecure: false,
      },
      ai: loadAiConfig({
        AI_GEMINI_API_KEY: secretKey,
        AI_OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1',
      }),
      aiFetch: (async (url) => {
        upstreamCalls += 1;
        const urlStr = String(url);
        if (urlStr.endsWith('/models')) {
          if (urlStr.includes('11434')) {
            return new Response('down', { status: 503 });
          }
          return new Response(
            JSON.stringify({
              data: [{ id: 'models/gemini-2.5-flash' }, { id: 'models/gemini-2.5-pro' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const sse = [
          'data: {"choices":[{"delta":{"content":"Hej "}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"världen"},"finish_reason":"length"}]}\n\n',
          'data: [DONE]\n\n',
        ].join('');
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as typeof fetch,
      logLevel: 'silent',
      rateLimiter: new LoginRateLimiter(10, 60_000),
    });

    // Unauthenticated rejected
    const unauthCfg = await app.inject({ method: 'GET', url: '/api/ai/config' });
    expect(unauthCfg.statusCode).toBe(401);

    const cookie = await loginCookie(app);

    // /api/ai/config must never contain the secret key
    const cfgRes = await app.inject({
      method: 'GET',
      url: '/api/ai/config',
      headers: { cookie },
    });
    expect(cfgRes.statusCode).toBe(200);
    expect(cfgRes.body).not.toContain(secretKey);
    const cfgJson = cfgRes.json() as { enabled: boolean; providers: Array<{ id: string; configured: boolean; hasApiKey: boolean }> };
    expect(cfgJson.enabled).toBe(true);
    expect(cfgJson.providers.find((p) => p.id === 'gemini')?.configured).toBe(true);
    expect(cfgJson.providers.find((p) => p.id === 'ollama')?.configured).toBe(true);
    expect(cfgJson.providers.find((p) => p.id === 'ollama')?.hasApiKey).toBe(false);

    // /api/ai/models caches and falls back cleanly
    const models1 = await app.inject({
      method: 'GET',
      url: '/api/ai/models',
      headers: { cookie },
    });
    expect(models1.statusCode).toBe(200);
    const m1 = models1.json() as { providers: Array<{ providerId: string; models: string[]; source: string }> };
    expect(m1.providers.find((p) => p.providerId === 'gemini')?.models).toEqual([
      'gemini-2.5-flash',
      'gemini-2.5-pro',
    ]);
    expect(m1.providers.find((p) => p.providerId === 'ollama')?.source).toBe('fallback');
    const callsAfterFirst = upstreamCalls;
    await app.inject({ method: 'GET', url: '/api/ai/models', headers: { cookie } });
    expect(upstreamCalls).toBe(callsAfterFirst); // Cached

    // SSRF guard: reject client-supplied baseUrl
    const ssrfRes = await app.inject({
      method: 'POST',
      url: '/api/ai/chat',
      headers: { cookie },
      payload: {
        providerId: 'gemini',
        model: 'gemini-2.5-flash',
        mode: 'ask',
        scope: 'document',
        prompt: 'Sammanfatta',
        documentText: 'Hej',
        baseUrl: 'https://evil.example.com/v1',
      },
    });
    expect(ssrfRes.statusCode).toBe(400);

    // Reject oversized document
    const tooBigRes = await app.inject({
      method: 'POST',
      url: '/api/ai/chat',
      headers: { cookie },
      payload: {
        providerId: 'gemini',
        model: 'gemini-2.5-flash',
        mode: 'ask',
        scope: 'document',
        prompt: 'Sammanfatta',
        documentText: 'a'.repeat(MAX_AI_DOCUMENT_CHARS + 1),
      },
    });
    expect(tooBigRes.statusCode).toBe(400);

    // Streaming chat sets X-Accel-Buffering: no and passes deltas + finishReason
    const chatRes = await app.inject({
      method: 'POST',
      url: '/api/ai/chat',
      headers: { cookie },
      payload: {
        providerId: 'gemini',
        model: 'gemini-2.5-flash',
        mode: 'ask',
        scope: 'document',
        prompt: 'Sammanfatta',
        documentText: 'Lite text.',
      },
    });
    expect(chatRes.statusCode).toBe(200);
    expect(chatRes.headers['x-accel-buffering']).toBe('no');
    expect(chatRes.headers['content-type']).toContain('text/event-stream');
    expect(chatRes.body).toContain('"delta":"Hej "');
    expect(chatRes.body).toContain('"delta":"världen"');
    expect(chatRes.body).toContain('"finishReason":"length"');

    // Verify real TCP/HTTP streaming (request.raw 'close' must not abort before reply finishes)
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const loginHttp = await fetch(`${address}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'secret-password' }),
    });
    const rawSetCookie = loginHttp.headers.get('set-cookie') ?? '';
    const cookiePair = rawSetCookie.split(';')[0];
    const streamHttp = await fetch(`${address}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        providerId: 'gemini',
        model: 'gemini-2.5-flash',
        mode: 'ask',
        scope: 'document',
        prompt: 'Sammanfatta',
        documentText: 'Lite text.',
      }),
    });
    expect(streamHttp.status).toBe(200);
    const streamBody = await streamHttp.text();
    expect(streamBody).toContain('"delta":"Hej "');
    expect(streamBody).toContain('"delta":"världen"');

    await app.close();
  });

  it('håller ChatGPT-abonnemang utanför webbens AI-endpoints', async () => {
    const dataDir = await makeTempDir();
    const app = await buildApp({
      rootRealPath: dataDir,
      auth: {
        username: 'admin',
        passwordHash: await bcrypt.hash('secret-password', 4),
        sessionSecret: TEST_SECRET,
        cookieSecure: false,
      },
      ai: loadAiConfig({ AI_OPENAI_API_KEY: 'mock-openai-key' }),
      aiFetch: (async () => Response.json({ data: [{ id: 'gpt-4o' }] })) as typeof fetch,
      logLevel: 'silent',
      rateLimiter: new LoginRateLimiter(10, 60_000),
    });
    try {
      const cookie = await loginCookie(app);
      const config = await app.inject({ url: '/api/ai/config', headers: { cookie } });
      expect(config.statusCode).toBe(200);
      expect(config.json().providers.map((provider: { id: string }) => provider.id)).toEqual([
        'gemini', 'openai', 'openrouter', 'ollama',
      ]);

      const models = await app.inject({ url: '/api/ai/models', headers: { cookie } });
      expect(models.statusCode).toBe(200);
      expect(models.json().providers).toMatchObject([{ providerId: 'openai', models: ['gpt-4o'] }]);

      const chat = await app.inject({
        method: 'POST',
        url: '/api/ai/chat',
        headers: { cookie },
        payload: {
          providerId: 'chatgpt',
          model: 'gpt-4o',
          mode: 'ask',
          scope: 'document',
          prompt: 'Sammanfatta',
          documentText: '',
        },
      });
      expect(chat.statusCode).toBe(400);
      expect(chat.json().message).toContain('Okänd AI-leverantör');
    } finally {
      await app.close();
    }
  });

  it('sanerar rå HTML och javascript:-länkar i AI-svar och beräknar raddiff', () => {
    expect(sanitizeAiLinkHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeAiLinkHref('  java\tscript:alert(1)')).toBeNull();
    expect(sanitizeAiLinkHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeAiLinkHref('https://example.com')).toBe('https://example.com');

    const blocks = parseSafeAiMarkdown(
      'Text med <img onerror="alert(1)"> och [klick](javascript:alert(1)) samt [ok](https://example.com).',
    );
    expect(blocks).toHaveLength(1);
    const para = blocks[0];
    expect(para.type).toBe('paragraph');
    if (para.type === 'paragraph') {
      const links = para.children.filter((c) => c.type === 'link');
      expect(links).toHaveLength(1);
      if (links[0].type === 'link') {
        expect(links[0].href).toBe('https://example.com');
      }
      const combinedText = para.children
        .map((c) => (c.type === 'text' ? c.text : c.type === 'link' ? c.label : ''))
        .join('');
      expect(combinedText).toContain('<img onerror="alert(1)">');
      expect(combinedText).toContain('klick');
      expect(combinedText).not.toContain('klick)');
    }

    const diff = computeLineDiff('rad 1\nrad 2\nrad 3', 'rad 1\nrad 2 ändrad\nrad 3');
    expect(diff).toEqual([
      { type: 'context', text: 'rad 1' },
      { type: 'removed', text: 'rad 2' },
      { type: 'added', text: 'rad 2 ändrad' },
      { type: 'context', text: 'rad 3' },
    ]);
  });

  it('läcker aldrig hemligheter vid uppströmsfel och rapporterar avbrutet svar som fel', async () => {
    const dataDir = await makeTempDir();
    const passwordHash = await bcrypt.hash('secret-password', 4);
    const secretKey = 'sk-upstream-leak-sentinel-xyz';
    let mode: 'http401' | 'sseError' | 'prematureEof' = 'http401';

    const app = await buildApp({
      rootRealPath: dataDir,
      auth: {
        username: 'admin',
        passwordHash,
        sessionSecret: TEST_SECRET,
        cookieSecure: false,
      },
      ai: loadAiConfig({ AI_GEMINI_API_KEY: secretKey }),
      aiFetch: (async () => {
        if (mode === 'http401') {
          return new Response(`Invalid API key ${secretKey}`, { status: 401 });
        }
        if (mode === 'sseError') {
          return new Response(
            `data: {"error":{"message":"Denied for ${secretKey}"}}\n\n`,
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          );
        }
        return new Response('data: {"choices":[{"delta":{"content":"Halv"}}]}\n\n', {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as typeof fetch,
      logLevel: 'silent',
      rateLimiter: new LoginRateLimiter(10, 60_000),
    });

    const cookie = await loginCookie(app);
    const sendChat = () =>
      app.inject({
        method: 'POST',
        url: '/api/ai/chat',
        headers: { cookie },
        payload: {
          providerId: 'gemini',
          model: 'gemini-2.5-flash',
          mode: 'ask',
          scope: 'document',
          prompt: 'Hej',
          documentText: 'Text',
        },
      });

    mode = 'http401';
    const res401 = await sendChat();
    expect(res401.statusCode).toBe(200);
    expect(res401.body).not.toContain(secretKey);
    expect(res401.body).toContain('"errorCode":"ai_stream_error"');
    expect(res401.body).toContain('"error":"Autentisering mot AI-leverantören misslyckades (HTTP 401)');

    mode = 'sseError';
    const resSseErr = await sendChat();
    expect(resSseErr.statusCode).toBe(200);
    expect(resSseErr.body).not.toContain(secretKey);
    expect(resSseErr.body).toContain('"error":');

    mode = 'prematureEof';
    const resEof = await sendChat();
    expect(resEof.statusCode).toBe(200);
    expect(resEof.body).toContain('"delta":"Halv"');
    expect(resEof.body).toContain('"error":');
    expect(resEof.body).not.toContain('"done":true');

    await app.close();
  });
});
