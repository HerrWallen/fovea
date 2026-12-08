import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FsService } from './fs-service.js';

describe('Windows-safe filename and folder validation', () => {
  let tmpDir: string;
  let svc: FsService;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fovea-win-names-'));
    svc = new FsService(await fs.realpath(tmpDir));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const invalidNames = [
    'C:evil.md',
    'note:stream.md',
    'bad<name>.md',
    'bad"quote.md',
    'bad|pipe.md',
    'bad?mark.md',
    'bad*star.md',
    'ctrl\x07char.md',
    'CON',
    'con.md',
    'NUL',
    'aux.md',
    'COM1',
    'lpt9.md',
    'trailing.',
    'trailing ',
    'trailing..md',
  ];

  it('rejects Windows-invalid names when creating files and folders', async () => {
    for (const bad of invalidNames) {
      await expect(svc.createFile('', bad, '# test')).rejects.toMatchObject({
        statusCode: 400,
        code: 'invalid_filename',
      });
      await expect(svc.createFolder('', bad)).rejects.toMatchObject({
        statusCode: 400,
        code: 'invalid_folder_name',
      });
    }
    await expect(svc.createFile('', 'trailing .md', '# test')).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_filename',
    });
  });

  it('rejects Windows-invalid names when renaming files', async () => {
    const created = await svc.createFile('', 'ok.md', '# hello');
    for (const bad of ['CON.md', 'NUL', 'bad:stream.md', 'trailing.', 'trailing ']) {
      await expect(svc.renameFile(created.path, bad)).rejects.toMatchObject({
        statusCode: 400,
        code: 'invalid_filename',
      });
    }
  });

  it('rejects Windows-invalid names when creating Excalidraw sketches and Kanban boards', async () => {
    await expect(svc.createExcalidraw('', { name: 'CON' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_filename',
    });
    for (const badBoard of ['CON', 'Tavla: Q1', 'Board.']) {
      await expect(
        svc.createOrConvertKanbanBoard(badBoard, true, 'attachments', 'sv'),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'invalid_folder_name',
      });
    }
  });
});
