import type { AiPromptMode, PreferredAiModel } from './ai';
import type { DesktopAiProviderId, DesktopAiProviderSummary } from './desktop';

type ModelSelection = PreferredAiModel<DesktopAiProviderId>;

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
  mode, answer, streaming, complete, readOnly, targetInvalidated, appliedReplace,
}: {
  mode: AiPromptMode | undefined;
  answer: string;
  streaming: boolean;
  complete: boolean;
  readOnly: boolean;
  targetInvalidated: boolean;
  appliedReplace: boolean;
}): { canCopy: boolean; canInsert: boolean; canReplace: boolean } {
  const canCopy = Boolean(answer && !streaming);
  const canApply = canCopy && complete && !readOnly;
  return {
    canCopy,
    canInsert: canApply && mode === 'ask',
    canReplace: canApply && mode === 'edit' && !targetInvalidated && !appliedReplace,
  };
}
