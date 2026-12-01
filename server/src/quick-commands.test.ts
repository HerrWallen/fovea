import { describe, expect, it } from 'vitest';
import {
  applyQuickCommandToDoc,
  canTriggerAtQuickCommand,
  extractAtFilter,
  filterQuickCommands,
  QUICK_COMMANDS,
  remapQuickSessionRange,
} from '../../web/src/lib/quick-commands.js';
import {
  buildMarkdownDocumentLink,
  computeRelativeMarkdownPath,
  escapeMarkdownLinkText,
  resolveRelativeMarkdownLink,
  unescapeMarkdownLinkText,
} from '../../web/src/lib/markdown-link.js';

describe('Snabbkommandon: @-trigger och filtrering', () => {
  it('triggar endast i början av rad eller efter mellanslag/tab, inte i mejladresser', () => {
    expect(canTriggerAtQuickCommand('@', 0)).toBe(true);
    expect(canTriggerAtQuickCommand('Hej\n@', 4)).toBe(true);
    expect(canTriggerAtQuickCommand('Hej @', 4)).toBe(true);
    expect(canTriggerAtQuickCommand('Hej\t@', 4)).toBe(true);

    expect(canTriggerAtQuickCommand('namn@domän.se', 4)).toBe(false);
    expect(canTriggerAtQuickCommand('ord@', 3)).toBe(false);
    expect(canTriggerAtQuickCommand('123@', 3)).toBe(false);
  });

  it('extraherar live-filter och stänger vid mellanslag, radbrytning eller borttaget @', () => {
    expect(extractAtFilter('@', 0, 1)).toEqual({ active: true, query: '' });
    expect(extractAtFilter('@kod', 0, 4)).toEqual({ active: true, query: 'kod' });
    expect(extractAtFilter('Text @rubrik', 5, 12)).toEqual({ active: true, query: 'rubrik' });

    // Mellanslag eller radbrytning stänger filtret
    expect(extractAtFilter('@Anna ', 0, 6)).toEqual({ active: false, query: '' });
    expect(extractAtFilter('@kod\n', 0, 5)).toEqual({ active: false, query: '' });

    // Borttaget @ eller markör före @ stänger
    expect(extractAtFilter('', 0, 0)).toEqual({ active: false, query: '' });
    expect(extractAtFilter('abc', 0, 1)).toEqual({ active: false, query: '' });
    expect(extractAtFilter('@kod', 0, 0)).toEqual({ active: false, query: '' });
  });

  it('listar alla 11 kommandon i fast ordning och filtrerar rätt', () => {
    expect(QUICK_COMMANDS.map((c) => [c.shortcutDigit, c.label])).toEqual([
      ['1', 'Checkbox'],
      ['2', 'Länk till dokument'],
      ['3', 'Kodblock'],
      ['4', 'Inline-kod'],
      ['5', 'Citat'],
      ['6', 'Avskiljare'],
      ['7', 'Rubrik 1'],
      ['8', 'Rubrik 2'],
      ['9', 'Rubrik 3'],
      ['0', 'Punktlista'],
      [null, 'Numrerad lista'],
    ]);

    expect(filterQuickCommands('').length).toBe(11);
    expect(filterQuickCommands('kod').map((c) => c.id)).toEqual(['codeBlock', 'inlineCode']);
    expect(filterQuickCommands('zzz')).toEqual([]);
  });
});

describe('Snabbkommandon: applicering på dokument', () => {
  it('skapar checkbox från @ på tom rad och tar bort @', () => {
    const res = applyQuickCommandToDoc('@', 0, 1, 'checkbox', 'at');
    expect(res).not.toBeNull();
    expect(res!.doc).toBe('- [ ] ');
    expect(res!.selectionFrom).toBe(6);
    expect(res!.selectionTo).toBe(6);
  });

  it('formaterar hela raden vid @ mitt i en rad (t.ex. Köp @mjölk -> - [ ] Köp mjölk)', () => {
    const res = applyQuickCommandToDoc('Köp @mjölk', 4, 5, 'checkbox', 'at');
    expect(res).not.toBeNull();
    expect(res!.doc).toBe('- [ ] Köp mjölk');

    const filteredRes = applyQuickCommandToDoc('Köp @chmjölk', 4, 7, 'checkbox', 'at');
    expect(filteredRes!.doc).toBe('- [ ] Köp mjölk');
  });

  it('infogar kodblock och inline-kod med rätt markörposition och markering', () => {
    const blockAt = applyQuickCommandToDoc('@kod', 0, 4, 'codeBlock', 'at');
    expect(blockAt!.doc).toBe('```\n\n```');
    expect(blockAt!.selectionFrom).toBe(4);
    expect(blockAt!.selectionTo).toBe(4);

    const inlineSel = applyQuickCommandToDoc('test kod här', 5, 8, 'inlineCode', 'shortcut');
    expect(inlineSel!.doc).toBe('test `kod` här');
    expect(inlineSel!.selectionFrom).toBe(6);
    expect(inlineSel!.selectionTo).toBe(9);

    const blockSel = applyQuickCommandToDoc('const x = 1;', 0, 12, 'codeBlock', 'shortcut');
    expect(blockSel!.doc).toBe('```\nconst x = 1;\n```');
    expect(blockSel!.selectionFrom).toBe(4);
    expect(blockSel!.selectionTo).toBe(16);
  });

  it('infogar avskiljare utan Setext-rubrik och bevarar markering vid genväg', () => {
    const hrEmpty = applyQuickCommandToDoc('@', 0, 1, 'hr', 'at');
    expect(hrEmpty!.doc).toBe('---\n');

    const hrAfterText = applyQuickCommandToDoc('Rubriktext\n@', 11, 12, 'hr', 'at');
    expect(hrAfterText!.doc).toBe('Rubriktext\n\n---\n');

    const hrWithSelection = applyQuickCommandToDoc(
      'Markerad rad\nNästa rad',
      0,
      8,
      'hr',
      'shortcut',
    );
    expect(hrWithSelection!.doc).toBe('Markerad rad\n\n---\n\nNästa rad');
    expect(hrWithSelection!.selectionFrom).toBe(0);
    expect(hrWithSelection!.selectionTo).toBe(8);
  });

  it('applicerar rubriker, citat och listor som en enda minimal ändring', () => {
    expect(applyQuickCommandToDoc('Text @', 4, 6, 'h1', 'at')!.doc).toBe('# Text');
    expect(applyQuickCommandToDoc('Text @', 4, 6, 'h2', 'at')!.doc).toBe('## Text');
    expect(applyQuickCommandToDoc('Text @', 4, 6, 'h3', 'at')!.doc).toBe('### Text');
    expect(applyQuickCommandToDoc('Text @', 4, 6, 'quote', 'at')!.doc).toBe('> Text');
    expect(applyQuickCommandToDoc('Text @', 4, 6, 'bullet', 'at')!.doc).toBe('- Text');
    expect(applyQuickCommandToDoc('Text @', 4, 6, 'ordered', 'at')!.doc).toBe('1. Text');

    const edit = applyQuickCommandToDoc('Rad 1\nRad 2 @', 11, 13, 'checkbox', 'at')!;
    expect(edit.doc).toBe('Rad 1\n- [ ] Rad 2');
    // Minimal redigering lämnar 'Rad 1\n' orörd (from >= 6)
    expect(edit.from).toBeGreaterThanOrEqual(6);
  });
});

describe('Relativa Markdown-länkar och segmentkodning', () => {
  it('beräknar relativa sökvägar över mappar och kodar specialtecken per segment', () => {
    expect(computeRelativeMarkdownPath('Anteckning.md', 'Mapp/Min fil#1.md')).toBe(
      'Mapp/Min%20fil%231.md',
    );
    expect(computeRelativeMarkdownPath('A/B/Källfil.md', 'A/C/Mål (100%).md')).toBe(
      '../C/M%C3%A5l%20%28100%25%29.md',
    );
    expect(computeRelativeMarkdownPath('A/Fil 1.md', 'A/Fil [2].md')).toBe('Fil%20%5B2%5D.md');
  });

  it('escapar länktext med hakparenteser och radbrytningar och bygger komplett länk', () => {
    expect(escapeMarkdownLinkText('Text [med]\nradbrytning')).toBe('Text \\[med\\] radbrytning');
    expect(unescapeMarkdownLinkText('Text \\[med\\] radbrytning')).toBe('Text [med] radbrytning');

    expect(
      buildMarkdownDocumentLink('Dagbok/2026.md', 'Mapp/Min fil#1.md', 'Anteckning'),
    ).toBe('[Anteckning](../Mapp/Min%20fil%231.md)');

    expect(buildMarkdownDocumentLink('Rot.md', 'Mapp/Återblick (del 1).md')).toBe(
      '[Återblick (del 1)](Mapp/%C3%85terblick%20%28del%201%29.md)',
    );
  });

  it('löser relativa länkar med mellanslag, #, %, parenteser och åäö tillbaka till rätt fil', () => {
    const allFiles = [
      'A/B/Källfil.md',
      'A/C/Mål (100%).md',
      'Mapp/Min fil#1.md',
      'Mapp/Återblick [2].md',
    ];

    const rel1 = computeRelativeMarkdownPath('A/B/Källfil.md', 'A/C/Mål (100%).md');
    expect(resolveRelativeMarkdownLink('A/B/Källfil.md', rel1, allFiles)).toBe(
      'A/C/Mål (100%).md',
    );

    const rel2 = computeRelativeMarkdownPath('A/B/Källfil.md', 'Mapp/Min fil#1.md');
    expect(resolveRelativeMarkdownLink('A/B/Källfil.md', rel2, allFiles)).toBe(
      'Mapp/Min fil#1.md',
    );

    const rel3 = computeRelativeMarkdownPath('A/B/Källfil.md', 'Mapp/Återblick [2].md');
    expect(resolveRelativeMarkdownLink('A/B/Källfil.md', rel3, allFiles)).toBe(
      'Mapp/Återblick [2].md',
    );

    // Externa länkar, ankare och flykt utanför huvudmappen ska returnera null
    expect(resolveRelativeMarkdownLink('A/B/Källfil.md', 'https://example.com', allFiles)).toBeNull();
    expect(resolveRelativeMarkdownLink('A/B/Källfil.md', '#rubrik', allFiles)).toBeNull();
    expect(resolveRelativeMarkdownLink('A/B/Källfil.md', '../../../etc/passwd', allFiles)).toBeNull();
  });

  it('mappar om eller ogiltigförklarar sessionsintervall vid bakgrundsändringar', () => {
    const mockChanges = (
      ranges: Array<[number, number]>,
      shiftFrom: number,
      delta: number,
    ) => ({
      iterChangedRanges(fn: (fromA: number, toA: number) => void) {
        for (const [f, t] of ranges) fn(f, t);
      },
      mapPos(pos: number) {
        return pos >= shiftFrom ? pos + delta : pos;
      },
    });

    // Bakgrundsändring före markören flyttar intervallet med +8 tecken
    expect(
      remapQuickSessionRange(
        mockChanges([[0, 5]], 5, 8),
        '![bild](a.png)\nAnteckning',
        7,
        17,
        'Anteckning',
      ),
    ).toEqual({ from: 15, to: 25 });

    // Överlappande ändring ogiltigförklarar sessionen
    expect(
      remapQuickSessionRange(
        mockChanges([[7, 17]], 7, 0),
        '![bild](a.png)\nAnnat',
        7,
        17,
        'Anteckning',
      ),
    ).toBeNull();
  });
});
