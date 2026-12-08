import { ApiError, type FileMeta, type MoveRenameResponse } from '../api';
import { translate, translateError, type TranslationKey } from '../i18n/translations';
import type { KanbanCardItem } from './kanban';
import { samePath } from './path-normalize';

export const KANBAN_BODY_AUTOSAVE_DEBOUNCE_MS = 800;

export type KanbanQuickSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error';

export interface KanbanQuickSaveSnapshot {
  status: KanbanQuickSaveStatus;
  errorMessage: string | null;
  titleError: string | null;
  conflictError: string | null;
  externallyDeleted: boolean;
  path: string;
  title: string;
  etag: string;
  body: string;
  content: string;
}

export interface KanbanQuickSaveFlushResult {
  ok: boolean;
  bodySaved: boolean;
  titleRenamed: boolean;
  nextPath: string;
  titleError: string | null;
  conflict: boolean;
  externallyDeleted: boolean;
}

export interface KanbanQuickSaveCallbacks {
  saveBody: (path: string, fullContent: string, etag: string) => Promise<FileMeta>;
  renameCard: (path: string, newTitle: string) => Promise<MoveRenameResponse>;
  onStateChange: (snapshot: KanbanQuickSaveSnapshot) => void;
  onCardSynced?: (update: {
    oldPath: string;
    path: string;
    title: string;
    etag: string;
    body: string;
    content: string;
    renamed?: MoveRenameResponse;
  }) => void;
  debounceMs?: number;
}

export function getFrontmatterPrefixPreserved(content: string): string {
  const withoutBom = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const hasBom = content.startsWith('\uFEFF');
  const firstBreak = withoutBom.search(/\r?\n/);
  if (firstBreak === -1) return '';
  const firstLine = withoutBom.slice(0, firstBreak);
  if (firstLine.trimEnd() !== '---') return '';
  const nlLen =
    withoutBom[firstBreak] === '\r' && withoutBom[firstBreak + 1] === '\n' ? 2 : 1;
  let cursor = firstBreak + nlLen;
  while (cursor <= withoutBom.length) {
    const nextBreak = withoutBom.slice(cursor).search(/\r?\n/);
    const lineEnd = nextBreak === -1 ? withoutBom.length : cursor + nextBreak;
    const line = withoutBom.slice(cursor, lineEnd);
    const trimmed = line.trimEnd();
    if (trimmed === '---' || trimmed === '...') {
      const closeNl =
        nextBreak === -1
          ? 0
          : withoutBom[lineEnd] === '\r' && withoutBom[lineEnd + 1] === '\n'
            ? 2
            : 1;
      const prefix = withoutBom.slice(0, lineEnd + closeNl);
      return `${hasBom ? '\uFEFF' : ''}${prefix}`;
    }
    if (nextBreak === -1) break;
    const curNl =
      withoutBom[lineEnd] === '\r' && withoutBom[lineEnd + 1] === '\n' ? 2 : 1;
    cursor = lineEnd + curNl;
  }
  return '';
}

export function validateKanbanCardTitle(
  rawTitle: string,
): { ok: true; title: string } | { ok: false; errorKey: TranslationKey } {
  const trimmed = rawTitle.trim();
  if (!trimmed) {
    return { ok: false, errorKey: 'kanbanCard.theCardTitleCannotBeEmpty' };
  }
  if (
    trimmed.startsWith('.') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes(':') ||
    trimmed.includes('\0')
  ) {
    return { ok: false, errorKey: 'kanbanCard.invalidTitleCharacters' };
  }
  if (/\.md$/i.test(trimmed)) {
    const stem = trimmed.slice(0, -3).trim();
    if (!stem) {
      return { ok: false, errorKey: 'kanbanCard.theCardTitleCannotBeEmpty' };
    }
    return { ok: true, title: stem };
  }
  return { ok: true, title: trimmed };
}

export function isTitleChangedNormalized(draftTitle: string, syncedTitle: string): boolean {
  return draftTitle.trim().normalize('NFC') !== syncedTitle.normalize('NFC');
}

export class KanbanQuickSaveQueue {
  private readonly callbacks: KanbanQuickSaveCallbacks;
  private readonly debounceMs: number;

  private synced: {
    path: string;
    title: string;
    etag: string;
    body: string;
    content: string;
  };
  private titleDraft: string;
  private bodyDraft: string;
  private bodyLocked = false;
  private disabled = false;

  private status: KanbanQuickSaveStatus = 'idle';
  private errorMessage: string | null = null;
  private titleError: string | null = null;
  private conflictError: string | null = null;
  private externallyDeleted = false;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<KanbanQuickSaveFlushResult> | null = null;
  private pendingRun = false;
  private pendingIncludeTitle = false;
  private disposed = false;

  constructor(
    card: Pick<KanbanCardItem, 'path' | 'title' | 'etag' | 'body' | 'content'>,
    callbacks: KanbanQuickSaveCallbacks,
  ) {
    this.callbacks = callbacks;
    this.debounceMs = callbacks.debounceMs ?? KANBAN_BODY_AUTOSAVE_DEBOUNCE_MS;
    this.synced = {
      path: card.path,
      title: card.title,
      etag: card.etag,
      body: card.body,
      content: card.content,
    };
    this.titleDraft = card.title;
    this.bodyDraft = card.body;
  }

  getSnapshot(): KanbanQuickSaveSnapshot {
    return {
      status: this.status,
      errorMessage: this.errorMessage,
      titleError: this.titleError,
      conflictError: this.conflictError,
      externallyDeleted: this.externallyDeleted,
      path: this.synced.path,
      title: this.synced.title,
      etag: this.synced.etag,
      body: this.synced.body,
      content: this.synced.content,
    };
  }

  isSaving(): boolean {
    return this.inFlight !== null;
  }

  hasPendingBodyChanges(): boolean {
    return !this.bodyLocked && this.bodyDraft !== this.synced.body;
  }

  hasPendingTitleChanges(): boolean {
    return isTitleChangedNormalized(this.titleDraft, this.synced.title);
  }

  setDisabled(disabled: boolean, bodyLocked: boolean): void {
    this.disabled = disabled;
    this.bodyLocked = bodyLocked;
    if (disabled || bodyLocked) {
      this.clearTimer();
    }
  }

  markExternallyDeleted(): void {
    this.clearTimer();
    this.externallyDeleted = true;
    this.emit();
  }

  clearExternallyDeleted(): void {
    if (!this.externallyDeleted) return;
    this.externallyDeleted = false;
    this.emit();
  }

  setBodyDraft(nextBody: string): void {
    this.bodyDraft = nextBody;
    if (this.disposed || this.disabled || this.bodyLocked || this.conflictError || this.externallyDeleted) {
      return;
    }
    if (this.bodyDraft === this.synced.body) {
      this.clearTimer();
      if (!this.inFlight && this.status === 'pending') {
        this.status = 'idle';
        this.emit();
      }
      return;
    }
    if (!this.inFlight) {
      this.status = 'pending';
      this.errorMessage = null;
      this.emit();
    }
    this.scheduleBodySave();
  }

  setTitleDraft(nextTitle: string): void {
    this.titleDraft = nextTitle;
    if (this.titleError) {
      this.titleError = null;
      this.emit();
    }
  }

  revertTitleDraft(): void {
    this.titleDraft = this.synced.title;
    this.titleError = null;
    this.emit();
  }

  syncFromPoll(card: Pick<KanbanCardItem, 'path' | 'title' | 'etag' | 'body' | 'content'>): {
    updatedTitleDraft: string | null;
    updatedBodyDraft: string | null;
  } {
    if (!samePath(card.path, this.synced.path)) {
      return { updatedTitleDraft: null, updatedBodyDraft: null };
    }
    // Always adopt canonical disk path from backend
    this.synced.path = card.path;
    if (this.externallyDeleted) {
      this.externallyDeleted = false;
    }

    if (this.inFlight !== null) {
      return { updatedTitleDraft: null, updatedBodyDraft: null };
    }

    const bodyWasClean = this.bodyDraft === this.synced.body;
    const titleWasClean = !isTitleChangedNormalized(this.titleDraft, this.synced.title);

    let updatedTitleDraft: string | null = null;
    let updatedBodyDraft: string | null = null;

    if (bodyWasClean) {
      this.synced.body = card.body;
      this.synced.content = card.content;
      this.synced.etag = card.etag;
      if (this.bodyDraft !== card.body) {
        this.bodyDraft = card.body;
        updatedBodyDraft = card.body;
      }
    }

    if (titleWasClean) {
      this.synced.title = card.title;
      if (this.titleDraft !== card.title) {
        this.titleDraft = card.title;
        updatedTitleDraft = card.title;
      }
    }

    this.emit();
    return { updatedTitleDraft, updatedBodyDraft };
  }

  async flush(options: { includeTitle?: boolean } = {}): Promise<KanbanQuickSaveFlushResult> {
    const includeTitle = Boolean(options.includeTitle);
    this.clearTimer();

    if (this.inFlight) {
      this.pendingRun = true;
      if (includeTitle) this.pendingIncludeTitle = true;
      let lastResult = await this.inFlight;
      while (this.inFlight) {
        lastResult = await this.inFlight;
      }
      if (this.pendingRun && !this.conflictError && !this.externallyDeleted) {
        const nextIncludeTitle = this.pendingIncludeTitle || includeTitle;
        this.pendingRun = false;
        this.pendingIncludeTitle = false;
        return await this.startRun(nextIncludeTitle);
      }
      return lastResult;
    }

    let result = await this.startRun(includeTitle);
    while (this.inFlight) {
      result = await this.inFlight;
    }
    return result;
  }

  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private scheduleBodySave(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush({ includeTitle: false });
    }, this.debounceMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private buildNoopResult(): KanbanQuickSaveFlushResult {
    return {
      ok: !this.titleError && !this.conflictError && !this.externallyDeleted && this.status !== 'error',
      bodySaved: false,
      titleRenamed: false,
      nextPath: this.synced.path,
      titleError: this.titleError,
      conflict: Boolean(this.conflictError),
      externallyDeleted: this.externallyDeleted,
    };
  }

  private startRun(includeTitle: boolean): Promise<KanbanQuickSaveFlushResult> {
    const runPromise = this.executeRun(includeTitle).finally(() => {
      if (this.inFlight === runPromise) {
        this.inFlight = null;
      }
      if (!this.disposed && this.pendingRun && !this.conflictError && !this.externallyDeleted) {
        const nextIncludeTitle = this.pendingIncludeTitle;
        this.pendingRun = false;
        this.pendingIncludeTitle = false;
        void this.startRun(nextIncludeTitle);
      }
    });
    this.inFlight = runPromise;
    return runPromise;
  }

  private async executeRun(includeTitle: boolean): Promise<KanbanQuickSaveFlushResult> {
    if (this.disabled || this.externallyDeleted) {
      return this.buildNoopResult();
    }

    let bodySaved = false;
    let titleRenamed = false;

    const needsBodySave =
      !this.bodyLocked &&
      !this.conflictError &&
      this.bodyDraft !== this.synced.body;
    const needsTitleSave =
      includeTitle &&
      isTitleChangedNormalized(this.titleDraft, this.synced.title);

    if (!needsBodySave && !needsTitleSave) {
      return this.buildNoopResult();
    }

    this.status = 'saving';
    this.errorMessage = null;
    if (needsTitleSave) {
      this.titleError = null;
    }
    this.emit();

    // 1. Write body FIRST under existing path so a rename error never loses body text
    if (needsBodySave) {
      const bodyToSave = this.bodyDraft;
      const fmPrefix = getFrontmatterPrefixPreserved(this.synced.content);
      const nextFullContent = `${fmPrefix}${bodyToSave}`;
      try {
        const meta = await this.callbacks.saveBody(
          this.synced.path,
          nextFullContent,
          this.synced.etag,
        );
        const oldPath = this.synced.path;
        this.synced.path = meta.path || this.synced.path;
        this.synced.etag = meta.etag;
        this.synced.body = bodyToSave;
        this.synced.content = nextFullContent;
        bodySaved = true;
        this.callbacks.onCardSynced?.({
          oldPath,
          path: this.synced.path,
          title: this.synced.title,
          etag: this.synced.etag,
          body: this.synced.body,
          content: this.synced.content,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          this.conflictError = translate('kanban.theFileChangedOnDiskAfter');
          this.status = 'error';
          this.emit();
          return {
            ok: false,
            bodySaved: false,
            titleRenamed: false,
            nextPath: this.synced.path,
            titleError: null,
            conflict: true,
            externallyDeleted: false,
          };
        }
        if (err instanceof ApiError && err.status === 404) {
          this.externallyDeleted = true;
          this.status = 'error';
          this.emit();
          return {
            ok: false,
            bodySaved: false,
            titleRenamed: false,
            nextPath: this.synced.path,
            titleError: null,
            conflict: false,
            externallyDeleted: true,
          };
        }
        this.status = 'error';
        this.errorMessage = translateError(err, translate('kanban.couldNotSaveChanges'));
        this.emit();
        return {
          ok: false,
          bodySaved: false,
          titleRenamed: false,
          nextPath: this.synced.path,
          titleError: null,
          conflict: false,
          externallyDeleted: false,
        };
      }
    }

    // 2. Rename file if title was requested and changed
    if (needsTitleSave) {
      const validation = validateKanbanCardTitle(this.titleDraft);
      if (!validation.ok) {
        const reason = translate(validation.errorKey);
        this.titleError = bodySaved
          ? translate('kanbanCard.bodySavedTitleError', { value1: reason })
          : reason;
        this.status = bodySaved ? 'saved' : 'error';
        this.emit();
        return {
          ok: false,
          bodySaved,
          titleRenamed: false,
          nextPath: this.synced.path,
          titleError: this.titleError,
          conflict: false,
          externallyDeleted: false,
        };
      }

      if (!isTitleChangedNormalized(validation.title, this.synced.title)) {
        this.status = 'saved';
        this.emit();
        return {
          ok: true,
          bodySaved,
          titleRenamed: false,
          nextPath: this.synced.path,
          titleError: null,
          conflict: false,
          externallyDeleted: false,
        };
      }

      try {
        const titleSent = this.titleDraft;
        const renamed = await this.callbacks.renameCard(this.synced.path, validation.title);
        const oldPath = this.synced.path;
        this.synced.path = renamed.path;
        this.synced.etag = renamed.etag;
        this.synced.title = validation.title.normalize('NFC');
        // Preserve newer keystrokes if the user kept typing during rename
        if (this.titleDraft === titleSent) {
          this.titleDraft = this.synced.title;
        }
        titleRenamed = true;
        this.callbacks.onCardSynced?.({
          oldPath,
          path: this.synced.path,
          title: this.synced.title,
          etag: this.synced.etag,
          body: this.synced.body,
          content: this.synced.content,
          renamed,
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          this.externallyDeleted = true;
          this.status = 'error';
          this.emit();
          return {
            ok: false,
            bodySaved,
            titleRenamed: false,
            nextPath: this.synced.path,
            titleError: null,
            conflict: false,
            externallyDeleted: true,
          };
        }
        const reason = translateError(err, translate('kanban.couldNotSaveChanges'));
        this.titleError = bodySaved
          ? translate('kanbanCard.bodySavedTitleError', { value1: reason })
          : reason;
        this.status = bodySaved ? 'saved' : 'error';
        this.emit();
        return {
          ok: false,
          bodySaved,
          titleRenamed: false,
          nextPath: this.synced.path,
          titleError: this.titleError,
          conflict: false,
          externallyDeleted: false,
        };
      }
    }

    // If user typed more body text while save was in-flight, schedule follow-up
    if (!this.bodyLocked && this.bodyDraft !== this.synced.body) {
      this.pendingRun = true;
    }

    this.status = this.pendingRun ? 'saving' : 'saved';
    this.emit();
    return {
      ok: true,
      bodySaved,
      titleRenamed,
      nextPath: this.synced.path,
      titleError: null,
      conflict: false,
      externallyDeleted: false,
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.callbacks.onStateChange(this.getSnapshot());
  }
}
