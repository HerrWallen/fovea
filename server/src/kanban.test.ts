import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { FsService, HttpError } from './fs-service.js';
import {
  parseCardFrontmatter,
  parseKanbanBoardFile,
  patchCardFrontmatter,
  resolveKanbanCardRef,
  updateKanbanBoardFile,
} from './kanban.js';
import {
  buildCardRelationsMap,
  mergeColumnOrderDelta,
  organizeBoardColumns,
  wouldCreateBlockedByCycle,
  wouldCreateParentCycle,
} from '../../web/src/lib/kanban.js';
import {
  applyBoardDeactivated,
  createEmptyTabsState,
  filterPersistedSnapshot,
  openBoardInTab,
  openFileInActiveTab,
  serializeTabsState,
} from '../../web/src/lib/tabs.js';

it.each([
  ['låg', 'low'], ['normal', 'normal'], ['hög', 'high'], ['brådskande', 'urgent'],
])('reads %s and %s and writes English only when priority changes', (legacy, english) => {
  const original = `---\npriority: ${legacy}\n---\nBody`;
  expect(parseCardFrontmatter(original).metadata.priority).toBe(legacy);
  expect(parseCardFrontmatter(original.replace(legacy, english)).metadata.priority).toBe(legacy);
  expect(patchCardFrontmatter(original, { status: 'New' }).content).toContain(`priority: ${legacy}\n`);
  expect(patchCardFrontmatter(original, { priority: legacy }).content).toContain(`priority: ${english}\n`);
});

describe('kanban YAML core & backend integration', () => {
  let rootDir: string;
  let fsService: FsService;

  beforeEach(async () => {
    const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'simp-md-kanban-'));
    rootDir = await fs.realpath(rawTmp);
    fsService = new FsService(rootDir);
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  it('losslessly patches frontmatter while preserving Obsidian fields, comments, BOM and CRLF', () => {
    const raw =
      '\uFEFF---\r\n' +
      '# Top comment\r\n' +
      'aliases: [Alias Ett, Alias Två]\r\n' +
      'status: Obearbetad\r\n' +
      'obsidian_nested:\r\n' +
      '  flag: true\r\n' +
      '  items:\r\n' +
      '    - ett\r\n' +
      '    - två\r\n' +
      '# Mid comment\r\n' +
      'tags:\r\n' +
      '  - gammal\r\n' +
      '---\r\n' +
      '# Brödtext\r\n\r\nBevaras exakt.\r\n';

    const patched = patchCardFrontmatter(raw, {
      status: 'Pågår: test #1',
      priority: 'hög',
      parent: 'Förälder.md',
      blocked_by: ['Kort A', '[[Kort B]]'],
      archived: true,
    });

    expect(patched.content.startsWith('\uFEFF---\r\n')).toBe(true);
    expect(patched.content.includes('# Top comment\r\n')).toBe(true);
    expect(patched.content.includes('aliases: [Alias Ett, Alias Två]\r\n')).toBe(true);
    expect(patched.content.includes('  flag: true\r\n')).toBe(true);
    expect(patched.content.includes('# Mid comment\r\n')).toBe(true);
    expect(patched.content.endsWith('# Brödtext\r\n\r\nBevaras exakt.\r\n')).toBe(true);
    expect(patched.metadata).toEqual({
      status: 'Pågår: test #1',
      priority: 'hög',
      tags: ['gammal'],
      parent: 'Förälder',
      blocked_by: ['Kort A', 'Kort B'],
      archived: true,
    });
    // Ensure wikilinks written quoted as Obsidian expects
    expect(patched.content).toContain('parent: "[[Förälder]]"');
    expect(patched.content).toContain('  - "[[Kort A]]"');
    expect(patched.content).toContain('  - "[[Kort B]]"');

    // Clearing fields leaves unknown fields intact
    const cleared = patchCardFrontmatter(patched.content, {
      status: null,
      parent: null,
      blocked_by: [],
      archived: false,
    });
    expect(cleared.content).toContain('aliases: [Alias Ett, Alias Två]');
    expect(cleared.metadata.status).toBeNull();
    expect(cleared.metadata.parent).toBeNull();
    expect(cleared.metadata.blocked_by).toEqual([]);
    expect(cleared.metadata.archived).toBe(false);
  });

  it('rejects duplicate YAML keys and broken frontmatter per card without crashing', () => {
    const dup = '---\nstatus: Ny\nstatus: Pågår\n---\nText';
    const parsedDup = parseCardFrontmatter(dup);
    expect(parsedDup.yamlError).toBeTruthy();
    expect(() => patchCardFrontmatter(dup, { status: 'Färdig' })).toThrow();

    const unclosed = '---\nstatus: Ny\nText without closing';
    const parsedUnclosed = parseCardFrontmatter(unclosed);
    expect(parsedUnclosed.yamlError).toBeTruthy();

    // Tolerant scalar/list/archived reading
    const tolerant = parseCardFrontmatter(
      '---\nstatus: ""\nblocked_by: "[[Ett]]"\narchived: "true"\ntags: "#idé"\n---\nHej',
    );
    expect(tolerant.yamlError).toBeNull();
    expect(tolerant.metadata.status).toBeNull();
    expect(tolerant.metadata.blocked_by).toEqual(['Ett']);
    expect(tolerant.metadata.archived).toBe(true);
    expect(tolerant.metadata.tags).toEqual(['idé']);
  });

  it('resolves relations using NFC exact match then unique case-insensitive match', () => {
    const nfdName = 'Räksmörgås.md'.normalize('NFD');
    const files = [nfdName, 'Kort A.md', 'Kort B.md'];
    expect(resolveKanbanCardRef('[[räksmörgås]]', files).resolvedName).toBe(nfdName);
    expect(resolveKanbanCardRef('Kort A.md', files).resolvedName).toBe('Kort A.md');
    expect(resolveKanbanCardRef('kort a', files).resolvedName).toBe('Kort A.md');

    const ambiguousFiles = ['Alpha.md', 'alpha.md'];
    const amb = resolveKanbanCardRef('ALPHA', ambiguousFiles);
    expect(amb.resolvedName).toBeNull();
    expect(amb.ambiguous).toBe(true);
  });

  it('preserves unknown fields in .kanban.md and never strips missing order names on read', () => {
    const rawBoard = [
      '---',
      'version: 1',
      'wip_limits:',
      '  Pågår: 3',
      'columns:',
      '  - name: Obearbetad',
      '    done: false',
      '  - name: Färdig',
      '    done: true',
      'order:',
      '  Obearbetad:',
      '    - Saknas.md',
      '---',
      'Anteckningar om brädan',
    ].join('\n');

    const parsed = parseKanbanBoardFile(rawBoard);
    expect(parsed.boardError).toBeNull();
    expect(parsed.order.Obearbetad).toEqual(['Saknas.md']);

    const updated = updateKanbanBoardFile(rawBoard, parsed.columns, {
      Obearbetad: ['Ny.md', 'Saknas.md'],
    });
    expect(updated).toContain('wip_limits:');
    expect(updated).toContain('Pågår: 3');
    expect(updated).toContain('Anteckningar om brädan');
  });

  it('enforces hidden-file security, blocked dirs, and empty folder protection', async () => {
    await fs.mkdir(path.join(rootDir, 'attachments'));
    await fs.mkdir(path.join(rootDir, 'attachments', 'sub'));

    // Root, hidden, traversal, and ASSETS_DIR are rejected
    await expect(fsService.createOrConvertKanbanBoard('', false, 'attachments')).rejects.toThrow(
      HttpError,
    );
    await expect(
      fsService.createOrConvertKanbanBoard('.trash', false, 'attachments'),
    ).rejects.toThrow(HttpError);
    await expect(
      fsService.createOrConvertKanbanBoard('attachments', false, 'attachments'),
    ).rejects.toThrow(HttpError);
    await expect(
      fsService.createOrConvertKanbanBoard('attachments/sub', false, 'attachments'),
    ).rejects.toThrow(HttpError);

    const created = await fsService.createOrConvertKanbanBoard('Projekt', true, 'attachments');
    expect(created.columns.map(({ name, done }) => [name, done])).toEqual([
      ['Unprocessed', false],
      ['New', false],
      ['In progress', false],
      ['Done', true],
    ]);

    // .kanban.md stays completely hidden from regular endpoints & search/index
    await expect(fsService.readFile('Projekt/.kanban.md')).rejects.toMatchObject({
      statusCode: 403,
    });
    const idx = await fsService.listIndex('', 'attachments');
    expect(idx.kanbanDirs).toEqual(['Projekt']);
    expect(idx.files).toEqual([]);
    const tree = await fsService.listDirectory('', 'attachments');
    expect(tree.entries.find((e) => e.path === 'Projekt')?.isKanban).toBe(true);

    // Kanban folder cannot be deleted as an empty folder before deactivation
    await expect(fsService.deleteEmptyFolder('Projekt')).rejects.toMatchObject({
      statusCode: 409,
      code: 'kanban_folder',
    });

    await fsService.deactivateKanbanBoard('Projekt', 'attachments');
    const reactivated = await fsService.createOrConvertKanbanBoard('Projekt', false, 'attachments', 'sv');
    expect(reactivated.columns.map(({ name, done }) => [name, done])).toEqual([
      ['Obearbetad', false],
      ['Ny', false],
      ['Pågår', false],
      ['Färdig', true],
    ]);
    await fsService.deactivateKanbanBoard('Projekt', 'attachments');
    await fsService.deleteEmptyFolder('Projekt');
  });

  it('converts existing folders without modifying .md files, handles rename/dependents and ETag 409', async () => {
    const ideasDir = path.join(rootDir, 'Ideas');
    await fs.mkdir(ideasDir);
    await fs.mkdir(path.join(ideasDir, 'Undermapp'));
    const untouchedA = '# A\nBody A';
    const withUnknownStatus = '---\nstatus: klar\ncustom: 42\n---\nBody B';
    const cardC =
      '---\nstatus: Pågår\nparent: "[[A]]"\nblocked_by:\n  - "[[A]]"\n---\nBody C';
    await fs.writeFile(path.join(ideasDir, 'A.md'), untouchedA, 'utf8');
    await fs.writeFile(path.join(ideasDir, 'B.md'), withUnknownStatus, 'utf8');
    await fs.writeFile(path.join(ideasDir, 'C.md'), cardC, 'utf8');
    await fs.writeFile(path.join(ideasDir, 'bild.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const board = await fsService.createOrConvertKanbanBoard('Ideas', false, 'attachments');
    expect(board.cards.map((c) => c.name)).toEqual(['A.md', 'B.md', 'C.md']);

    // Existing .md files were NOT modified during conversion
    expect(await fs.readFile(path.join(ideasDir, 'A.md'), 'utf8')).toBe(untouchedA);
    expect(await fs.readFile(path.join(ideasDir, 'B.md'), 'utf8')).toBe(withUnknownStatus);

    // Dependents lookup finds C.md referencing A.md
    const deps = await fsService.getKanbanCardDependents('Ideas/A.md');
    expect(deps).toEqual({ isKanbanCard: true, dependentPaths: ['Ideas/C.md'] });

    // ETag conflict on card metadata returns currentCard
    await expect(
      fsService.updateKanbanCardMetadata({
        path: 'Ideas/A.md',
        expectedEtag: 'stale-etag',
        patch: { status: 'Ny' },
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'conflict' });

    // Put A.md in order and rename A.md -> Alpha.md; C.md refs & .kanban.md order must update!
    const refreshed = await fsService.getKanbanBoard('Ideas', 'attachments');
    await fsService.updateKanbanConfig({
      path: 'Ideas',
      expectedEtag: refreshed.etag,
      order: { Obearbetad: ['A.md'] },
    });

    const renameRes = await fsService.renameFile('Ideas/A.md', 'Alpha');
    expect(renameRes.path).toBe('Ideas/Alpha.md');
    expect(renameRes.kanbanRefUpdates?.updatedRefs).toBe(1);
    expect(renameRes.kanbanRefUpdates?.failedCards).toEqual([]);

    const updatedC = await fs.readFile(path.join(ideasDir, 'C.md'), 'utf8');
    expect(updatedC).toContain('parent: "[[Alpha]]"');
    expect(updatedC).toContain('  - "[[Alpha]]"');

    const afterRenameBoard = await fsService.getKanbanBoard('Ideas', 'attachments');
    expect(afterRenameBoard.order.Obearbetad).toEqual(['Alpha.md']);

    // Column rename rewrites affected card statuses including archived cards
    await fsService.updateKanbanCardMetadata({
      path: 'Ideas/Alpha.md',
      expectedEtag: renameRes.etag,
      patch: { status: 'Ny', archived: true },
    });
    const beforeColRename = await fsService.getKanbanBoard('Ideas', 'attachments');
    const nextCols = beforeColRename.columns.map((c) =>
      c.name === 'Ny' ? { ...c, name: 'Redo' } : c,
    );
    const colRenameRes = await fsService.updateKanbanConfig({
      path: 'Ideas',
      expectedEtag: beforeColRename.etag,
      columns: nextCols,
      renameColumns: [{ from: 'Ny', to: 'Redo' }],
    });
    expect(colRenameRes.updatedCards).toEqual(['Ideas/Alpha.md']);

    // Deactivate removes .kanban.md while leaving all .md cards intact
    await fsService.deactivateKanbanBoard('Ideas', 'attachments');
    await expect(fs.stat(path.join(ideasDir, '.kanban.md'))).rejects.toThrow();
    expect(await fs.readFile(path.join(ideasDir, 'Alpha.md'), 'utf8')).toContain('status: Redo');
  });

  it('computes frontend relations, cycles, done progress & oldest-first sorting correctly', () => {
    const board: Parameters<typeof organizeBoardColumns>[0] = {
      folderPath: 'Tavla',
      etag: 'e1',
      version: 1,
      columns: [
        { name: 'Obearbetad', done: false },
        { name: 'Pågår', done: false },
        { name: 'Färdig', done: true },
      ],
      order: { Obearbetad: ['Listed.md'] },
      boardError: null,
      cards: [
        {
          path: 'Tavla/UnlistedNew.md',
          name: 'UnlistedNew.md',
          title: 'UnlistedNew',
          etag: '1',
          mtime: '2026-12-02T12:00:00Z',
          birthtime: '2026-12-02T12:00:00Z',
          size: 10,
          metadata: { status: null, priority: null, tags: [], parent: null, blocked_by: [], archived: false },
          body: '',
          content: '',
          yamlError: null,
          readOnly: false,
          encodingWarning: false,
        },
        {
          path: 'Tavla/Listed.md',
          name: 'Listed.md',
          title: 'Listed',
          etag: '2',
          mtime: '2026-12-02T15:00:00Z',
          birthtime: '2026-12-02T15:00:00Z',
          size: 10,
          metadata: { status: 'Obearbetad', priority: 'brådskande', tags: ['viktig'], parent: null, blocked_by: ['ChildArchivedUnfinished'], archived: false },
          body: '',
          content: '',
          yamlError: null,
          readOnly: false,
          encodingWarning: false,
        },
        {
          path: 'Tavla/UnlistedOld.md',
          name: 'UnlistedOld.md',
          title: 'UnlistedOld',
          etag: '3',
          mtime: '2026-12-01T08:00:00Z',
          birthtime: '2026-12-01T08:00:00Z',
          size: 10,
          metadata: { status: 'klar', priority: null, tags: [], parent: null, blocked_by: [], archived: false },
          body: '',
          content: '',
          yamlError: null,
          readOnly: false,
          encodingWarning: false,
        },
        {
          path: 'Tavla/ChildArchivedUnfinished.md',
          name: 'ChildArchivedUnfinished.md',
          title: 'ChildArchivedUnfinished',
          etag: '4',
          mtime: '2026-12-02T09:00:00Z',
          birthtime: '2026-12-02T09:00:00Z',
          size: 10,
          metadata: { status: 'Pågår', priority: null, tags: [], parent: 'Listed', blocked_by: [], archived: true },
          body: '',
          content: '',
          yamlError: null,
          readOnly: false,
          encodingWarning: false,
        },
        {
          path: 'Tavla/ChildDone.md',
          name: 'ChildDone.md',
          title: 'ChildDone',
          etag: '5',
          mtime: '2026-12-02T10:00:00Z',
          birthtime: '2026-12-02T10:00:00Z',
          size: 10,
          metadata: { status: 'Färdig', priority: null, tags: [], parent: 'Listed', blocked_by: [], archived: false },
          body: '',
          content: '',
          yamlError: null,
          readOnly: false,
          encodingWarning: false,
        },
      ],
    };

    const organized = organizeBoardColumns(board);
    expect(organized.byColumn.Obearbetad.map((c) => c.name)).toEqual(['Listed.md', 'UnlistedNew.md']);
    expect(organized.unknownCards.map((c) => c.name)).toEqual(['UnlistedOld.md']);

    const rels = buildCardRelationsMap(board);
    const listedRel = rels.get('Listed.md')!;
    // Blocker is archived=true in Pågår (not done: true), so STILL blocks!
    expect(listedRel.isBlocked).toBe(true);
    // Parent progress counts archived children too: 1/2 done
    expect(listedRel.childrenTotal).toBe(2);
    expect(listedRel.childrenDone).toBe(1);

    // Cycle guards prevent cycles A -> B -> A
    expect(wouldCreateParentCycle('Listed.md', 'ChildDone.md', board.cards)).toBe(true);
    expect(wouldCreateBlockedByCycle('ChildArchivedUnfinished.md', 'Listed.md', board.cards)).toBe(true);
  });

  it('manages board tabs without overwriting on single-click & restores across sessions', () => {
    let state = createEmptyTabsState();
    state = openBoardInTab(state, 'Projekt/Tavla', 'Tavla', 'tab-board-1').state;
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].kind).toBe('board');

    // Single-click file does NOT overwrite active board tab
    state = openFileInActiveTab(
      state,
      { path: 'Projekt/Tavla/A.md', name: 'A.md', etag: 'e1', savedContent: '', content: '' },
      'tab-doc-1',
    ).state;
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[0].kind).toBe('board');
    expect(state.tabs[1].path).toBe('Projekt/Tavla/A.md');

    const snapshot = serializeTabsState(state);
    const filtered = filterPersistedSnapshot(
      snapshot,
      new Set(['Projekt/Tavla/A.md']),
      new Set(['Projekt/Tavla']),
    );
    expect(filtered.openEntries).toEqual([
      { kind: 'board', path: 'Projekt/Tavla' },
      { kind: 'doc', path: 'Projekt/Tavla/A.md' },
    ]);

    const afterDeactivate = applyBoardDeactivated(state, 'Projekt/Tavla');
    expect(afterDeactivate.tabs.map((t) => t.path)).toEqual(['Projekt/Tavla/A.md']);
  });

  it('HTTP endpoints enforce hidden path 403 and board API contract', async () => {
    const app = await buildApp({
      rootRealPath: rootDir,
      inboxDir: '',
      assetsDir: 'attachments',
      trustProxy: false,
      logLevel: 'silent',
      auth: {
        username: 'admin',
        passwordHash: bcrypt.hashSync('secret', 4),
        sessionSecret: 'test-session-secret-0123456789abcdef',
        cookieSecure: false,
      },
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'secret' },
    });
    expect(loginRes.statusCode).toBe(200);
    const cookie = loginRes.headers['set-cookie'] as string;

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/board',
      headers: { cookie },
      payload: { path: 'Sprint', createFolder: true, language: 'sv' },
    });
    expect(createRes.statusCode).toBe(201);
    const createdBody = createRes.json();
    expect(createdBody.folderPath).toBe('Sprint');
    expect(createdBody.columns.at(-1)).toMatchObject({ name: 'Färdig', done: true });

    const hiddenRead = await app.inject({
      method: 'GET',
      url: '/api/file?path=Sprint/.kanban.md',
      headers: { cookie },
    });
    expect(hiddenRead.statusCode).toBe(403);

    const badBoard = await app.inject({
      method: 'POST',
      url: '/api/board',
      headers: { cookie },
      payload: { path: '', createFolder: false },
    });
    expect(badBoard.statusCode).toBe(403);

    await app.close();
  });

  it('guards against symlink escape, non-UTF-8 board files, YAML 1.2 scientific scalars and concurrent writes', async () => {
    await fs.mkdir(path.join(rootDir, 'attachments'));
    await fs.mkdir(path.join(rootDir, 'RealBoard'));
    await fs.mkdir(path.join(rootDir, 'OutsideCardDir'));
    await fs.writeFile(path.join(rootDir, 'OutsideCardDir/Secret.md'), '# Secret');
    await fsService.createOrConvertKanbanBoard('RealBoard', false, 'attachments');

    // Symlink directories -> root or attachments cannot be used as board
    await fs.symlink(rootDir, path.join(rootDir, 'LinkToRoot'));
    await fs.symlink(path.join(rootDir, 'attachments'), path.join(rootDir, 'LinkToAssets'));
    await expect(fsService.createOrConvertKanbanBoard('LinkToRoot', false)).rejects.toThrow(
      HttpError,
    );
    await expect(fsService.createOrConvertKanbanBoard('LinkToAssets', false)).rejects.toThrow(
      HttpError,
    );

    // Symlinked .kanban.md is rejected on read and deactivate
    await fs.mkdir(path.join(rootDir, 'SymMarker'));
    await fs.symlink(
      path.join(rootDir, 'RealBoard/.kanban.md'),
      path.join(rootDir, 'SymMarker/.kanban.md'),
    );
    await expect(fsService.getKanbanBoard('SymMarker')).rejects.toThrow(HttpError);
    await expect(fsService.deactivateKanbanBoard('SymMarker')).rejects.toThrow(HttpError);

    // Symlinked .md card pointing into another folder is excluded from board
    await fs.symlink(
      path.join(rootDir, 'OutsideCardDir/Secret.md'),
      path.join(rootDir, 'RealBoard/Secret.md'),
    );
    const board = await fsService.getKanbanBoard('RealBoard');
    expect(board.cards.some((c) => c.name === 'Secret.md')).toBe(false);

    // Non-UTF-8 .kanban.md sets boardError (read-only mode) instead of crashing or losing bytes
    await fs.writeFile(path.join(rootDir, 'RealBoard/.kanban.md'), Buffer.from([0xff, 0xfe, 0x2d]));
    const brokenBoard = await fsService.getKanbanBoard('RealBoard');
    expect(brokenBoard.boardError).toBeTruthy();

    // YAML 1.2 scientific scalars + inline comments + distinct 1 vs "1" keys + custom column fields
    const yamlDistinct = parseCardFrontmatter('---\n1: a\n"1": b\nstatus: Ny\n---\nText');
    expect(yamlDistinct.yamlError).toBeNull();
    expect(yamlDistinct.metadata.status).toBe('Ny');

    const sciPatched = patchCardFrontmatter('---\nblocked_by: ["[[Old]]"] # kommentar\n---\nText', {
      status: '1e2',
      tags: ['1e2'],
      blocked_by: ['Kort A'],
    });
    expect(sciPatched.content).toContain('status: "1e2"');
    expect(sciPatched.content).toContain('blocked_by: ["[[Kort A]]"] # kommentar');

    const customColBoardRaw =
      '---\nversion: 1\ncolumns:\n  - name: Obearbetad\n    done: false\n    wip: 3\norder: {}\n---\n';
    const orderOnlyUpdated = updateKanbanBoardFile(
      customColBoardRaw,
      [{ name: 'Obearbetad', done: false }],
      { Obearbetad: ['A.md'] },
      { updateColumns: false },
    );
    expect(orderOnlyUpdated).toContain('wip: 3');

    // Concurrent updateKanbanCardMetadata with same ETag -> lock serializes cleanly, second gets 409
    await fs.writeFile(path.join(rootDir, 'RealBoard/Lansering 🚀.md'), '---\nstatus: Ny\n---\nBody');
    await fs.writeFile(
      path.join(rootDir, 'RealBoard/Dep.md'),
      '---\nstatus: Ny\nblocked_by:\n  - "[[Lansering 🚀]]"\n---\nDep',
    );
    await fs.writeFile(
      path.join(rootDir, 'RealBoard/.kanban.md'),
      '---\nversion: 1\ncolumns:\n  - name: Ny\n    done: false\n  - name: Klar\n    done: true\norder:\n  Ny:\n    - "Lansering 🚀.md"\n---\n',
    );
    const liveBoard = await fsService.getKanbanBoard('RealBoard');
    const cardA = liveBoard.cards.find((c) => c.name === 'Lansering 🚀.md')!;
    const [r1, r2] = await Promise.allSettled([
      fsService.updateKanbanCardMetadata({
        path: cardA.path,
        expectedEtag: cardA.etag,
        patch: { priority: 'hög' },
      }),
      fsService.updateKanbanCardMetadata({
        path: cardA.path,
        expectedEtag: cardA.etag,
        patch: { priority: 'låg' },
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual(['fulfilled', 'rejected']);

    // Emoji relation rename propagates across sibling cards and .kanban.md
    const renameRes = await fsService.renameFile('RealBoard/Lansering 🚀.md', 'Lansering 2.0 🚀');
    expect(renameRes.kanbanRefUpdates?.updatedRefs).toBe(1);
    const depAfter = await fs.readFile(path.join(rootDir, 'RealBoard/Dep.md'), 'utf8');
    expect(depAfter).toContain('"[[Lansering 2.0 🚀]]"');
  });

  it('detects SCC cycle members accurately (A->B,C; B->A; C->B) and preserves disk cards on DnD conflict delta merge', () => {
    const mkCard = (name: string, blockedBy: string[]) => ({
      path: `B/${name}`,
      name,
      title: name.replace(/\.md$/, ''),
      etag: 'e',
      mtime: '2026-12-02T12:00:00Z',
      birthtime: null,
      size: 10,
      metadata: {
        status: 'Obearbetad',
        priority: null,
        tags: [],
        parent: null,
        blocked_by: blockedBy,
        archived: false,
      },
      body: '',
      content: '',
      yamlError: null,
      readOnly: false,
      encodingWarning: false,
      tooLargeError: null,
    });

    const rels = buildCardRelationsMap({
      folderPath: 'B',
      etag: 'e0',
      version: 1,
      columns: [{ name: 'Obearbetad', done: false }],
      order: {},
      boardError: null,
      cards: [
        mkCard('A.md', ['B', 'C']),
        mkCard('B.md', ['A']),
        mkCard('C.md', ['B']),
        mkCard('D.md', ['A']),
      ],
    });
    expect(rels.get('A.md')!.hasBlockedByCycle).toBe(true);
    expect(rels.get('B.md')!.hasBlockedByCycle).toBe(true);
    expect(rels.get('C.md')!.hasBlockedByCycle).toBe(true);
    expect(rels.get('D.md')!.hasBlockedByCycle).toBe(false);

    const mergedOrder = mergeColumnOrderDelta(
      { Obearbetad: ['One.md', 'Two.md', 'ConcurrentNew.md'] },
      { cardName: 'Two.md', toCol: 'Obearbetad', beforeCard: 'One.md', afterCard: null },
    );
    expect(mergedOrder.Obearbetad).toEqual(['Two.md', 'One.md', 'ConcurrentNew.md']);
  });

  it('parses, saves, trims, omits empty, and preserves comments/unknown fields/body for board and column descriptions', async () => {
    // Tolerant parsing: null and non-string description values are safely ignored
    const tolerantRaw = [
      '---',
      'version: 1',
      'description:',
      '  nested: true',
      'columns:',
      '  - name: Funderar',
      '    done: false',
      '    description: null',
      '  - name: Grilla',
      '    done: false',
      '    description: 123',
      '  - name: Färdig',
      '    done: true',
      '    description: "  Klar kolumn  "',
      'order: {}',
      '---',
      '',
    ].join('\n');
    const tolerantParsed = parseKanbanBoardFile(tolerantRaw);
    expect(tolerantParsed.boardError).toBeNull();
    expect(tolerantParsed.description).toBeUndefined();
    expect(tolerantParsed.columns[0].description).toBeUndefined();
    expect(tolerantParsed.columns[1].description).toBeUndefined();
    expect(tolerantParsed.columns[2].description).toBe('Klar kolumn');

    // Update preserves unknown top-level & per-column fields, YAML comments (including in columns/order), and Markdown body
    const richRaw = [
      '---',
      '# Brädkommentar',
      'version: 1',
      'wip_limits:',
      '  Grilla: 2',
      'columns:',
      '  # Kommentar i columns',
      '  - name: Funderar # inline kolumnkommentar',
      '    done: false',
      '    wip: 3',
      '  - name: Grilla',
      '    done: false',
      '  - name: Färdig',
      '    done: true',
      'order:',
      '  # Kommentar i order',
      '  Grilla:',
      '    - Exempel.md',
      '---',
      'Brädanteckning under strecket',
      '',
    ].join('\n');

    const withDesc = updateKanbanBoardFile(
      richRaw,
      [
        { name: 'Funderar', done: false, description: '  Denna kolumn innehåller ingen info för AI  ' },
        { name: 'Grilla', done: false, description: '   ' },
        { name: 'Färdig', done: true },
      ],
      { Grilla: ['Exempel.md'] },
      { description: '  Idébräda för projektet.\nRad två för AI.  ' },
    );
    expect(withDesc).toContain('# Brädkommentar');
    expect(withDesc).toContain('# Kommentar i columns');
    expect(withDesc).toContain('# inline kolumnkommentar');
    expect(withDesc).toContain('wip: 3');
    expect(withDesc).toContain('# Kommentar i order');
    expect(withDesc).toContain('wip_limits:');
    expect(withDesc).toContain('Brädanteckning under strecket');
    expect(withDesc).toContain('Denna kolumn innehåller ingen info för AI');

    const parsedWithDesc = parseKanbanBoardFile(withDesc);
    expect(parsedWithDesc.description).toBe('Idébräda för projektet.\nRad två för AI.');
    expect(parsedWithDesc.columns[0].description).toBe('Denna kolumn innehåller ingen info för AI');
    expect(parsedWithDesc.columns[1].description).toBeUndefined();
    expect(parsedWithDesc.columns[2].description).toBeUndefined();
    // Empty column description must not serialize a description key
    expect(withDesc.match(/description:/g)?.length).toBe(2);

    // Order-only update (description omitted, updateColumns: false) must preserve all descriptions and wip: 3
    const orderOnly = updateKanbanBoardFile(
      withDesc,
      parsedWithDesc.columns,
      { Grilla: ['Exempel.md'] },
      { updateColumns: false },
    );
    const parsedAfterOrder = parseKanbanBoardFile(orderOnly);
    expect(parsedAfterOrder.description).toBe('Idébräda för projektet.\nRad två för AI.');
    expect(parsedAfterOrder.columns[0].description).toBe('Denna kolumn innehåller ingen info för AI');
    expect(orderOnly).toContain('wip: 3');

    // Clearing descriptions with whitespace removes the keys completely while preserving wip: 3 & comments
    const cleared = updateKanbanBoardFile(
      orderOnly,
      [
        { name: 'Funderar', done: false, description: '   ' },
        { name: 'Grilla', done: false },
        { name: 'Färdig', done: true },
      ],
      { Grilla: ['Exempel.md'] },
      { description: '   \n  ' },
    );
    expect(cleared).not.toContain('description:');
    expect(cleared).toContain('# Brädkommentar');
    expect(cleared).toContain('# Kommentar i columns');
    expect(cleared).toContain('wip: 3');
    expect(cleared).toContain('# Kommentar i order');
    expect(cleared).toContain('wip_limits:');
    expect(cleared).toContain('Brädanteckning under strecket');

    // HTTP PUT /api/board/config integration test:
    // Start with two already-described columns (plus wip: 3 & comments), rename/reorder, verify reload, test invalid types & 409 conflict
    await fs.mkdir(path.join(rootDir, 'PropsBoard'), { recursive: true });
    await fs.writeFile(
      path.join(rootDir, 'PropsBoard/.kanban.md'),
      [
        '---',
        'version: 1',
        'custom_meta: keep',
        'description: Ursprunglig bräda',
        'columns:',
        '  - name: Funderar',
        '    done: false',
        '    description: Ursprunglig Funderar',
        '    wip: 3',
        '  - name: Grilla',
        '    done: false',
        '    description: Ursprunglig Grilla',
        'order:',
        '  Funderar:',
        '    - Kort.md',
        '---',
        'Fri text',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(path.join(rootDir, 'PropsBoard/Kort.md'), '---\nstatus: Funderar\n---\nText\n', 'utf8');

    const app = await buildApp({
      rootRealPath: rootDir,
      inboxDir: '',
      assetsDir: 'attachments',
      trustProxy: false,
      logLevel: 'silent',
      auth: {
        username: 'admin',
        passwordHash: bcrypt.hashSync('secret', 4),
        sessionSecret: 'test-session-secret-0123456789abcdef',
        cookieSecure: false,
      },
    });
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'secret' },
    });
    expect(loginRes.statusCode).toBe(200);
    const loginCookie = loginRes.headers['set-cookie'] as string;
    try {
      const getRes = await app.inject({
        method: 'GET',
        url: '/api/board?path=PropsBoard',
        headers: { cookie: loginCookie },
      });
      expect(getRes.statusCode).toBe(200);
      const board0 = getRes.json();
      expect(board0.description).toBe('Ursprunglig bräda');
      expect(board0.columns[0].description).toBe('Ursprunglig Funderar');
      expect(board0.columns[1].description).toBe('Ursprunglig Grilla');

      // Invalid non-string description on board or column must return 400 and leave .kanban.md untouched
      const badColRes = await app.inject({
        method: 'PUT',
        url: '/api/board/config',
        headers: { cookie: loginCookie },
        payload: {
          path: 'PropsBoard',
          expectedEtag: board0.etag,
          columns: [
            { name: 'Funderar', done: false, description: 123 },
            { name: 'Grilla', done: false, description: 'Ursprunglig Grilla' },
          ],
          order: board0.order,
        },
      });
      expect(badColRes.statusCode).toBe(400);
      const badBoardRes = await app.inject({
        method: 'PUT',
        url: '/api/board/config',
        headers: { cookie: loginCookie },
        payload: {
          path: 'PropsBoard',
          expectedEtag: board0.etag,
          description: 123,
          columns: board0.columns,
          order: board0.order,
        },
      });
      expect(badBoardRes.statusCode).toBe(400);

      // Rename Funderar -> Idéer and move after Grilla while keeping each column's existing description
      const putRes = await app.inject({
        method: 'PUT',
        url: '/api/board/config',
        headers: { cookie: loginCookie },
        payload: {
          path: 'PropsBoard',
          expectedEtag: board0.etag,
          description: '  Projektets idébräda  ',
          columns: [
            { name: 'Grilla', done: false, description: board0.columns[1].description },
            { name: 'Idéer', done: false, description: board0.columns[0].description },
          ],
          order: { Idéer: ['Kort.md'] },
          renameColumns: [{ from: 'Funderar', to: 'Idéer' }],
        },
      });
      expect(putRes.statusCode).toBe(200);
      const updated1 = putRes.json();
      expect(updated1.description).toBe('Projektets idébräda');
      expect(updated1.columns).toEqual([
        { name: 'Grilla', done: false, description: 'Ursprunglig Grilla' },
        { name: 'Idéer', done: false, description: 'Ursprunglig Funderar' },
      ]);
      expect(updated1.updatedCards).toEqual(['PropsBoard/Kort.md']);

      // Reload via GET /api/board and verify descriptions & wip: 3 followed the renamed/reordered columns
      const reloadRes = await app.inject({
        method: 'GET',
        url: '/api/board?path=PropsBoard',
        headers: { cookie: loginCookie },
      });
      expect(reloadRes.statusCode).toBe(200);
      expect(reloadRes.json().columns).toEqual([
        { name: 'Grilla', done: false, description: 'Ursprunglig Grilla' },
        { name: 'Idéer', done: false, description: 'Ursprunglig Funderar' },
      ]);

      const disk1 = await fs.readFile(path.join(rootDir, 'PropsBoard/.kanban.md'), 'utf8');
      expect(disk1).toContain('custom_meta: keep');
      expect(disk1).toContain('wip: 3');
      expect(disk1).toContain('Fri text');
      expect(disk1).toContain('description: Projektets idébräda');

      // Stale ETag (e.g. open modal after external disk change) returns 409 without overwriting
      const staleRes = await app.inject({
        method: 'PUT',
        url: '/api/board/config',
        headers: { cookie: loginCookie },
        payload: {
          path: 'PropsBoard',
          expectedEtag: board0.etag,
          description: 'Överskrivning',
          columns: updated1.columns,
          order: updated1.order,
        },
      });
      expect(staleRes.statusCode).toBe(409);

      // Clear board + one column description
      const clearRes = await app.inject({
        method: 'PUT',
        url: '/api/board/config',
        headers: { cookie: loginCookie },
        payload: {
          path: 'PropsBoard',
          expectedEtag: updated1.etag,
          description: '   ',
          columns: [
            { name: 'Grilla', done: false, description: '' },
            { name: 'Idéer', done: false, description: 'Ursprunglig Funderar' },
          ],
          order: { Idéer: ['Kort.md'] },
        },
      });
      expect(clearRes.statusCode).toBe(200);
      const updated2 = clearRes.json();
      expect(updated2.description).toBeUndefined();
      expect(updated2.columns[0].description).toBeUndefined();
      expect(updated2.columns[1].description).toBe('Ursprunglig Funderar');

      const disk2 = await fs.readFile(path.join(rootDir, 'PropsBoard/.kanban.md'), 'utf8');
      expect(disk2.match(/description:/g)?.length).toBe(1);
    } finally {
      await app.close();
    }
  });
});
