import { LocalizedWidget, setEditorLanguage } from './uiLanguage';
import { translate } from '../i18n/translations';
import { redo, undo } from '@codemirror/commands';
import { EditorState, Extension, Range, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView } from '@codemirror/view';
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
import { CellInlineNode, parseCellInlineMarkdown } from '../lib/table-cell-markdown';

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

  if (nextFocus && pendingFocusMap.has(view)) {
    pendingFocusMap.delete(view);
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

function renderCellInlineNodes(nodes: CellInlineNode[]): DocumentFragment {
  const frag = document.createDocumentFragment();
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        frag.appendChild(document.createTextNode(node.text));
        break;
      case 'code': {
        const code = document.createElement('code');
        code.className = 'cm-md-inline-code';
        code.textContent = node.text;
        frag.appendChild(code);
        break;
      }
      case 'bold': {
        const strong = document.createElement('strong');
        strong.className = 'cm-md-bold';
        strong.appendChild(renderCellInlineNodes(node.children));
        frag.appendChild(strong);
        break;
      }
      case 'italic': {
        const em = document.createElement('em');
        em.className = 'cm-md-italic';
        em.appendChild(renderCellInlineNodes(node.children));
        frag.appendChild(em);
        break;
      }
      case 'strike': {
        const del = document.createElement('del');
        del.className = 'cm-md-strike';
        del.appendChild(renderCellInlineNodes(node.children));
        frag.appendChild(del);
        break;
      }
      case 'underline': {
        const span = document.createElement('span');
        span.className = 'cm-md-underline';
        span.appendChild(renderCellInlineNodes(node.children));
        frag.appendChild(span);
        break;
      }
      case 'link': {
        if (node.external) {
          const a = document.createElement('a');
          a.className = 'cm-md-link';
          a.href = node.href;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.tabIndex = -1;
          a.title = node.title ? `${node.title} (${node.href})` : translate('livePreview.opensInANewTab', { value1: node.href });
          a.appendChild(renderCellInlineNodes(node.children));
          frag.appendChild(a);
        } else {
          const span = document.createElement('span');
          span.className = 'cm-md-link';
          if (node.title) span.title = node.title;
          span.appendChild(renderCellInlineNodes(node.children));
          frag.appendChild(span);
        }
        break;
      }
      case 'wikilink': {
        const span = document.createElement('span');
        span.className = 'cm-md-wikilink';
        span.dataset.wikilinkTarget = node.target;
        span.title = translate('livePreview.open', { value1: node.target });
        span.textContent = node.display;
        frag.appendChild(span);
        break;
      }
      case 'lineBreak':
        frag.appendChild(document.createElement('br'));
        break;
    }
  }
  return frag;
}

class GfmTableWidget extends LocalizedWidget {
  constructor(
    private readonly table: ParsedGfmTable,
    private readonly isDesktop: boolean,
    private readonly onOpenWikiLink?: (target: string) => void,
  ) {
    super();
  }

  eq(other: GfmTableWidget): boolean {
    if (this.language !== other.language) return false;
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

    let activeCellReader: (() => { rowIdx: number; colIdx: number; value: string }) | null = null;

    const getLatestTableWithPendingEdit = (): ParsedGfmTable => {
      const latest = getLatestTable();
      if (!activeCellReader) return latest;
      const pending = activeCellReader();
      const currentVal =
        pending.rowIdx === -1
          ? (latest.headers[pending.colIdx] ?? '')
          : (latest.rows[pending.rowIdx]?.[pending.colIdx] ?? '');
      if (pending.value === currentVal) return latest;
      return updateTableCell(latest, pending.rowIdx, pending.colIdx, pending.value);
    };

    const createCellEditor = (
      rowIdx: number,
      colIdx: number,
      initialValue: string,
      isHeader: boolean,
    ): HTMLElement => {
      const cell = document.createElement('div');
      cell.className = isHeader ? 'cm-table-cell cm-table-cell-head' : 'cm-table-cell';
      cell.tabIndex = 0;
      cell.contentEditable = 'false';
      cell.spellcheck = true;
      cell.dataset.cellRow = String(rowIdx);
      cell.dataset.cellCol = String(colIdx);
      cell.style.textAlign = alignToCss(this.table.alignments[colIdx] ?? 'none');

      let isEditing = false;
      let isCommittingReplace = false;

      const renderDisplay = (markdownValue: string) => {
        const nodes = parseCellInlineMarkdown(markdownValue);
        cell.replaceChildren(renderCellInlineNodes(nodes));
      };

      const readEditedValue = (): string =>
        (cell.textContent ?? '').replace(/\r?\n/g, ' ').trim();

      const cellReader = () => ({ rowIdx, colIdx, value: readEditedValue() });

      const enterEditMode = () => {
        if (isEditing) return;
        isEditing = true;
        const latest = getLatestTable();
        const rawValue =
          rowIdx === -1
            ? (latest.headers[colIdx] ?? initialValue)
            : (latest.rows[rowIdx]?.[colIdx] ?? initialValue);
        cell.contentEditable = 'true';
        cell.classList.add('is-editing');
        cell.textContent = rawValue;
        activeCellReader = cellReader;
      };

      const exitEditMode = (markdownValue: string) => {
        if (!isEditing) return;
        isEditing = false;
        if (activeCellReader === cellReader) {
          activeCellReader = null;
        }
        cell.contentEditable = 'false';
        cell.classList.remove('is-editing');
        renderDisplay(markdownValue);
      };

      const runReplaceDispatch = (
        latest: ParsedGfmTable,
        updated: ParsedGfmTable,
        nextFocus?: PendingCellFocus,
      ) => {
        isCommittingReplace = true;
        if (activeCellReader === cellReader) activeCellReader = null;
        try {
          dispatchTableUpdate(view, latest, updated, nextFocus);
        } finally {
          isCommittingReplace = false;
        }
      };

      renderDisplay(initialValue);

      const commitIfChanged = (nextFocus?: PendingCellFocus): string => {
        const latest = getLatestTable();
        const currentVal =
          rowIdx === -1 ? (latest.headers[colIdx] ?? '') : (latest.rows[rowIdx]?.[colIdx] ?? '');
        const newVal = readEditedValue();
        if (newVal !== currentVal) {
          const updated = updateTableCell(latest, rowIdx, colIdx, newVal);
          runReplaceDispatch(latest, updated, nextFocus);
        } else if (nextFocus) {
          focusCellInDom(view, nextFocus);
        }
        return newVal;
      };

      cell.addEventListener('mousedown', (e) => {
        if (isEditing) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('a.cm-md-link, .cm-md-wikilink') && !e.altKey) {
          // Keep rendered mode while clicking links so native navigation / wikilink click works
          e.preventDefault();
          return;
        }
        enterEditMode();
      });

      cell.addEventListener('click', (e) => {
        if (isEditing) return;
        const target = e.target as HTMLElement | null;
        const wikiEl = target?.closest<HTMLElement>('.cm-md-wikilink');
        if (wikiEl && this.onOpenWikiLink && !e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          const wikiTarget = wikiEl.dataset.wikilinkTarget;
          if (wikiTarget) this.onOpenWikiLink(wikiTarget);
          return;
        }
        if (target?.closest('a.cm-md-link') && !e.altKey) {
          return;
        }
        enterEditMode();
        cell.focus();
      });

      cell.addEventListener('focus', () => {
        enterEditMode();
      });

      cell.addEventListener('blur', () => {
        if (!isEditing || isCommittingReplace || !cell.isConnected) return;
        const committed = commitIfChanged();
        if (cell.isConnected) {
          exitEditMode(committed);
        }
      });

      cell.addEventListener('paste', (e) => {
        if (!isEditing) return;
        const plain = e.clipboardData?.getData('text/plain');
        if (plain === undefined) return;
        e.preventDefault();
        const sanitized = plain.replace(/\r?\n/g, ' ');
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const textNode = document.createTextNode(sanitized);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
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
            const committed = commitIfChanged();
            if (cell.isConnected) {
              exitEditMode(committed);
            }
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
            const newVal = readEditedValue();
            const withCell = updateTableCell(latest, rowIdx, colIdx, newVal);
            const withRow = addTableRow(withCell);
            runReplaceDispatch(latest, withRow, {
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
            const newVal = readEditedValue();
            const withCell = updateTableCell(latest, rowIdx, colIdx, newVal);
            const withRow = addTableRow(withCell);
            runReplaceDispatch(latest, withRow, {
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
          e.stopPropagation();
          const committed = commitIfChanged();
          if (cell.isConnected) {
            exitEditMode(committed);
          }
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
        delRowBtn.title = translate('tableWidget.deleteRow');
        delRowBtn.setAttribute('aria-label', translate('tableWidget.deleteRow'));
        delRowBtn.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const pendingRow = activeCellReader?.().rowIdx;
          const latest = pendingRow === r ? getLatestTable() : getLatestTableWithPendingEdit();
          activeCellReader = null;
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
      addRowBtn.textContent = translate('tableWidget.addRow');
      addRowBtn.title = translate('tableWidget.addRowAtBottom');
      addRowBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = getLatestTableWithPendingEdit();
        activeCellReader = null;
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
      addColBtn.textContent = translate('tableWidget.addColumn');
      addColBtn.title = translate('tableWidget.addColumnOnTheRight');
      addColBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = getLatestTableWithPendingEdit();
        activeCellReader = null;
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
      remColBtn.textContent = translate('tableWidget.removeColumn');
      remColBtn.title = translate('tableWidget.deleteLastColumn');
      remColBtn.disabled = colCount <= 1;
      remColBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const latest = getLatestTableWithPendingEdit();
        if (latest.headers.length <= 1) return;
        activeCellReader = null;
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

function buildTableDecorations(
  state: EditorState,
  isDesktop: boolean,
  onOpenWikiLink?: (target: string) => void,
): DecorationSet {
  const lines = state.doc.toString().split('\n');
  const tables = findGfmTables(lines);
  if (tables.length === 0) return Decoration.none;

  const decos: Range<Decoration>[] = [];
  for (const table of tables) {
    const range = getTableRangeInDoc(state, table);
    if (!range || range.to <= range.from) continue;
    decos.push(
      Decoration.replace({
        widget: new GfmTableWidget(table, isDesktop, onOpenWikiLink),
        block: true,
      }).range(range.from, range.to),
    );
  }

  return Decoration.set(decos, true);
}

export function createTableWidgetExtension(
  isDesktop: boolean,
  onOpenWikiLink?: (target: string) => void,
): Extension {
  return StateField.define<DecorationSet>({
    create(state) {
      return buildTableDecorations(state, isDesktop, onOpenWikiLink);
    },
    update(value, tr) {
      if (tr.docChanged || tr.effects.some((effect) => effect.is(setEditorLanguage))) {
        return buildTableDecorations(tr.state, isDesktop, onOpenWikiLink);
      }
      return value;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}
