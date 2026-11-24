import { EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { describe, expect, it } from 'vitest';
import {
  computeAutoPairBackspace,
  computeAutoPairInput,
  computeListIndentTransaction,
  computeSmartTab,
} from '../../web/src/editor/autoPairs.js';
import {
  computeListSelectAllTransaction,
  computeMoveListItemTransaction,
} from '../../web/src/editor/listHelpers.js';
import {
  addTableColumn,
  addTableRow,
  findGfmTables,
  removeTableColumn,
  removeTableRow,
  serializeGfmTable,
  updateTableCell,
} from '../../web/src/lib/gfm-table.js';
import {
  detectIndentUnit,
  indentListItem,
  moveListItem,
  moveListItemToLine,
} from '../../web/src/lib/list-ops.js';

function applySpec(state: EditorState, spec: ReturnType<typeof computeAutoPairInput>): EditorState {
  if (!spec) return state;
  return state.update(spec).state;
}

describe('Tvillingar, auto-stängning & semi-intelligent Tab', () => {
  it('auto-stänger alla stödda par och håller markören inuti', () => {
    const pairs: Array<[string, string]> = [
      ['(', '()'],
      ['[', '[]'],
      ['{', '{}'],
      ['"', '""'],
      ["'", "''"],
      ['`', '``'],
      ['*', '**'],
      ['_', '__'],
    ];

    for (const [open, expected] of pairs) {
      const state = EditorState.create({ doc: '' });
      const next = applySpec(state, computeAutoPairInput(state, 0, 0, open));
      expect(next.doc.toString()).toBe(expected);
      expect(next.selection.main.head).toBe(1);
    }
  });

  it('auto-stänger INTE apostrof efter bokstav (t.ex. it\'s eller åäö)', () => {
    const state = EditorState.create({ doc: 'it', selection: { anchor: 2 } });
    expect(computeAutoPairInput(state, 2, 2, "'")).toBeNull();

    const svState = EditorState.create({ doc: 'å', selection: { anchor: 1 } });
    expect(computeAutoPairInput(svState, 1, 1, "'")).toBeNull();
  });

  it('omsluter markerad text med markeringen kvar inuti (två * ger **fet**)', () => {
    let state = EditorState.create({ doc: 'fet', selection: { anchor: 0, head: 3 } });
    state = applySpec(state, computeAutoPairInput(state, 0, 3, '*'));
    expect(state.doc.toString()).toBe('*fet*');
    expect(state.selection.main.from).toBe(1);
    expect(state.selection.main.to).toBe(4);

    state = applySpec(
      state,
      computeAutoPairInput(state, state.selection.main.from, state.selection.main.to, '*'),
    );
    expect(state.doc.toString()).toBe('**fet**');
    expect(state.selection.main.from).toBe(2);
    expect(state.selection.main.to).toBe(5);
  });

  it('kliver över befintligt slutecken och tar bort båda vid Backspace i tomt par', () => {
    const state = EditorState.create({ doc: '(hej)', selection: { anchor: 4 } });
    const skipped = applySpec(state, computeAutoPairInput(state, 4, 4, ')'));
    expect(skipped.doc.toString()).toBe('(hej)');
    expect(skipped.selection.main.head).toBe(5);

    const emptyPair = EditorState.create({ doc: '()', selection: { anchor: 1 } });
    const deleted = applySpec(emptyPair, computeAutoPairBackspace(emptyPair));
    expect(deleted.doc.toString()).toBe('');
    expect(deleted.selection.main.head).toBe(0);
  });

  it('hanterar semi-intelligent Tab i nästlade par, skiljetecken, **fet** och listor', () => {
    // ("exempel|") -> första Tab: ("exempel"|) (inget mellanslag), andra Tab: ("exempel") |
    let state = EditorState.create({ doc: '("exempel")', selection: { anchor: 9 } });
    state = applySpec(state, computeSmartTab(state));
    expect(state.doc.toString()).toBe('("exempel")');
    expect(state.selection.main.head).toBe(10);

    state = applySpec(state, computeSmartTab(state));
    expect(state.doc.toString()).toBe('("exempel") ');
    expect(state.selection.main.head).toBe(12);

    // Före skiljetecken ("exempel"|). -> inget mellanslag
    const punctState = EditorState.create({ doc: '("exempel").', selection: { anchor: 10 } });
    const afterPunct = applySpec(punctState, computeSmartTab(punctState));
    expect(afterPunct.doc.toString()).toBe('("exempel").');
    expect(afterPunct.selection.main.head).toBe(11);

    // Dubbelt slutecken **fet|** -> hoppar förbi hela ** och lägger till mellanslag
    const boldState = EditorState.create({ doc: '**fet**', selection: { anchor: 5 } });
    const afterBold = applySpec(boldState, computeSmartTab(boldState));
    expect(afterBold.doc.toString()).toBe('**fet** ');
    expect(afterBold.selection.main.head).toBe(8);

    // På listrad utan slutecken framför markören -> Tab drar in listpunkten
    const listState = EditorState.create({ doc: '- A\n- B', selection: { anchor: 7 } });
    const indented = applySpec(listState, computeSmartTab(listState));
    expect(indented.doc.toString()).toBe('- A\n  - B');

    // Fler-radigt dokument: slutet av en rad (före \n) ska fortfarande lägga till mellanslag
    const multiLine = EditorState.create({ doc: '("exempel")\nNästa rad', selection: { anchor: 10 } });
    const afterMulti = applySpec(multiLine, computeSmartTab(multiLine));
    expect(afterMulti.doc.toString()).toBe('("exempel") \nNästa rad');
    expect(afterMulti.selection.main.head).toBe(12);

    // Men om det redan finns ett mellanslag på samma rad -> inget extra mellanslag
    const alreadySpace = EditorState.create({ doc: '(hej) då', selection: { anchor: 4 } });
    const afterSpace = applySpec(alreadySpace, computeSmartTab(alreadySpace));
    expect(afterSpace.doc.toString()).toBe('(hej) då');
    expect(afterSpace.selection.main.head).toBe(5);
  });
});

describe('Avancerad listhantering (punkt, numrerad, bockruta)', () => {
  it('flyttar punkt + underpunkter upp/ned och uppdaterar numrerade listor', () => {
    const lines = [
      '1. Första',
      '  - Under A',
      '  - [ ] Under B',
      '2. Andra',
      '  - Under C',
    ];

    const movedDown = moveListItem(lines, 0, 'down');
    expect(movedDown?.lines).toEqual([
      '1. Andra',
      '  - Under C',
      '2. Första',
      '  - Under A',
      '  - [ ] Under B',
    ]);

    const movedUp = moveListItem(movedDown!.lines, movedDown!.newLineIndex, 'up');
    expect(movedUp?.lines).toEqual(lines);
  });

  it('bevarar dokumentets indragsstil (2/4 mellanslag eller tabb) vid indrag och utdrag', () => {
    const fourSpace = ['- A', '    - Barn', '- B'];
    expect(detectIndentUnit(fourSpace)).toBe('    ');
    const ind4 = indentListItem(fourSpace, 2, 'indent');
    expect(ind4?.lines).toEqual(['- A', '    - Barn', '    - B']);

    const tabLines = ['- A', '\t- Barn', '- B'];
    expect(detectIndentUnit(tabLines)).toBe('\t');
    const indTab = indentListItem(tabLines, 2, 'indent');
    expect(indTab?.lines).toEqual(['- A', '\t- Barn', '\t- B']);

    const outTab = indentListItem(indTab!.lines, 2, 'outdent');
    expect(outTab?.lines).toEqual(tabLines);
  });

  it('flyttar punkt + underpunkter via drag-and-drop (moveListItemToLine)', () => {
    const lines = ['- A', '  - A1', '- B', '- C'];
    const moved = moveListItemToLine(lines, 0, 3, true);
    expect(moved?.lines).toEqual(['- B', '- C', '- A', '  - A1']);
  });

  it('markerar punkt + underpunkter på första Cmd/Ctrl+A och faller igenom på andra', () => {
    const doc = 'Rubrik\n- Punkt\n  - Under\n- Nästa';
    let state = EditorState.create({ doc, selection: { anchor: 10 } });

    const firstTr = computeListSelectAllTransaction(state);
    expect(firstTr).not.toBeNull();
    state = state.update(firstTr!).state;
    expect(state.doc.sliceString(state.selection.main.from, state.selection.main.to)).toBe(
      '- Punkt\n  - Under',
    );

    // Andra trycket när hela underträdet redan är markerat -> null (låter standard selectAll köra)
    expect(computeListSelectAllTransaction(state)).toBeNull();
  });

  it('stöder full ångra via CodeMirror history efter listflytt och indrag', () => {
    const initial = '- Ett\n- Två';
    let state = EditorState.create({
      doc: initial,
      selection: { anchor: 8 },
      extensions: [history()],
    });

    const moveTr = computeMoveListItemTransaction(state, 'up');
    expect(moveTr).not.toBeNull();
    state = state.update(moveTr!).state;
    expect(state.doc.toString()).toBe('- Två\n- Ett');

    const indentTr = computeListIndentTransaction(state, 'indent');
    expect(indentTr).not.toBeNull();
    state = state.update(indentTr!).state;
    expect(state.doc.toString()).toBe('  - Två\n- Ett');

    // Ångra två steg med CM6:s undo
    let undoneState = state;
    undo({
      state: undoneState,
      dispatch: (tr) => {
        undoneState = undoneState.update(tr).state;
      },
    });
    expect(undoneState.doc.toString()).toBe('- Två\n- Ett');

    undo({
      state: undoneState,
      dispatch: (tr) => {
        undoneState = undoneState.update(tr).state;
      },
    });
    expect(undoneState.doc.toString()).toBe(initial);
  });
});

describe('GFM-tabellparser och serialisering', () => {
  it('parsar tabeller, bevarar kolumnjustering och hanterar cell-/rad-/kolumnändringar', () => {
    const md = [
      '# Översikt',
      '',
      '| Namn | Status | Antal |',
      '| :--- | :---: | ---: |',
      '| Grund | Klar | 1 |',
      '| Editor | Pågår | 2 |',
      '',
      '```markdown',
      '| Inte | En | Tabell |',
      '| --- | --- | --- |',
      '```',
    ];

    const tables = findGfmTables(md);
    expect(tables).toHaveLength(1);
    const table = tables[0];
    expect(table.startLine).toBe(2);
    expect(table.endLine).toBe(5);
    expect(table.alignments).toEqual(['left', 'center', 'right']);

    // Uppdatera cell
    const edited = updateTableCell(table, 1, 1, 'Klar');
    expect(serializeGfmTable(edited)).toBe(
      [
        '| Namn | Status | Antal |',
        '| :--- | :---: | ---: |',
        '| Grund | Klar | 1 |',
        '| Editor | Klar | 2 |',
      ].join('\n'),
    );

    // Lägg till rad och ta bort rad
    const withRow = addTableRow(edited);
    expect(withRow.rows).toHaveLength(3);
    const withoutFirst = removeTableRow(withRow, 0);
    expect(withoutFirst.rows).toHaveLength(2);
    expect(withoutFirst.rows[0][0]).toBe('Editor');

    // Lägg till kolumn och ta bort kolumn med bevarade justeringar
    const withCol = addTableColumn(edited);
    expect(withCol.headers).toHaveLength(4);
    expect(withCol.alignments).toEqual(['left', 'center', 'right', 'none']);

    const withoutLastCol = removeTableColumn(withCol, 3);
    expect(withoutLastCol.alignments).toEqual(['left', 'center', 'right']);
    expect(serializeGfmTable(withoutLastCol)).toBe(serializeGfmTable(edited));
  });
});
