import { describe, expect, it, vi } from 'vitest';
import { triggerBackgroundSave } from '../../web/src/lib/background-save.js';
import { indentListItem } from '../../web/src/lib/list-ops.js';
import { computeFormatEdit } from '../../web/src/lib/markdown-format.js';
import {
  clearLastOpenFile,
  loadLastOpenFile,
  saveLastOpenFile,
} from '../../web/src/lib/storage.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('Mobilens formatkommandon', () => {
  it('cyklar rubriknivå H1 -> H2 -> H3 -> vanlig text via headingCycle', () => {
    const h1 = computeFormatEdit('Anteckning', 0, 0, 'headingCycle');
    expect(h1.doc).toBe('# Anteckning');

    const h2 = computeFormatEdit(h1.doc, 2, 2, 'headingCycle');
    expect(h2.doc).toBe('## Anteckning');

    const h3 = computeFormatEdit(h2.doc, 3, 3, 'headingCycle');
    expect(h3.doc).toBe('### Anteckning');

    const plain = computeFormatEdit(h3.doc, 4, 4, 'headingCycle');
    expect(plain.doc).toBe('Anteckning');
  });

  it('stöder fet, kursiv, understruken, punktlista, bockruta samt indrag/utdrag', () => {
    expect(computeFormatEdit('ord', 0, 3, 'bold').doc).toBe('**ord**');
    expect(computeFormatEdit('ord', 0, 3, 'italic').doc).toBe('*ord*');
    expect(computeFormatEdit('ord', 0, 3, 'underline').doc).toBe('<u>ord</u>');
    expect(computeFormatEdit('punkt', 0, 5, 'bullet').doc).toBe('- punkt');
    expect(computeFormatEdit('uppgift', 0, 7, 'checkbox').doc).toBe('- [ ] uppgift');

    const indented = indentListItem(['- A', '- B'], 1, 'indent');
    expect(indented?.lines).toEqual(['- A', '  - B']);
    const outdented = indentListItem(indented!.lines, 1, 'outdent');
    expect(outdented?.lines).toEqual(['- A', '- B']);
  });
});

describe('lastOpenFile-minne för återöppning efter OS-omstart', () => {
  it('sparar senast öppna fil och rensar vid aktiv Tillbaka-navigering', () => {
    const storage = createMemoryStorage();
    expect(loadLastOpenFile(storage)).toBeNull();

    saveLastOpenFile('Inbox/2026-11-24-1555.md', storage);
    expect(loadLastOpenFile(storage)).toBe('Inbox/2026-11-24-1555.md');

    clearLastOpenFile(storage);
    expect(loadLastOpenFile(storage)).toBeNull();
  });
});

describe('Bakgrundssparning med keepalive vid app-byte / pagehide', () => {
  it('skickar keepalive-sparning med etag när osparade ändringar finns', () => {
    const sender = vi.fn().mockResolvedValue(undefined);
    const dispatched = triggerBackgroundSave(
      {
        path: 'notes/ide.md',
        content: 'Ny text',
        savedContent: 'Gammal text',
        etag: 'etag-123',
      },
      sender,
    );

    expect(dispatched).toBe(true);
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sender).toHaveBeenCalledWith('notes/ide.md', 'Ny text', 'etag-123');
  });

  it('gör inget anrop när dokumentet redan är sparat, är utkast eller blockerat av 409/401/404', () => {
    const sender = vi.fn().mockResolvedValue(undefined);

    // Redan sparat
    expect(
      triggerBackgroundSave(
        { path: 'a.md', content: 'Samma', savedContent: 'Samma', etag: 'e1' },
        sender,
      ),
    ).toBe(false);

    // Utkast
    expect(
      triggerBackgroundSave(
        { path: '', content: 'Hej', savedContent: '', etag: '', isDraft: true },
        sender,
      ),
    ).toBe(false);

    // Blockerat av 409/401/404
    expect(
      triggerBackgroundSave(
        { path: 'a.md', content: 'Ändrad', savedContent: 'Org', etag: 'e1', blocked: true },
        sender,
      ),
    ).toBe(false);

    expect(sender).not.toHaveBeenCalled();
  });
});
