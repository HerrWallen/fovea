import { getActiveLanguage, translate, translateError } from './i18n/translations';
import {
  isAiProviderId,
  type AiPromptMode,
  type AiPromptScope,
  type AiProviderConfigSummary,
  type AiProviderModelsGroup,
} from './lib/ai';
import {
  cancelDesktopAiChat,
  isTauriDesktop,
  type DesktopAiConfigResponse,
  type DesktopAiModelsResponse,
  type DesktopAiProviderId,
  desktopApiRequest,
  desktopUploadAsset,
  getDesktopAiConfig,
  getDesktopAiModels,
  startDesktopAiChat,
} from './lib/desktop';
import type {
  KanbanBoardResponse,
  KanbanCardDependentsResponse,
  KanbanCardItem,
  KanbanCardMetadataPatch,
  KanbanColumn,
  KanbanConfigUpdateResponse,
} from './lib/kanban';

export interface TreeEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  mtime?: string;
  size?: number;
  isKanban?: boolean;
}

export interface TreeResponse {
  path: string;
  entries: TreeEntry[];
}

export interface FileMeta {
  path: string;
  etag: string;
  mtime: string;
  birthtime?: string;
  size?: number;
}

export interface FileResponse extends FileMeta {
  name: string;
  content: string;
  readOnly?: boolean;
  encodingWarning?: boolean;
}

export interface IndexResponse {
  dirs: string[];
  files: string[];
  kanbanDirs: string[];
  inboxDir: string;
  assetsDir: string;
  templatesDir: string;
  templatesDirStatus: 'configured' | 'autodetected' | 'missing' | 'none';
}

export interface TimelineFileItem {
  path: string;
  name: string;
  relativeDir: string;
  title: string;
  tags: string[];
  mtime: string;
  birthtime?: string;
  wordCount: number;
  excerpt: string;
}

export interface TimelineResponse {
  folderPath: string;
  files: TimelineFileItem[];
  truncated: boolean;
}

export interface CardFile {
  path: string;
  name: string;
  title: string;
  tags: string[];
  mtime: string;
  birthtime?: string;
  created: string;
  wordCount: number;
  excerpt: string;
  firstImage?: string;
}

export interface CardsResponse {
  folderPath: string;
  files: CardFile[];
  truncated: boolean;
}

export interface FolderResponse {
  name: string;
  path: string;
}

export interface MoveRenameResponse extends FileMeta {
  oldPath: string;
  name: string;
  kanbanRefUpdates?: {
    updatedRefs: number;
    failedCards: Array<{ path: string; error: string }>;
  };
}

export interface TrashFileResponse {
  trashedPath: string;
  originalPath: string;
  name: string;
}

export interface TrashItem {
  trashPath: string;
  originalPath: string;
  name: string;
  mtime: string;
}

export interface TrashRestoreResponse {
  restoredPath: string;
  name: string;
  renamed: boolean;
}

export interface SearchSnippet {
  line: number;
  column: number;
  text: string;
  matchStart: number;
  matchLength: number;
}

export interface ContentSearchFileHit {
  path: string;
  name: string;
  totalMatches: number;
  snippets: SearchSnippet[];
}

export interface ContentSearchResponse {
  query: string;
  hits: ContentSearchFileHit[];
  truncated: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly currentEtag?: string;
  readonly size?: number;
  readonly maxBytes?: number;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    currentEtag?: string,
    size?: number,
    maxBytes?: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.currentEtag = currentEtag;
    this.size = size;
    this.maxBytes = maxBytes;
    this.details = details;
  }
}

let apiBaseUrl = '';
let apiSessionToken: string | null = null;
const fileChangeListeners = new Set<(paths: string[]) => void>();

export function subscribeToFileChanges(listener: (paths: string[]) => void): () => void {
  fileChangeListeners.add(listener);
  return () => { fileChangeListeners.delete(listener); };
}

function notifyFileChanges<T>(result: T, ...paths: string[]): T {
  for (const listener of fileChangeListeners) listener(paths);
  return result;
}

export function configureApiClient(baseUrl: string, token: string | null = null): void {
  apiBaseUrl = baseUrl.replace(/\/+$/, '');
  apiSessionToken = token;
}

function isDesktopIpcMode(): boolean {
  return Boolean(apiBaseUrl && apiSessionToken && isTauriDesktop());
}

function resolveApiUrl(path: string): string {
  return apiBaseUrl ? `${apiBaseUrl}${path}` : path;
}

function parseJsonResponse<T>(status: number, text: string, defaultCode = 'request_failed'): T {
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      // Non-JSON response fallback
    }
  }

  if (status < 200 || status >= 300) {
    const errorCode = typeof data.errorCode === 'string' ? data.errorCode : data.error;
    throw new ApiError(
      status,
      typeof errorCode === 'string' ? errorCode : defaultCode,
      typeof data.message === 'string' ? data.message : `HTTP ${status}`,
      typeof data.currentEtag === 'string' ? data.currentEtag : undefined,
      typeof data.size === 'number' ? data.size : undefined,
      typeof data.maxBytes === 'number' ? data.maxBytes : undefined,
      data,
    );
  }

  return data as T;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  if (isDesktopIpcMode()) {
    if (init?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    const headers: Record<string, string> = {};
    if (init?.body) {
      headers['content-type'] = 'application/json';
    }
    if (init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)) {
      for (const [k, v] of Object.entries(init.headers)) {
        if (typeof v === 'string') headers[k] = v;
      }
    }
    const res = await desktopApiRequest(
      init?.method ?? 'GET',
      url,
      typeof init?.body === 'string' ? init.body : undefined,
      headers,
    );
    if (init?.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    return parseJsonResponse<T>(res.status, res.body);
  }

  const res = await fetch(resolveApiUrl(url), {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  return parseJsonResponse<T>(res.status, text);
}

export function listTree(dirPath = ''): Promise<TreeResponse> {
  const query = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
  return requestJson<TreeResponse>(`/api/tree${query}`);
}

export function getIndex(): Promise<IndexResponse> {
  return requestJson<IndexResponse>('/api/index');
}

export function createFolder(dir: string, name: string): Promise<FolderResponse> {
  return requestJson<FolderResponse>('/api/folder', {
    method: 'POST',
    body: JSON.stringify({ dir, name }),
  });
}

export function renameFile(filePath: string, newName: string): Promise<MoveRenameResponse> {
  return requestJson<MoveRenameResponse>('/api/file/rename', {
    method: 'POST',
    body: JSON.stringify({ path: filePath, newName }),
  }).then((result) => notifyFileChanges(result, result.oldPath, result.path));
}

export function moveFile(filePath: string, targetDir: string): Promise<MoveRenameResponse> {
  return requestJson<MoveRenameResponse>('/api/file/move', {
    method: 'POST',
    body: JSON.stringify({ path: filePath, targetDir }),
  }).then((result) => notifyFileChanges(result, result.oldPath, result.path));
}

export function trashFile(filePath: string): Promise<TrashFileResponse> {
  return requestJson<TrashFileResponse>('/api/trash/file', {
    method: 'POST',
    body: JSON.stringify({ path: filePath }),
  }).then((result) => notifyFileChanges(result, result.originalPath));
}

export function deleteEmptyFolder(dirPath: string): Promise<{ deletedPath: string }> {
  return requestJson<{ deletedPath: string }>('/api/trash/folder', {
    method: 'POST',
    body: JSON.stringify({ path: dirPath }),
  });
}

export function listTrash(): Promise<{ items: TrashItem[] }> {
  return requestJson<{ items: TrashItem[] }>('/api/trash');
}

export function restoreTrashFile(trashPath: string): Promise<TrashRestoreResponse> {
  return requestJson<TrashRestoreResponse>('/api/trash/restore', {
    method: 'POST',
    body: JSON.stringify({ trashPath, language: getActiveLanguage() }),
  }).then((result) => notifyFileChanges(result, result.restoredPath));
}

export interface SearchContentOptions {
  maxSnippets?: number;
  contextChars?: number;
}

export function searchContent(
  query: string,
  dir?: string,
  signal?: AbortSignal,
  options?: SearchContentOptions,
): Promise<ContentSearchResponse> {
  const params = new URLSearchParams();
  params.set('q', query);
  if (dir) {
    params.set('dir', dir);
  }
  if (typeof options?.maxSnippets === 'number') {
    params.set('maxSnippets', String(options.maxSnippets));
  }
  if (typeof options?.contextChars === 'number') {
    params.set('contextChars', String(options.contextChars));
  }
  return requestJson<ContentSearchResponse>(`/api/search?${params.toString()}`, {
    signal,
  });
}

export function createInboxFile(content: string, targetDir?: string): Promise<FileResponse> {
  return requestJson<FileResponse>('/api/inbox', {
    method: 'POST',
    body: JSON.stringify({ content, dir: targetDir }),
  }).then((result) => notifyFileChanges(result, result.path));
}

export function createExcalidraw(
  dir = '',
  {
    name,
    baseName,
    content,
    ext,
  }: {
    name?: string;
    baseName?: string;
    content?: string;
    ext?: '.excalidraw' | '.excalidraw.svg';
  } = {},
): Promise<FileResponse> {
  return requestJson<FileResponse>('/api/excalidraw', {
    method: 'POST',
    body: JSON.stringify({ dir, name, baseName, content, ext }),
  });
}

export function getKanbanBoard(folderPath: string): Promise<KanbanBoardResponse> {
  return requestJson<KanbanBoardResponse>(`/api/board?path=${encodeURIComponent(folderPath)}`);
}

export function getTimeline(folderPath: string, signal?: AbortSignal): Promise<TimelineResponse> {
  return requestJson<TimelineResponse>(`/api/timeline?path=${encodeURIComponent(folderPath)}`, { signal });
}

export function getCards(folderPath: string, signal?: AbortSignal): Promise<CardsResponse> {
  return requestJson<CardsResponse>(`/api/cards?path=${encodeURIComponent(folderPath)}`, { signal });
}

export function createOrConvertKanbanBoard(
  folderPath: string,
  createFolder = false,
): Promise<KanbanBoardResponse> {
  return requestJson<KanbanBoardResponse>('/api/board', {
    method: 'POST',
    body: JSON.stringify({ path: folderPath, createFolder, language: getActiveLanguage() }),
  });
}

export function deactivateKanbanBoard(folderPath: string): Promise<{ deactivatedPath: string }> {
  return requestJson<{ deactivatedPath: string }>('/api/board/deactivate', {
    method: 'POST',
    body: JSON.stringify({ path: folderPath }),
  });
}

export function updateKanbanConfig(params: {
  path: string;
  expectedEtag: string;
  description?: string | null;
  columns?: KanbanColumn[];
  order?: Record<string, string[]>;
  renameColumns?: Array<{ from: string; to: string }>;
}): Promise<KanbanConfigUpdateResponse> {
  return requestJson<KanbanConfigUpdateResponse>('/api/board/config', {
    method: 'PUT',
    body: JSON.stringify(params),
  }).then((result) => notifyFileChanges(result, ...result.updatedCards));
}

export function updateKanbanCardMetadata(params: {
  path: string;
  expectedEtag: string;
  patch: KanbanCardMetadataPatch;
}): Promise<KanbanCardItem> {
  return requestJson<KanbanCardItem>('/api/board/card-metadata', {
    method: 'PUT',
    body: JSON.stringify(params),
  }).then((result) => notifyFileChanges(result, params.path));
}

export function getKanbanCardDependents(cardPath: string): Promise<KanbanCardDependentsResponse> {
  return requestJson<KanbanCardDependentsResponse>(
    `/api/board/card-dependents?path=${encodeURIComponent(cardPath)}`,
  );
}

export function readFile(filePath: string, signal?: AbortSignal): Promise<FileResponse> {
  return requestJson<FileResponse>(`/api/file?path=${encodeURIComponent(filePath)}`, { signal });
}

export function getFileMeta(filePath: string): Promise<FileMeta> {
  return requestJson<FileMeta>(`/api/file/meta?path=${encodeURIComponent(filePath)}`);
}

export function createFile(dir: string, name: string, content = ''): Promise<FileResponse> {
  return requestJson<FileResponse>('/api/file', {
    method: 'POST',
    body: JSON.stringify({ dir, name, content }),
  }).then((result) => notifyFileChanges(result, result.path));
}

export function saveFile(
  filePath: string,
  content: string,
  etag: string,
  force = false,
): Promise<FileMeta> {
  return requestJson<FileMeta>('/api/file', {
    method: 'PUT',
    body: JSON.stringify({ path: filePath, content, etag, force }),
  }).then((result) => notifyFileChanges(result, result.path));
}

/**
 * Fire-and-forget background save using `keepalive: true` for app-switch / pagehide on mobile PWA.
 * Always sends the current `etag` (force: false) so external changes (409) or deleted files (404)
 * are never silently overwritten or recreated.
 */
export async function saveFileKeepalive(
  filePath: string,
  content: string,
  etag: string,
): Promise<Response> {
  const payload = JSON.stringify({ path: filePath, content, etag, force: false });
  if (isDesktopIpcMode()) {
    const res = await desktopApiRequest('PUT', '/api/file', payload, {
      'content-type': 'application/json',
    });
    const response = new Response(res.body, {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
    return response.ok ? notifyFileChanges(response, filePath) : response;
  }
  const response = await fetch(resolveApiUrl('/api/file'), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
    },
    body: payload,
    keepalive: true,
  });
  return response.ok ? notifyFileChanges(response, filePath) : response;
}

export interface AuthMeResponse {
  authenticated: boolean;
  username: string;
}

export function getAuthMe(): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>('/api/auth/me');
}

export function login(username: string, password: string): Promise<{ ok: boolean; username: string }> {
  return requestJson<{ ok: boolean; username: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export function logout(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
  });
}

export interface UploadedAssetResponse {
  path: string;
  name: string;
  mime: string;
  size: number;
}

export function buildAssetUrl(
  assetPath: string,
  fromDir = '',
  options?: { version?: string; download?: boolean },
): string {
  const params = new URLSearchParams();
  params.set('path', assetPath);
  if (fromDir) {
    params.set('from', fromDir);
  }
  if (options?.version) {
    params.set('v', options.version);
  }
  if (options?.download) {
    params.set('download', '1');
  }
  if (apiSessionToken) {
    params.set('token', apiSessionToken);
  }
  return resolveApiUrl(`/api/asset?${params.toString()}`);
}

export async function uploadAsset(file: File): Promise<UploadedAssetResponse> {
  if (isDesktopIpcMode()) {
    const res = await desktopUploadAsset(file);
    return parseJsonResponse<UploadedAssetResponse>(res.status, res.body, 'upload_failed');
  }

  const headers: Record<string, string> = {
    'Content-Type': file.type || 'application/octet-stream',
  };
  if (file.name) {
    headers['X-File-Name'] = encodeURIComponent(file.name);
  }

  const res = await fetch(resolveApiUrl('/api/asset'), {
    method: 'POST',
    headers,
    body: file,
  });

  const text = await res.text();
  return parseJsonResponse<UploadedAssetResponse>(res.status, text, 'upload_failed');
}

// --- AI Prompt Bar API (unified for Web + Tauri Desktop) ---

export type AiConfigResponse = DesktopAiConfigResponse;

export interface AiChatRequest {
  providerId: DesktopAiProviderId;
  model: string;
  mode: AiPromptMode;
  scope: AiPromptScope;
  prompt: string;
  documentText: string;
  selectionText?: string;
}

export async function getAiConfig(): Promise<AiConfigResponse> {
  if (isDesktopIpcMode()) {
    return getDesktopAiConfig();
  }
  const config = await requestJson<{ providers: AiProviderConfigSummary[] }>('/api/ai/config');
  const providers = config.providers.filter(({ id }) => isAiProviderId(id));
  return { enabled: providers.some(({ configured }) => configured), providers };
}

export async function getAiModels(refresh = false): Promise<DesktopAiModelsResponse> {
  if (isDesktopIpcMode()) {
    return getDesktopAiModels(refresh);
  }
  const models = await requestJson<{ providers: AiProviderModelsGroup[] }>(
    refresh ? '/api/ai/models?refresh=1' : '/api/ai/models',
  );
  return { providers: models.providers.filter(({ providerId }) => isAiProviderId(providerId)) };
}

export async function streamAiChat(
  req: AiChatRequest,
  callbacks: {
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    onDone: (finishReason: string | null) => void;
    onError: (message: string) => void;
  },
): Promise<void> {
  if (isDesktopIpcMode()) {
    const requestId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        callbacks.signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        void cancelDesktopAiChat(requestId).catch(() => {});
        finish();
      };
      if (callbacks.signal.aborted) {
        onAbort();
        return;
      }
      callbacks.signal.addEventListener('abort', onAbort, { once: true });

      void startDesktopAiChat(
        {
          requestId,
          providerId: req.providerId,
          model: req.model,
          mode: req.mode,
          scope: req.scope,
          prompt: req.prompt,
          documentText: req.documentText,
          selectionText: req.selectionText,
        },
        (evt) => {
          if (callbacks.signal.aborted || settled) return;
          if (evt.type === 'delta') {
            callbacks.onDelta(evt.delta);
          } else if (evt.type === 'done') {
            callbacks.onDone(evt.finishReason ?? null);
            finish();
          } else if (evt.type === 'error') {
            callbacks.onError(translateError(evt));
            finish();
          }
        },
      ).catch((err) => {
        if (callbacks.signal.aborted || settled) {
          finish();
          return;
        }
        callbacks.onError(
          translateError(err, translate('api.couldNotStartTheAiRequest')),
        );
        finish();
      });
    });
  }

  if (!isAiProviderId(req.providerId)) {
    callbacks.onError(translate('api.invalidAiProvider'));
    return;
  }

  let res: Response;
  try {
    res = await fetch(resolveApiUrl('/api/ai/chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      signal: callbacks.signal,
    });
  } catch (err) {
    if (callbacks.signal.aborted) return;
    callbacks.onError(
      translateError(err, translate('api.networkErrorDuringTheAiRequest')),
    );
    return;
  }

  if (!res.ok) {
    const text = await res.text();
    try {
      parseJsonResponse<unknown>(res.status, text, 'ai_chat_failed');
    } catch (err) {
      if (err instanceof ApiError) {
        callbacks.onError(translateError(err));
        return;
      }
    }
    callbacks.onError(translate('api.theAiRequestFailedHttp', { value1: res.status }));
    return;
  }

  if (!res.body) {
    callbacks.onError(translate('api.theServerDidNotSendA'));
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nlIdx: number;
      while ((nlIdx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nlIdx).replace(/\r$/, '').trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr) continue;
        try {
          const parsed = JSON.parse(dataStr) as {
            delta?: string;
            done?: boolean;
            finishReason?: string | null;
            error?: string;
            errorCode?: string;
          };
          if (parsed.errorCode || parsed.error) {
            callbacks.onError(translateError(parsed));
            return;
          }
          if (parsed.delta) {
            callbacks.onDelta(parsed.delta);
          }
          if (parsed.done) {
            callbacks.onDone(parsed.finishReason ?? null);
            return;
          }
        } catch {
          // Ignore malformed event line
        }
      }
    }
    if (!callbacks.signal.aborted) {
      callbacks.onError(translate('api.theStreamEndedBeforeTheResponse'));
    }
  } catch (err) {
    if (callbacks.signal.aborted) return;
    callbacks.onError(
      translateError(err, translate('api.theStreamEndedUnexpectedly')),
    );
  }
}
