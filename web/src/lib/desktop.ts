import type { CursorStyle, SmoothCursorMode } from '../editor/smoothCursor';
import {
  isAiProviderId,
  loadPreferredAiModel,
  readAiModelPreference,
  writeAiModelPreference,
  type AiPromptMode,
  type AiPromptScope,
  type AiProviderConfigSummary,
  type AiProviderId,
  type AiProviderModelsGroup,
  type PreferredAiModel,
} from './ai';

export interface DesktopBackendConfig {
  baseUrl: string;
  token: string;
}

export interface DesktopSettings {
  language?: 'en' | 'sv';
  mainFolder: string | null;
  mainFolderStatus: 'unset' | 'ok' | 'missing';
  mainFolderError: string | null;
  inboxDir: string;
  inboxDirCustom: boolean;
  assetsDir: string;
  templatesDir: string;
  focusWithTypewriter: boolean;
  themeMode: 'system' | 'light' | 'dark';
  themeModeConfigured: boolean;
  themeModePresent: boolean;
  paletteId: string;
  bulletThreads: boolean;
  smoothCursor: SmoothCursorMode;
  cursorStyle: CursorStyle;
  excalidrawOpenMode: 'modal' | 'tab';
  corruptReset: boolean;
}

export interface UpdateDesktopSettingsInput {
  language?: 'en' | 'sv';
  mainFolder?: string;
  inboxDir?: string;
  assetsDir?: string;
  templatesDir?: string;
  focusWithTypewriter?: boolean;
  themeMode?: 'system' | 'light' | 'dark';
  paletteId?: string;
  bulletThreads?: boolean;
  smoothCursor?: SmoothCursorMode;
  cursorStyle?: CursorStyle;
  excalidrawOpenMode?: 'modal' | 'tab';
}

export interface DesktopApiProxyResponse {
  status: number;
  body: string;
}

interface TauriInvokeOptions {
  headers?: Record<string, string>;
}

interface TauriChannel<T> {
  onmessage: (response: T) => void;
}

interface TauriGlobal {
  core?: {
    invoke: <T>(
      cmd: string,
      args?: Record<string, unknown> | Uint8Array | ArrayBuffer,
      options?: TauriInvokeOptions,
    ) => Promise<T>;
    Channel?: new <T>() => TauriChannel<T>;
  };
  event?: {
    listen: <T = unknown>(
      event: string,
      handler: (event: { payload: T }) => void,
    ) => Promise<() => void>;
  };
}

interface TauriInternals {
  invoke?: <T>(
    cmd: string,
    args?: Record<string, unknown> | Uint8Array | ArrayBuffer,
    options?: TauriInvokeOptions,
  ) => Promise<T>;
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export function isTauriDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke);
}

async function invokeTauri<T>(
  cmd: string,
  args?: Record<string, unknown> | Uint8Array | ArrayBuffer,
  options?: TauriInvokeOptions,
): Promise<T> {
  const fn = window.__TAURI__?.core?.invoke ?? window.__TAURI_INTERNALS__?.invoke;
  if (!fn) {
    throw Object.assign(new Error('Tauri IPC unavailable'), { errorCode: 'tauri_unavailable' });
  }
  try {
    return await fn<T>(cmd, args, options);
  } catch (error) {
    if (
      error && typeof error === 'object' &&
      'errorCode' in error && typeof error.errorCode === 'string' &&
      'message' in error && typeof error.message === 'string'
    ) {
      throw Object.assign(new Error(error.message), { errorCode: error.errorCode });
    }
    throw error;
  }
}

export function desktopApiRequest(
  method: string,
  path: string,
  body?: string,
  headers?: Record<string, string>,
): Promise<DesktopApiProxyResponse> {
  return invokeTauri<DesktopApiProxyResponse>('api_request', {
    method,
    path,
    body: body ?? null,
    headers: headers ?? null,
  });
}

export async function desktopUploadAsset(file: File): Promise<DesktopApiProxyResponse> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const headers: Record<string, string> = {
    'content-type': file.type || 'application/octet-stream',
  };
  if (file.name) {
    headers['x-file-name'] = encodeURIComponent(file.name);
  }
  return invokeTauri<DesktopApiProxyResponse>('api_upload_asset', buf, { headers });
}

export function getDesktopBackendConfig(): Promise<DesktopBackendConfig> {
  return invokeTauri<DesktopBackendConfig>('get_backend_config');
}

export function getDesktopSettings(): Promise<DesktopSettings> {
  return invokeTauri<DesktopSettings>('get_desktop_settings');
}

export function updateDesktopSettings(
  input: UpdateDesktopSettingsInput,
): Promise<DesktopSettings> {
  return invokeTauri<DesktopSettings>('update_desktop_settings', { input });
}

export function pickMainFolder(): Promise<string | null> {
  return invokeTauri<string | null>('pick_main_folder');
}

export async function saveExportedSvgFile(
  defaultFileName: string,
  svgContent: string,
): Promise<boolean> {
  const safeName = defaultFileName.toLowerCase().endsWith('.svg')
    ? defaultFileName
    : `${defaultFileName}.svg`;

  if (isTauriDesktop()) {
    return invokeTauri<boolean>('save_exported_svg', {
      defaultFileName: safeName,
      svgContent,
    });
  }

  const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = safeName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  }, 1500);
  return true;
}

export function setDesktopWindowTheme(theme: 'system' | 'light' | 'dark'): Promise<void> {
  return invokeTauri<void>('set_window_theme', { theme });
}

export function confirmDesktopClose(): Promise<void> {
  return invokeTauri<void>('confirm_close_app');
}

export function openInDefaultApp(relativePath: string): Promise<void> {
  return invokeTauri<void>('open_in_default_app', { relativePath });
}

export function revealInFinder(relativePath: string): Promise<void> {
  return invokeTauri<void>('reveal_in_finder', { relativePath });
}

export type DesktopMenuAction =
  | 'create-item'
  | 'new-tab'
  | 'close-tab'
  | 'reopen-tab'
  | 'big-search'
  | 'about'
  | 'settings';

export async function listenDesktopCloseRequested(handler: () => void): Promise<() => void> {
  const listenFn = window.__TAURI__?.event?.listen;
  if (!listenFn) {
    return () => {};
  }
  return listenFn('fovea:close-requested', () => handler());
}

export async function listenDesktopMenuAction(
  handler: (action: DesktopMenuAction) => void,
): Promise<() => void> {
  const listenFn = window.__TAURI__?.event?.listen;
  if (!listenFn) {
    return () => {};
  }
  return listenFn<DesktopMenuAction>('fovea:menu-action', (evt) => {
    if (
      evt.payload === 'create-item' ||
      evt.payload === 'new-tab' ||
      evt.payload === 'close-tab' ||
      evt.payload === 'reopen-tab' ||
      evt.payload === 'big-search' ||
      evt.payload === 'about' ||
      evt.payload === 'settings'
    ) {
      handler(evt.payload);
    }
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!url.startsWith('https://')) {
    return;
  }
  const invoke = window.__TAURI__?.core?.invoke;
  if (invoke) {
    await invoke<void>('open_external_url', { url });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

// --- Desktop AI IPC ---

export type DesktopAiProviderId = AiProviderId | 'chatgpt';
type DesktopPreferredAiModel = PreferredAiModel<DesktopAiProviderId>;
export type DesktopAiModelsGroup = AiProviderModelsGroup<DesktopAiProviderId>;

export interface DesktopAiProviderSummary extends AiProviderConfigSummary<DesktopAiProviderId> {
  accountLabel?: string;
}

export interface DesktopAiConfigResponse {
  enabled: boolean;
  providers: DesktopAiProviderSummary[];
}

const DESKTOP_AI_MODEL_KEY = 'fovea:desktop-ai-model';

function isDesktopAiProviderId(value: string): value is DesktopAiProviderId {
  return value === 'chatgpt' || isAiProviderId(value);
}

export function loadDesktopAiModelPreference(): DesktopPreferredAiModel | null {
  if (!isTauriDesktop()) return null;
  return readAiModelPreference(DESKTOP_AI_MODEL_KEY, isDesktopAiProviderId)
    ?? loadPreferredAiModel();
}

export function saveDesktopAiModelPreference(choice: DesktopPreferredAiModel): void {
  if (isTauriDesktop()) {
    writeAiModelPreference(DESKTOP_AI_MODEL_KEY, choice, isDesktopAiProviderId);
  }
}

export function clearDesktopChatGptModelPreference(): void {
  if (!isTauriDesktop()) return;
  const saved = readAiModelPreference(DESKTOP_AI_MODEL_KEY, isDesktopAiProviderId);
  if (saved?.providerId === 'chatgpt') {
    writeAiModelPreference(DESKTOP_AI_MODEL_KEY, null, isDesktopAiProviderId);
  }
}

export interface UpdateAiProviderInput {
  id: DesktopAiProviderId;
  enabled?: boolean;
  apiKey?: string;
  clearApiKey?: boolean;
  baseUrl?: string;
  customModel?: string;
}

export interface UpdateAiSettingsInput {
  providers: UpdateAiProviderInput[];
}

export interface DesktopAiModelsResponse {
  providers: DesktopAiModelsGroup[];
}

export type DesktopAiStreamEvent =
  | { type: 'delta'; delta: string }
  | { type: 'done'; finishReason?: string | null }
  | { type: 'error'; message: string; errorCode?: string };

export interface DesktopStartAiChatInput {
  requestId: string;
  providerId: DesktopAiProviderId;
  model: string;
  mode: AiPromptMode;
  scope: AiPromptScope;
  prompt: string;
  documentText: string;
  selectionText?: string;
}

export function getDesktopAiConfig(): Promise<DesktopAiConfigResponse> {
  return invokeTauri<DesktopAiConfigResponse>('get_ai_config');
}

export function updateDesktopAiSettings(
  input: UpdateAiSettingsInput,
): Promise<DesktopAiConfigResponse> {
  return invokeTauri<DesktopAiConfigResponse>('update_ai_settings', { input });
}

export type ChatGptAccountAction = 'start' | 'cancel' | 'disconnect';

type ChatGptLoginResult = { Ok: DesktopAiConfigResponse } | { Err: string };
let chatGptLoginRegistration: Promise<void> | null = null;

export async function changeChatGptAccount(
  action: ChatGptAccountAction,
): Promise<DesktopAiConfigResponse> {
  if (action !== 'start') {
    // A close immediately after clicking Logga in must cancel the registered attempt.
    await chatGptLoginRegistration?.catch(() => {});
    return invokeTauri<DesktopAiConfigResponse>(`${action}_chatgpt_oauth`);
  }

  const ChannelCtor = window.__TAURI__?.core?.Channel;
  if (!ChannelCtor) throw Object.assign(new Error('Tauri channel unavailable'), { errorCode: 'tauri_unavailable' });
  const channel = new ChannelCtor<ChatGptLoginResult>();
  return new Promise((resolve, reject) => {
    channel.onmessage = (result) => {
      if ('Ok' in result) resolve(result.Ok);
      else reject(result.Err);
    };
    const registration = invokeTauri<void>('start_chatgpt_oauth', { onResult: channel });
    chatGptLoginRegistration = registration;
    void registration.catch(reject).finally(() => {
      if (chatGptLoginRegistration === registration) chatGptLoginRegistration = null;
    });
  });
}

export function getDesktopAiModels(refresh = false): Promise<DesktopAiModelsResponse> {
  return invokeTauri<DesktopAiModelsResponse>('get_ai_models', { refresh });
}

export function cancelDesktopAiChat(requestId: string): Promise<void> {
  return invokeTauri<void>('cancel_ai_chat', { requestId });
}

export function startDesktopAiChat(
  input: DesktopStartAiChatInput,
  onEvent: (event: DesktopAiStreamEvent) => void,
): Promise<void> {
  const ChannelCtor = window.__TAURI__?.core?.Channel;
  if (!ChannelCtor) {
    return Promise.reject(Object.assign(new Error('Tauri channel unavailable'), { errorCode: 'tauri_unavailable' }));
  }
  const channel = new ChannelCtor<DesktopAiStreamEvent>();
  channel.onmessage = onEvent;
  return invokeTauri<void>('start_ai_chat', {
    input,
    onEvent: channel,
  });
}
