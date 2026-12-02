import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configureApiClient,
  getAiConfig,
  getAiModels,
  streamAiChat,
  type AiChatRequest,
} from '../../web/src/api.js';
import { AiPromptBar } from '../../web/src/components/AiPromptBar.js';
import {
  AI_PROVIDER_IDS,
  loadPreferredAiModel,
  savePreferredAiModel,
  type AiPromptMode,
  type PreferredAiModel,
} from '../../web/src/lib/ai.js';
import { aiAnswerActions, isCompleteAiResponse, resolveAiModel } from '../../web/src/lib/ai-prompt.js';
import {
  changeChatGptAccount,
  clearDesktopChatGptModelPreference,
  loadDesktopAiModelPreference,
  saveDesktopAiModelPreference,
  type DesktopAiProviderSummary,
  type DesktopAiStreamEvent,
} from '../../web/src/lib/desktop.js';

const chatgpt: DesktopAiProviderSummary = {
  id: 'chatgpt',
  label: 'ChatGPT',
  configured: true,
  requiresApiKey: false,
  hasApiKey: false,
  defaultModel: 'gpt-5.2',
  fallbackModels: ['gpt-5.2'],
};

const openai: DesktopAiProviderSummary = {
  ...chatgpt,
  id: 'openai',
  label: 'OpenAI',
  requiresApiKey: true,
  hasApiKey: true,
  defaultModel: 'gpt-4o',
  fallbackModels: ['gpt-4o'],
};

const request: AiChatRequest = {
  providerId: 'chatgpt',
  model: 'gpt-5.2',
  mode: 'ask',
  scope: 'document',
  prompt: 'Skriv något.',
  documentText: '',
};

function stubStorage() {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  return values;
}

function mockIpc(respond: (channel: { onmessage: (event: DesktopAiStreamEvent) => void }) => void) {
  class Channel {
    onmessage = (_event: DesktopAiStreamEvent) => {};
  }
  const invoke = vi.fn(async (command: string, args?: { onEvent: Channel }) => {
    if (command === 'start_ai_chat') respond(args!.onEvent);
  });
  vi.stubGlobal('window', { __TAURI__: { core: { invoke, Channel } } });
  configureApiClient('simpapi://localhost', 'local-ipc-session');
  return invoke;
}

afterEach(() => {
  configureApiClient('');
  vi.unstubAllGlobals();
});

describe('ChatGPT i datorappens AI-promptrad', () => {
  it('isolerar modellval, konfiguration och AI-anrop på webben', async () => {
    const storage = stubStorage();
    const legacy = { providerId: 'openai', model: 'gpt-4o' };
    const chatgptChoice = { providerId: 'chatgpt' as const, model: 'gpt-5.2' };
    storage.set('simp-md:ai-model', JSON.stringify(legacy));

    expect(AI_PROVIDER_IDS).not.toContain('chatgpt');
    expect(loadPreferredAiModel()).toEqual(legacy);
    savePreferredAiModel(chatgptChoice as unknown as PreferredAiModel);
    saveDesktopAiModelPreference(chatgptChoice);
    expect([...storage.values()]).toEqual([JSON.stringify(legacy)]);

    storage.set('simp-md:ai-model', JSON.stringify(chatgptChoice));
    expect(loadPreferredAiModel()).toBeNull();
    expect(loadDesktopAiModelPreference()).toBeNull();

    const groups = [
      { providerId: 'chatgpt', label: 'ChatGPT', models: ['gpt-5.2'], source: 'remote' },
      { providerId: 'openai', label: 'OpenAI', models: ['gpt-4o'], source: 'remote' },
    ];
    const fetch = vi.fn(async (url: string) => Response.json(url.endsWith('/config')
      ? { enabled: true, providers: [chatgpt, openai] }
      : { providers: groups },
    ));
    vi.stubGlobal('fetch', fetch);

    expect(await getAiConfig()).toEqual({ enabled: true, providers: [openai] });
    expect(await getAiModels()).toEqual({ providers: [groups[1]] });
    const onError = vi.fn();
    await streamAiChat(request, {
      signal: new AbortController().signal,
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError,
    });
    expect(onError).toHaveBeenCalledWith('Ogiltig AI-leverantör.');
    expect(fetch).toHaveBeenCalledTimes(2);

    const markup = renderToStaticMarkup(createElement(AiPromptBar, {
      docKey: 'empty.md',
      aiConfig: { enabled: true, providers: [chatgpt] },
      readOnly: false,
      focusMode: false,
      openSignal: 0,
      docMutationVersion: 0,
      getDocMutationCount: () => 0,
      getEditorContext: () => null,
      onInsertAnswer: () => true,
      onReplaceTarget: () => true,
    }));
    expect(markup).toBe('');
  });

  it('behåller ett sparat OpenAI-val vid uppgradering och sparar ChatGPT-val separat i Tauri', () => {
    const storage = stubStorage();
    const legacy = { providerId: 'openai', model: 'gpt-4o' };
    storage.set('simp-md:ai-model', JSON.stringify(legacy));
    mockIpc(() => {});
    expect(loadDesktopAiModelPreference()).toEqual(legacy);
    expect(resolveAiModel([chatgpt, openai], loadDesktopAiModelPreference(), true)).toEqual(legacy);
    saveDesktopAiModelPreference({ providerId: 'chatgpt', model: 'egen-modell' });
    expect(loadDesktopAiModelPreference()).toEqual({ providerId: 'chatgpt', model: 'egen-modell' });
    expect(loadPreferredAiModel()).toEqual(legacy);
  });

  it('avbryter rätt inloggning när modalen stängs före IPC-kvittot', async () => {
    const config = { enabled: false, providers: [] };
    type LoginResult = { Err: string };
    class Channel {
      onmessage = (_result: LoginResult) => {};
    }
    let loginChannel: Channel | undefined;
    let acknowledge!: () => void;
    const pending = new Promise<void>((resolve) => { acknowledge = resolve; });
    const invoke = vi.fn(async (command: string, args?: { onResult: Channel }) => {
      if (command === 'start_chatgpt_oauth') {
        loginChannel = args?.onResult;
        return pending;
      }
      loginChannel?.onmessage({ Err: 'Inloggningen med ChatGPT avbröts.' });
      return config;
    });
    vi.stubGlobal('window', { __TAURI__: { core: { invoke, Channel } } });

    const login = changeChatGptAccount('start');
    const cancel = changeChatGptAccount('cancel');
    const rejected = expect(login).rejects.toBe('Inloggningen med ChatGPT avbröts.');
    expect(invoke).toHaveBeenCalledTimes(1);
    acknowledge();
    await expect(cancel).resolves.toEqual(config);
    await rejected;
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      'start_chatgpt_oauth', 'cancel_chatgpt_oauth',
    ]);
  });

  it.each(['ChatGPT-sessionen har gått ut.', 'ChatGPT har nått en användningsgräns.'])(
    'behåller ChatGPT valt och skickar ingen begäran till OpenAI vid %s',
    async (problem) => {
      const message = `${problem} Inställningar → AI`;
      const invoke = mockIpc((channel) => channel.onmessage({ type: 'error', message }));
      const preferred = { providerId: 'chatgpt' as const, model: request.model };
      const selection = resolveAiModel([chatgpt, openai], preferred, true);
      expect(selection).toEqual(preferred);
      const onError = vi.fn();
      await streamAiChat({ ...request, ...selection }, {
        signal: new AbortController().signal,
        onDelta: vi.fn(),
        onDone: vi.fn(),
        onError,
      });
      expect(onError).toHaveBeenCalledWith(message);
      expect(invoke).toHaveBeenCalledExactlyOnceWith('start_ai_chat', expect.objectContaining({
        input: expect.objectContaining({ providerId: 'chatgpt', model: preferred.model }),
      }), undefined);
      // While still connected (configured: true), ChatGPT stays selected despite errors.
      expect(resolveAiModel([chatgpt, openai], preferred, true)).toEqual(preferred);
      // After explicit disconnect (configured: false), ChatGPT is no longer kept active.
      expect(resolveAiModel([{ ...chatgpt, configured: false }, openai], preferred, true)).toEqual({
        providerId: 'openai',
        model: openai.defaultModel,
      });
    },
  );

  it('rensar sparat ChatGPT-val vid frånkoppling utan att röra äldre webbval', () => {
    const storage = stubStorage();
    const legacy = { providerId: 'openai', model: 'gpt-4o' };
    storage.set('simp-md:ai-model', JSON.stringify(legacy));
    mockIpc(() => {});
    saveDesktopAiModelPreference({ providerId: 'chatgpt', model: 'gpt-5.2' });
    expect(loadDesktopAiModelPreference()).toEqual({ providerId: 'chatgpt', model: 'gpt-5.2' });
    clearDesktopChatGptModelPreference();
    expect(loadDesktopAiModelPreference()).toEqual(legacy);
  });

  it.each([
    ['fullständigt', { type: 'done', finishReason: 'stop' }, true],
    ['kapat', { type: 'done', finishReason: 'length' }, false],
    ['saknat slutevent', { type: 'done' }, false],
    ['misslyckat', { type: 'error', message: 'Svaret avbröts.' }, false],
    ['stoppat', null, false],
  ] satisfies Array<[string, DesktopAiStreamEvent | null, boolean]>)(
    'styr Kopiera, Infoga och Ersätt på tomt dokument när svaret är %s',
    async (_description, event, usable) => {
      const controller = new AbortController();
      let answer = '';
      let complete = false;
      const invoke = mockIpc((channel) => {
        channel.onmessage({ type: 'delta', delta: 'Svar' });
        if (event) channel.onmessage(event);
        else controller.abort();
      });
      await streamAiChat(request, {
        signal: controller.signal,
        onDelta: (delta) => { answer += delta; },
        onDone: (reason) => { complete = isCompleteAiResponse(request.providerId, reason); },
        onError: () => {},
      });
      if (event === null) {
        expect(invoke).toHaveBeenCalledWith('cancel_ai_chat', expect.anything(), undefined);
      }
      for (const mode of ['edit', 'ask'] as const satisfies readonly AiPromptMode[]) {
        expect(aiAnswerActions({
          mode, answer, streaming: false, complete, readOnly: false,
          targetInvalidated: false, appliedReplace: false,
        })).toEqual({
          canCopy: true,
          canInsert: usable && mode === 'ask',
          canReplace: usable && mode === 'edit',
        });
      }
    },
  );
});
