import type {
  AiPromptMode,
  AiPromptScope,
  AiProviderConfigSummary,
  AiProviderId,
  AiProviderModelsGroup,
} from './ai';

export interface DesktopBackendConfig {
  baseUrl: string;
  token: string;
}

export interface DesktopSettings {
  mainFolder: string | null;
  mainFolderStatus: 'unset' | 'ok' | 'missing';
  mainFolderError: string | null;
  inboxDir: string;
  inboxDirCustom: boolean;
  assetsDir: string;
  focusWithTypewriter: boolean;
  themeMode: 'system' | 'light' | 'dark';
  themeModeConfigured: boolean;
  themeModePresent: boolean;
  paletteId: string;
  excalidrawOpenMode: 'modal' | 'tab';
  corruptReset: boolean;
}

export interface UpdateDesktopSettingsInput {
  mainFolder?: string;
  inboxDir?: string;
  assetsDir?: string;
  focusWithTypewriter?: boolean;
  themeMode?: 'system' | 'light' | 'dark';
  paletteId?: string;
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
    throw new Error('Tauri IPC är inte tillgängligt.');
  }
  return fn<T>(cmd, args, options);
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
  | 'big-search';

export async function listenDesktopCloseRequested(handler: () => void): Promise<() => void> {
  const listenFn = window.__TAURI__?.event?.listen;
  if (!listenFn) {
    return () => {};
  }
  return listenFn('simp-md:close-requested', () => handler());
}

export async function listenDesktopMenuAction(
  handler: (action: DesktopMenuAction) => void,
): Promise<() => void> {
  const listenFn = window.__TAURI__?.event?.listen;
  if (!listenFn) {
    return () => {};
  }
  return listenFn<DesktopMenuAction>('simp-md:menu-action', (evt) => {
    if (
      evt.payload === 'create-item' ||
      evt.payload === 'new-tab' ||
      evt.payload === 'close-tab' ||
      evt.payload === 'reopen-tab' ||
      evt.payload === 'big-search'
    ) {
      handler(evt.payload);
    }
  });
}

// --- Desktop AI IPC ---

export interface DesktopAiConfigResponse {
  enabled: boolean;
  providers: AiProviderConfigSummary[];
}

export interface UpdateAiProviderInput {
  id: AiProviderId;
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
  providers: AiProviderModelsGroup[];
}

export type DesktopAiStreamEvent =
  | { type: 'delta'; delta: string }
  | { type: 'done'; finishReason?: string | null }
  | { type: 'error'; message: string };

export interface DesktopStartAiChatInput {
  requestId: string;
  providerId: AiProviderId;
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
    return Promise.reject(new Error('Tauri Channel är inte tillgängligt.'));
  }
  const channel = new ChannelCtor<DesktopAiStreamEvent>();
  channel.onmessage = onEvent;
  return invokeTauri<void>('start_ai_chat', {
    input,
    onEvent: channel,
  });
}
