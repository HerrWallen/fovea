export const AI_PROVIDER_IDS = ['gemini', 'openai', 'openrouter', 'ollama'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];
export type AiPromptMode = 'ask' | 'edit';
export type AiPromptScope = 'selection' | 'document';
export const MAX_AI_DOCUMENT_CHARS = 120_000;

interface AiProviderPreset {
  id: AiProviderId;
  label: string;
  defaultBaseUrl: string;
  requiresApiKey: boolean;
  defaultModel: string;
  fallbackModels: readonly string[];
}

const AI_PROVIDER_PRESETS: Record<AiProviderId, AiProviderPreset> = {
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

export interface AiProviderConfigSummary {
  id: AiProviderId;
  label: string;
  configured: boolean;
  requiresApiKey: boolean;
  hasApiKey: boolean;
  baseUrl?: string;
  customModel?: string;
  defaultModel: string;
  fallbackModels: string[];
}

export interface AiProviderModelsGroup {
  providerId: AiProviderId;
  label: string;
  models: string[];
  source: 'remote' | 'fallback';
}

function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function buildAiChatMessages(params: {
  mode: AiPromptMode;
  scope: AiPromptScope;
  prompt: string;
  documentText: string;
  selectionText?: string;
}) {
  const userPrompt = params.prompt.trim();
  const targetText =
    params.scope === 'selection' ? (params.selectionText ?? '') : params.documentText;

  if (params.mode === 'ask') {
    const scopeDescription =
      params.scope === 'selection'
        ? 'Användaren ställer en fråga om en markerad textdel.'
        : 'Användaren ställer en fråga om hela dokumentet.';
    return [
      {
        role: 'system',
        content:
          `Du är en hjälpsam, koncis skrivassistent i en Markdown-editor. ${scopeDescription} ` +
          'Svara på användarens språk (oftast svenska) och grunda svaret på den givna texten.',
      },
      {
        role: 'user',
        content:
          `Instruktion/fråga:\n${userPrompt}\n\n` +
          `Text (${params.scope === 'selection' ? 'markering' : 'hela dokumentet'}):\n` +
          `<<<TEXT>>>\n${targetText}\n<<<END_TEXT>>>`,
      },
    ];
  }

  const editScopeHint =
    params.scope === 'selection'
      ? 'Returnera ENBART den uppdaterade text som ska ersätta den markerade texten.'
      : 'Returnera ENBART hela det uppdaterade dokumentet.';

  return [
    {
      role: 'system',
      content:
        `Du är en exakt Markdown-redigeringsassistent. ${editScopeHint} ` +
        'Lägg inte till några förklaringar före eller efter, och omslut inte svaret med extra ```markdown-kodblock. ' +
        'Bevara befintlig Markdown- och Obsidian-syntax (rubriker, listor, tabeller, länkar, frontmatter) som inte berörs av instruktionen.',
    },
    {
      role: 'user',
      content:
        `Redigeringsinstruktion:\n${userPrompt}\n\n` +
        `Text att ändra (${params.scope === 'selection' ? 'markering' : 'hela dokumentet'}):\n` +
        `<<<TEXT>>>\n${targetText}\n<<<END_TEXT>>>`,
    },
  ];
}

export interface ServerAiProviderConfig {
  id: AiProviderId;
  label: string;
  baseUrl: string;
  apiKey?: string;
  customModel?: string;
  defaultModel: string;
  fallbackModels: string[];
  requiresApiKey: boolean;
}

export interface ServerAiConfig {
  providers: Partial<Record<AiProviderId, ServerAiProviderConfig>>;
}

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_FETCH_TIMEOUT_MS = 5000;
const CHAT_IDLE_TIMEOUT_MS = 60_000;

function validateHttpUrl(raw: string, envName: string): string {
  const normalized = normalizeBaseUrl(raw);
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error(`Ogiltig URL i ${envName}: "${raw}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Ogiltigt protokoll i ${envName}: endast http och https tillåts.`);
  }
  return normalized;
}

export function loadAiConfig(env: NodeJS.ProcessEnv = process.env): ServerAiConfig {
  const providers: Partial<Record<AiProviderId, ServerAiProviderConfig>> = {};

  const envMap: Record<
    AiProviderId,
    { keyVar: string; urlVar: string; modelVar: string }
  > = {
    gemini: {
      keyVar: 'AI_GEMINI_API_KEY',
      urlVar: 'AI_GEMINI_BASE_URL',
      modelVar: 'AI_GEMINI_MODEL',
    },
    openai: {
      keyVar: 'AI_OPENAI_API_KEY',
      urlVar: 'AI_OPENAI_BASE_URL',
      modelVar: 'AI_OPENAI_MODEL',
    },
    openrouter: {
      keyVar: 'AI_OPENROUTER_API_KEY',
      urlVar: 'AI_OPENROUTER_BASE_URL',
      modelVar: 'AI_OPENROUTER_MODEL',
    },
    ollama: {
      keyVar: 'AI_OLLAMA_API_KEY',
      urlVar: 'AI_OLLAMA_BASE_URL',
      modelVar: 'AI_OLLAMA_MODEL',
    },
  };

  for (const id of AI_PROVIDER_IDS) {
    const preset = AI_PROVIDER_PRESETS[id];
    const vars = envMap[id];
    const apiKey = env[vars.keyVar]?.trim() || undefined;
    const rawUrl = env[vars.urlVar]?.trim();
    const customModel = env[vars.modelVar]?.trim() || undefined;

    const isConfigured = preset.requiresApiKey ? Boolean(apiKey) : Boolean(rawUrl);
    if (!isConfigured) continue;

    const baseUrl = validateHttpUrl(rawUrl || preset.defaultBaseUrl, vars.urlVar);
    const fallbackModels = customModel
      ? [customModel, ...preset.fallbackModels.filter((m) => m !== customModel)]
      : [...preset.fallbackModels];

    providers[id] = {
      id,
      label: preset.label,
      baseUrl,
      apiKey,
      customModel,
      defaultModel: customModel ?? preset.defaultModel,
      fallbackModels,
      requiresApiKey: preset.requiresApiKey,
    };
  }

  return { providers };
}

export function getAiPublicConfig(config: ServerAiConfig): {
  enabled: boolean;
  providers: AiProviderConfigSummary[];
} {
  const providers: AiProviderConfigSummary[] = AI_PROVIDER_IDS.map((id) => {
    const preset = AI_PROVIDER_PRESETS[id];
    const active = config.providers[id];
    return {
      id,
      label: preset.label,
      configured: Boolean(active),
      requiresApiKey: preset.requiresApiKey,
      hasApiKey: Boolean(active?.apiKey),
      customModel: active?.customModel,
      defaultModel: active?.defaultModel ?? preset.defaultModel,
      fallbackModels: active?.fallbackModels ?? [...preset.fallbackModels],
    };
  });
  return {
    enabled: providers.some((p) => p.configured),
    providers,
  };
}

export type AiFetchFn = typeof fetch;

interface CachedModelsEntry {
  models: string[];
  source: 'remote' | 'fallback';
  fetchedAt: number;
}

export class ServerAiService {
  private readonly config: ServerAiConfig;
  private readonly fetchFn: AiFetchFn;
  private readonly modelsCache = new Map<AiProviderId, CachedModelsEntry>();

  constructor(config: ServerAiConfig, fetchFn: AiFetchFn = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  getPublicConfig() {
    return getAiPublicConfig(this.config);
  }

  getProvider(providerId: string): ServerAiProviderConfig | null {
    if (!isAiProviderId(providerId)) return null;
    return this.config.providers[providerId] ?? null;
  }

  async getModels(refresh = false): Promise<AiProviderModelsGroup[]> {
    const configured = AI_PROVIDER_IDS.map((id) => this.config.providers[id]).filter(
      (p): p is ServerAiProviderConfig => Boolean(p),
    );

    return Promise.all(
      configured.map(async (provider) => {
        const cached = this.modelsCache.get(provider.id);
        if (!refresh && cached && Date.now() - cached.fetchedAt < MODELS_CACHE_TTL_MS) {
          return {
            providerId: provider.id,
            label: provider.label,
            models: cached.models,
            source: cached.source,
          };
        }

        const fetched = await this.fetchProviderModels(provider);
        this.modelsCache.set(provider.id, {
          models: fetched.models,
          source: fetched.source,
          fetchedAt: Date.now(),
        });
        return {
          providerId: provider.id,
          label: provider.label,
          models: fetched.models,
          source: fetched.source,
        };
      }),
    );
  }

  private async fetchProviderModels(
    provider: ServerAiProviderConfig,
  ): Promise<{ models: string[]; source: 'remote' | 'fallback' }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MODELS_FETCH_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {};
      if (provider.apiKey) {
        headers.Authorization = `Bearer ${provider.apiKey}`;
      }
      const res = await this.fetchFn(`${provider.baseUrl}/models`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        return { models: provider.fallbackModels, source: 'fallback' };
      }
      const payload = (await res.json()) as unknown;
      const list = extractOpenAiModelIds(payload, provider.id);
      if (list.length === 0) {
        return { models: provider.fallbackModels, source: 'fallback' };
      }
      const merged = provider.customModel
        ? [provider.customModel, ...list.filter((m) => m !== provider.customModel)]
        : list;
      return { models: merged.slice(0, 80), source: 'remote' };
    } catch {
      return { models: provider.fallbackModels, source: 'fallback' };
    } finally {
      clearTimeout(timer);
    }
  }

  async streamChat(params: {
    provider: ServerAiProviderConfig;
    model: string;
    mode: AiPromptMode;
    scope: AiPromptScope;
    prompt: string;
    documentText: string;
    selectionText?: string;
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    onDone: (finishReason: string | null) => void;
    onError: (message: string) => void;
  }): Promise<void> {
    const { provider, model, mode, scope, prompt, documentText, selectionText, signal } = params;
    const messages = buildAiChatMessages({
      mode,
      scope,
      prompt,
      documentText,
      selectionText,
    });

    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    signal.addEventListener('abort', onParentAbort, { once: true });
    let idleTimedOut = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        controller.abort();
      }, CHAT_IDLE_TIMEOUT_MS);
    };
    resetIdleTimer();

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (provider.apiKey) {
        headers.Authorization = `Bearer ${provider.apiKey}`;
      }

      const res = await this.fetchFn(`${provider.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages,
          stream: true,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        params.onError(mapUpstreamHttpError(res.status));
        return;
      }

      if (!res.body) {
        params.onError('AI-leverantören skickade inget strömningssvar.');
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let finishReason: string | null = null;
      let doneEmitted = false;

      while (true) {
        resetIdleTimer();
        const { value, done } = await reader.read();
        if (done) break;
        resetIdleTimer();
        buffer += decoder.decode(value, { stream: true });

        let nlIdx: number;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
          const rawLine = buffer.slice(0, nlIdx).replace(/\r$/, '');
          buffer = buffer.slice(nlIdx + 1);
          const trimmed = rawLine.trim();
          if (!trimmed || !trimmed.startsWith('data:')) continue;
          const dataStr = trimmed.slice(5).trim();
          if (!dataStr) continue;
          if (dataStr === '[DONE]') {
            doneEmitted = true;
            params.onDone(finishReason);
            return;
          }
          try {
            const chunk = JSON.parse(dataStr) as {
              error?: { message?: string };
              choices?: Array<{
                delta?: { content?: string };
                finish_reason?: string | null;
              }>;
            };
            if (chunk.error) {
              params.onError('AI-leverantören returnerade ett fel under genereringen.');
              return;
            }
            const choice = chunk.choices?.[0];
            if (choice?.delta?.content) {
              params.onDelta(choice.delta.content);
            }
            if (choice?.finish_reason) {
              finishReason = choice.finish_reason;
            }
          } catch {
            // Ignore malformed keepalive or non-JSON comment lines
          }
        }
      }

      if (!doneEmitted && !signal.aborted) {
        params.onError('Strömningen från AI-leverantören avbröts innan svaret blev klart.');
      }
    } catch (err) {
      if (signal.aborted) return;
      const msg = idleTimedOut
        ? 'AI-leverantören slutade svara i tid (tidsgräns överskreds).'
        : err instanceof Error && err.name === 'AbortError'
          ? 'AI-anropet avbröts.'
          : 'Kunde inte nå AI-leverantören. Kontrollera konfiguration och nätverk.';
      params.onError(msg);
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      signal.removeEventListener('abort', onParentAbort);
    }
  }
}

export function extractOpenAiModelIds(payload: unknown, providerId: AiProviderId): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const seen = new Set<string>();
  const ids: string[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const rawId = (entry as { id?: unknown }).id;
    if (typeof rawId !== 'string') continue;
    let id = rawId.trim();
    if (!id) continue;
    if (providerId === 'gemini' && id.startsWith('models/')) {
      id = id.slice('models/'.length);
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function mapUpstreamHttpError(status: number): string {
  if (status === 401 || status === 403) {
    return `Autentisering mot AI-leverantören misslyckades (HTTP ${status}). Kontrollera API-nyckeln.`;
  }
  if (status === 404) {
    return 'AI-modellen eller slutpunkten hittades inte (HTTP 404).';
  }
  if (status === 429) {
    return 'AI-leverantören avvisade anropet på grund av hastighetsbegränsning (HTTP 429).';
  }
  if (status >= 500) {
    return `AI-leverantören är tillfälligt otillgänglig (HTTP ${status}).`;
  }
  return `AI-leverantören svarade med HTTP ${status}.`;
}

export function validateChatPayload(body: unknown):
  | {
      ok: true;
      providerId: AiProviderId;
      model: string;
      mode: AiPromptMode;
      scope: AiPromptScope;
      prompt: string;
      documentText: string;
      selectionText?: string;
    }
  | { ok: false; message: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, message: 'Ogiltig AI-förfrågan.' };
  }
  const obj = body as Record<string, unknown>;

  // SSRF / secret guard: never accept client-supplied URLs or API keys
  if ('baseUrl' in obj || 'base_url' in obj || 'apiKey' in obj || 'api_key' in obj) {
    return {
      ok: false,
      message: 'Klientstyrda bas-URL:er eller API-nycklar tillåts inte.',
    };
  }

  const providerId = typeof obj.providerId === 'string' ? obj.providerId.trim() : '';
  if (!isAiProviderId(providerId)) {
    return { ok: false, message: 'Okänd AI-leverantör.' };
  }

  const model = typeof obj.model === 'string' ? obj.model.trim() : '';
  if (!model || model.length > 160 || /[\r\n]/.test(model)) {
    return { ok: false, message: 'Ogiltigt modellnamn.' };
  }

  const mode = obj.mode;
  if (mode !== 'ask' && mode !== 'edit') {
    return { ok: false, message: 'Ogiltigt läge.' };
  }

  const scope = obj.scope;
  if (scope !== 'selection' && scope !== 'document') {
    return { ok: false, message: 'Ogiltigt omfång.' };
  }

  const prompt = typeof obj.prompt === 'string' ? obj.prompt.trim() : '';
  if (!prompt || prompt.length > 8000) {
    return { ok: false, message: 'Instruktionen måste vara mellan 1 och 8 000 tecken.' };
  }

  const documentText = typeof obj.documentText === 'string' ? obj.documentText : '';
  const selectionText = typeof obj.selectionText === 'string' ? obj.selectionText : undefined;

  if (scope === 'selection' && (!selectionText || selectionText.length === 0)) {
    return { ok: false, message: 'Markerad text saknas för valt omfång.' };
  }

  const checkedText = scope === 'selection' ? selectionText! : documentText;
  if (checkedText.length > MAX_AI_DOCUMENT_CHARS) {
    return {
      ok: false,
      message: `Texten är för stor för AI-promptraden (max ${MAX_AI_DOCUMENT_CHARS.toLocaleString('sv-SE')} tecken).`,
    };
  }

  return {
    ok: true,
    providerId,
    model,
    mode,
    scope,
    prompt,
    documentText,
    selectionText,
  };
}
