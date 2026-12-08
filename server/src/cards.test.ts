import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { SESSION_COOKIE_NAME } from './auth.js';
import { firstLocalImage, MAX_CARDS_FILES, type CardsResponse } from './cards.js';
import { FsService, MAX_TEXT_FILE_BYTES } from './fs-service.js';

const fixture = JSON.parse(await fs.readFile(new URL('./cards.fixture.json', import.meta.url), 'utf8'));
const password = 'cards-test-password';
const auth = {
  username: 'test',
  passwordHash: bcrypt.hashSync(password, 4),
  sessionSecret: 'cards-fixture-secret-at-least-32-characters',
  cookieSecure: true,
};

describe('Cards backend', () => {
  let scratch: string;
  let root: string;
  let service: FsService;
  let app: FastifyInstance | undefined;

  beforeEach(async () => {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'fovea-cards-'));
    await fs.mkdir(path.join(scratch, 'root'));
    root = await fs.realpath(path.join(scratch, 'root'));
    service = new FsService(root);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await fs.rm(scratch, { recursive: true, force: true });
  });

  async function write(relPath: string, content: string | Buffer, mtime?: number) {
    const file = path.join(root, relPath);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    if (mtime !== undefined) await fs.utimes(file, mtime, mtime);
  }

  it('serves the shared Node/Rust API contract behind session authentication', async () => {
    for (const folder of fixture.folders) await fs.mkdir(path.join(root, folder), { recursive: true });
    for (const file of fixture.files) await write(file.path, file.content, file.mtime);
    app = await buildApp({ rootRealPath: root, auth, logLevel: 'silent' });

    expect((await app.inject('/api/cards?path=Projekt')).statusCode).toBe(401);
    const login = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: auth.username, password },
    });
    const cookies = { [SESSION_COOKIE_NAME]: login.cookies[0].value };
    const get = (query: string) => app!.inject({ url: '/api/cards' + query, cookies });

    const response = await get('?path=Projekt');
    expect(response.statusCode).toBe(200);
    const actual = response.json<CardsResponse>();
    for (const file of actual.files) {
      const { birthtimeMs } = await fs.stat(path.join(root, file.path), { bigint: true });
      const birthtime = birthtimeMs > 0n ? new Date(Number(birthtimeMs)).toISOString() : undefined;
      expect(file.birthtime).toBe(birthtime);
      if (fixture.response.files.find((expected: { path: string }) => expected.path === file.path)?.created === null) {
        expect(file.created).toBe(birthtime ?? file.mtime);
        Object.assign(file, { created: null });
      }
      delete file.birthtime;
    }
    expect(actual).toEqual(fixture.response);
    const empty = await get('?path=Empty');
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ folderPath: 'Empty', files: [], truncated: false });

    for (const { query, status, code } of fixture.errors) {
      const error = await get(query);
      if (process.platform === 'win32' && code === 'not_a_directory' && query.includes('.md%2F')) {
        expect([400, 404], query).toContain(error.statusCode);
      } else {
        expect(error.statusCode, query).toBe(status);
        expect(error.json(), query).toMatchObject({ errorCode: code });
      }
    }
  });

  it('creates a targeted inbox draft only in an existing eligible folder', async () => {
    for (const dir of ['Notes/Sub', '.trash', 'Notes/.hidden', 'attachments/Sub', 'Templates']) {
      await fs.mkdir(path.join(root, dir), { recursive: true });
    }
    await write('Notes/not-a-dir.md', '# File');
    await fs.symlink(path.join(root, 'attachments'), path.join(root, 'asset-alias'));
    await fs.symlink(scratch, path.join(root, 'outside'));
    app = await buildApp({ rootRealPath: root, auth, inboxDir: 'Inbox', logLevel: 'silent' });
    const login = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: auth.username, password },
    });
    const cookies = { [SESSION_COOKIE_NAME]: login.cookies[0].value };
    const post = (payload: { content: string; dir?: unknown }) =>
      app!.inject({ method: 'POST', url: '/api/inbox', payload, cookies });

    const empty = await post({ dir: 'Notes/Sub', content: '' });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toMatchObject({ errorCode: 'empty_content' });
    expect(await fs.readdir(path.join(root, 'Notes/Sub'))).toEqual([]);

    const first = await post({ dir: 'Notes/Sub', content: 'Å' });
    expect(first.statusCode).toBe(201);
    const created = first.json<{ path: string; content: string }>();
    expect(created.path).toMatch(/^Notes\/Sub\/[^/]+\.md$/);
    expect(created.content).toBe('Å');
    expect(await fs.readFile(path.join(root, created.path), 'utf8')).toBe('Å');
    expect(await fs.stat(path.join(root, 'Inbox')).catch(() => undefined)).toBeUndefined();

    const cases = [
      ['', 403, 'forbidden_inbox_folder'],
      ['/', 403, 'forbidden_inbox_folder'],
      ['.trash', 403, 'hidden_path'],
      ['Notes/.hidden', 403, 'hidden_path'],
      ['attachments/Sub', 403, 'forbidden_inbox_folder'],
      ['asset-alias/Sub', 403, 'forbidden_inbox_folder'],
      ['Templates', 403, 'forbidden_inbox_folder'],
      ['Notes/../Templates', 403, 'invalid_path'],
      ['outside', 403, 'invalid_path'],
      ['Missing', 404, 'folder_not_found'],
      ['Notes/not-a-dir.md', 400, 'not_a_directory'],
      [null, 400, 'invalid_body'],
    ] as const;
    for (const [dir, status, errorCode] of cases) {
      const result = await post({ dir, content: 'Rejected' });
      expect(result.statusCode, String(dir)).toBe(status);
      expect(result.json(), String(dir)).toMatchObject({ errorCode });
    }
    expect(await fs.readdir(path.join(root, 'attachments/Sub'))).toEqual([]);
    expect(await fs.readdir(path.join(root, 'Templates'))).toEqual([]);
    expect(await fs.stat(path.join(root, 'Missing')).catch(() => undefined)).toBeUndefined();

    const defaultInbox = await post({ content: 'Inbox draft' });
    expect(defaultInbox.statusCode).toBe(201);
    expect(defaultInbox.json().path).toMatch(/^Inbox\/[^/]+\.md$/);
  });

  it('preserves the Cards bookmark through both login redirects', async () => {
    app = await buildApp({ rootRealPath: root, auth, logLevel: 'silent' });
    const query = '?cards=%C3%85%20%26%2FNoter';
    const entry = await app.inject('/' + query + '&ignored=1');
    expect(entry.statusCode).toBe(302);
    expect(entry.headers.location).toBe('/login' + query);
    const login = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: auth.username, password },
    });
    const loggedIn = await app.inject({
      url: '/login' + query, cookies: { [SESSION_COOKIE_NAME]: login.cookies[0].value },
    });
    expect(loggedIn.statusCode).toBe(302);
    expect(loggedIn.headers.location).toBe('/' + query);
  });

  it('rejects canonical paths outside the root and aliases of protected directories', async () => {
    await write('Notes/Good.md', '# Good');
    await write('Notes/Sub/HiddenByDepth.md', '# Nested');
    await write('Notes/.Hidden.md', '# Hidden');
    await write('Notes/.secrets/Secret.md', '# Secret');
    await write('AssetStore/Sub/Asset.md', '# Asset');
    await write('TemplateStore/Sub/Template.md', '# Template');
    await write('.trash/Deleted.md', '# Deleted');
    await fs.writeFile(path.join(scratch, 'Outside.md'), '# Outside');

    const links = {
      LinkedAssets: 'AssetStore',
      LinkedTemplates: 'TemplateStore',
      RootAlias: '',
      HiddenAlias: 'Notes/.secrets',
      TrashAlias: '.trash',
      'Notes/Outside.md': '../Outside.md',
      'Notes/NestedAlias.md': 'Notes/Sub/HiddenByDepth.md',
      'Notes/HiddenAlias.md': 'Notes/.Hidden.md',
      'Notes/GoodAlias.md': 'Notes/Good.md',
      Outside: '..',
    };
    for (const [link, target] of Object.entries(links)) {
      await fs.symlink(path.join(root, target), path.join(root, link));
    }
    for (const dir of ['LinkedAssets/Sub', 'AssetStore/Sub', 'LinkedTemplates/Sub', 'TemplateStore/Sub', 'RootAlias']) {
      await expect(service.getCards(dir, 'LinkedAssets', 'LinkedTemplates'))
        .rejects.toMatchObject({ statusCode: 403, code: 'forbidden_cards_folder' });
    }
    for (const dir of ['HiddenAlias', 'TrashAlias']) {
      await expect(service.getCards(dir)).rejects.toMatchObject({ statusCode: 403, code: 'hidden_path' });
    }
    await expect(service.getCards('Outside')).rejects.toMatchObject({ statusCode: 403, code: 'invalid_path' });
    const { files } = await service.getCards('Notes');
    expect(files.map(({ name }) => name).sort()).toEqual(['Good.md', 'GoodAlias.md']);
  });

  it('keeps bounded metadata for empty, invalid UTF-8, malformed YAML and oversized files', async () => {
    await write('Notes/A\u030A.MD', '');
    await write('Notes/invalid.md', Buffer.concat([Buffer.from('# Invalid '), Buffer.from([255])]));
    await write('Notes/oversized.md', '# Oversized title');
    await fs.truncate(path.join(root, 'Notes/oversized.md'), MAX_TEXT_FILE_BYTES + 1);
    await write('Notes/archived-big.md', '---\narchived: true\n---\n');
    await fs.truncate(path.join(root, 'Notes/archived-big.md'), MAX_TEXT_FILE_BYTES + 1);
    await write('Notes/at-limit.md', '# At the limit\n');
    await fs.truncate(path.join(root, 'Notes/at-limit.md'), MAX_TEXT_FILE_BYTES);
    await write('Notes/invalid-yaml.md', '---\narchived: true\ntags: [bad\n---\nPlain body');
    await write('Notes/Long.md', '😀'.repeat(1201) + '\n# Late heading\n![[late.png]]');
    await write('Notes/Lines.md', Array.from({ length: 25 }, (_, i) => String(i)).join('\n'));
    const { files } = await service.getCards('Notes');
    const card = (name: string) => files.find((file) => file.name === name);

    expect(card('A\u030A.MD')).toMatchObject({ title: 'Å', excerpt: '', wordCount: 0 });
    for (const name of ['invalid', 'oversized']) {
      expect(card(name + '.md')).toMatchObject({ title: name, excerpt: '', wordCount: 0 });
    }
    expect(card('archived-big.md')).toBeUndefined();
    expect(card('at-limit.md')).toMatchObject({ title: 'At the limit' });
    expect(card('invalid-yaml.md')).toMatchObject({ title: 'invalid-yaml', tags: [], excerpt: 'Plain body' });
    expect(card('Long.md')).toMatchObject({ title: 'Late heading', excerpt: '😀'.repeat(1200), firstImage: 'late.png' });
    expect(card('Lines.md')?.excerpt.split('\n')).toEqual(Array.from({ length: 15 }, (_, i) => String(i)));
  });

  it('caps the number of files read and breaks mtime ties in natural path order', async () => {
    await fs.mkdir(path.join(root, 'Notes'));
    for (let i = MAX_CARDS_FILES + 1; i > 0; i--) {
      await write(`Notes/Note ${i}.md`, '', i === MAX_CARDS_FILES + 1 ? 1700000100 : 1700000000);
    }
    const result = await service.getCards('Notes');
    expect(result.truncated).toBe(true);
    expect(result.files).toHaveLength(MAX_CARDS_FILES);
    expect(result.files.slice(0, 3).map(({ name }) => name)).toEqual([
      `Note ${MAX_CARDS_FILES + 1}.md`, 'Note 1.md', 'Note 2.md',
    ]);
    expect(result.files.at(-1)?.name).toBe(`Note ${MAX_CARDS_FILES - 1}.md`);
  }, 15_000);
});

describe('first local image', () => {
  it.each(fixture.images)('extracts $target from Markdown and Obsidian syntax', ({ body, target }) => {
    expect(firstLocalImage(body)).toBe(target ?? undefined);
  });
});
