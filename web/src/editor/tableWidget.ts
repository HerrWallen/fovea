import { redo, undo } from '@codemirror/commands';
import { EditorState, Extension, Range, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, WidgetType } from '@codemirror/view';
import {
  addTableColumn,
  addTableRow,
  ColumnAlign,
  findGfmTables,
  ParsedGfmTable,
  removeTableColumn,
  removeTableRow,
  serializeGfmTable,
  updateTableCell,
} from '../lib/gfm-table';

interface PendingCellFocus {
  tableStartLine: number;
  row: number; // -1 for header, >= 0 for body
  col: number;
}

const pendingFocusMap = new WeakMap<EditorView, PendingCellFocus>();

function alignToCss(align: ColumnAlign): string {
  switch (align) {
    case 'left':
      return 'left';
    case 'center':
      return 'center';
    case 'right':
      return 'right';
    default:
      return 'left';
  }
}

function getTableRangeInDoc(state: EditorState, table: ParsedGfmTable): { from: number; to: number } | null {
  const startLineNo = table.startLine + 1;
  const endLineNo = table.endLine + 1;
  if (startLineNo < 1 || endLineNo > state.doc.lines) return null;
  return {
    from: state.doc.line(startLineNo).from,
    to: state.doc.line(endLineNo).to,
  };
}

function dispatchTableUpdate(
  view: EditorView,
  originalTable: ParsedGfmTable,
  updatedTable: ParsedGfmTable,
  nextFocus?: PendingCellFocus,
): void {
  // Re-locate table by startLine to ensure fresh offsets
  const range = getTableRangeInDoc(view.state, originalTable);
  if (!range) return;

  const serialized = serializeGfmTable(updatedTable);
  const currentSlice = view.state.doc.sliceString(range.from, range.to);
  if (serialized === currentSlice) {
    if (nextFocus) {
      focusCellInDom(view, nextFocus);
    }
    return;
  }

  if (nextFocus) {
    pendingFocusMap.set(view, nextFocus);
  }

  view.dispatch({
    changes: { from: range.from, to: range.to, insert: serialized },
  });

  if (nextFocus) {
    requestAnimationFrame(() => focusCellInDom(view, nextFocus));
  }
}

function focusCellInDom(view: EditorView, target: PendingCellFocus): void {
  const selector = `[data-table-line="${target.tableStartLine}"] [data-cell-row="${target.row}"][data-cell-col="${target.col}"]`;
  const el = view.dom.querySelector<HTMLElement>(selector);
  if (!el) return;
  el.focus();
  // Place caret at end of text
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

class GfmTableWidget extends WidgetType {
  constructor(
    private readonly table: ParsedGfmTable,
    private readonly isDesktop: boolean,
  ) {
    super();
  }

  eq(other: GfmTableWidget): boolean {
    if (this.isDesktop !== other.isDesktop) return false;
    if (this.table.startLine !== other.table.startLine) return false;
    if (this.table.endLine !== other.table.endLine) return false;
    return serializeGfmTable(this.table) === serializeGfmTable(other.table);
  }

  toDOM(view: EditorView): HTMLElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'cm-table-wrap';
    wrapper.dataset.tableLine = String(this.table.startLine);
    wrapper.addEventListener('mousedown', (e) => {
      e.stopPropagation();
    });
    wrapper.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    const scroll = document.createElement('div');
    scroll.className = 'cm-table-scroll';

    const tableEl = document.createElement('table');
    tableEl.className = 'cm-gfm-table';

    const colCount = this.table.headers.length;

    const getLatestTable = (): ParsedGfmTable => {
      const lines = view.state.doc.toString().split('\n');
      const found = findGfmTables(lines).find((t) => t.startLine === this.table.startLine);
      return found ?? this.table;
    };

    const createCellEditor = (
      rowIdx: number,
      colIdx: number,
      initialValue: string,
      isHeader: boolean,
    ): HTMLElement => {
      const cell = document.createElement('div');
      cell.className = isHeader ? 'cm-table-cell cm-table-cell-head' : 'cm-table-cell';
      cell.contentEditable = 'true';
      cell.spellcheck = true;
      cell.textContent = initialValue;
      cell.dataset.cellRow = String(rowIdx);
      cell.dataset.cellCol = String(colIdx);
      cell.style.textAlign = alignToCss(this.table.alignments[colIdx] ?? 'none');

      const commitIfChanged = (nextFocus?: PendingCellFocus) => {
        const latest = getLatestTable();
        const currentVal =
          rowIdx === -1 ? latest.headers[colIdx] ?? '' : latest.rows[rowIdx]?.[colIdx] ?? '';
        const newVal = (cell.textContent ?? '').replace(/\r?\n/g, ' ').trim();
        if (newVal !== currentVal) {
          const updated = updateTableCell(latest, rowIdx, colIdx, newVal);
          dispatchTableUpdate(view, latest, updated, nextFocus);
        } else if (nextFocus) {
          focusCellInDom(view, nextFocus);
        }
      };

      cell.addEventListener('blur', () => {
        commitIfChanged();
      });

      cell.addEventListener('keydown', (e) => {
        const mod = e.metaKey || e.ctrlKey;

        // Full Cmd/Ctrl+Z undo & Cmd/Ctrl+Shift+Z redo via CodeMirror
        if (mod && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          e.stopPropagation();
          commitIfChanged();
          if (e.shiftKey) {
            redo(view);
          } else {
            undo(view);
          }
          return;
        }

        if (!this.isDesktop) {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitIfChanged();
            cell.blur();
          }
          return;
        }

        // Desktop: Tab / Shift-Tab moves between cells
        if (e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          const latest = getLatestTable();
          const totalCols = latest.headers.length;
          const totalRows = latest.rows.length;

          let nextRow = rowIdx;
          let nextCol = colIdx + (e.shiftKey ? -1 : 1);

          if (nextCol >= totalCols) {
            nextCol = 0;
            nextRow += 1;
          } else if (nextCol < 0) {
            nextCol = totalCols - 1;
            nextRow -= 1;
          }

          if (nextRow < -1) {
            commitIfChanged();
            return;
          }

          if (nextRow >= totalRows) {
            // Tab past last cell adds a new row and focuses its first cell
            const newVal = (cell.textContent ?? '').replace(/\r?\n/g, ' ').trim();
            const withCell = updateTableCell(latest, rowIdx, colIdx, newVal);
            const withRow = addTableRow(withCell);
            dispatchTableUpdate(view, latest, withRow, {
              tableStartLine: latest.startLine,
              row: totalRows,
              col: 0,
            });
            return;
          }

          commitIfChanged({
            tableStartLine: latest.startLine,
            row: nextRow,
            col: nextCol,
          });
          return;
        }

        // Desktop: Enter moves to next row in same column (or creates a new row at bottom)
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          const latest = getLatestTable();
          const nextRow = rowIdx + 1;

          if (nextRow >= latest.rows.length) {
            const newVal = (cell.textContent ?? '').replace(/\r?\n/g, ' ').trim();
            const withCell = updateTableCell(latest, rowIdx, colIdx, newVal);
            const withRow = addTableRow(withCell);
            dispatchTableUpdate(view, latest, withRow, {
              tableStartLine: latest.startLine,
              row: latest.rows.length,
              col: colIdx,
            });
          } else {
            commitIfChanged({
              tableStartLine: latest.startLine,
              row: nextRow,
              col: colIdx,
            });
          }
          return;
        }

        if (e.key === 'Escape') {
          e.preventDefault();
          commitIfChanged();
          cell.blur();
          view.focus();
        }
      });

      return cell;
    };

    // Header row
    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    for (let c = 0; c < colCount; c++) {
      const th = document.createElement('th');
      th.style.textAlign = alignToCss(this.table.alignments[c] ?? 'none');
      th.appendChild(createCellEditor(-1, c, this.table.headers[c] ?? '', true));
      headTr.appendChild(th);
    }
    if (this.isDesktop) {
      const actionTh = document.createElement('th');
      actionTh.className = 'cm-table-action-col';
      headTr.appendChild(actionTh);
    }
    thead.appendChild(headTr);
    tableEl.appendChild(thead);

    // Body rows
    const tbody = document.createElement('tbody');
    for (let r = 0; r < this.table.rows.length; r++) {
      const tr = document.createElement('tr');
      for (let c = 0; c < colCount; c++) {
        const td = document.createElement('td');
        td.style.textAlign = alignToCss(this.table.alignments[c] ?? 'none');
        td.appendChild(createCellEditor(r, c, this.table.rows[r][c] ?? '', false));
        tr.appendChild(td);
      }

      if (this.isDesktop) {
        const actionTd = document.createElement('td');
        actionTd.className = 'cm-table-action-col';
        const delRowBtn = document.createElement('button');
        delRowBtn.type = 'button';
        delRowBtn.className = 'cm-table-mini-btn cm-table-controls';
        delRowBtn.textContent = '−';
        delRowBtn.title = 'Ta bort rad';
        delRowBtn.setAttribute('aria-label', 'Ta bort rad');
        delRowBtn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const latest = getLatestTable();
          const updated = removeTableRow(latest, r);
          dispatchTableUpdate(view, latest, updated);
        });
        actionTd.appendChild(delRowBtn);
        tr.appendChild(actionTd);
      }

      tbody.appendChild(tr);
    }
    tableEl.appendChild(tbody);
    scroll.appendChild(tableEl);
    wrapper.appendChild(scroll);

    // Desktop-only subtle hover/focus bar for + rad, + kolumn, − kolumn
    if (this.isDesktop) {
      const controlsBar = document.createElement('div');
      controlsBar.className = 'cm-table-footer-controls cm-table-controls';

      const addRowBtn = document.createElement('button');
      addRowBtn.type = 'button';
      addRowBtn.className = 'cm-table-ctrl-btn';
      addRowBtn.textContent = '+ Rad';
      addRowBtn.title = 'Lägg till rad längst ner';
      addRowBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = getLatestTable();
        const updated = addTableRow(latest);
        dispatchTableUpdate(view, latest, updated, {
          tableStartLine: latest.startLine,
          row: latest.rows.length,
          col: 0,
        });
      });

      const addColBtn = document.createElement('button');
      addColBtn.type = 'button';
      addColBtn.className = 'cm-table-ctrl-btn';
      addColBtn.textContent = '+ Kolumn';
      addColBtn.title = 'Lägg till kolumn till höger';
      addColBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = getLatestTable();
        const updated = addTableColumn(latest);
        dispatchTableUpdate(view, latest, updated, {
          tableStartLine: latest.startLine,
          row: -1,
          col: latest.headers.length,
        });
      });

      const remColBtn = document.createElement('button');
      remColBtn.type = 'button';
      remColBtn.className = 'cm-table-ctrl-btn';
      remColBtn.textContent = '− Kolumn';
      remColBtn.title = 'Ta bort sista kolumnen';
      remColBtn.disabled = colCount <= 1;
      remColBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = getLatestTable();
        if (latest.headers.length <= 1) return;
        const updated = removeTableColumn(latest, latest.headers.length - 1);
        dispatchTableUpdate(view, latest, updated);
      });

      controlsBar.appendChild(addRowBtn);
      controlsBar.appendChild(addColBtn);
      controlsBar.appendChild(remColBtn);
      wrapper.appendChild(controlsBar);
    }

    // Restore pending focus if this widget was recreated right after Tab/Enter/+
    const pending = pendingFocusMap.get(view);
    if (pending && pending.tableStartLine === this.table.startLine) {
      pendingFocusMap.delete(view);
      requestAnimationFrame(() => focusCellInDom(view, pending));
    }

    return wrapper;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildTableDecorations(state: EditorState, isDesktop: boolean): DecorationSet {
  const lines = state.doc.toString().split('\n');
  const tables = findGfmTables(lines);
  if (tables.length === 0) return Decoration.none;

  const decos: Range<Decoration>[] = [];
  for (const table of tables) {
    const range = getTableRangeInDoc(state, table);
    if (!range || range.to <= range.from) continue;
    decos.push(
      Decoration.replace({
        widget: new GfmTableWidget(table, isDesktop),
        block: true,
      }).range(range.from, range.to),
    );
  }

  return Decoration.set(decos, true);
}

export function createTableWidgetExtension(isDesktop: boolean): Extension {
  return StateField.define<DecorationSet>({
    create(state) {
      return buildTableDecorations(state, isDesktop);
    },
    update(value, tr) {
      if (tr.docChanged) {
        return buildTableDecorations(tr.state, isDesktop);
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}
