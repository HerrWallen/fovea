import type { AiPromptMode, AiPromptScope, PreferredAiModel } from './ai';
import type { DesktopAiProviderId, DesktopAiProviderSummary } from './desktop';

type ModelSelection = PreferredAiModel<DesktopAiProviderId>;

export interface AiSelection {
  from: number;
  to: number;
  hasSelection: boolean;
}

export function updateAiPromptScope(
  scope: AiPromptScope,
  previous: AiSelection,
  next: AiSelection,
): AiPromptScope {
  if (!next.hasSelection) return 'document';
  return previous.hasSelection && previous.from === next.from && previous.to === next.to
    ? scope
    : 'selection';
}

export function shouldRestoreAiPrompt({
  requestId, activeRequestId, isOpen, sentEditVersion, currentEditVersion,
}: {
  requestId: number;
  activeRequestId: number;
  isOpen: boolean;
  sentEditVersion: number;
  currentEditVersion: number;
}): boolean {
  return requestId === activeRequestId && isOpen && sentEditVersion === currentEditVersion;
}

export function getAiPromptShortcutAction({
  prompt, streaming, answerMode, canInsert, canReplace,
}: {
  prompt: string;
  streaming: boolean;
  answerMode: AiPromptMode | undefined;
  canInsert: boolean;
  canReplace: boolean;
}): 'send' | 'insert' | 'replace' | null {
  if (streaming) return null;
  if (prompt.trim()) return 'send';
  if (answerMode === 'ask' && canInsert) return 'insert';
  if (answerMode === 'edit' && canReplace) return 'replace';
  return null;
}

export function aiPromptShortcutLabel(platform: string): string {
  return /Mac/i.test(platform) ? '⌘↵' : 'Ctrl+↵';
}

export function resolveAiModel(
  providers: DesktopAiProviderSummary[],
  preferred: ModelSelection | null,
  desktop: boolean,
): ModelSelection | null {
  const available = providers.filter((provider) =>
    provider.configured && (desktop || provider.id !== 'chatgpt'),
  );
  if (preferred && available.some((provider) => provider.id === preferred.providerId)) {
    return preferred;
  }
  const first = available[0];
  return first ? { providerId: first.id, model: first.defaultModel } : null;
}

export function isCompleteAiResponse(provider: DesktopAiProviderId, reason: string | null): boolean {
  return provider === 'chatgpt' ? reason === 'stop' : reason !== 'length';
}

export function aiAnswerActions({
  mode, answer, streaming, complete, readOnly, targetInvalidated, applied,
}: {
  mode: AiPromptMode | undefined;
  answer: string;
  streaming: boolean;
  complete: boolean;
  readOnly: boolean;
  targetInvalidated: boolean;
  applied: boolean;
}): { canCopy: boolean; canInsert: boolean; canReplace: boolean } {
  const canCopy = Boolean(answer && !streaming);
  const canApply = canCopy && complete && !readOnly && !applied;
  return {
    canCopy,
    canInsert: canApply && mode === 'ask',
    canReplace: canApply && mode === 'edit' && !targetInvalidated,
  };
}
