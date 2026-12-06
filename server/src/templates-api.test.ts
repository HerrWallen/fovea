import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { SESSION_COOKIE_NAME } from './auth.js';
import { loadConfig } from './config.js';

const password = 'templates-fixture-password';
const auth = {
  username: 'test',
  passwordHash: bcrypt.hashSync(password, 4),
  sessionSecret: 'templates-fixture-secret-at-least-32-characters',
  cookieSecure: true,
};

const env = {
  AUTH_USERNAME: auth.username,
  AUTH_PASSWORD_HASH: auth.passwordHash,
  SESSION_SECRET: auth.sessionSecret,
};

describe('Node templates API', () => {
  let scratch: string;
  let root: string;
  let app: FastifyInstance | undefined;

  beforeEach(async () => {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'fovea-templates-'));
    root = await fs.realpath(path.join(scratch));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await fs.rm(scratch, { recursive: true, force: true });
  });

  async function connect(templatesDir?: string) {
    const server = await buildApp({ rootRealPath: root, auth, templatesDir, logLevel: 'silent' });
    app = server;
    const login = await server.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: auth.username, password },
    });
    const cookies = { [SESSION_COOKIE_NAME]: login.cookies[0].value };
    return {
      async index() {
        const response = await server.inject({ method: 'GET', url: '/api/index', cookies });
        expect(response.statusCode).toBe(200);
        return response.json();
      },
      create(name: string, content: string) {
        return server.inject({
          method: 'POST', url: '/api/file', cookies, payload: { name, content },
        });
      },
    };
  }

  it.each(['.templates', '../x', 'safe/.hidden', '/absolute', 'C:\\bad'])(
    'rejects the directory %s in config and app construction',
    async (templatesDir) => {
      expect(() => loadConfig({ ...env, TEMPLATES_DIR: templatesDir })).toThrow(/TEMPLATES_DIR/);
      await expect(buildApp({ rootRealPath: root, auth, templatesDir, logLevel: 'silent' }))
        .rejects.toThrow(/TEMPLATES_DIR/);
    },
  );

  it('accepts a nested relative directory and defaults to automatic detection', () => {
    expect(loadConfig(env).templatesDir).toBe('');
    expect(loadConfig({ ...env, TEMPLATES_DIR: '  Notes/My templates/ ' }).templatesDir)
      .toBe('Notes/My templates');
  });

  it('detects a directory on each index read and never uses the entire root for a blank value', async () => {
    const api = await connect(' ');
    await fs.writeFile(path.join(root, 'Root note.md'), 'root');
    await fs.mkdir(path.join(root, 'Nested/templates'), { recursive: true });
    expect(await api.index()).toMatchObject({
      templatesDir: '', templatesDirStatus: 'none', files: ['Root note.md'],
    });
    await fs.mkdir(path.join(root, 'TeMpLaTeS/Möten'), { recursive: true });
    await fs.writeFile(path.join(root, 'TeMpLaTeS/Möten/Vecka.md'), '# Meeting');
    expect(await api.index()).toMatchObject({
      templatesDir: 'TeMpLaTeS',
      templatesDirStatus: 'autodetected',
      files: ['Root note.md', 'TeMpLaTeS/Möten/Vecka.md'],
    });
    await fs.rm(path.join(root, 'TeMpLaTeS'), { recursive: true });
    expect(await api.index()).toMatchObject({ templatesDir: '', templatesDirStatus: 'none' });
  });

  it('prefers Templates, then templates, then a deterministic spelling among mixed-case variants', async () => {
    const api = await connect();
    await fs.mkdir(path.join(root, 'tEMPLATES'));
    // A case-insensitive volume cannot contain all spellings simultaneously.
    await fs.mkdir(path.join(root, 'TEMPLATES'), { recursive: true });
    const entries = await fs.readdir(root);
    expect((await api.index()).templatesDir).toBe(entries.sort()[0]);
    if (entries.length === 2) {
      await fs.mkdir(path.join(root, 'templates'));
      expect((await api.index()).templatesDir).toBe('templates');
      await fs.mkdir(path.join(root, 'Templates'));
      expect((await api.index()).templatesDir).toBe('Templates');
    } else {
      await fs.rename(path.join(root, 'tEMPLATES'), path.join(root, 'Templates'));
      expect((await api.index()).templatesDir).toBe('Templates');
    }
  });

  it('reports a missing explicit folder even with Templates present and recovers when it appears', async () => {
    const api = await connect('Möten/Mina mallar/');
    await fs.mkdir(path.join(root, 'Templates'));
    await fs.mkdir(path.join(root, 'Möten'));
    await fs.writeFile(path.join(root, 'Möten/Mina mallar'), 'not a directory');
    expect(await api.index()).toMatchObject({
      templatesDir: 'Möten/Mina mallar', templatesDirStatus: 'missing',
    });
    await fs.unlink(path.join(root, 'Möten/Mina mallar'));
    await fs.mkdir(path.join(root, 'Möten/Mina mallar'));
    expect(await api.index()).toMatchObject({
      templatesDir: 'Möten/Mina mallar', templatesDirStatus: 'configured',
    });
  });

  it('uses the index spelling of an explicitly configured folder on case-insensitive volumes', async () => {
    await fs.mkdir(path.join(root, 'Templates'));
    await fs.writeFile(path.join(root, 'Templates/sample.md'), 'sample');
    const caseInsensitive = await fs.stat(path.join(root, 'templates')).then(() => true, () => false);
    const api = await connect('templates');
    expect(await api.index()).toMatchObject({
      templatesDir: caseInsensitive ? 'Templates' : 'templates',
      templatesDirStatus: caseInsensitive ? 'configured' : 'missing',
      files: ['Templates/sample.md'],
    });
  });

  it('writes the full content in POST and preserves it when concurrent creates collide', async () => {
    const api = await connect();
    const content = '\uFEFF---\r\ntitle: Teammöte\r\n---\r\n# Agenda\r\n';
    const responses = await Promise.all([api.create('Teammöte', content), api.create('Teammöte', content)]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
    expect(responses.find((response) => response.statusCode === 201)?.json()).toMatchObject({ content });
    expect(await fs.readFile(path.join(root, 'Teammöte.md'), 'utf8')).toBe(content);
    expect(await fs.readdir(root)).toEqual(['Teammöte.md']);
  });
});
