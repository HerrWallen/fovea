export const AI_PROVIDER_IDS = ['gemini', 'openai', 'openrouter', 'ollama'] as const;

export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export type AiPromptMode = 'ask' | 'edit';
export type AiPromptScope = 'selection' | 'document';

export const MAX_AI_DOCUMENT_CHARS = 120_000;
const PREFERRED_AI_MODEL_KEY = 'simp-md:ai-model';

export interface AiProviderPreset {
  id: AiProviderId;
  label: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  defaultModel: string;
  fallbackModels: readonly string[];
}

export const AI_PROVIDER_PRESETS: Record<AiProviderId, AiProviderPreset> = {
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    requiresApiKey: true,
    defaultModel: 'gemini-2.5-flash',
    fallbackModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresApiKey: true,
    defaultModel: 'gpt-4o-mini',
    fallbackModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresApiKey: true,
    defaultModel: 'google/gemini-2.5-flash',
    fallbackModels: [
      'google/gemini-2.5-flash',
      'openai/gpt-4o-mini',
      'anthropic/claude-sonnet-4',
    ],
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama',
    defaultBaseUrl: 'http://localhost:11434/v1',
    requiresApiKey: false,
    defaultModel: 'llama3.2',
    fallbackModels: ['llama3.2', 'qwen2.5', 'mistral'],
  },
};

export interface AiProviderConfigSummary<Provider extends string = AiProviderId> {
  id: Provider;
  label: string;
  configured: boolean;
  requiresApiKey: boolean;
  hasApiKey: boolean;
  baseUrl?: string;
  customModel?: string;
  defaultModel: string;
  fallbackModels: string[];
}

export interface AiProviderModelsGroup<Provider extends string = AiProviderId> {
  providerId: Provider;
  label: string;
  models: string[];
  source: 'remote' | 'fallback';
  displayNames?: Record<string, string>;
}

export function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export interface DiffLine {
  type: 'context' | 'removed' | 'added';
  text: string;
}

/**
 * Lightweight line diff using Myers/LCS DP on bounded slices, falling back cleanly
 * on very large documents so UI remains instantaneous.
 */
export function computeLineDiff(before: string, after: string): DiffLine[] {
  const oldLines = before.split('\n');
  const newLines = after.split('\n');

  if (oldLines.length * newLines.length > 250_000) {
    // Strip common prefix/suffix lines for huge documents
    let prefix = 0;
    while (
      prefix < oldLines.length &&
      prefix < newLines.length &&
      oldLines[prefix] === newLines[prefix]
    ) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < oldLines.length - prefix &&
      suffix < newLines.length - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix++;
    }
    const result: DiffLine[] = [];
    for (let i = 0; i < prefix; i++) {
      result.push({ type: 'context', text: oldLines[i] });
    }
    for (let i = prefix; i < oldLines.length - suffix; i++) {
      result.push({ type: 'removed', text: oldLines[i] });
    }
    for (let i = prefix; i < newLines.length - suffix; i++) {
      result.push({ type: 'added', text: newLines[i] });
    }
    for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
      result.push({ type: 'context', text: oldLines[i] });
    }
    return result;
  }

  const n = oldLines.length;
  const m = newLines.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j]) {
      out.push({ type: 'context', text: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: 'removed', text: oldLines[i] });
      i++;
    } else {
      out.push({ type: 'added', text: newLines[j] });
      j++;
    }
  }
  while (i < n) {
    out.push({ type: 'removed', text: oldLines[i++] });
  }
  while (j < m) {
    out.push({ type: 'added', text: newLines[j++] });
  }
  return out;
}

export interface PreferredAiModel<Provider extends string = AiProviderId> {
  providerId: Provider;
  model: string;
}

export function loadPreferredAiModel(): PreferredAiModel | null {
  return readAiModelPreference(PREFERRED_AI_MODEL_KEY, isAiProviderId);
}

export function readAiModelPreference<Provider extends string>(
  key: string,
  isAllowed: (value: string) => value is Provider,
): PreferredAiModel<Provider> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'providerId' in parsed &&
      'model' in parsed &&
      typeof parsed.providerId === 'string' &&
      isAllowed(parsed.providerId) &&
      typeof parsed.model === 'string' &&
      parsed.model.trim().length > 0
    ) {
      return { providerId: parsed.providerId, model: parsed.model.trim() };
    }
  } catch {
    // Ignore storage issues
  }
  return null;
}

export function savePreferredAiModel(choice: PreferredAiModel | null): void {
  writeAiModelPreference(PREFERRED_AI_MODEL_KEY, choice, isAiProviderId);
}

export function writeAiModelPreference(
  key: string,
  choice: PreferredAiModel<string> | null,
  isAllowed: (value: string) => boolean,
): void {
  try {
    if (!choice) {
      localStorage.removeItem(key);
    } else if (isAllowed(choice.providerId)) {
      localStorage.setItem(key, JSON.stringify(choice));
    }
  } catch {
    // Ignore storage issues
  }
}
