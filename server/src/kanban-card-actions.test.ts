import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createKanbanCardClicks,
  KANBAN_CARD_CLICK_DELAY_MS,
  resolveKanbanLeave,
  type KanbanCardAction,
} from '../../web/src/lib/kanban-card-actions.js';

const cardA = 'Bräda/Kort A.md';
const cardB = 'Bräda/Kort B.md';
const delay = KANBAN_CARD_CLICK_DELAY_MS;

describe('kanban card clicks', () => {
  const onAction = vi.fn<(action: KanbanCardAction) => void>();
  let clicks: ReturnType<typeof createKanbanCardClicks>;

  beforeEach(() => {
    vi.useFakeTimers();
    onAction.mockClear();
    clicks = createKanbanCardClicks(onAction);
  });

  afterEach(() => {
    clicks.cancel();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('opens the quick panel after the single-click delay', () => {
    clicks.activate(cardA, 'pointer');
    vi.advanceTimersByTime(delay - 1);
    expect(onAction).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ destination: 'quick-panel', targetPath: cardA });
  });

  it('opens the editor immediately on a double-click and cancels the quick panel timer', () => {
    clicks.activate(cardA, 'pointer');
    vi.advanceTimersByTime(delay - 1);
    clicks.activate(cardA, 'pointer');
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ destination: 'editor', targetPath: cardA });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('respects the click window when the first timer callback is delayed', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    clicks.activate(cardA, 'pointer');
    now.mockReturnValue(delay + 1);
    clicks.activate(cardA, 'pointer');
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ destination: 'quick-panel', targetPath: cardA });
    vi.advanceTimersByTime(delay);
    expect(onAction.mock.calls).toEqual([
      [{ destination: 'quick-panel', targetPath: cardA }],
      [{ destination: 'quick-panel', targetPath: cardA }],
    ]);
  });

  it('restarts the click window when the user clicks a different card', () => {
    clicks.activate(cardA, 'pointer');
    vi.advanceTimersByTime(delay - 1);
    clicks.activate(cardB, 'pointer');
    vi.advanceTimersByTime(delay - 1);
    expect(onAction).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ destination: 'quick-panel', targetPath: cardB });
  });

  it('ignores a third click on the same card and allows a new sequence after the window', () => {
    clicks.activate(cardA, 'pointer');
    vi.advanceTimersByTime(40);
    clicks.activate(cardA, 'pointer');
    vi.advanceTimersByTime(40);
    clicks.activate(cardA, 'pointer');
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(delay);
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ destination: 'editor', targetPath: cardA });

    clicks.activate(cardA, 'pointer');
    vi.advanceTimersByTime(delay);
    expect(onAction).toHaveBeenLastCalledWith({ destination: 'quick-panel', targetPath: cardA });
  });

  it('clears the pending click on drag start and keeps it cleared when the drag is cancelled', () => {
    clicks.activate(cardA, 'pointer');
    clicks.cancel();
    vi.advanceTimersByTime(40);
    clicks.cancel();
    vi.advanceTimersByTime(delay);
    expect(onAction).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    clicks.activate(cardA, 'pointer');
    vi.advanceTimersByTime(delay);
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ destination: 'quick-panel', targetPath: cardA });
  });

  it('opens the quick panel immediately on keyboard activation and clears a pending click', () => {
    clicks.activate(cardA, 'pointer');
    clicks.activate(cardB, 'keyboard');
    expect(onAction).toHaveBeenCalledExactlyOnceWith({ destination: 'quick-panel', targetPath: cardB });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('kanban unsaved changes dialog', () => {
  const action: KanbanCardAction = { destination: 'editor', targetPath: cardB };

  function createHandlers() {
    return { save: vi.fn(async () => true), discard: vi.fn(), navigate: vi.fn() };
  }

  it('keeps the draft and skips navigation for Cancel and Escape', async () => {
    const handlers = createHandlers();
    await resolveKanbanLeave(action, 'cancel', handlers);
    expect(handlers.save).not.toHaveBeenCalled();
    expect(handlers.discard).not.toHaveBeenCalled();
    expect(handlers.navigate).not.toHaveBeenCalled();
  });

  it('discards the draft before sending the target card to the editor', async () => {
    const handlers = createHandlers();
    await resolveKanbanLeave(action, 'discard', handlers);
    expect(handlers.save).not.toHaveBeenCalled();
    expect(handlers.discard).toHaveBeenCalledTimes(1);
    expect(handlers.discard).toHaveBeenCalledBefore(handlers.navigate);
    expect(handlers.navigate).toHaveBeenCalledExactlyOnceWith(action);
  });

  it('waits for the save to succeed before sending the target card to the editor', async () => {
    const handlers = createHandlers();
    let finishSave!: (ok: boolean) => void;
    const saving = new Promise<boolean>((resolve) => { finishSave = resolve; });
    handlers.save.mockReturnValue(saving);

    const resolving = resolveKanbanLeave(action, 'save', handlers);
    expect(handlers.save).toHaveBeenCalledTimes(1);
    expect(handlers.navigate).not.toHaveBeenCalled();
    finishSave(true);
    await resolving;
    expect(handlers.navigate).toHaveBeenCalledExactlyOnceWith(action);
    expect(handlers.discard).not.toHaveBeenCalled();
  });

  it('preserves the draft and skips navigation on a save failure', async () => {
    const handlers = createHandlers();
    handlers.save.mockResolvedValue(false);
    await resolveKanbanLeave(action, 'save', handlers);
    expect(handlers.save).toHaveBeenCalledTimes(1);
    expect(handlers.discard).not.toHaveBeenCalled();
    expect(handlers.navigate).not.toHaveBeenCalled();
  });

  it('preserves the close and quick panel destinations', async () => {
    const handlers = createHandlers();
    const close = { destination: 'close' } as const;
    const switchCard = { destination: 'quick-panel', targetPath: cardB } as const;
    await resolveKanbanLeave(close, 'save', handlers);
    await resolveKanbanLeave(switchCard, 'discard', handlers);
    expect(handlers.navigate.mock.calls).toEqual([[close], [switchCard]]);
  });
});
