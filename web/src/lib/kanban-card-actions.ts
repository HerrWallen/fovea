export const KANBAN_CARD_CLICK_DELAY_MS = 220;

export type KanbanCardAction = {
  destination: 'quick-panel' | 'editor';
  targetPath: string;
};

export type KanbanLeaveAction = KanbanCardAction | { destination: 'close' };
export type KanbanLeaveChoice = 'cancel' | 'discard' | 'save';

export function createKanbanCardClicks(onAction: (action: KanbanCardAction) => void) {
  let pending: { targetPath: string; time: number; timer: ReturnType<typeof setTimeout> } | null = null;
  let lastDoubleClick: { targetPath: string; time: number } | null = null;

  function cancel() {
    if (pending) clearTimeout(pending.timer);
    pending = null;
    lastDoubleClick = null;
  }

  return {
    cancel,
    activate(targetPath: string, source: 'pointer' | 'keyboard') {
      if (source === 'keyboard') {
        cancel();
        onAction({ destination: 'quick-panel', targetPath });
        return;
      }

      const time = performance.now();
      if (
        lastDoubleClick?.targetPath === targetPath &&
        time - lastDoubleClick.time < KANBAN_CARD_CLICK_DELAY_MS
      ) {
        // Consume further clicks in the same sequence without reopening the card.
        lastDoubleClick.time = time;
        return;
      }

      const previousClick = pending;
      const inClickWindow = previousClick && time - previousClick.time < KANBAN_CARD_CLICK_DELAY_MS;
      cancel();
      if (inClickWindow && previousClick.targetPath === targetPath) {
        lastDoubleClick = { targetPath, time };
        onAction({ destination: 'editor', targetPath });
        return;
      }

      if (previousClick && !inClickWindow) {
        onAction({ destination: 'quick-panel', targetPath: previousClick.targetPath });
      }

      const timer = setTimeout(() => {
        pending = null;
        onAction({ destination: 'quick-panel', targetPath });
      }, KANBAN_CARD_CLICK_DELAY_MS);
      pending = { targetPath, time, timer };
    },
  };
}

export async function resolveKanbanLeave(
  action: KanbanLeaveAction,
  choice: KanbanLeaveChoice,
  handlers: {
    save: () => Promise<boolean>;
    discard: () => void;
    navigate: (action: KanbanLeaveAction) => void | Promise<void>;
  },
): Promise<void> {
  if (choice === 'cancel') return;
  if (choice === 'save' && !(await handlers.save())) return;
  if (choice === 'discard') handlers.discard();
  await handlers.navigate(action);
}
