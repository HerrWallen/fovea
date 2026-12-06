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
import {
  aiAnswerActions,
  aiPromptShortcutLabel,
  getAiPromptShortcutAction,
  isCompleteAiResponse,
  resolveAiModel,
  shouldRestoreAiPrompt,
  updateAiPromptScope,
} from '../../web/src/lib/ai-prompt.js';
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
    storage.set('fovea:ai-model', JSON.stringify(legacy));

    expect(AI_PROVIDER_IDS).not.toContain('chatgpt');
    expect(loadPreferredAiModel()).toEqual(legacy);
    savePreferredAiModel(chatgptChoice as unknown as PreferredAiModel);
    saveDesktopAiModelPreference(chatgptChoice);
    expect([...storage.values()]).toEqual([JSON.stringify(legacy)]);

    storage.set('fovea:ai-model', JSON.stringify(chatgptChoice));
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
    expect(onError).toHaveBeenCalledWith('Invalid AI provider.');
    expect(fetch).toHaveBeenCalledTimes(2);

    const markup = renderToStaticMarkup(createElement(AiPromptBar, {
      docKey: 'empty.md',
      aiConfig: { enabled: true, providers: [chatgpt] },
      readOnly: false,
      focusMode: false,
      openSignal: 0,
      aiSelection: { from: 0, to: 0, hasSelection: false },
      getEditorSelection: () => null,
      onFocusEditor: () => {},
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
    storage.set('fovea:ai-model', JSON.stringify(legacy));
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
      const invoke = mockIpc((channel) => channel.onmessage({ type: 'error', errorCode: 'ai_stream_error', message }));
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
      expect(onError).toHaveBeenCalledWith('The AI response could not be completed.');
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
    storage.set('fovea:ai-model', JSON.stringify(legacy));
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
          targetInvalidated: false, applied: false,
        })).toEqual({
          canCopy: true,
          canInsert: usable && mode === 'ask',
          canReplace: usable && mode === 'edit',
        });
      }
    },
  );
});

describe('Live-omfång i AI-promptraden', () => {
  const caret = { from: 3, to: 3, hasSelection: false };
  const selection = { from: 3, to: 8, hasSelection: true };

  it('byter till Markerad text när användaren gör en ny markering', () => {
    expect(updateAiPromptScope('document', caret, selection)).toBe('selection');
  });

  it('går tillbaka till Hela dokumentet när markeringen försvinner', () => {
    expect(updateAiPromptScope('selection', selection, caret)).toBe('document');
    expect(updateAiPromptScope('document', caret, { ...caret, from: 8, to: 8 })).toBe('document');
  });

  it('behåller både automatiskt och manuellt omfång när intervallet är oförändrat', () => {
    expect(updateAiPromptScope('selection', selection, { ...selection })).toBe('selection');
    expect(updateAiPromptScope('document', selection, { ...selection })).toBe('document');
  });

  it('släpper det manuella valet vid nästa ändring av någon av markeringens gränser', () => {
    expect(updateAiPromptScope('document', selection, { ...selection, from: 2 })).toBe('selection');
    expect(updateAiPromptScope('document', selection, { ...selection, to: 9 })).toBe('selection');
    const afterDeselect = updateAiPromptScope('document', selection, caret);
    expect(updateAiPromptScope(afterDeselect, caret, selection)).toBe('selection');
  });
});

describe('Promptåterställning efter fel', () => {
  const request = {
    requestId: 7,
    activeRequestId: 7,
    isOpen: true,
    sentEditVersion: 4,
    currentEditVersion: 4,
  };

  it('återställer en prompt från det aktiva anropet när fältet är orört', () => {
    expect(shouldRestoreAiPrompt(request)).toBe(true);
  });

  it('spärrar återställning om promptraden har stängts', () => {
    expect(shouldRestoreAiPrompt({ ...request, isOpen: false })).toBe(false);
  });

  it.each([
    ['Stoppa', 8],
    ['stängning och återöppning', 9],
    ['dokumentbyte', 10],
    ['ett nytt anrop', 11],
  ])('ignorerar fel från ett äldre anrop efter %s', (_reason, activeRequestId) => {
    expect(shouldRestoreAiPrompt({ ...request, activeRequestId })).toBe(false);
  });

  it('spärrar återställning även om användaren skrev nytt och sedan tömde fältet', () => {
    expect(shouldRestoreAiPrompt({ ...request, currentEditVersion: 5 })).toBe(false);
    expect(shouldRestoreAiPrompt({ ...request, currentEditVersion: 6 })).toBe(false);
  });
});

describe('Cmd/Ctrl+Enter i AI-promptraden', () => {
  const shortcut = { prompt: '', streaming: false };
  const finished = {
    answer: 'Svar',
    streaming: false,
    complete: true,
    readOnly: false,
    targetInvalidated: false,
    applied: false,
  };

  it.each([
    ['ask', 'insert'],
    ['edit', 'replace'],
  ] as const)('väljer %s-svarets åtgärd även om nästa prompt har ett annat läge', (answerMode, action) => {
    const actions = aiAnswerActions({ ...finished, mode: answerMode });
    expect(getAiPromptShortcutAction({ ...shortcut, ...actions, answerMode })).toBe(action);
    expect(getAiPromptShortcutAction({ ...shortcut, ...actions, answerMode, prompt: ' \n ' })).toBe(action);
    expect(getAiPromptShortcutAction({ ...shortcut, ...actions, answerMode, prompt: 'Ny prompt' })).toBe('send');
  });

  it('kan skicka utan ett tidigare svar, men agerar inte när en ström pågår', () => {
    const noAnswer = { ...shortcut, answerMode: undefined, canInsert: false, canReplace: false };
    expect(getAiPromptShortcutAction(noAnswer)).toBeNull();
    expect(getAiPromptShortcutAction({ ...noAnswer, prompt: 'En fråga' })).toBe('send');
    expect(getAiPromptShortcutAction({ ...noAnswer, prompt: 'En fråga', streaming: true })).toBeNull();
    expect(getAiPromptShortcutAction({ ...shortcut, streaming: true, answerMode: 'ask', canInsert: true, canReplace: false })).toBeNull();
  });

  it('kör bara svarets egen åtgärd och bara när motsvarande knapp är aktiv', () => {
    expect(getAiPromptShortcutAction({ ...shortcut, answerMode: 'ask', canInsert: false, canReplace: true })).toBeNull();
    expect(getAiPromptShortcutAction({ ...shortcut, answerMode: 'edit', canInsert: true, canReplace: false })).toBeNull();
    expect(getAiPromptShortcutAction({ ...shortcut, answerMode: undefined, canInsert: true, canReplace: true })).toBeNull();
  });

  it.each([
    ['läsläge', { readOnly: true }],
    ['ofullständigt eller stoppat svar', { complete: false }],
    ['redan applicerat svar', { applied: true }],
    ['tomt svar', { answer: '' }],
  ])('spärrar båda åtgärderna vid %s', (_reason, override) => {
    for (const answerMode of ['ask', 'edit'] as const) {
      const actions = aiAnswerActions({ ...finished, ...override, mode: answerMode });
      expect(getAiPromptShortcutAction({ ...shortcut, ...actions, answerMode })).toBeNull();
    }
  });

  it('spärrar Ersätt vid inaktuell måltext och låter Infoga använda aktuell markör', () => {
    const staleTarget = { ...finished, targetInvalidated: true };
    const edit = aiAnswerActions({ ...staleTarget, mode: 'edit' });
    const ask = aiAnswerActions({ ...staleTarget, mode: 'ask' });
    expect(getAiPromptShortcutAction({ ...shortcut, ...edit, answerMode: 'edit' })).toBeNull();
    expect(getAiPromptShortcutAction({ ...shortcut, ...ask, answerMode: 'ask' })).toBe('insert');
  });

  it.each([
    ['MacIntel', '⌘↵'],
    ['macOS', '⌘↵'],
    ['Win32', 'Ctrl+↵'],
    ['Linux x86_64', 'Ctrl+↵'],
    ['', 'Ctrl+↵'],
  ])('visar rätt genväg för plattformen %s', (platform, label) => {
    expect(aiPromptShortcutLabel(platform)).toBe(label);
  });
});
