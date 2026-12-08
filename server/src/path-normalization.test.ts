import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FsService } from './fs-service.js';
import {
  buildNormalizedPathMap,
  findMatchingPath,
  hasNormalizedPath,
  isPathInSet,
  isSameOrInsideDirNormalized,
  normalizePathKey,
  samePath,
  stripDirPrefixNormalized,
} from '../../web/src/lib/path-normalize.js';
import {
  applyFileRenamedOrMoved,
  createEmptyTabsState,
  filterPersistedSnapshot,
  findTabByPath,
  openFileInActiveTab,
  openFileInNewTab,
  openTimelineInTab,
  pruneMissingTimelineTabs,
  reconcileTabPathsWithIndex,
  serializeTabsState,
} from '../../web/src/lib/tabs.js';
import {
  formatZoomSearchParent,
  isPathInsideDir,
  matchesSearch,
  pruneRecentFiles,
  pushRecentFile,
  replaceRecentFile,
  validateZoomedDir,
} from '../../web/src/lib/storage.js';
import {
  isVirtualInboxDir,
  resolveCreateDefaultDir,
  searchFolders,
} from '../../web/src/lib/folder-picker.js';
import {
  cardMatchesFilter,
  DEFAULT_KANBAN_FILTER,
  mergeColumnOrderDelta,
  organizeBoardColumns,
  type KanbanBoardResponse,
  type KanbanCardItem,
} from '../../web/src/lib/kanban.js';

const NFC_DIR = 'Bräda/Översikt';
const NFD_DIR = NFC_DIR.normalize('NFD');
const NFC_FILE = 'Bräda/Översikt/Åtgärd.md';
const NFD_FILE = NFC_FILE.normalize('NFD');

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

describe('path-normalize helpers (NFC vs NFD)', () => {
  it('matches NFC and NFD paths with å, ä, ö', () => {
    expect(NFC_FILE).not.toBe(NFD_FILE);
    expect(samePath(NFC_FILE, NFD_FILE)).toBe(true);
    expect(normalizePathKey(NFD_FILE)).toBe(NFC_FILE);
    expect(findMatchingPath([NFD_FILE], NFC_FILE)).toBe(NFD_FILE);
    expect(hasNormalizedPath([NFD_FILE], NFC_FILE)).toBe(true);
    expect(isPathInSet(new Set([NFD_FILE]), NFC_FILE)).toBe(true);

    const map = buildNormalizedPathMap([NFD_FILE]);
    expect(map.get(normalizePathKey(NFC_FILE))).toBe(NFD_FILE);
  });

  it('strips directory prefixes safely across NFC/NFD length differences', () => {
    const stripped = stripDirPrefixNormalized(NFD_FILE, NFC_DIR);
    expect(stripped).toBe('Åtgärd.md'.normalize('NFD'));
    expect(isSameOrInsideDirNormalized(NFD_FILE, NFC_DIR)).toBe(true);
    expect(isSameOrInsideDirNormalized(NFD_DIR, NFC_DIR)).toBe(true);
    expect(stripDirPrefixNormalized('Annan/Fil.md', NFC_DIR)).toBeNull();
  });
});

describe('tabs.ts NFC/NFD matching and canonicalization', () => {
  it('deduplicates tabs and canonicalizes path when NFC tab meets NFD disk path', () => {
    let state = createEmptyTabsState();
    const r1 = openFileInActiveTab(
      state,
      { path: NFC_FILE, name: 'Åtgärd.md', etag: 'e1', savedContent: 'a', content: 'a' },
      't1',
    );
    state = r1.state;
    expect(findTabByPath(state, NFD_FILE)?.id).toBe('t1');

    const r2 = openFileInNewTab(
      state,
      { path: NFD_FILE, name: 'Åtgärd.md'.normalize('NFD'), etag: 'e1', savedContent: 'a', content: 'a' },
      't2',
    );
    expect(r2.reusedExisting).toBe(true);
    expect(r2.state.tabs).toHaveLength(1);
    expect(r2.state.tabs[0].path).toBe(NFD_FILE);
  });

  it('canonicalizes persisted snapshots and folder tabs against NFD index', () => {
    let state = createEmptyTabsState();
    state = openFileInActiveTab(
      state,
      { path: NFC_FILE, name: 'Åtgärd.md', etag: 'e1', savedContent: '', content: '' },
      't1',
    ).state;
    state = openTimelineInTab(state, NFC_DIR, 'Översikt', 't2').state;

    const snapshot = serializeTabsState(state);
    const filtered = filterPersistedSnapshot(
      snapshot,
      new Set([NFD_FILE]),
      new Set(),
      new Set([NFD_DIR]),
    );
    expect(filtered.openPaths).toEqual([NFD_FILE]);
    expect(filtered.openEntries.map((e) => e.path)).toEqual([NFD_FILE, NFD_DIR]);
    expect(filtered.activeEntry?.path).toBe(NFD_DIR);

    const pruned = pruneMissingTimelineTabs(state, new Set([NFD_DIR]));
    expect(pruned.tabs.find((t) => t.id === 't2')?.path).toBe(NFD_DIR);

    const reconciled = reconcileTabPathsWithIndex(state, {
      files: [NFD_FILE],
      dirs: [NFD_DIR],
      kanbanDirs: [],
    });
    expect(reconciled.tabs[0].path).toBe(NFD_FILE);
    expect(reconciled.tabs[1].path).toBe(NFD_DIR);

    const renamed = applyFileRenamedOrMoved(state, NFD_FILE, {
      path: 'Bräda/Översikt/Nytt.md',
      name: 'Nytt.md',
    });
    expect(renamed.tabs[0].path).toBe('Bräda/Översikt/Nytt.md');
  });
});

describe('storage.ts and folder-picker.ts NFC/NFD matching', () => {
  it('keeps and canonicalizes recentFiles, zoomedDir, and search across NFC/NFD', () => {
    const store = makeMemoryStorage();
    const pushed = pushRecentFile([NFC_FILE], NFD_FILE, 'root', store);
    expect(pushed).toEqual([NFD_FILE]);

    const pruned = pruneRecentFiles([NFC_FILE], new Set([NFD_FILE]), 'root', store);
    expect(pruned).toEqual([NFD_FILE]);

    const replaced = replaceRecentFile([NFD_FILE], NFC_FILE, 'Bräda/Nytt.md', 'root', store);
    expect(replaced).toEqual(['Bräda/Nytt.md']);

    expect(validateZoomedDir(NFC_DIR, [NFD_DIR])).toBe(NFD_DIR);
    expect(isPathInsideDir(NFD_FILE, NFC_DIR)).toBe(true);
    expect(formatZoomSearchParent(`${NFD_DIR}/Under/Fil.md`, NFC_DIR)).toBe('Under');
    expect(matchesSearch(NFD_FILE, 'åtgärd')).toBe(true);
  });

  it('handles virtual inbox and folder search without duplicates across NFC/NFD', () => {
    const nfcInbox = 'Inkorg/Återkoppling';
    const nfdInbox = nfcInbox.normalize('NFD');
    expect(isVirtualInboxDir(nfcInbox, nfcInbox, [nfdInbox])).toBe(false);
    expect(
      resolveCreateDefaultDir({
        mode: 'file',
        contextDir: null,
        zoomedDir: null,
        inboxDir: nfcInbox,
        dirs: [nfdInbox],
      }),
    ).toBe(nfdInbox);
    const hits = searchFolders([nfdInbox], 'återkoppling', 'Huvudmapp', nfcInbox);
    expect(hits).toHaveLength(1);
    expect(hits[0].isVirtual).toBe(false);
  });
});

describe('kanban.ts NFC/NFD board ordering and filtering', () => {
  const makeCard = (name: string): KanbanCardItem => ({
    path: `Bräda/${name}`,
    name,
    title: name.replace(/\.md$/i, '').normalize('NFC'),
    etag: 'e1',
    mtime: '2026-01-01T00:00:00Z',
    size: 10,
    metadata: { status: 'Att göra', priority: null, tags: ['Åtgärd'], parent: null, blocked_by: [], archived: false },
    body: '',
    content: '---\nstatus: Att göra\n---\n',
    yamlError: null,
    readOnly: false,
    encodingWarning: false,
  });

  it('orders NFD cards using NFC .kanban.md order list and merges deltas without duplicates', () => {
    const cardA = makeCard('Ärende A.md'.normalize('NFD'));
    const cardB = makeCard('Översikt B.md'.normalize('NFD'));
    const board: KanbanBoardResponse = {
      folderPath: 'Bräda',
      etag: 'b1',
      version: 1,
      columns: [{ name: 'Att göra', done: false }],
      order: { 'Att göra': ['Översikt B.md', 'Ärende A.md'] }, // NFC in .kanban.md
      boardError: null,
      cards: [cardA, cardB],
    };

    const { byColumn } = organizeBoardColumns(board);
    expect(byColumn['Att göra'].map((c) => c.title)).toEqual(['Översikt B', 'Ärende A']);

    const merged = mergeColumnOrderDelta(board.order, {
      cardName: cardA.name,
      toCol: 'Att göra',
      beforeCard: cardB.name,
      afterCard: null,
    });
    expect(merged['Att göra']).toHaveLength(2);
    expect(merged['Att göra'][0]).toBe(cardA.name);

    expect(cardMatchesFilter(cardA, { ...DEFAULT_KANBAN_FILTER, query: 'ärende' })).toBe(true);
  });
});

describe('Node FsService NFD filename compatibility (Linux/TrueNAS behavior)', () => {
  let tmpDir: string;
  let fsService: FsService;

  beforeEach(async () => {
    tmpDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'fovea-nfd-test-')));
    fsService = new FsService(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('lists, reads, saves, renames (including case-only), and trashes NFD files without 404', async () => {
    const nfdName = 'Åtgärd.md'.normalize('NFD');
    await fs.writeFile(path.join(tmpDir, nfdName), 'Hej världen', 'utf8');

    const index = await fsService.listIndex();
    const listedPath = index.files.find((f) => samePath(f, 'Åtgärd.md'));
    expect(listedPath).toBeDefined();

    const read = await fsService.readFile(listedPath!);
    expect(read.content).toBe('Hej världen');

    const saved = await fsService.saveFile(listedPath!, 'Uppdaterad text', read.etag, false);
    expect(saved.etag).not.toBe(read.etag);

    // Case-only rename
    const renamedCase = await fsService.renameFile(saved.path, 'åtgärd');
    expect(renamedCase.name.normalize('NFC')).toBe('åtgärd.md');

    // Trash without 404
    const trashed = await fsService.trashFile(renamedCase.path);
    expect(trashed.trashedPath.normalize('NFC')).toBe('åtgärd.md');
  });

  it('rejects colon in both createFile and renameFile', async () => {
    await expect(fsService.createFile('', 'Bad:Name', 'text')).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_filename',
    });
    const created = await fsService.createFile('', 'ValidName', 'text');
    await expect(fsService.renameFile(created.path, 'Bad:Name')).rejects.toMatchObject({
      statusCode: 400,
      code: 'invalid_filename',
    });
  });
});
