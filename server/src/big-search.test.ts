import { describe, expect, it } from 'vitest';
import {
  buildBigSearchLeftItems,
  createInitialBigSearchSelection,
  flattenContentHits,
  getEffectiveSearchDir,
  reconcileBigSearchSelection,
  resolveBigSearchEnterTarget,
  resolveBigSearchOpenState,
  shouldExitZoomForFolder,
  stepBigSearchSelection,
  switchBigSearchColumn,
} from '../../web/src/lib/big-search.js';
import {
  loadRecentFiles,
  pruneRecentFiles,
  pushRecentFile,
  replaceRecentFile,
  saveRecentFiles,
} from '../../web/src/lib/storage.js';

function createMemoryStorage() {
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

describe('Storsök ren logik (big-search.ts)', () => {
  it('följer prioritet: brygga → enkelrads-markering (⌘⇧F) → senaste sessionsterm → tomt', () => {
    const memory = { query: 'gammal', zoomedDir: null, scopeMode: 'all' as const };

    // 1. Brygga vinner alltid över markering och sessionsminne
    const fromBridge = resolveBigSearchOpenState({
      source: 'bridge',
      bridgeQuery: '  från-sidopanel  ',
      editorSelection: 'markerad',
      memory,
      zoomedDir: null,
      dirs: ['Projekt'],
    });
    expect(fromBridge).toEqual({
      query: 'från-sidopanel',
      selectAll: false,
      scopeMode: 'all',
    });

    // 2. Enkelrads-markering vinner vid kortkommando, helmarkerad
    const fromShortcut = resolveBigSearchOpenState({
      source: 'shortcut',
      editorSelection: 'arkitektur',
      memory,
      zoomedDir: null,
      dirs: ['Projekt'],
    });
    expect(fromShortcut).toEqual({
      query: 'arkitektur',
      selectAll: true,
      scopeMode: 'all',
    });

    // Flerradsmarkering ignoreras och faller tillbaka till sessionsminne
    const multilineSelection = resolveBigSearchOpenState({
      source: 'shortcut',
      editorSelection: 'rad 1\nrad 2',
      memory,
      zoomedDir: null,
      dirs: ['Projekt'],
    });
    expect(multilineSelection).toEqual({
      query: 'gammal',
      selectAll: true,
      scopeMode: 'all',
    });

    // Knapp-öppning använder inte editorns markering utan senaste term (helmarkerad)
    const fromButton = resolveBigSearchOpenState({
      source: 'button',
      editorSelection: 'markerad',
      memory,
      zoomedDir: null,
      dirs: ['Projekt'],
    });
    expect(fromButton).toEqual({
      query: 'gammal',
      selectAll: true,
      scopeMode: 'all',
    });
  });

  it('bevarar valt sökomfång vid oförändrad Mappzoom och nollställer när Mappzoom ändras eller försvinner', () => {
    // Aktiv Mappzoom utan minne -> startar i zoom
    const freshZoom = resolveBigSearchOpenState({
      source: 'button',
      memory: null,
      zoomedDir: 'Projekt/App',
      dirs: ['Projekt', 'Projekt/App', 'Annat'],
    });
    expect(freshZoom.scopeMode).toBe('zoom');

    // Användaren växlade till 'all' under samma Mappzoom -> bevaras vid återöppning
    const reopenedSameZoom = resolveBigSearchOpenState({
      source: 'shortcut',
      memory: { query: 'design', zoomedDir: 'Projekt/App', scopeMode: 'all' },
      zoomedDir: 'Projekt/App',
      dirs: ['Projekt', 'Projekt/App', 'Annat'],
    });
    expect(reopenedSameZoom).toEqual({
      query: 'design',
      selectAll: true,
      scopeMode: 'all',
    });

    // Mappzoom ändrades till annan mapp -> minne ogiltigförklaras och omfång startar i nya zoomen
    const changedZoom = resolveBigSearchOpenState({
      source: 'button',
      memory: { query: 'design', zoomedDir: 'Projekt/App', scopeMode: 'all' },
      zoomedDir: 'Annat',
      dirs: ['Projekt', 'Projekt/App', 'Annat'],
    });
    expect(changedZoom).toEqual({
      query: '',
      selectAll: false,
      scopeMode: 'zoom',
    });

    // Inzoomad mapp försvann på disk -> faller tyst tillbaka till hela huvudmappen
    const vanishedZoom = resolveBigSearchOpenState({
      source: 'button',
      memory: null,
      zoomedDir: 'Borttagen',
      dirs: ['Projekt', 'Annat'],
    });
    expect(vanishedZoom.scopeMode).toBe('all');
    expect(getEffectiveSearchDir('Borttagen', 'zoom', ['Projekt', 'Annat'])).toBeNull();
  });

  it('filtrerar Senast öppnade filer mot befintliga filer i aktivt sökomfång vid tomt sökfält', () => {
    const dirs = ['Projekt', 'Annat'];
    const files = ['Projekt/a.md', 'Projekt/b.md', 'Annat/c.md'];
    const recentFiles = ['Annat/c.md', 'Borttagen.md', 'Projekt/a.md'];

    const allRecent = buildBigSearchLeftItems({
      query: '',
      dirs,
      files,
      recentFiles,
      activeDir: null,
    });
    expect(allRecent.map((i) => i.path)).toEqual(['Annat/c.md', 'Projekt/a.md']);
    expect(allRecent.every((i) => i.kind === 'recent')).toBe(true);

    const scopedRecent = buildBigSearchLeftItems({
      query: '',
      dirs,
      files,
      recentFiles,
      activeDir: 'Projekt',
    });
    expect(scopedRecent.map((i) => i.path)).toEqual(['Projekt/a.md']);
  });

  it('auto-väljer första högerträffen när vänster har 0 träffar, men respekterar användarens egen navigering', () => {
    // 0 vänster, 0 höger under laddning -> sedan 3 högerträffar anländer
    let sel = createInitialBigSearchSelection(0, 0);
    expect(sel).toEqual({ column: 'left', index: -1, userNavigated: false });

    sel = reconcileBigSearchSelection(sel, 0, 3);
    expect(sel).toEqual({ column: 'right', index: 0, userNavigated: false });

    // Om vänster har 2 träffar och användaren pilat till index 1, får nya högerträffar inte köra över
    let userSel = createInitialBigSearchSelection(2, 0);
    userSel = stepBigSearchSelection(userSel, 1, 2, 0);
    expect(userSel).toEqual({ column: 'left', index: 1, userNavigated: true });

    const afterAsync = reconcileBigSearchSelection(userSel, 2, 5);
    expect(afterAsync).toEqual({ column: 'left', index: 1, userNavigated: true });

    // Tab växlar till höger kolumn och tillbaka
    const switched = switchBigSearchColumn(afterAsync, 2, 5);
    expect(switched).toEqual({ column: 'right', index: 0, userNavigated: true });
    const back = switchBigSearchColumn(switched, 2, 5);
    expect(back).toEqual({ column: 'left', index: 0, userNavigated: true });
  });

  it('löser Enter-mål med fallback till första tillgängliga träff', () => {
    const rightItems = flattenContentHits(
      [
        {
          path: 'Projekt/notis.md',
          name: 'notis.md',
          totalMatches: 1,
          snippets: [{ line: 7, column: 3, text: 'hej salvia', matchStart: 4, matchLength: 6 }],
        },
      ],
      null,
      'salvia',
    );
    const target = resolveBigSearchEnterTarget(
      { column: 'left', index: -1, userNavigated: false },
      [],
      rightItems,
    );
    expect(target?.side).toBe('right');
    if (target?.side === 'right') {
      expect(target.item.path).toBe('Projekt/notis.md');
      expect(target.item.line).toBe(7);
    }
  });

  it('avgör korrekt när Mappzoom ska avslutas vid klick på mapp', () => {
    expect(shouldExitZoomForFolder('Annat', null)).toBe(false);
    expect(shouldExitZoomForFolder('Projekt', 'Projekt')).toBe(false);
    expect(shouldExitZoomForFolder('Projekt/Sub', 'Projekt')).toBe(false);
    expect(shouldExitZoomForFolder('Annat', 'Projekt')).toBe(true);
    expect(shouldExitZoomForFolder('Projekt2', 'Projekt')).toBe(true);
  });
});

describe('recentFiles per Huvudmapp (storage.ts)', () => {
  it('isolerar senast öppnade filer mellan olika huvudmappar och bevarar standardnyckel på webben', () => {
    const store = createMemoryStorage();

    // Webb (utan scopeKey)
    pushRecentFile([], 'webb-a.md', null, store);
    expect(loadRecentFiles(null, store)).toEqual(['webb-a.md']);

    // Huvudmapp A
    let mappA = pushRecentFile([], 'a/fil1.md', '/vaults/A', store);
    mappA = pushRecentFile(mappA, 'a/fil2.md', '/vaults/A', store);
    expect(loadRecentFiles('/vaults/A', store)).toEqual(['a/fil2.md', 'a/fil1.md']);

    // Huvudmapp B ser inte Huvudmapp A:s filer
    expect(loadRecentFiles('/vaults/B', store)).toEqual([]);
    pushRecentFile([], 'b/enda.md', '/vaults/B', store);
    expect(loadRecentFiles('/vaults/B', store)).toEqual(['b/enda.md']);
    expect(loadRecentFiles('/vaults/A', store)).toEqual(['a/fil2.md', 'a/fil1.md']);

    // Byte av namn & rensning i Huvudmapp A påverkar inte B eller webb
    const renamed = replaceRecentFile(mappA, 'a/fil1.md', 'a/ny.md', '/vaults/A', store);
    expect(loadRecentFiles('/vaults/A', store)).toEqual(['a/fil2.md', 'a/ny.md']);

    pruneRecentFiles(renamed, new Set(['a/ny.md']), '/vaults/A', store);
    expect(loadRecentFiles('/vaults/A', store)).toEqual(['a/ny.md']);
    expect(loadRecentFiles('/vaults/B', store)).toEqual(['b/enda.md']);
    expect(loadRecentFiles(null, store)).toEqual(['webb-a.md']);

    saveRecentFiles([], '/vaults/B', store);
    expect(loadRecentFiles('/vaults/B', store)).toEqual([]);
    expect(loadRecentFiles('/vaults/A', store)).toEqual(['a/ny.md']);
  });
});
