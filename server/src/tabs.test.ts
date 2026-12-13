import { describe, expect, it } from 'vitest';
import {
  applyFileRenamedOrMoved,
  applyFileTrashed,
  clearPersistedTabs,
  closeTab,
  createEmptyTabsState,
  filterPersistedSnapshot,
  findTabByTimelinePath,
  findTabByCardsPath,
  getActiveTab,
  getAdjacentTabId,
  getTabIdForShortcut,
  getTabTitle,
  isTabAttentionNeeded,
  isTabDirty,
  loadPersistedTabs,
  MAX_RECENTLY_CLOSED_TABS,
  NewTabDocInput,
  openBoardInTab,
  openCardsInTab,
  openDraftTab,
  openFileInActiveTab,
  openFileInNewTab,
  openTimelineInTab,
  promoteDraftTab,
  pruneMissingTimelineTabs,
  pruneMissingCardsTabs,
  reorderTabs,
  savePersistedTabs,
  serializeTabsState,
  switchTab,
  updateTab,
} from '../../web/src/lib/tabs.js';

function makeDoc(path: string, content = 'text'): NewTabDocInput {
  const parts = path.split('/');
  return {
    path,
    name: parts[parts.length - 1],
    etag: `etag-${path}`,
    savedContent: content,
    content,
  };
}

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe('desktop tab engine (web/src/lib/tabs.ts)', () => {
  it('opens in active tab, opens in new tab, and deduplicates existing files', () => {
    let state = createEmptyTabsState();

    // Opening first file in empty workspace creates first tab
    const r1 = openFileInActiveTab(state, makeDoc('a.md'), 't1');
    state = r1.state;
    expect(state.tabs).toHaveLength(1);
    expect(state.activeTabId).toBe('t1');
    expect(r1.reusedExisting).toBe(false);

    // Single-click another file replaces active tab in place
    const r2 = openFileInActiveTab(state, makeDoc('b.md'), 't2');
    state = r2.state;
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0].path).toBe('b.md');
    expect(state.activeTabId).toBe('t1');

    // Cmd+click opens in a new tab
    const r3 = openFileInNewTab(state, makeDoc('c.md'), 't3');
    state = r3.state;
    expect(state.tabs.map((t) => t.path)).toEqual(['b.md', 'c.md']);
    expect(state.activeTabId).toBe('t3');

    // Clicking or Cmd+clicking already open file b.md switches to existing tab without duplicate
    const r4 = openFileInActiveTab(state, makeDoc('b.md'), 't4');
    expect(r4.reusedExisting).toBe(true);
    expect(r4.tabId).toBe('t1');
    expect(r4.state.tabs).toHaveLength(2);
    expect(r4.state.activeTabId).toBe('t1');

    const r5 = openFileInNewTab(r4.state, makeDoc('c.md'), 't5');
    expect(r5.reusedExisting).toBe(true);
    expect(r5.tabId).toBe('t3');
    expect(r5.state.tabs).toHaveLength(2);
  });

  it('handles latent + draft tab creation, reuse, silent close, and promotion to saved file', () => {
    let state = createEmptyTabsState();
    state = openFileInNewTab(state, makeDoc('notes.md'), 't1').state;

    // + creates a latent draft tab
    const d1 = openDraftTab(state, 'draft-1');
    state = d1.state;
    expect(d1.reusedExisting).toBe(false);
    expect(state.tabs).toHaveLength(2);
    expect(getActiveTab(state)?.isDraft).toBe(true);
    expect(getTabTitle(getActiveTab(state)!)).toBe('New note');

    // Pressing + again while active tab is already an empty draft reuses it
    const d2 = openDraftTab(state, 'draft-2');
    expect(d2.reusedExisting).toBe(true);
    expect(d2.tabId).toBe('draft-1');
    expect(d2.state.tabs).toHaveLength(2);

    // Closing an empty draft does NOT add it to recentlyClosed
    const afterCloseEmpty = closeTab(state, 'draft-1', 1000);
    expect(afterCloseEmpty.tabs).toHaveLength(1);
    expect(afterCloseEmpty.recentlyClosed).toHaveLength(0);
    expect(afterCloseEmpty.activeTabId).toBe('t1');

    // Typing and promoting a draft converts it into a real saved file tab
    state = updateTab(state, 'draft-1', (t) => ({ ...t, content: 'Snabb tanke' }));
    expect(isTabDirty(getActiveTab(state)!)).toBe(true);
    state = promoteDraftTab(state, 'draft-1', {
      path: 'inbox/2026-11-28-1120.md',
      name: '2026-11-28-1120.md',
      etag: 'e1',
      savedContent: 'Snabb tanke',
    });
    const promoted = getActiveTab(state)!;
    expect(promoted.isDraft).toBe(false);
    expect(promoted.path).toBe('inbox/2026-11-28-1120.md');
    expect(getTabTitle(promoted)).toBe('2026-11-28-1120');
    expect(isTabDirty(promoted)).toBe(false);
  });

  it('closes tabs, leaves empty workspace on last tab, and maintains recentlyClosed (max 15, newest first)', () => {
    let state = createEmptyTabsState();
    for (let i = 1; i <= 18; i++) {
      state = openFileInNewTab(state, makeDoc(`file-${i}.md`), `t${i}`).state;
    }

    for (let i = 1; i <= 17; i++) {
      state = closeTab(state, `t${i}`, i * 100);
    }

    expect(state.tabs).toHaveLength(1);
    expect(state.recentlyClosed).toHaveLength(MAX_RECENTLY_CLOSED_TABS);
    // Newest closed (file-17) is first
    expect(state.recentlyClosed[0].path).toBe('file-17.md');
    expect(state.recentlyClosed[MAX_RECENTLY_CLOSED_TABS - 1].path).toBe('file-3.md');

    // Reopening a recently closed file removes it from recentlyClosed and opens a new tab
    state = openFileInNewTab(state, makeDoc('file-17.md'), 'reopen-17').state;
    expect(state.tabs.map((t) => t.path)).toEqual(['file-18.md', 'file-17.md']);
    expect(state.recentlyClosed.some((r) => r.path === 'file-17.md')).toBe(false);

    // Closing remaining tabs leaves activeTabId === null (window stays open)
    state = closeTab(state, 'reopen-17', 9000);
    state = closeTab(state, 't18', 9001);
    expect(state.tabs).toHaveLength(0);
    expect(state.activeTabId).toBeNull();
  });

  it('updates active & inactive tabs on rename/move and auto-closes trashed files', () => {
    let state = createEmptyTabsState();
    state = openFileInNewTab(state, makeDoc('a.md'), 't1').state;
    state = openFileInNewTab(state, makeDoc('dir/b.md'), 't2').state;
    state = openFileInNewTab(state, makeDoc('c.md'), 't3').state;
    state = closeTab(state, 't3', 500);
    // Active is now dir/b.md, a.md is inactive, c.md is in recentlyClosed
    state = switchTab(state, 't1');

    // Rename inactive tab dir/b.md -> dir/b-ny.md
    state = applyFileRenamedOrMoved(state, 'dir/b.md', {
      path: 'dir/b-ny.md',
      name: 'b-ny.md',
      etag: 'new-etag',
    });
    expect(state.tabs.find((t) => t.id === 't2')?.path).toBe('dir/b-ny.md');
    expect(state.tabs.find((t) => t.id === 't2')?.name).toBe('b-ny.md');

    // Rename recently closed c.md -> moved/c2.md
    state = applyFileRenamedOrMoved(state, 'c.md', {
      path: 'moved/c2.md',
      name: 'c2.md',
    });
    expect(state.recentlyClosed[0].path).toBe('moved/c2.md');

    // Trash inactive tab dir/b-ny.md -> closes automatically without adding to recentlyClosed
    state = applyFileTrashed(state, 'dir/b-ny.md');
    expect(state.tabs.map((t) => t.path)).toEqual(['a.md']);
    expect(state.recentlyClosed.some((r) => r.path === 'dir/b-ny.md')).toBe(false);

    // Trash a file that was in recentlyClosed -> pruned from recentlyClosed
    state = applyFileTrashed(state, 'moved/c2.md');
    expect(state.recentlyClosed).toHaveLength(0);
  });

  it('supports Cmd+1..9 and Ctrl+Tab navigation and conflict attention flags', () => {
    let state = createEmptyTabsState();
    for (let i = 1; i <= 11; i++) {
      state = openFileInNewTab(state, makeDoc(`f${i}.md`), `t${i}`).state;
    }

    expect(getTabIdForShortcut(state, 1)).toBe('t1');
    expect(getTabIdForShortcut(state, 5)).toBe('t5');
    // Cmd+9 jumps to last tab when > 9 tabs are open
    expect(getTabIdForShortcut(state, 9)).toBe('t11');

    state = switchTab(state, 't11');
    expect(getAdjacentTabId(state, 1)).toBe('t1');
    expect(getAdjacentTabId(state, -1)).toBe('t10');

    state = updateTab(state, 't2', (t) => ({ ...t, hasConflict: true }));
    expect(isTabAttentionNeeded(state.tabs.find((t) => t.id === 't2')!)).toBe(true);
    expect(isTabAttentionNeeded(state.tabs.find((t) => t.id === 't1')!)).toBe(false);
  });

  it('persists per main folder, excludes empty drafts, filters deleted files on restore, and clears on switch', () => {
    const storage = makeMemoryStorage();
    let state = createEmptyTabsState();
    state = openFileInNewTab(state, makeDoc('one.md'), 't1').state;
    state = openFileInNewTab(state, makeDoc('two.md'), 't2').state;
    state = openFileInNewTab(state, makeDoc('gone.md'), 't3').state;
    state = openFileInNewTab(state, makeDoc('closed-ok.md'), 't4').state;
    state = openFileInNewTab(state, makeDoc('closed-gone.md'), 't5').state;
    state = closeTab(state, 't4', 100);
    state = closeTab(state, 't5', 200);
    state = openDraftTab(state, 'draft-empty').state;

    // Empty draft must NOT be persisted
    const serialized = serializeTabsState(state);
    expect(serialized.openPaths).toEqual(['one.md', 'two.md', 'gone.md']);
    expect(serialized.activePath).toBeNull();

    // Switch to gone.md as active before saving
    state = switchTab(state, 't3');
    savePersistedTabs('/vault/a', state, storage);

    const loaded = loadPersistedTabs('/vault/a', storage)!;
    expect(loaded.openPaths).toEqual(['one.md', 'two.md', 'gone.md']);
    expect(loaded.activePath).toBe('gone.md');

    // On restart, gone.md and closed-gone.md no longer exist on disk -> silently filtered
    const filtered = filterPersistedSnapshot(
      loaded,
      new Set(['one.md', 'two.md', 'closed-ok.md']),
    );
    expect(filtered.openPaths).toEqual(['one.md', 'two.md']);
    expect(filtered.activePath).toBe('one.md');
    expect(filtered.recentlyClosed.map((r) => r.path)).toEqual(['closed-ok.md']);

    // Clearing removes persisted tabs for that main folder
    clearPersistedTabs('/vault/a', storage);
    expect(loadPersistedTabs('/vault/a', storage)).toBeNull();
  });

  it('keeps one timeline per folder alongside boards and separate document tabs', () => {
    let state = openBoardInTab(createEmptyTabsState(), 'A/Project.md', 'Project.md', 'board').state;
    state = openTimelineInTab(state, 'A/Project.md', 'Project.md', 'timeline-a').state;
    state = openTimelineInTab(state, 'B/Project.md', 'Project.md', 'timeline-b').state;
    const reopened = openTimelineInTab(state, 'A/Project.md', 'Project.md', 'unused');
    expect(reopened).toMatchObject({ reusedExisting: true, tabId: 'timeline-a' });
    expect(reopened.state.tabs.map(({ id }) => id)).toEqual(['board', 'timeline-a', 'timeline-b']);
    const timeline = findTabByTimelinePath(reopened.state, 'A/Project.md')!;
    expect(getTabTitle(timeline)).toBe('Project.md');
    expect(isTabDirty({ ...timeline, content: 'changed' })).toBe(false);

    state = openFileInActiveTab(reopened.state, makeDoc('A/Project.md/Note.md'), 'doc').state;
    expect(state.activeTabId).toBe('doc');
    expect(state.tabs.map(({ kind }) => kind)).toEqual(['board', 'timeline', 'timeline', 'doc']);
    expect(state.tabs.find(({ id }) => id === 'timeline-a')).toBe(timeline);
    state = switchTab(state, 'timeline-a');
    expect(openFileInActiveTab(state, makeDoc('A/Project.md/Note.md'), 'unused')).toMatchObject({
      tabId: 'doc', reusedExisting: true,
    });
  });

  it('persists open, active and recently closed timeline entries by kind and path', () => {
    const storage = makeMemoryStorage();
    let state = openFileInNewTab(createEmptyTabsState(), makeDoc('note.md'), 'doc').state;
    state = openBoardInTab(state, 'shared', 'Shared', 'board').state;
    state = closeTab(state, 'board', 100);
    state = openTimelineInTab(state, 'shared', 'Shared', 'timeline-closed').state;
    state = closeTab(state, 'timeline-closed', 200);
    state = openTimelineInTab(state, 'open', 'Open', 'timeline-open').state;

    savePersistedTabs('/main/a', state, storage);
    const snapshot = loadPersistedTabs('/main/a', storage)!;
    expect(snapshot).toMatchObject({
      openPaths: ['note.md'],
      activePath: null,
      openEntries: [{ kind: 'doc', path: 'note.md' }, { kind: 'timeline', path: 'open' }],
      activeEntry: { kind: 'timeline', path: 'open' },
      recentlyClosed: [
        { kind: 'timeline', path: 'shared', name: 'Shared', closedAt: 200 },
        { kind: 'board', path: 'shared', name: 'Shared', closedAt: 100 },
      ],
    });
    const docs = new Set(['note.md']);
    const boards = new Set(['shared']);
    expect(filterPersistedSnapshot(snapshot, docs, boards)).toMatchObject({
      activeEntry: snapshot.activeEntry, recentlyClosed: snapshot.recentlyClosed,
    });
    expect(filterPersistedSnapshot(snapshot, docs, boards, new Set(['open', 'shared']))).toMatchObject({
      openEntries: snapshot.openEntries, recentlyClosed: snapshot.recentlyClosed,
    });
    const filtered = filterPersistedSnapshot(snapshot, docs, boards, new Set());
    expect(filtered.openEntries).toEqual([{ kind: 'doc', path: 'note.md' }]);
    expect(filtered.activeEntry).toEqual({ kind: 'doc', path: 'note.md' });
    expect(filtered.recentlyClosed.map(({ kind }) => kind)).toEqual(['board']);

    state = openTimelineInTab(state, 'shared', 'Shared', 'timeline-reopened').state;
    expect(state.recentlyClosed.map(({ kind }) => kind)).toEqual(['board']);
  });

  it('silently prunes timeline tabs and history for missing folders', () => {
    let state = openBoardInTab(createEmptyTabsState(), 'missing', 'Missing', 'board').state;
    state = openTimelineInTab(state, 'keep', 'Keep', 'timeline-keep').state;
    state = openTimelineInTab(state, 'closed-keep', 'Closed keep', 'closed-keep').state;
    state = closeTab(state, 'closed-keep', 100);
    state = openTimelineInTab(state, 'closed-missing', 'Closed missing', 'closed-missing').state;
    state = closeTab(state, 'closed-missing', 200);
    state = openTimelineInTab(state, 'missing', 'Missing', 'timeline-missing').state;
    state = openFileInNewTab(state, makeDoc('note.md'), 'doc').state;
    state = switchTab(state, 'timeline-missing');

    const dirs = new Set(['keep', 'closed-keep']);
    const pruned = pruneMissingTimelineTabs(state, dirs);
    expect(pruned.tabs.map(({ id }) => id)).toEqual(['board', 'timeline-keep', 'doc']);
    expect(pruned.activeTabId).toBe('doc');
    expect(pruned.recentlyClosed.map(({ path }) => path)).toEqual(['closed-keep']);
    expect(pruneMissingTimelineTabs(pruned, dirs)).toBe(pruned);
  });
});

describe('Cards tabs', () => {
  it('keeps one tab per folder and opens documents alongside it', () => {
    let state = openTimelineInTab(createEmptyTabsState(), 'Ideas', 'Ideas', 'timeline').state;
    state = openCardsInTab(state, 'Ideas', 'Ideas', 'cards').state;
    expect(findTabByCardsPath(state, 'Ideas')?.id).toBe('cards');
    expect(getTabTitle(getActiveTab(state)!)).toBe('Ideas');
    expect(getTabTitle({ kind: 'cards', name: '', isDraft: false })).toBeTruthy();

    state = openFileInActiveTab(state, makeDoc('Ideas/First.md'), 'first').state;
    state = updateTab(state, 'first', (tab) => ({ ...tab, content: 'unsaved' }));
    expect(state.tabs.map(({ id }) => id)).toEqual(['timeline', 'cards', 'first']);
    const reopened = openCardsInTab(state, 'Ideas', 'Ideas', 'duplicate');
    expect(reopened).toMatchObject({ tabId: 'cards', reusedExisting: true });
    expect(reopened.state.tabs).toBe(state.tabs);
    state = openFileInNewTab(reopened.state, makeDoc('Ideas/First.md'), 'duplicate-doc').state;
    expect(getActiveTab(state)?.content).toBe('unsaved');
  });

  it('round-trips open, active and recently closed Cards tabs in storage', () => {
    const storage = makeMemoryStorage();
    let state = openCardsInTab(createEmptyTabsState(), 'First', 'First', 'a').state;
    state = closeTab(state, 'a', 123);
    state = openBoardInTab(state, 'First', 'First', 'board').state;
    state = openCardsInTab(state, 'Second', 'Second', 'b').state;
    savePersistedTabs('Notes', state, storage);
    const snapshot = loadPersistedTabs('Notes', storage)!;
    expect(snapshot).toEqual(serializeTabsState(state));
    expect(snapshot).toMatchObject({
      openPaths: [],
      openEntries: [{ kind: 'board', path: 'First' }, { kind: 'cards', path: 'Second' }],
      activeEntry: { kind: 'cards', path: 'Second' },
      recentlyClosed: [{ kind: 'cards', path: 'First', name: 'First', closedAt: 123 }],
    });
    const filtered = filterPersistedSnapshot(snapshot, new Set(), new Set(['First']), new Set(['First']));
    expect(filtered.openEntries).toEqual([{ kind: 'board', path: 'First' }]);
    expect(filtered.activeEntry).toEqual({ kind: 'board', path: 'First' });
    expect(filtered.recentlyClosed).toEqual(snapshot.recentlyClosed);
    expect(openCardsInTab(state, 'First', 'First', 'reopened').state.recentlyClosed).toEqual([]);
  });

  it('silently prunes missing Cards tabs and their history', () => {
    let state = openCardsInTab(createEmptyTabsState(), 'Gone earlier', 'Gone earlier', 'a').state;
    state = closeTab(state, 'a');
    state = openTimelineInTab(state, 'Gone', 'Gone', 'timeline').state;
    state = openCardsInTab(state, 'Gone', 'Gone', 'b').state;
    expect(pruneMissingCardsTabs(state, new Set(['Gone earlier', 'Gone']))).toBe(state);
    state = pruneMissingCardsTabs(state, new Set());
    expect(state.tabs.map(({ id }) => id)).toEqual(['timeline']);
    expect(state.activeTabId).toBe('timeline');
    expect(state.recentlyClosed).toEqual([]);
  });

  it('returns to Cards view and leaves no history after closing an empty targeted draft', () => {
    const cards = openCardsInTab(createEmptyTabsState(), 'Ideas', 'Ideas', 'cards').state;
    const draft = openDraftTab(cards, 'draft', { targetDir: 'Ideas' }).state;
    expect(serializeTabsState(draft).openEntries).toEqual([{ kind: 'cards', path: 'Ideas' }]);
    const closed = closeTab(draft, 'draft');
    expect(getActiveTab(closed)?.kind).toBe('cards');
    expect(closed.recentlyClosed).toEqual([]);
  });

  it('keeps empty drafts in memory and only reuses the active draft for the same target', () => {
    const inbox = openDraftTab(createEmptyTabsState(), 'inbox');
    const targeted = openDraftTab(inbox.state, 'targeted', { targetDir: 'Ideas' });
    expect(targeted.reusedExisting).toBe(false);
    expect(getActiveTab(targeted.state)).toMatchObject({ isDraft: true, path: '', content: '', targetDir: 'Ideas' });
    expect(serializeTabsState(targeted.state).openEntries).toEqual([]);
    expect(openDraftTab(targeted.state, 'same', { targetDir: 'Ideas' }))
      .toMatchObject({ reusedExisting: true, tabId: 'targeted' });
    expect(openDraftTab(targeted.state, 'different', { targetDir: 'Project' }).reusedExisting).toBe(false);
    expect(openDraftTab(targeted.state, 'another-inbox').reusedExisting).toBe(false);
    const typed = updateTab(targeted.state, 'targeted', (draft) => ({ ...draft, content: 'a' }));
    expect(openDraftTab(typed, 'new', { targetDir: 'Ideas' }).reusedExisting).toBe(false);
    const created = promoteDraftTab(typed, 'targeted', makeDoc('Ideas/New.md', 'a'));
    expect(getActiveTab(created)?.targetDir).toBeUndefined();
    expect(serializeTabsState(created).openEntries).toEqual([{ kind: 'doc', path: 'Ideas/New.md' }]);
  });

  it('reorders tabs forward and backward without changing activeTabId, buffers, drafts, or conflicts', () => {
    let state = createEmptyTabsState();
    state = openFileInNewTab(state, makeDoc('a.md', 'alpha'), 't1').state;
    state = openFileInNewTab(state, makeDoc('b.md', 'beta'), 't2').state;
    state = openDraftTab(state, 't3').state;
    state = openFileInNewTab(state, makeDoc('d.md', 'delta'), 't4').state;
    state = updateTab(state, 't2', (t) => ({ ...t, content: 'unsaved beta', hasConflict: true }));
    state = switchTab(state, 't1');

    // Move passive tab t4 next to active tab t1 (backward)
    const afterBack = reorderTabs(state, 't4', 't2');
    expect(afterBack.tabs.map((t) => t.id)).toEqual(['t1', 't4', 't2', 't3']);
    expect(afterBack.activeTabId).toBe('t1');

    // Move active tab t1 to last position (forward)
    const afterForward = reorderTabs(afterBack, 't1', 't3');
    expect(afterForward.tabs.map((t) => t.id)).toEqual(['t4', 't2', 't3', 't1']);
    expect(afterForward.activeTabId).toBe('t1');

    // Move to first position
    const afterToFirst = reorderTabs(afterForward, 't3', 't4');
    expect(afterToFirst.tabs.map((t) => t.id)).toEqual(['t3', 't4', 't2', 't1']);
    expect(afterToFirst.activeTabId).toBe('t1');

    // Draft, unsaved content, and conflict status stay bound to their tab ids
    const movedConflict = afterToFirst.tabs.find((t) => t.id === 't2');
    const movedDraft = afterToFirst.tabs.find((t) => t.id === 't3');
    expect(movedConflict).toMatchObject({ content: 'unsaved beta', hasConflict: true, path: 'b.md' });
    expect(movedDraft).toMatchObject({ isDraft: true, path: '' });

    // Shortcuts, adjacent navigation, and persistence reflect the new order
    expect(getTabIdForShortcut(afterToFirst, 1)).toBe('t3');
    expect(getTabIdForShortcut(afterToFirst, 2)).toBe('t4');
    expect(getTabIdForShortcut(afterToFirst, 3)).toBe('t2');
    expect(getTabIdForShortcut(afterToFirst, 4)).toBe('t1');
    expect(getAdjacentTabId(afterToFirst, 1)).toBe('t3');
    expect(getAdjacentTabId(afterToFirst, -1)).toBe('t2');

    const snapshot = serializeTabsState(afterToFirst);
    expect(snapshot.openPaths).toEqual(['d.md', 'b.md', 'a.md']);
    expect(snapshot.openEntries).toEqual([
      { kind: 'doc', path: 'd.md' },
      { kind: 'doc', path: 'b.md' },
      { kind: 'doc', path: 'a.md' },
    ]);
    expect(snapshot.activePath).toBe('a.md');
  });

  it('treats reorderTabs as a no-op for same id, missing id, or 0-1 tabs', () => {
    const empty = createEmptyTabsState();
    expect(reorderTabs(empty, 'a', 'b')).toBe(empty);

    const single = openFileInNewTab(empty, makeDoc('only.md'), 't1').state;
    expect(reorderTabs(single, 't1', 't1')).toBe(single);
    expect(reorderTabs(single, 't1', 'missing')).toBe(single);

    const two = openFileInNewTab(single, makeDoc('two.md'), 't2').state;
    expect(reorderTabs(two, 't1', 't1')).toBe(two);
    expect(reorderTabs(two, 'missing', 't2')).toBe(two);
    expect(reorderTabs(two, 't1', 'missing')).toBe(two);
  });

  it('updates tab content, etag, format metadata and clamps selection on rename with heading sync', () => {
    let state = createEmptyTabsState();
    state = openFileInNewTab(state, makeDoc('Notes/Gammal.md', '# En lång gammal rubrik\n\nText'), 't1').state;
    state = updateTab(state, 't1', (t) => ({
      ...t,
      selectionAnchor: 28,
      selectionHead: 28,
    }));

    state = applyFileRenamedOrMoved(state, 'Notes/Gammal.md', {
      path: 'Notes/Ny.md',
      name: 'Ny.md',
      etag: 'etag-after-h1',
      mtime: '2026-12-13T12:00:00.000Z',
      size: 11,
      content: '# Ny\n\nText',
      savedContent: '# Ny\n\nText',
      hasBom: false,
      lineEnding: '\r\n',
      textFormat: { hasBom: false, lineEnding: '\r\n' },
    });

    const tab = state.tabs[0];
    expect(tab).toMatchObject({
      path: 'Notes/Ny.md',
      name: 'Ny.md',
      etag: 'etag-after-h1',
      mtime: '2026-12-13T12:00:00.000Z',
      size: 11,
      content: '# Ny\n\nText',
      savedContent: '# Ny\n\nText',
      hasBom: false,
      lineEnding: '\r\n',
      selectionAnchor: 10,
      selectionHead: 10,
    });
    expect(isTabDirty(tab)).toBe(false);

    // When heading sync fails after a rename, omitting etag keeps the old etag so tab switch detects drift
    const afterFailedHeadingSync = applyFileRenamedOrMoved(state, 'Notes/Ny.md', {
      path: 'Notes/Annan.md',
      name: 'Annan.md',
    });
    expect(afterFailedHeadingSync.tabs[0]).toMatchObject({
      path: 'Notes/Annan.md',
      name: 'Annan.md',
      etag: 'etag-after-h1',
      content: '# Ny\n\nText',
    });
  });
});
