import { translate } from '../i18n/translations';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle,
  Columns,
  Plus,
  Trash,
  Warning,
  X,
} from '@phosphor-icons/react';
import type { KanbanCardItem, KanbanColumn } from '../lib/kanban';

interface EditableColumnRow {
  id: string;
  originalName: string | null;
  name: string;
  done: boolean;
  description: string;
}

interface KanbanColumnsModalProps {
  description?: string;
  columns: KanbanColumn[];
  cards: KanbanCardItem[];
  busy: boolean;
  error: string | null;
  onSave: (payload: {
    description: string;
    columns: KanbanColumn[];
    renameColumns: Array<{ from: string; to: string }>;
    deletedColumnMoves: Array<{ from: string; to: string }>;
  }) => Promise<void>;
  onCancel: () => void;
}

export function KanbanColumnsModal({
  description,
  columns,
  cards,
  busy,
  error,
  onSave,
  onCancel,
}: KanbanColumnsModalProps) {
  const [boardDescription, setBoardDescription] = useState(() => description ?? '');
  const [rows, setRows] = useState<EditableColumnRow[]>(() =>
    columns.map((c, idx) => ({
      id: `col-${idx}-${c.name}`,
      originalName: c.name,
      name: c.name,
      done: c.done,
      description: c.description ?? '',
    })),
  );
  const [deletedMoves, setDeletedMoves] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  const cardCountByOriginalCol = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of columns) {
      counts.set(c.name.toLocaleLowerCase('sv'), 0);
    }
    const firstColLower = columns[0]?.name.toLocaleLowerCase('sv') ?? '';
    for (const card of cards) {
      const st = card.metadata.status?.trim().toLocaleLowerCase('sv') ?? '';
      if (!st) {
        if (firstColLower) {
          counts.set(firstColLower, (counts.get(firstColLower) ?? 0) + 1);
        }
      } else if (counts.has(st)) {
        counts.set(st, (counts.get(st) ?? 0) + 1);
      }
    }
    return counts;
  }, [cards, columns]);

  const removedColumnsNeedingTarget = useMemo(() => {
    const survivingOriginals = new Set(
      rows.map((r) => r.originalName).filter((n): n is string => Boolean(n)),
    );
    return columns
      .filter((col) => {
        if (survivingOriginals.has(col.name)) return false;
        const count = cardCountByOriginalCol.get(col.name.toLocaleLowerCase('sv')) ?? 0;
        return count > 0;
      })
      .map((col) => ({
        name: col.name,
        count: cardCountByOriginalCol.get(col.name.toLocaleLowerCase('sv')) ?? 0,
      }));
  }, [columns, rows, cardCountByOriginalCol]);

  const hasDoneColumn = rows.some((r) => r.done);

  const handleMoveRow = (idx: number, delta: -1 | 1) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= rows.length) return;
    setRows((prev) => {
      const copy = prev.slice();
      const [item] = copy.splice(idx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
  };

  const handleDeleteRow = (idx: number) => {
    if (rows.length <= 1) return;
    const target = rows[idx];
    const remaining = rows.filter((_, i) => i !== idx);
    if (target.originalName) {
      setDeletedMoves((prev) => ({
        ...prev,
        [target.originalName!]: prev[target.originalName!] ?? '',
      }));
    }
    setRows(remaining);
  };

  const handleAddColumn = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setLocalError(null);
    setRows((prev) => [
      ...prev,
      {
        id: `col-new-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        originalName: null,
        name: trimmed,
        done: false,
        description: '',
      },
    ]);
    setNewName('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    if (rows.length === 0) {
      setLocalError(translate('kanbanColumnsModal.theBoardMustHaveAtLeast'));
      return;
    }

    const cleanedCols: KanbanColumn[] = [];
    const seen = new Set<string>();
    const renameColumns: Array<{ from: string; to: string }> = [];

    for (const row of rows) {
      const trimmed = row.name.trim();
      if (!trimmed) {
        setLocalError(translate('kanbanColumnsModal.allColumnsNeedAName'));
        return;
      }
      const key = trimmed.toLocaleLowerCase('sv');
      if (seen.has(key)) {
        setLocalError(translate('kanbanColumnsModal.theColumnNameIsUsedMore', { value1: trimmed }));
        return;
      }
      seen.add(key);
      const colDesc = row.description.replace(/\r\n?/g, '\n').trim();
      cleanedCols.push(
        colDesc ? { name: trimmed, done: row.done, description: colDesc } : { name: trimmed, done: row.done },
      );
      if (row.originalName && row.originalName !== trimmed) {
        renameColumns.push({ from: row.originalName, to: trimmed });
      }
    }

    const deletedColumnMoves: Array<{ from: string; to: string }> = [];
    const validTargetNames = new Set(cleanedCols.map((c) => c.name));
    for (const removed of removedColumnsNeedingTarget) {
      const target = (deletedMoves[removed.name] ?? '').trim();
      if (!target || !validTargetNames.has(target)) {
        setLocalError(
          translate('kanbanColumnsModal.chooseADestinationColumnForThe', { value1: removed.count, value2: removed.name }),
        );
        return;
      }
      deletedColumnMoves.push({ from: removed.name, to: target });
    }

    await onSave({
      description: boardDescription.replace(/\r\n?/g, '\n').trim(),
      columns: cleanedCols,
      renameColumns,
      deletedColumnMoves,
    });
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={translate('kanban.customizeBoard')}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div className="modal-card kanban-columns-modal-card">
        <div className="modal-header">
          <h2 className="modal-title">
            <Columns size={16} weight="regular" />
            <span>{translate('kanban.customizeBoard')}</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onCancel}
            disabled={busy}
            aria-label={translate('workspace.close')}
          >
            <X size={15} weight="regular" />
          </button>
        </div>

        <form className="modal-form-shell" onSubmit={handleSubmit}>
          <div className="modal-body kanban-columns-modal-body">
            <label className="kanban-board-description-field">
              <span className="kanban-field-label">{translate('kanbanColumnsModal.boardDescription')}</span>
              <textarea
                className="text-input kanban-board-description-input"
                rows={3}
                placeholder={translate('kanbanColumnsModal.describeTheBoardSPurposeOr')}
                value={boardDescription}
                disabled={busy}
                onChange={(e) => setBoardDescription(e.target.value)}
              />
            </label>

            <div className="kanban-field-label">{translate('kanbanColumnsModal.columns')}</div>
            <div className="kanban-columns-list">
              {rows.map((row, idx) => (
                <div key={row.id} className="kanban-column-edit-item">
                  <div className="kanban-column-edit-row">
                    <div className="kanban-column-edit-order">
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={busy || idx === 0}
                        onClick={() => handleMoveRow(idx, -1)}
                        aria-label={translate('kanbanColumnsModal.moveUp', { value1: row.name })}
                        title={translate('kanbanColumnsModal.moveUp2')}
                      >
                        <ArrowUp size={13} weight="regular" />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={busy || idx === rows.length - 1}
                        onClick={() => handleMoveRow(idx, 1)}
                        aria-label={translate('kanbanColumnsModal.moveDown', { value1: row.name })}
                        title={translate('kanbanColumnsModal.moveDown2')}
                      >
                        <ArrowDown size={13} weight="regular" />
                      </button>
                    </div>

                    <input
                      type="text"
                      className="text-input kanban-column-name-input"
                      value={row.name}
                      disabled={busy}
                      onChange={(e) => {
                        const val = e.target.value;
                        setRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, name: val } : r)),
                        );
                      }}
                      aria-label={translate('kanbanColumnsModal.columnName')}
                    />

                    <label
                      className="kanban-done-toggle"
                      title={translate('kanbanColumnsModal.cardsInThisColumnCountAs')}
                    >
                      <input
                        type="checkbox"
                        checked={row.done}
                        disabled={busy}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setRows((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, done: checked } : r)),
                          );
                        }}
                      />
                      <CheckCircle
                        size={14}
                        weight={row.done ? 'fill' : 'regular'}
                        aria-hidden="true"
                      />
                      <span>{translate('kanbanColumnsModal.done')}</span>
                    </label>

                    <button
                      type="button"
                      className="icon-btn"
                      disabled={busy || rows.length <= 1}
                      onClick={() => handleDeleteRow(idx)}
                      aria-label={translate('kanbanColumnsModal.removeColumn', { value1: row.name })}
                      title={
                        rows.length <= 1
                          ? translate('kanbanColumnsModal.atLeastOneColumnMustRemain')
                          : translate('kanbanColumnsModal.removeColumn2')
                      }
                    >
                      <Trash size={14} weight="regular" />
                    </button>
                  </div>
                  <div className="kanban-column-description-row">
                    <input
                      type="text"
                      className="text-input kanban-column-description-input"
                      placeholder={translate('kanbanColumnsModal.columnDescription')}
                      value={row.description}
                      disabled={busy}
                      onChange={(e) => {
                        const val = e.target.value;
                        setRows((prev) =>
                          prev.map((r) => (r.id === row.id ? { ...r, description: val } : r)),
                        );
                      }}
                      aria-label={translate('kanbanColumnsModal.descriptionForColumn', { value1: row.name || translate('kanbanColumnsModal.newColumn') })}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="kanban-column-add-row">
              <input
                type="text"
                className="text-input"
                placeholder={translate('kanbanColumnsModal.newColumn2')}
                value={newName}
                disabled={busy}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddColumn();
                  }
                }}
              />
              <button
                type="button"
                className="btn"
                disabled={busy || !newName.trim()}
                onClick={handleAddColumn}
              >
                <Plus size={14} weight="regular" />
                <span>{translate('kanbanColumnsModal.add')}</span>
              </button>
            </div>

            {removedColumnsNeedingTarget.length > 0 && (
              <div className="kanban-removed-moves-box">
                <div className="kanban-removed-moves-title">
                  {translate('kanbanColumnsModal.moveCardsFromDeletedColumns')}
                </div>
                {removedColumnsNeedingTarget.map((removed) => (
                  <label key={removed.name} className="kanban-removed-move-row">
                    <span>
                      <strong>{removed.name}</strong> ({removed.count}{' '}
                      {removed.count === 1 ? translate('kanban.cards') : translate('kanban.cards')}) →
                    </span>
                    <select
                      className="text-input kanban-select"
                      value={deletedMoves[removed.name] ?? ''}
                      disabled={busy}
                      onChange={(e) =>
                        setDeletedMoves((prev) => ({
                          ...prev,
                          [removed.name]: e.target.value,
                        }))
                      }
                    >
                      <option value="">{translate('kanbanColumnsModal.chooseDestinationColumn')}</option>
                      {rows
                        .filter((r) => r.name.trim().length > 0)
                        .map((r) => (
                          <option key={r.id} value={r.name.trim()}>
                            {r.name.trim()}
                          </option>
                        ))}
                    </select>
                  </label>
                ))}
              </div>
            )}

            {!hasDoneColumn && (
              <div className="kanban-warning-banner" role="alert">
                <Warning size={15} weight="regular" />
                <span>
                  {translate('kanbanColumnsModal.noColumnIsMarkedDoneBlocking')}
                </span>
              </div>
            )}

            {(localError || error) && (
              <div className="login-error" role="alert">
                {localError || error}
              </div>
            )}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onCancel} disabled={busy}>
              {translate('workspace.cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? translate('comparison.saving') : translate('settings.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
