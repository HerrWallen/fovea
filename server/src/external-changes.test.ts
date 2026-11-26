import { EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { describe, expect, it } from 'vitest';
import {
  computeReplaceContentTransaction,
  externalReloadAnnotation,
} from '../../web/src/editor/contentSync.js';
import {
  buildDefaultChoices,
  computeTextDiff,
  mergeHunks,
} from '../../web/src/lib/text-diff.js';

describe('Radbaserad diff & sammanslagning (text-diff.ts)', () => {
  it('ger 0 block för identiska texter', () => {
    const text = '# Titel\n\nEtt stycke text.\n';
    const diff = computeTextDiff(text, text);
    expect(diff.isIdentical).toBe(true);
    expect(diff.hunks).toHaveLength(0);
    expect(mergeHunks(diff, buildDefaultChoices(diff))).toBe(text);
  });

  it('hanterar rent externt tillägg på disk med förval disk och utan both-val', () => {
    const mine = 'Rad 1\nRad 2\n';
    const disk = 'Rad 1\nTillagd på disk\nRad 2\n';
    const diff = computeTextDiff(mine, disk);

    expect(diff.isIdentical).toBe(false);
    expect(diff.hunks).toHaveLength(1);
    const hunk = diff.hunks[0];
    expect(hunk.kind).toBe('added-on-disk');
    expect(hunk.canKeepBoth).toBe(false);
    expect(hunk.defaultChoice).toBe('disk');

    expect(mergeHunks(diff, buildDefaultChoices(diff))).toBe(disk);
    expect(mergeHunks(diff, { [hunk.id]: 'mine' })).toBe(mine);
  });

  it('hanterar rent lokalt tillägg med förval mine och utan both-val', () => {
    const mine = 'Rad 1\nLokalt tillägg\nRad 2\n';
    const disk = 'Rad 1\nRad 2\n';
    const diff = computeTextDiff(mine, disk);

    expect(diff.hunks).toHaveLength(1);
    const hunk = diff.hunks[0];
    expect(hunk.kind).toBe('added-locally');
    expect(hunk.canKeepBoth).toBe(false);
    expect(hunk.defaultChoice).toBe('mine');

    expect(mergeHunks(diff, buildDefaultChoices(diff))).toBe(mine);
    expect(mergeHunks(diff, { [hunk.id]: 'disk' })).toBe(disk);
  });

  it('hanterar ändring på båda sidor med förval mine och Behåll båda tillgängligt', () => {
    const mine = 'Inledning\nMin version av stycket\nAvslut\n';
    const disk = 'Inledning\nDiskens version av stycket\nAvslut\n';
    const diff = computeTextDiff(mine, disk);

    expect(diff.hunks).toHaveLength(1);
    const hunk = diff.hunks[0];
    expect(hunk.kind).toBe('modified');
    expect(hunk.canKeepBoth).toBe(true);
    expect(hunk.defaultChoice).toBe('mine');

    expect(mergeHunks(diff, { [hunk.id]: 'mine' })).toBe(mine);
    expect(mergeHunks(diff, { [hunk.id]: 'disk' })).toBe(disk);
    expect(mergeHunks(diff, { [hunk.id]: 'both' })).toBe(
      'Inledning\nMin version av stycket\nDiskens version av stycket\nAvslut\n',
    );
  });

  it('hanterar flera separata block (både konfliktblock och rent externt tillägg)', () => {
    const mine = 'Stycke 1 (min)\n\nMellanrad\n\nSlut\n';
    const disk = 'Stycke 1 (disk)\n\nMellanrad\n\nNytt stycke från disk\n\nSlut\n';
    const diff = computeTextDiff(mine, disk);

    expect(diff.hunks).toHaveLength(2);
    expect(diff.hunks[0].canKeepBoth).toBe(true);
    expect(diff.hunks[0].defaultChoice).toBe('mine');
    expect(diff.hunks[1].canKeepBoth).toBe(false);
    expect(diff.hunks[1].defaultChoice).toBe('disk');

    // Med förval bevaras min ändring i block 1 och diskens tillägg i block 2
    expect(mergeHunks(diff, buildDefaultChoices(diff))).toBe(
      'Stycke 1 (min)\n\nMellanrad\n\nNytt stycke från disk\n\nSlut\n',
    );

    // Blanda val: Behåll båda i block 1, ignorera block 2
    expect(
      mergeHunks(diff, {
        [diff.hunks[0].id]: 'both',
        [diff.hunks[1].id]: 'mine',
      }),
    ).toBe('Stycke 1 (min)\nStycke 1 (disk)\n\nMellanrad\n\nSlut\n');
  });

  it('bevarar \\r\\n-radslut och avslutande radbrytning korrekt', () => {
    const mine = 'Rad A\r\nMin rad\r\nRad C';
    const disk = 'Rad A\r\nDiskrad\r\nRad C';
    const diff = computeTextDiff(mine, disk);

    expect(diff.lineEnding).toBe('\r\n');
    expect(diff.mineTrailingNewline).toBe(false);
    expect(mergeHunks(diff, { [diff.hunks[0].id]: 'both' })).toBe(
      'Rad A\r\nMin rad\r\nDiskrad\r\nRad C',
    );

    const mineTrailing = 'A\r\nB\r\n';
    const diskTrailing = 'A\r\nC\r\n';
    const diffTrailing = computeTextDiff(mineTrailing, diskTrailing);
    expect(mergeHunks(diffTrailing, { [diffTrailing.hunks[0].id]: 'disk' })).toBe('A\r\nC\r\n');
  });
});

describe('Hoppfri dokumentuppdatering & ångrahistorik (contentSync.ts)', () => {
  it('bevarar klampad selektion och lägger inte extern auto-omladdning i ångrahistoriken', () => {
    // På nyöppnat dokument utan egen redigering gör Cmd/Ctrl+Z ingenting efter extern omladdning
    let freshState = EditorState.create({
      doc: 'Gammalt innehåll från disk',
      selection: { anchor: 10 },
      extensions: [history()],
    });
    const freshSpec = computeReplaceContentTransaction(freshState, 'Nytt innehåll från disk', {
      addToHistory: false,
      emitChange: false,
    });
    freshState = freshState.update(freshSpec!).state;
    const undoHandled = undo({
      state: freshState,
      dispatch: (u) => {
        freshState = u.state;
      },
    });
    expect(undoHandled).toBe(false);
    expect(freshState.doc.toString()).toBe('Nytt innehåll från disk');

    // Även efter tidigare egen redigering får extern omladdning inte ångras tillbaka till gammalt innehåll
    let state = EditorState.create({
      doc: 'Första raden\nAndra raden som är lite längre',
      selection: { anchor: 35, head: 40 },
      extensions: [history()],
    });

    // Användaren gör en egen redigering först
    state = state.update({
      changes: { from: 0, to: 6, insert: 'Ändrad' },
      selection: { anchor: 38, head: 43 },
    }).state;
    const contentBeforeReload = state.doc.toString();

    // Extern omladdning till kortare dokument (utan addToHistory)
    const shorterExternal = 'Kort';
    const trSpec = computeReplaceContentTransaction(state, shorterExternal, {
      addToHistory: false,
      emitChange: false,
    });
    expect(trSpec).not.toBeNull();
    const tr = state.update(trSpec!);
    expect(tr.annotation(externalReloadAnnotation)).toBe(true);
    state = tr.state;

    expect(state.doc.toString()).toBe('Kort');
    // Selektionen klampas till nya dokumentets längd (4) i stället för att krascha eller hoppa till 0
    expect(state.selection.main.anchor).toBe(4);
    expect(state.selection.main.head).toBe(4);

    // Cmd/Ctrl+Z får INTE backa tillbaka till gammalt diskinnehåll efter extern omladdning
    let undoneDoc = state.doc.toString();
    undo({
      state,
      dispatch: (u) => {
        state = u.state;
        undoneDoc = state.doc.toString();
      },
    });
    expect(undoneDoc).not.toBe(contentBeforeReload);
  });

  it('gör sammanslagning från jämförelsevy ångringsbar när addToHistory: true', () => {
    let state = EditorState.create({
      doc: 'Min lokala text',
      selection: { anchor: 4, head: 10 },
      extensions: [history()],
    });

    const trSpec = computeReplaceContentTransaction(state, 'Sammanslagen text från jämförelsevy', {
      addToHistory: true,
      emitChange: false,
    });
    expect(trSpec).not.toBeNull();
    state = state.update(trSpec!).state;
    expect(state.doc.toString()).toBe('Sammanslagen text från jämförelsevy');
    expect(state.selection.main.anchor).toBe(4);
    expect(state.selection.main.head).toBe(10);

    undo({
      state,
      dispatch: (u) => {
        state = u.state;
      },
    });
    expect(state.doc.toString()).toBe('Min lokala text');
  });
});
