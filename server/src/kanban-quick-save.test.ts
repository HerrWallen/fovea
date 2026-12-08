import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type FileMeta, type MoveRenameResponse } from '../../web/src/api.js';
import {
  KANBAN_BODY_AUTOSAVE_DEBOUNCE_MS,
  KanbanQuickSaveQueue,
  validateKanbanCardTitle,
  type KanbanQuickSaveSnapshot,
} from '../../web/src/lib/kanban-quick-save.js';

function makeCard(overrides: Partial<{
  path: string;
  title: string;
  etag: string;
  body: string;
  content: string;
}> = {}) {
  const body = overrides.body ?? 'Starttext';
  return {
    path: overrides.path ?? 'Bräda/Kort ÅÄÖ.md'.normalize('NFD'),
    title: overrides.title ?? 'Kort ÅÄÖ',
    etag: overrides.etag ?? 'etag-1',
    body,
    content: overrides.content ?? `---\nstatus: Att göra\n---\n${body}`,
  };
}

describe('KanbanQuickSaveQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('debounces body autosave (~800 ms) and updates status to saved', async () => {
    const snapshots: KanbanQuickSaveSnapshot[] = [];
    const saveBody = vi.fn(async (p: string, _c: string, _e: string): Promise<FileMeta> => ({
      path: p,
      etag: 'etag-2',
      mtime: '2026-01-01T00:00:01Z',
    }));
    const renameCard = vi.fn();

    const queue = new KanbanQuickSaveQueue(makeCard(), {
      saveBody,
      renameCard,
      onStateChange: (s) => snapshots.push(s),
    });

    queue.setBodyDraft('Ny brödtext');
    expect(saveBody).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(KANBAN_BODY_AUTOSAVE_DEBOUNCE_MS - 1);
    expect(saveBody).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(saveBody).toHaveBeenCalledTimes(1);
    expect(saveBody).toHaveBeenCalledWith(
      'Bräda/Kort ÅÄÖ.md'.normalize('NFD'),
      '---\nstatus: Att göra\n---\nNy brödtext',
      'etag-1',
    );
    expect(queue.getSnapshot().etag).toBe('etag-2');
    expect(queue.getSnapshot().status).toBe('saved');
    expect(snapshots.some((s) => s.status === 'saving')).toBe(true);
    queue.dispose();
  });

  it('queues overlapping edits serially and passes updated etag without 409', async () => {
    let resolveFirst!: (meta: FileMeta) => void;
    const firstPromise = new Promise<FileMeta>((r) => {
      resolveFirst = r;
    });
    const saveBody = vi
      .fn()
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce({
        path: 'Bräda/Kort ÅÄÖ.md'.normalize('NFD'),
        etag: 'etag-3',
        mtime: '2026-01-01T00:00:02Z',
      });

    const queue = new KanbanQuickSaveQueue(makeCard(), {
      saveBody,
      renameCard: vi.fn(),
      onStateChange: () => {},
    });

    queue.setBodyDraft('Utkast 1');
    const flush1 = queue.flush({ includeTitle: false });
    expect(saveBody).toHaveBeenCalledTimes(1);

    // User keeps typing while first save is in-flight
    queue.setBodyDraft('Utkast 2');
    queue.setBodyDraft('Utkast 3');

    resolveFirst({
      path: 'Bräda/Kort ÅÄÖ.md'.normalize('NFD'),
      etag: 'etag-2',
      mtime: '2026-01-01T00:00:01Z',
    });
    await flush1;
    await vi.runAllTimersAsync();

    expect(saveBody).toHaveBeenCalledTimes(2);
    // Second save must use etag-2 and write only the latest draft ("Utkast 3")
    expect(saveBody).toHaveBeenNthCalledWith(
      2,
      'Bräda/Kort ÅÄÖ.md'.normalize('NFD'),
      '---\nstatus: Att göra\n---\nUtkast 3',
      'etag-2',
    );
    expect(queue.getSnapshot().etag).toBe('etag-3');
    queue.dispose();
  });

  it('updates path and etag after rename so immediate body typing saves to new path without 404', async () => {
    const saveBody = vi.fn(async (p: string): Promise<FileMeta> => ({
      path: p,
      etag: 'etag-3',
      mtime: '2026-01-01T00:00:03Z',
    }));
    const renameCard = vi.fn(async (oldPath: string): Promise<MoveRenameResponse> => ({
      oldPath,
      path: 'Bräda/Nytt Namn.md',
      name: 'Nytt Namn.md',
      etag: 'etag-2',
      mtime: '2026-01-01T00:00:02Z',
    }));

    const queue = new KanbanQuickSaveQueue(makeCard(), {
      saveBody,
      renameCard,
      onStateChange: () => {},
    });

    queue.setTitleDraft('Nytt Namn');
    const res = await queue.flush({ includeTitle: true });
    expect(res.ok).toBe(true);
    expect(res.titleRenamed).toBe(true);
    expect(res.nextPath).toBe('Bräda/Nytt Namn.md');

    queue.setBodyDraft('Text efter omdöpning');
    await queue.flush({ includeTitle: false });
    expect(saveBody).toHaveBeenCalledWith(
      'Bräda/Nytt Namn.md',
      '---\nstatus: Att göra\n---\nText efter omdöpning',
      'etag-2',
    );
    queue.dispose();
  });

  it('skips rename when trimmed NFC title is unchanged', async () => {
    const renameCard = vi.fn();
    const queue = new KanbanQuickSaveQueue(makeCard({ title: 'Kort ÅÄÖ' }), {
      saveBody: vi.fn(),
      renameCard,
      onStateChange: () => {},
    });

    queue.setTitleDraft(`  ${'Kort ÅÄÖ'.normalize('NFD')}  `);
    const res = await queue.flush({ includeTitle: true });
    expect(res.ok).toBe(true);
    expect(res.titleRenamed).toBe(false);
    expect(renameCard).not.toHaveBeenCalled();
    queue.dispose();
  });

  it('saves body under existing filename even when title is invalid or taken (409)', async () => {
    const saveBody = vi.fn(async (p: string): Promise<FileMeta> => ({
      path: p,
      etag: 'etag-2',
      mtime: '2026-01-01T00:00:02Z',
    }));
    const renameCard = vi.fn(async () => {
      throw new ApiError(409, 'already_exists', 'Finns redan');
    });

    const queue = new KanbanQuickSaveQueue(makeCard(), {
      saveBody,
      renameCard,
      onStateChange: () => {},
    });

    // 1. Invalid title (empty) + changed body
    queue.setTitleDraft('   ');
    queue.setBodyDraft('Viktig brödtext');
    const r1 = await queue.flush({ includeTitle: true });
    expect(r1.ok).toBe(false);
    expect(r1.bodySaved).toBe(true);
    expect(r1.titleError).toBeTruthy();
    expect(saveBody).toHaveBeenCalledTimes(1);
    expect(renameCard).not.toHaveBeenCalled();

    // 2. Conflicting (409) title + further body edit
    queue.setTitleDraft('Upptaget Kort');
    queue.setBodyDraft('Ännu viktigare text');
    const r2 = await queue.flush({ includeTitle: true });
    expect(r2.ok).toBe(false);
    expect(r2.bodySaved).toBe(true);
    expect(r2.titleError).toBeTruthy();
    expect(saveBody).toHaveBeenCalledTimes(2);
    expect(renameCard).toHaveBeenCalledTimes(1);
    queue.dispose();
  });

  it('pauses on 409 body conflict and flags 404 external deletion without losing draft', async () => {
    const save409 = vi.fn(async () => {
      throw new ApiError(409, 'conflict', 'Conflict');
    });
    const q409 = new KanbanQuickSaveQueue(makeCard(), {
      saveBody: save409,
      renameCard: vi.fn(),
      onStateChange: () => {},
    });
    q409.setBodyDraft('Min version');
    const r409 = await q409.flush({ includeTitle: false });
    expect(r409.conflict).toBe(true);
    expect(q409.getSnapshot().conflictError).toBeTruthy();
    // Subsequent flush after 409 must still report ok: false (never silently succeed)
    const r409Again = await q409.flush({ includeTitle: true });
    expect(r409Again.ok).toBe(false);
    expect(r409Again.conflict).toBe(true);
    q409.dispose();

    const save404 = vi.fn(async () => {
      throw new ApiError(404, 'not_found', 'Missing');
    });
    const q404 = new KanbanQuickSaveQueue(makeCard(), {
      saveBody: save404,
      renameCard: vi.fn(),
      onStateChange: () => {},
    });
    q404.setBodyDraft('Osparat utkast');
    const r404 = await q404.flush({ includeTitle: false });
    expect(r404.externallyDeleted).toBe(true);
    expect(q404.getSnapshot().externallyDeleted).toBe(true);
    q404.dispose();
  });

  it('validates card title characters consistently', () => {
    expect(validateKanbanCardTitle('')).toMatchObject({ ok: false });
    expect(validateKanbanCardTitle('.hidden')).toMatchObject({ ok: false });
    expect(validateKanbanCardTitle('a/b')).toMatchObject({ ok: false });
    expect(validateKanbanCardTitle('a:b')).toMatchObject({ ok: false });
    expect(validateKanbanCardTitle('Test .md')).toEqual({ ok: true, title: 'Test' });
    expect(validateKanbanCardTitle('  Åtgärd  ')).toEqual({ ok: true, title: 'Åtgärd' });
  });
});
