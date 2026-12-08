import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countWords } from '../../web/src/lib/editor-stats.js';
import { buildApp } from './app.js';
import { SESSION_COOKIE_NAME } from './auth.js';
import { FsService, MAX_TEXT_FILE_BYTES } from './fs-service.js';
import { MAX_TIMELINE_FILES } from './timeline.js';

describe('Timeline backend', () => {
  let scratch: string;
  let root: string;
  let service: FsService;
  let app: FastifyInstance | undefined;

  beforeEach(async () => {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'fovea-timeline-'));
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

  it('uses the editor word count and bounds excerpts without splitting Unicode characters', async () => {
    const body = [
      '   ````md',
      '# In a backtick fence',
      '```',
      '# Still in the fence',
      '````',
      '~~~',
      '# In a tilde fence',
      '~~~ not a closing fence',
      '# Still in the fence',
      '~~~~',
      '## A second-level heading',
      '# A proper heading ###',
      'ord\u0085ord\uFEFFord\u00A0ord',
      '14',
      '15',
      '# Beyond the excerpt',
    ].join('\n');
    await write('Notes/Lines.md', body);
    await write('Notes/Long.md', '😀'.repeat(1201) + '\n# After the long line');
    const { files } = await service.getTimeline('Notes');
    expect(files.find((file) => file.name === 'Lines.md')).toMatchObject({
      title: 'A proper heading',
      wordCount: countWords(body),
      excerpt: body.split('\n').slice(0, 15).join('\n'),
    });
    expect(files.find((file) => file.name === 'Long.md')).toMatchObject({
      title: 'After the long line', excerpt: '😀'.repeat(1200),
    });
  });

  it('returns cards for empty, oversized and invalid UTF-8 documents', async () => {
    await write('Notes/A\u030A.MD', '');
    await write('Notes/Big.md', '# A title past the size limit');
    await fs.truncate(path.join(root, 'Notes/Big.md'), MAX_TEXT_FILE_BYTES + 1);
    await write('Notes/Exact.md', '# At the limit\n');
    await fs.truncate(path.join(root, 'Notes/Exact.md'), MAX_TEXT_FILE_BYTES);
    await write('Notes/Invalid.md', Buffer.concat([Buffer.from('# Invalid '), Buffer.from([0xff])]));
    await write('Notes/Bom.md', '\uFEFF---\r\ntags: notes\r\n---\r\n# Title\r\nBody');
    const { files } = await service.getTimeline('Notes');
    expect(files).toHaveLength(5);
    expect(files).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Å', tags: [], wordCount: 0, excerpt: '' }),
      expect.objectContaining({ title: 'Big', tags: [], wordCount: 0, excerpt: '' }),
      expect.objectContaining({ title: 'At the limit' }),
      expect.objectContaining({ title: 'Invalid �', wordCount: 3, excerpt: '# Invalid �' }),
      expect.objectContaining({ title: 'Title', tags: ['notes'], wordCount: 3, excerpt: '# Title\nBody' }),
    ]));
  });

  it('checks both paths for hidden and protected entries and terminates symlink cycles', async () => {
    await write('Project/Sub/Good.md', '# Good');
    await write('Project/.private/Hidden.md', '# Hidden');
    await write('Project/.hidden.md', '# Hidden file');
    await write('Project/Draw.excalidraw.md', '# Drawing');
    await write('Project/Read.txt', '# Text');
    await write('Project/AssetTarget/Asset.md', '# Asset');
    await write('Project/TemplateTarget/Template.md', '# Template');
    await write('Detached/Good.md', '# Good');
    await fs.writeFile(path.join(scratch, 'Outside.md'), '# Outside');

    const links = {
      'Project/Cycle': 'Project',
      'Project/Sub/Cycle': 'Project',
      'Project/SubAlias': 'Project/Sub',
      'Project/Root': '',
      'Project/Hidden': 'Project/.private',
      'Project/Hidden.md': 'Project/.hidden.md',
      'Project/HiddenFile.md': 'Project/.private/Hidden.md',
      'Project/MaskedDrawing.md': 'Project/Draw.excalidraw.md',
      'Project/MaskedText.md': 'Project/Read.txt',
      'Project/AssetLink.md': 'Project/AssetTarget/Asset.md',
      'Project/TemplateLink.md': 'Project/TemplateTarget/Template.md',
      'Project/Assets': 'Project/AssetTarget',
      'Project/NotesTemplates': 'Project/TemplateTarget',
      'Project/Broken.md': 'nothing',
      'Project/Outside.md': '../Outside.md',
      'Project/Outside': '..',
      Alias: 'Detached',
      'Project/Good link.md': 'Project/Sub/Good.md',
    };
    for (const [link, target] of Object.entries(links)) {
      await fs.symlink(path.resolve(root, target), path.join(root, link));
    }
    const getTimeline = (folder: string) => service.getTimeline(folder, 'Project/Assets', 'Project/NotesTemplates');
    const response = await getTimeline('Project');
    expect(response.files.map((file) => file.path).sort()).toEqual(['Project/Good link.md', 'Project/Sub/Good.md']);
    expect(await getTimeline('Alias')).toMatchObject({
      folderPath: 'Alias', files: [{ path: 'Alias/Good.md', relativeDir: '', title: 'Good' }],
    });
    for (const folder of ['Project/Assets', 'Project/AssetTarget', 'Project/NotesTemplates', 'Project/TemplateTarget', 'Project/Root']) {
      await expect(getTimeline(folder)).rejects.toMatchObject({ statusCode: 403, code: 'forbidden_timeline_folder' });
    }
    await expect(getTimeline('Project/Hidden')).rejects.toMatchObject({ statusCode: 403, code: 'hidden_path' });
    await expect(getTimeline('Project/Outside')).rejects.toMatchObject({ statusCode: 403, code: 'invalid_path' });
  });

  it('skips aliases into the autodetected template directory and keeps ordinary folders when config is missing', async () => {
    await write('Templates/Note.md', '# Template');
    await fs.mkdir(path.join(root, 'Project'));
    await fs.symlink(path.join(root, 'Templates'), path.join(root, 'Project/Link'));
    expect(await service.getTimeline('Project')).toEqual({ folderPath: 'Project', files: [], truncated: false });
    expect((await service.getTimeline('Project', 'attachments', 'Missing')).files).toMatchObject([
      { path: 'Project/Link/Note.md', title: 'Template' },
    ]);
  });

  it('sorts by newest mtime then natural path before applying the 2000-file limit', async () => {
    await fs.mkdir(path.join(root, 'Notes'));
    for (let index = MAX_TIMELINE_FILES + 1; index > 0; index--) {
      await write(`Notes/Doc ${index}.md`, 'Content', index === MAX_TIMELINE_FILES + 1 ? 1700000001 : 1700000000);
    }
    const result = await service.getTimeline('Notes');
    expect(result.truncated).toBe(true);
    expect(result.files).toHaveLength(MAX_TIMELINE_FILES);
    expect(result.files.slice(0, 3).map((file) => file.name)).toEqual([
      `Doc ${MAX_TIMELINE_FILES + 1}.md`, 'Doc 1.md', 'Doc 2.md',
    ]);
    expect(result.files.at(-1)?.name).toBe(`Doc ${MAX_TIMELINE_FILES - 1}.md`);
  }, 15000);

  it('serves the shared Node/Rust API contract behind session authentication', async () => {
    const fixture = JSON.parse(await fs.readFile(new URL('./timeline.fixture.json', import.meta.url), 'utf8'));
    for (const folder of fixture.folders) await fs.mkdir(path.join(root, folder));
    for (const file of fixture.files) await write(file.path, file.content, file.mtime);

    const password = 'timeline-test-password';
    const auth = {
      username: 'test',
      passwordHash: bcrypt.hashSync(password, 4),
      sessionSecret: 'timeline-fixture-secret-at-least-32-characters',
      cookieSecure: true,
    };
    app = await buildApp({ rootRealPath: root, auth, logLevel: 'silent' });
    const unauthenticated = await app.inject('/api/timeline?path=Projekt');
    expect(unauthenticated.statusCode).toBe(401);
    const login = await app.inject({
      method: 'POST', url: '/api/auth/login', payload: { username: auth.username, password },
    });
    const cookies = { [SESSION_COOKIE_NAME]: login.cookies[0].value };
    const get = (query: string) => app!.inject({ url: '/api/timeline' + query, cookies });

    const response = await get('?path=Projekt');
    expect(response.statusCode).toBe(200);
    const actual = response.json();
    for (const file of actual.files) {
      const expectedBirthtime = (await fs.stat(path.join(root, file.path), { bigint: true })).birthtimeMs;
      if (expectedBirthtime > 0n) {
        expect(file.birthtime).toBe(new Date(Number(expectedBirthtime)).toISOString());
      } else {
        expect(file).not.toHaveProperty('birthtime');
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
        expect(error.json(), query).toMatchObject({ error: code });
      }
    }
  });
});
