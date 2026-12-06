import { describe, expect, it } from 'vitest';
import {
  buildFileTree,
  clearZoomedDir,
  filterDirsForZoom,
  filterFilesForZoom,
  formatZoomSearchParent,
  getSubtreeForZoom,
  loadZoomedDir,
  saveZoomedDir,
  validateZoomedDir,
} from '../../web/src/lib/storage.js';

function createMemoryStorage(shouldThrow = false): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => {
      if (shouldThrow) throw new Error('blocked');
      return map.get(key) ?? null;
    },
    setItem: (key, value) => {
      if (shouldThrow) throw new Error('blocked');
      map.set(key, value);
    },
    removeItem: (key) => {
      if (shouldThrow) throw new Error('blocked');
      map.delete(key);
    },
  };
}

describe('Mappzoom i filbläddraren (storage.ts)', () => {
  const dirs = [
    'app',
    'app/docs',
    'app-2',
    'app-2/notes',
    'priv-ai',
    'priv-ai/simp-md',
    'priv-ai/simp-md/ideas',
    'priv-ai/tom-mapp',
  ];
  const files = [
    'rot.md',
    'app/readme.md',
    'app/docs/guide.md',
    'app-2/other.md',
    'priv-ai/root.md',
    'priv-ai/simp-md/Översikt.md',
    'priv-ai/simp-md/ideas/zoom.md',
  ];

  it('filtrerar dirs och files strikt inom vald mapp utan att blanda ihop prefix (app vs app-2)', () => {
    expect(filterDirsForZoom(dirs, 'app')).toEqual(['app/docs']);
    expect(filterFilesForZoom(files, 'app')).toEqual(['app/readme.md', 'app/docs/guide.md']);

    expect(filterDirsForZoom(dirs, 'priv-ai/simp-md')).toEqual(['priv-ai/simp-md/ideas']);
    expect(filterFilesForZoom(files, 'priv-ai/simp-md')).toEqual([
      'priv-ai/simp-md/Översikt.md',
      'priv-ai/simp-md/ideas/zoom.md',
    ]);

    expect(filterDirsForZoom(dirs, null)).toEqual(dirs);
    expect(filterFilesForZoom(files, null)).toEqual(files);
  });

  it('extraherar korrekt subträd för nästlad mapp, tom mapp och rotläge', () => {
    const tree = buildFileTree(dirs, files);

    expect(getSubtreeForZoom(tree, null)).toBe(tree);

    const simpSubtree = getSubtreeForZoom(tree, 'priv-ai/simp-md');
    expect(simpSubtree.map((n) => `${n.type}:${n.name}`)).toEqual([
      'dir:ideas',
      'file:Översikt.md',
    ]);

    const ideasSubtree = getSubtreeForZoom(tree, 'priv-ai/simp-md/ideas');
    expect(ideasSubtree.map((n) => n.path)).toEqual(['priv-ai/simp-md/ideas/zoom.md']);

    const emptySubtree = getSubtreeForZoom(tree, 'priv-ai/tom-mapp');
    expect(emptySubtree).toEqual([]);
  });

  it('formaterar sökresultatens föräldrasökväg relativt inzoomad mapp', () => {
    expect(formatZoomSearchParent('priv-ai/simp-md/Översikt.md', 'priv-ai/simp-md')).toBe('');
    expect(formatZoomSearchParent('priv-ai/simp-md/ideas/zoom.md', 'priv-ai/simp-md')).toBe(
      'ideas',
    );
    expect(formatZoomSearchParent('priv-ai/simp-md/ideas/zoom.md', null)).toBe(
      'priv-ai/simp-md/ideas',
    );
  });

  it('validerar zoomedDir mot aktuell dirs-lista och återställer till null om mappen försvunnit', () => {
    expect(validateZoomedDir('priv-ai/simp-md', dirs)).toBe('priv-ai/simp-md');
    expect(validateZoomedDir('priv-ai/borttagen', dirs)).toBeNull();
    expect(validateZoomedDir(null, dirs)).toBeNull();
  });

  it('flyttar den gamla zoomnyckeln och kan sedan rensa zoomningen', () => {
    const storage = createMemoryStorage();
    storage.setItem('simp-md:zoomed-dir', ' Notes ');
    expect(loadZoomedDir(storage)).toBe('Notes');
    expect(storage.getItem('fovea:zoomed-dir')).toBe('Notes');
    expect(storage.getItem('simp-md:zoomed-dir')).toBeNull();

    storage.setItem('simp-md:zoomed-dir', 'Old');
    expect(loadZoomedDir(storage)).toBe('Notes');
    clearZoomedDir(storage);
    expect(loadZoomedDir(storage)).toBeNull();
  });

  it('läser, sparar och rensar sessionStorage med tyst fallback vid fel', () => {
    const storage = createMemoryStorage();
    expect(loadZoomedDir(storage)).toBeNull();

    saveZoomedDir('priv-ai/simp-md', storage);
    expect(loadZoomedDir(storage)).toBe('priv-ai/simp-md');

    clearZoomedDir(storage);
    expect(loadZoomedDir(storage)).toBeNull();

    const broken = createMemoryStorage(true);
    expect(() => saveZoomedDir('app', broken)).not.toThrow();
    expect(loadZoomedDir(broken)).toBeNull();
    expect(() => clearZoomedDir(broken)).not.toThrow();
  });
});
