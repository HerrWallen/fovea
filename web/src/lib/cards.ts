import type { CardFile } from '../api';
import { canOpenTimelineFolder } from './timeline';

export type CardsSortMode = 'mtime' | 'created' | 'title' | 'words';
export type CardsSortDirection = 'asc' | 'desc';

export interface CardsSort {
  mode: CardsSortMode;
  direction: CardsSortDirection;
}

export const DEFAULT_CARDS_SORT: Readonly<CardsSort> = { mode: 'mtime', direction: 'desc' };
const SORT_KEY = 'fovea:cards-sort';
const titleCollator = new Intl.Collator('sv', { numeric: true, sensitivity: 'base' });

export function canOpenCardsFolder(path: string, assetsDir: string, activeTemplatesDir: string): boolean {
  return canOpenTimelineFolder(path, assetsDir, activeTemplatesDir) &&
    !path.includes('\0') && !path.includes('\\') &&
    path.split('/').every((part) => part && !part.startsWith('.') && !/^[a-z]:/i.test(part));
}

export function sortCards(cards: readonly CardFile[], sort: CardsSort = DEFAULT_CARDS_SORT): CardFile[] {
  return [...cards].sort((a, b) => {
    let order: number;
    switch (sort.mode) {
      case 'title':
        order = titleCollator.compare(a.title, b.title);
        break;
      case 'words':
        order = a.wordCount - b.wordCount;
        break;
      default:
        order = Date.parse(a[sort.mode]) - Date.parse(b[sort.mode]);
    }
    const direction = sort.direction === 'asc' ? 1 : -1;
    const comparison = order * direction || titleCollator.compare(a.title, b.title) ||
      titleCollator.compare(a.path, b.path);
    if (comparison || a.path === b.path) return comparison;
    return a.path < b.path ? -1 : 1;
  });
}

function normalizeQuery(value: string): string {
  return value.normalize('NFC').toLowerCase();
}

export function filterCards(cards: readonly CardFile[], query: string): CardFile[] {
  const match = normalizeQuery(query.trim());
  if (!match) return [...cards];
  return cards.filter(({ title, name, tags, excerpt }) =>
    [title, name.replace(/\.md$/i, ''), ...tags, excerpt].some((value) => normalizeQuery(value).includes(match)),
  );
}

export function loadCardsSort(storage?: Pick<Storage, 'getItem'>): CardsSort {
  try {
    const raw = (storage ?? localStorage).getItem(SORT_KEY);
    if (raw) {
      const { mode, direction } = JSON.parse(raw) as Partial<CardsSort>;
      if ((mode === 'mtime' || mode === 'created' || mode === 'title' || mode === 'words') &&
          (direction === 'asc' || direction === 'desc')) {
        return { mode, direction };
      }
    }
  } catch {
    // The default also applies when storage is unavailable.
  }
  return { ...DEFAULT_CARDS_SORT };
}

export function saveCardsSort(sort: CardsSort, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(SORT_KEY, JSON.stringify(sort));
  } catch {
    // The current view can still use the chosen sort.
  }
}
