import type { CardsResponse } from './cards.js';
import type { KanbanCardMetadataPatch, KanbanColumn } from './kanban.js';
import type { TimelineResponse } from './timeline.js';
import {
  MAX_IMAGE_FILE_BYTES,
  MAX_PDF_FILE_BYTES,
  detectImageFormatFromBuffer,
  readImageAsset,
  sanitizeAssetStem,
  saveImageAsset,
  type ImageAssetResponse,
  type UploadedAssetResponse,
} from './fs-service/assets.js';
import {
  MAX_EXCALIDRAW_FILE_BYTES,
  createEmptyExcalidrawJson,
  createEmptyExcalidrawSvg,
  createExcalidraw,
} from './fs-service/excalidraw.js';
import {
  createFile,
  createFolder,
  createInboxFile,
  createTargetedInboxFile,
  getFileMeta,
  moveFile,
  readFile,
  renameFile,
  saveFile,
  type FileMeta,
  type FileResponse,
  type FolderResponse,
  type MoveRenameResponse,
} from './fs-service/files.js';
import {
  getCardsForRoot,
  getTimelineForRoot,
  listDirectory,
  listIndex,
  type IndexResponse,
  type TreeEntry,
  type TreeResponse,
} from './fs-service/index.js';
import {
  createOrConvertKanbanBoard,
  deactivateKanbanBoard,
  getKanbanBoard,
  getKanbanCardDependents,
  updateKanbanCardMetadata,
  updateKanbanConfig,
  type KanbanBoardResponse,
  type KanbanCardDependentsResponse,
  type KanbanCardItem,
  type KanbanConfigUpdateResponse,
} from './fs-service/kanban.js';
import {
  EXCALIDRAW_EXT,
  EXCALIDRAW_JSON_EXT,
  EXCALIDRAW_SVG_EXT,
  HttpError,
  MAX_TEXT_FILE_BYTES,
  formatBirthtime,
  formatMtime,
  getFileCategory,
  isAllowedFile,
  isInsideAssetsDir,
  isMarkdownFile,
  isSearchableTextFile,
  splitFileExt,
  validateDataDir,
  validateRelativeDirPath,
  validateWindowsSafeName,
  type ExcalidrawExt,
  type FileCategory,
  type FsServiceContext,
} from './fs-service/paths.js';
import {
  searchContent,
  type ContentSearchFileHit,
  type ContentSearchResponse,
  type SearchContentOptions,
  type SearchSnippet,
} from './fs-service/search.js';
import {
  deleteEmptyFolder,
  listTrash,
  restoreTrashFile,
  trashFile,
  type TrashFileResponse,
  type TrashItem,
  type TrashRestoreResponse,
} from './fs-service/trash.js';

export {
  EXCALIDRAW_EXT,
  EXCALIDRAW_JSON_EXT,
  EXCALIDRAW_SVG_EXT,
  HttpError,
  MAX_EXCALIDRAW_FILE_BYTES,
  MAX_IMAGE_FILE_BYTES,
  MAX_PDF_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  createEmptyExcalidrawJson,
  createEmptyExcalidrawSvg,
  detectImageFormatFromBuffer,
  formatBirthtime,
  formatMtime,
  getFileCategory,
  isAllowedFile,
  isInsideAssetsDir,
  isMarkdownFile,
  isSearchableTextFile,
  sanitizeAssetStem,
  splitFileExt,
  validateDataDir,
  validateRelativeDirPath,
  validateWindowsSafeName,
};

export type {
  ContentSearchFileHit,
  ContentSearchResponse,
  ExcalidrawExt,
  FileCategory,
  FileMeta,
  FileResponse,
  FolderResponse,
  ImageAssetResponse,
  IndexResponse,
  KanbanBoardResponse,
  KanbanCardDependentsResponse,
  KanbanCardItem,
  KanbanConfigUpdateResponse,
  MoveRenameResponse,
  SearchContentOptions,
  SearchSnippet,
  TrashFileResponse,
  TrashItem,
  TrashRestoreResponse,
  TreeEntry,
  TreeResponse,
  UploadedAssetResponse,
};

export class FsService {
  readonly rootRealPath: string;
  private readonly pathLocks = new Map<string, Promise<void>>();
  private readonly ctx: FsServiceContext;

  constructor(rootRealPath: string) {
    this.rootRealPath = rootRealPath;
    this.ctx = {
      rootRealPath,
      withPathLock: (lockKey, fn) => this.withPathLock(lockKey, fn),
    };
  }

  private async withPathLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.pathLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.pathLocks.set(lockKey, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.pathLocks.get(lockKey) === chained) {
        this.pathLocks.delete(lockKey);
      }
    }
  }

  async listDirectory(rawPath = '', assetsDir = 'attachments'): Promise<TreeResponse> {
    return listDirectory(this.rootRealPath, rawPath, assetsDir);
  }

  async readFile(rawPath: string): Promise<FileResponse> {
    return readFile(this.rootRealPath, rawPath);
  }

  async getFileMeta(rawPath: string): Promise<FileMeta> {
    return getFileMeta(this.rootRealPath, rawPath);
  }

  async createFile(
    rawDir = '',
    rawName = '',
    content = '',
    autoCreateInboxDir = '',
  ): Promise<FileResponse> {
    return createFile(this.rootRealPath, rawDir, rawName, content, autoCreateInboxDir);
  }

  async saveFile(
    rawPath: string,
    content: string,
    expectedEtag: string | undefined,
    force = false,
  ): Promise<FileMeta> {
    return saveFile(this.rootRealPath, rawPath, content, expectedEtag, force);
  }

  async listIndex(inboxDir = '', assetsDir = 'attachments', templatesDir = ''): Promise<IndexResponse> {
    return listIndex(this.rootRealPath, inboxDir, assetsDir, templatesDir);
  }

  async getTimeline(
    rawPath: string,
    assetsDir = 'attachments',
    templatesDir = '',
  ): Promise<TimelineResponse> {
    return getTimelineForRoot(this.rootRealPath, rawPath, assetsDir, templatesDir);
  }

  async getCards(rawPath: string, assetsDir = 'attachments', templatesDir = ''): Promise<CardsResponse> {
    return getCardsForRoot(this.rootRealPath, rawPath, assetsDir, templatesDir);
  }

  async createFolder(
    rawParentDir = '',
    rawName = '',
    autoCreateInboxDir = '',
  ): Promise<FolderResponse> {
    return createFolder(this.rootRealPath, rawParentDir, rawName, autoCreateInboxDir);
  }

  async renameFile(rawPath: string, rawNewName: string): Promise<MoveRenameResponse> {
    return renameFile(this.ctx, rawPath, rawNewName);
  }

  async moveFile(rawPath: string, rawTargetDir = ''): Promise<MoveRenameResponse> {
    return moveFile(this.rootRealPath, rawPath, rawTargetDir);
  }

  async createInboxFile(
    inboxDir: string,
    content: string,
    now = new Date(),
  ): Promise<FileResponse> {
    return createInboxFile(this.rootRealPath, inboxDir, content, now);
  }

  async createTargetedInboxFile(
    dir: string,
    content: string,
    assetsDir: string,
    templatesDir: string,
  ): Promise<FileResponse> {
    return createTargetedInboxFile(this.rootRealPath, dir, content, assetsDir, templatesDir);
  }

  async createExcalidraw(
    rawDir = '',
    options: { name?: string; baseName?: string; ext?: ExcalidrawExt } = {},
    content?: string,
    autoCreateInboxDir = '',
    now = new Date(),
  ): Promise<FileResponse> {
    return createExcalidraw(this.rootRealPath, rawDir, options, content, autoCreateInboxDir, now);
  }

  async readImageAsset(
    rawPath: string,
    rawFromDir = '',
    options: { download?: boolean } = {},
  ): Promise<ImageAssetResponse> {
    return readImageAsset(this.rootRealPath, rawPath, rawFromDir, options);
  }

  async trashFile(rawPath: string): Promise<TrashFileResponse> {
    return trashFile(this.rootRealPath, rawPath);
  }

  async deleteEmptyFolder(rawPath: string): Promise<{ deletedPath: string }> {
    return deleteEmptyFolder(this.rootRealPath, rawPath);
  }

  async listTrash(): Promise<{ items: TrashItem[] }> {
    return listTrash(this.rootRealPath);
  }

  async restoreTrashFile(rawTrashPath: string, language = 'en'): Promise<TrashRestoreResponse> {
    return restoreTrashFile(this.rootRealPath, rawTrashPath, language);
  }

  async searchContent(
    rawQuery: string,
    rawDir = '',
    options: SearchContentOptions = {},
  ): Promise<ContentSearchResponse> {
    return searchContent(this.rootRealPath, rawQuery, rawDir, options);
  }

  async saveImageAsset(
    assetsDir: string,
    data: Buffer,
    rawFileName?: string,
    now = new Date(),
  ): Promise<UploadedAssetResponse> {
    return saveImageAsset(this.rootRealPath, assetsDir, data, rawFileName, now);
  }

  async getKanbanBoard(rawPath: string, assetsDir = 'attachments'): Promise<KanbanBoardResponse> {
    return getKanbanBoard(this.rootRealPath, rawPath, assetsDir);
  }

  async createOrConvertKanbanBoard(
    rawPath: string,
    createFolder: boolean,
    assetsDir = 'attachments',
    language = 'en',
  ): Promise<KanbanBoardResponse> {
    return createOrConvertKanbanBoard(this.rootRealPath, rawPath, createFolder, assetsDir, language);
  }

  async deactivateKanbanBoard(
    rawPath: string,
    assetsDir = 'attachments',
  ): Promise<{ deactivatedPath: string }> {
    return deactivateKanbanBoard(this.rootRealPath, rawPath, assetsDir);
  }

  async updateKanbanConfig(params: {
    path: string;
    expectedEtag: string;
    description?: string | null;
    columns?: KanbanColumn[];
    order?: Record<string, string[]>;
    renameColumns?: Array<{ from: string; to: string }>;
    assetsDir?: string;
  }): Promise<KanbanConfigUpdateResponse> {
    return updateKanbanConfig(this.ctx, params);
  }

  async updateKanbanCardMetadata(params: {
    path: string;
    expectedEtag: string;
    patch: KanbanCardMetadataPatch;
    assetsDir?: string;
  }): Promise<KanbanCardItem> {
    return updateKanbanCardMetadata(this.ctx, params);
  }

  async getKanbanCardDependents(
    rawPath: string,
    assetsDir = 'attachments',
  ): Promise<KanbanCardDependentsResponse> {
    return getKanbanCardDependents(this.rootRealPath, rawPath, assetsDir);
  }
}
