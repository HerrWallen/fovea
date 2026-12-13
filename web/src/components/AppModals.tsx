import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from 'react';
import {
  type AiConfigResponse,
  ApiError,
  createExcalidraw,
  readFile,
  saveFile,
} from '../api';
import { translate, translateError } from '../i18n/translations';
import type { BigSearchScopeMode } from '../lib/big-search';
import type {
  ChatGptAccountAction,
  DesktopSettings,
  UpdateAiSettingsInput,
  UpdateDesktopSettingsInput,
} from '../lib/desktop';
import { confirmDesktopClose } from '../lib/desktop';
import {
  type ExcalidrawOpenMode,
  formatSketchCopyBaseName,
  getExcalidrawFileExtension,
} from '../lib/excalidraw';
import { isExcalidrawSvgFileName } from '../lib/file-types';
import type { CreateItemMode } from '../lib/folder-picker';
import { buildFileUrl, getBaseName, getParentDir } from '../lib/storage';
import { findTabByPath, type TabsState, updateTab } from '../lib/tabs';
import type { TemplateIndex } from '../lib/templates';
import type { OpenDocument, ViewportMode } from '../App';
import { AboutModal } from './AboutModal';
import { BigSearchModal, type BigSearchOpenResult } from './BigSearchModal';
import { CreateItemModal } from './CreateItemModal';
import {
  type AppearanceSettings,
  DesktopSettingsModal,
} from './DesktopSettingsModal';
import { ExcalidrawConflictModal } from './ExcalidrawConflictModal';
import type { ExcalidrawEditorPanelHandle } from './ExcalidrawEditorPanel';
import { ExcalidrawModal } from './ExcalidrawModal';
import { FolderPickerModal } from './FolderPickerModal';
import { ImageLightbox } from './ImageLightbox';
import { LoginForm } from './LoginForm';
import type {
  MarkdownEditorHandle,
  SketchInsertContext,
  TemplateInsertion,
} from './MarkdownEditor';
import { RenameModal } from './RenameModal';
import { SketchLinkPickerModal } from './SketchLinkPickerModal';
import { InsertTemplateDialog } from './TemplatePicker';
import { TrashModal } from './TrashModal';

export interface ToastState {
  message: string | (() => string);
  actionLabel?: () => string;
  onAction?: () => void | Promise<void>;
}

export interface ExcalidrawModalState {
  filePath: string | null;
  fileName: string;
  targetDir: string;
  insertContext: SketchInsertContext | null;
  svg: string | null;
  etag: string | null;
  externalVersion: number;
  saving: boolean;
  dirty: boolean;
  brokenJson?: boolean;
  saveError: string | null;
  conflict: { localSvg: string; copyName: string; busy: boolean; error: string | null } | null;
  savedCursorState: { scrollTop: number; anchor: number; head: number } | null;
}

export interface TabExcalidrawState {
  saving: boolean;
  dirty: boolean;
  saveError: string | null;
  externalVersion: number;
  conflict: {
    filePath: string;
    fileName: string;
    localSvg: string;
    copyName: string;
    busy: boolean;
    error: string | null;
  } | null;
}

export interface AppModalsProps {
  mode?: 'full' | 'mobile-start' | 'mobile-browser';
  shared: {
    isDesktopApp: boolean;
    viewport: ViewportMode;
    finePointer: boolean;
    hasMainFolder: boolean;
    canEditExcalidraw: boolean;
    dirs: string[];
    files: string[];
    recentFiles: string[];
    zoomedDir: string | null;
    inboxDir: string;
    mainFolderName: string | undefined;
    rootFolderLabel: string;
    doc: OpenDocument | null;
    resolvedTheme: 'light' | 'dark';
    effectiveExcalidrawOpenMode: ExcalidrawOpenMode;
    modalBusy: boolean;
    modalError: string | null;
    setModalError: Dispatch<SetStateAction<string | null>>;
    paperCardRef: RefObject<HTMLDivElement | null>;
    paperCardMainRef: RefObject<HTMLDivElement | null>;
    editorHandleRef: MutableRefObject<MarkdownEditorHandle | null>;
    tabsStateRef: MutableRefObject<TabsState>;
    setDoc: Dispatch<SetStateAction<OpenDocument | null>>;
    commitTabsState: (updater: (prev: TabsState) => TabsState) => TabsState;
    refreshIndex: () => Promise<unknown>;
    handleUnauthorized: () => void;
    showToast: (
      message: string | (() => string),
      options?: {
        durationMs?: number;
        actionLabel?: () => string;
        onAction?: () => void | Promise<void>;
      },
    ) => void;
    openFile: (
      filePath: string,
      opts?: { mode?: 'active' | 'new-tab'; updateHistory?: boolean },
    ) => Promise<unknown>;
  };
  create: {
    state: {
      initialMode: CreateItemMode;
      contextDir: string | null;
      lockFolder?: boolean;
    } | null;
    templateIndex: TemplateIndex;
    onSubmit: (
      mode: CreateItemMode,
      targetDir: string,
      name: string,
      templatePath: string,
    ) => Promise<void>;
    onCreateSubfolder: (parentDir: string, folderName: string) => Promise<string>;
    onCancel: () => void;
  };
  template: {
    insertion: TemplateInsertion | null;
    templateIndex: TemplateIndex;
    onClose: () => void;
    onClear: () => void;
  };
  rename: {
    open: boolean;
    targetPath: string | null;
    onSubmit: (newName: string) => Promise<void>;
    onCancel: () => void;
  };
  move: {
    open: boolean;
    targetPath: string | null;
    onSelect: (targetDir: string) => Promise<void>;
    onCreateSubfolder: (parentDir: string, folderName: string) => Promise<string>;
    onCancel: () => void;
  };
  closeGuard: {
    pending:
      | { kind: 'tab'; tabId: string; fileNames: string[] }
      | { kind: 'app'; fileNames: string[] }
      | null;
    conflictActive: boolean;
    onDismiss: () => void;
    onResolveConflict: () => void;
    onForceCloseTab: (tabId: string) => void;
  };
  about: {
    open: boolean;
    skipExitAnimation: boolean;
    onClose: () => void;
  };
  desktopSettings: {
    open: boolean;
    skipExitAnimation: boolean;
    settings: DesktopSettings | null;
    aiConfig: AiConfigResponse;
    committedAppearance: AppearanceSettings;
    systemDark: boolean;
    busy: boolean;
    error: string | null;
    onChatGptAccountAction: (action: ChatGptAccountAction) => Promise<void>;
    onPickMainFolder: () => Promise<void>;
    onPreviewAppearance: Dispatch<SetStateAction<AppearanceSettings | null>>;
    onSaveSettings: (
      input: UpdateDesktopSettingsInput,
      aiInput?: UpdateAiSettingsInput | null,
    ) => Promise<void>;
    onClose: () => void;
  };
  bigSearch: {
    state: {
      openId: number;
      initialQuery: string;
      initialSelectAll: boolean;
      initialScopeMode: BigSearchScopeMode;
    } | null;
    focusTrigger: number;
    onSessionChange: (query: string, scopeMode: BigSearchScopeMode) => void;
    onOpenFile: (
      filePath: string,
      target?: { line: number; query: string },
    ) => Promise<BigSearchOpenResult>;
    onOpenFileInNewTab: (
      filePath: string,
      target?: { line: number; query: string },
    ) => Promise<BigSearchOpenResult>;
    onOpenFolder: (dirPath: string) => void;
    onClose: (reason?: 'dismiss' | 'opened') => void;
  };
  trash: {
    open: boolean;
    onClose: () => void;
  };
  lightbox: {
    image: { src: string; alt: string } | null;
    onClose: () => void;
  };
  sketchPicker: {
    context: SketchInsertContext | null;
    onClose: () => void;
  };
  excalidraw: {
    modal: ExcalidrawModalState | null;
    setModal: Dispatch<SetStateAction<ExcalidrawModalState | null>>;
    modalPanelRef: MutableRefObject<ExcalidrawEditorPanelHandle | null>;
    tabState: TabExcalidrawState;
    setTabState: Dispatch<SetStateAction<TabExcalidrawState>>;
    tabPanelRef: MutableRefObject<ExcalidrawEditorPanelHandle | null>;
    setReadOnlyReasons: Dispatch<SetStateAction<Record<string, string>>>;
    bumpVersion: (filePath: string, etag: string) => void;
    onToggleOpenMode: (nextMode: ExcalidrawOpenMode) => void;
    onCloseModal: () => void;
    onModalExportSave: (payload: string) => Promise<boolean>;
    onConvertModalToJson: (jsonContent: string) => Promise<boolean>;
    onConvertTabToJson: (jsonContent: string) => Promise<boolean>;
  };
  kanbanConfirm: {
    deactivateBoardTarget: string | null;
    onDismissDeactivate: () => void;
    onConfirmDeactivate: () => Promise<void>;
    dependentsConfirm: {
      action: 'trash' | 'move';
      filePath: string;
      targetDir?: string;
      dependentPaths: string[];
    } | null;
    onDismissDependents: () => void;
    onConfirmTrash: (filePath: string) => Promise<boolean>;
    onConfirmMove: (filePath: string, targetDir: string) => Promise<void>;
  };
  relogin: {
    open: boolean;
    onSuccess: () => void;
    onCancel: () => void;
  };
  toast: {
    value: ToastState | null;
    timerRef: MutableRefObject<number | null>;
    onClear: () => void;
  };
}

export function AppModals({
  mode = 'full',
  shared,
  create,
  template,
  rename,
  move,
  closeGuard,
  about,
  desktopSettings,
  bigSearch,
  trash,
  lightbox,
  sketchPicker,
  excalidraw,
  kanbanConfirm,
  relogin,
  toast,
}: AppModalsProps) {
  const {
    isDesktopApp,
    viewport,
    finePointer,
    hasMainFolder,
    canEditExcalidraw,
    dirs,
    files,
    recentFiles,
    zoomedDir,
    inboxDir,
    mainFolderName,
    rootFolderLabel,
    doc,
    resolvedTheme,
    effectiveExcalidrawOpenMode,
    modalBusy,
    modalError,
    paperCardRef,
    paperCardMainRef,
    editorHandleRef,
    tabsStateRef,
    setDoc,
    commitTabsState,
    refreshIndex,
    handleUnauthorized,
    showToast,
    openFile,
  } = shared;

  const toastElement = toast.value && (
    <div className="toast" role="status" aria-live="polite">
      <span>
        {typeof toast.value.message === 'function'
          ? toast.value.message()
          : toast.value.message}
      </span>
      {toast.value.actionLabel && toast.value.onAction && (
        <button
          type="button"
          className="toast-action-btn"
          onClick={() => {
            const action = toast.value!.onAction!;
            if (toast.timerRef.current !== null) {
              window.clearTimeout(toast.timerRef.current);
              toast.timerRef.current = null;
            }
            toast.onClear();
            void action();
          }}
        >
          {toast.value.actionLabel?.()}
        </button>
      )}
    </div>
  );

  if (mode === 'mobile-start') {
    return <>{toastElement}</>;
  }

  const createModalElement = create.state && (
    <CreateItemModal
      initialMode={create.state.initialMode}
      contextDir={create.state.contextDir}
      lockFolder={create.state.lockFolder}
      zoomedDir={viewport === 'desktop' ? zoomedDir : null}
      inboxDir={inboxDir}
      dirs={dirs}
      rootLabel={rootFolderLabel}
      autoFocusName={finePointer}
      enableKanban={viewport === 'desktop' && (!isDesktopApp || hasMainFolder)}
      enableSketch={canEditExcalidraw && (!isDesktopApp || hasMainFolder)}
      busy={modalBusy}
      error={modalError}
      templateIndex={create.templateIndex}
      desktopApp={isDesktopApp}
      onOpenTemplates={() => void refreshIndex()}
      onSubmit={(createMode, targetDir, name, templatePath) =>
        void create.onSubmit(createMode, targetDir, name, templatePath)
      }
      onCreateSubfolder={create.onCreateSubfolder}
      onCancel={create.onCancel}
    />
  );

  if (mode === 'mobile-browser') {
    return (
      <>
        {createModalElement}
        {toastElement}
      </>
    );
  }

  return (
    <>
      {createModalElement}

      {template.insertion && (
        <InsertTemplateDialog
          index={template.templateIndex}
          desktopApp={isDesktopApp}
          onClose={() => {
            template.onClose();
            if (viewport === 'desktop') editorHandleRef.current?.focus();
          }}
          onInsert={(source) => {
            const insert = template.insertion!;
            template.onClear();
            if (!insert(source)) showToast(() => translate('templates.documentChanged'));
          }}
          onReadError={(error) => {
            if (error instanceof ApiError && error.status === 401) {
              template.onClear();
              handleUnauthorized();
            }
          }}
          onRefresh={() => void refreshIndex()}
        />
      )}

      {rename.open && (rename.targetPath || (doc && !doc.isDraft)) && (
        <RenameModal
          currentName={rename.targetPath ? getBaseName(rename.targetPath) : doc!.name}
          busy={modalBusy}
          error={modalError}
          onSubmit={(newName) => void rename.onSubmit(newName)}
          onCancel={rename.onCancel}
        />
      )}

      {move.open && (move.targetPath || (doc && !doc.isDraft)) && (
        <FolderPickerModal
          fileName={move.targetPath ? getBaseName(move.targetPath) : doc!.name}
          currentDir={getParentDir(move.targetPath ?? doc!.path)}
          dirs={dirs}
          rootLabel={rootFolderLabel}
          autoFocusFilter={finePointer}
          busy={modalBusy}
          error={modalError}
          onSelect={(targetDir) => void move.onSelect(targetDir)}
          onCreateSubfolder={move.onCreateSubfolder}
          onCancel={move.onCancel}
        />
      )}

      {isDesktopApp && closeGuard.pending && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('workspace.unsavedChangesOrConflict')}
        >
          <div className="modal-card">
            <div className="modal-header">
              <h3 className="modal-title">
                {closeGuard.pending.kind === 'app'
                  ? translate('workspace.unsavedChangesBeforeQuitting')
                  : translate('workspace.couldNotSaveTab')}
              </h3>
            </div>
            <div className="modal-body">
              <p className="modal-body-text">
                {closeGuard.pending.fileNames.length === 1 ? (
                  <>
                    <strong>{closeGuard.pending.fileNames[0]}</strong>{' '}
                    {translate('workspace.hasAnUnresolvedSaveConflictOr')}
                  </>
                ) : (
                  <>
                    {translate('workspace.theseTabsHaveUnresolvedSaveConflicts')}{' '}
                    <strong>{closeGuard.pending.fileNames.join(', ')}</strong>.
                  </>
                )}
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={closeGuard.onDismiss}
              >
                {translate('workspace.cancel')}
              </button>
              {closeGuard.conflictActive && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={closeGuard.onResolveConflict}
                >
                  {translate('workspace.resolveConflict')}
                </button>
              )}
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const guard = closeGuard.pending!;
                  closeGuard.onDismiss();
                  if (guard.kind === 'tab') {
                    closeGuard.onForceCloseTab(guard.tabId);
                  } else {
                    void confirmDesktopClose();
                  }
                }}
              >
                {closeGuard.pending.kind === 'app'
                  ? translate('workspace.quitWithoutSaving')
                  : translate('workspace.closeWithoutSaving')}
              </button>
            </div>
          </div>
        </div>
      )}

      <AboutModal
        open={about.open}
        skipExitAnimation={about.skipExitAnimation}
        anchorRef={paperCardRef}
        isDesktopApp={isDesktopApp}
        onClose={about.onClose}
      />

      {isDesktopApp && desktopSettings.settings && (
        <DesktopSettingsModal
          open={desktopSettings.open}
          skipExitAnimation={desktopSettings.skipExitAnimation}
          anchorRef={paperCardRef}
          settings={desktopSettings.settings}
          aiConfig={desktopSettings.aiConfig}
          onChatGptAccountAction={desktopSettings.onChatGptAccountAction}
          committedAppearance={desktopSettings.committedAppearance}
          systemDark={desktopSettings.systemDark}
          busy={desktopSettings.busy}
          error={desktopSettings.error}
          onPickMainFolder={desktopSettings.onPickMainFolder}
          onPreviewAppearance={desktopSettings.onPreviewAppearance}
          onSaveSettings={desktopSettings.onSaveSettings}
          onClose={desktopSettings.onClose}
        />
      )}

      {bigSearch.state && viewport === 'desktop' && hasMainFolder && (
        <BigSearchModal
          key={bigSearch.state.openId}
          initialQuery={bigSearch.state.initialQuery}
          initialSelectAll={bigSearch.state.initialSelectAll}
          initialScopeMode={bigSearch.state.initialScopeMode}
          focusTrigger={bigSearch.focusTrigger}
          dirs={dirs}
          files={files}
          recentFiles={recentFiles}
          activeFilePath={doc && !doc.isDraft ? doc.path : null}
          zoomedDir={zoomedDir}
          isDesktopApp={isDesktopApp}
          mainFolderName={mainFolderName}
          onSessionChange={bigSearch.onSessionChange}
          onOpenFile={bigSearch.onOpenFile}
          onOpenFileInNewTab={bigSearch.onOpenFileInNewTab}
          onOpenFolder={bigSearch.onOpenFolder}
          onClose={bigSearch.onClose}
        />
      )}

      {trash.open && viewport === 'desktop' && hasMainFolder && (
        <TrashModal
          onRestored={(res) => {
            void refreshIndex();
            showToast(
              res.renamed
                ? translate('workspace.restoredAs', { value1: res.name })
                : translate('workspace.restored', { value1: res.name }),
            );
          }}
          onUnauthorized={handleUnauthorized}
          onClose={trash.onClose}
        />
      )}

      {lightbox.image && (
        <ImageLightbox
          src={lightbox.image.src}
          alt={lightbox.image.alt}
          onClose={lightbox.onClose}
        />
      )}

      {sketchPicker.context && (
        <SketchLinkPickerModal
          files={files}
          sourceFilePath={sketchPicker.context.sourceFilePath}
          zoomedDir={zoomedDir}
          rootLabel={rootFolderLabel}
          onSelect={(targetFilePath) => {
            const ctx = sketchPicker.context!;
            sketchPicker.onClose();
            editorHandleRef.current?.insertSketchLink({
              targetPath: targetFilePath,
              context: ctx,
            });
          }}
          onCancel={() => {
            sketchPicker.onClose();
            requestAnimationFrame(() => editorHandleRef.current?.focus());
          }}
        />
      )}

      {excalidraw.modal && (
        <ExcalidrawModal
          panelRef={excalidraw.modalPanelRef}
          anchorRef={paperCardMainRef}
          filePath={excalidraw.modal.filePath}
          fileName={excalidraw.modal.fileName}
          initialContent={excalidraw.modal.svg}
          theme={resolvedTheme}
          openMode={effectiveExcalidrawOpenMode}
          isDesktopApp={isDesktopApp}
          conflictActive={Boolean(excalidraw.modal.conflict)}
          externalVersion={excalidraw.modal.externalVersion}
          saving={excalidraw.modal.saving}
          saveError={excalidraw.modal.saveError}
          onToggleOpenMode={excalidraw.onToggleOpenMode}
          onPopoutTab={
            excalidraw.modal.filePath
              ? () => {
                  const targetPath = excalidraw.modal!.filePath!;
                  void (excalidraw.modalPanelRef.current?.flushSave() ?? Promise.resolve(true)).then(
                    (ok) => {
                      if (!ok) return;
                      excalidraw.onCloseModal();
                      if (isDesktopApp) {
                        void openFile(targetPath, { mode: 'new-tab' });
                      } else {
                        window.open(
                          buildFileUrl(targetPath),
                          `fovea-sketch:${targetPath}`,
                          'noopener',
                        );
                      }
                    },
                  );
                }
              : undefined
          }
          onClose={excalidraw.onCloseModal}
          onExportSave={excalidraw.onModalExportSave}
          onConvertToExcalidrawJson={
            excalidraw.modal.filePath && isExcalidrawSvgFileName(excalidraw.modal.filePath)
              ? excalidraw.onConvertModalToJson
              : undefined
          }
          onSceneParseError={(reason) => {
            const targetPath = excalidraw.modal!.filePath;
            excalidraw.onCloseModal();
            showToast(reason, { durationMs: 5000 });
            if (targetPath) {
              excalidraw.setReadOnlyReasons((prev) => ({ ...prev, [targetPath]: reason }));
              void openFile(targetPath);
            }
          }}
          onBrokenJsonChange={(brokenJson) =>
            excalidraw.setModal((prev) =>
              prev && Boolean(prev.brokenJson) !== brokenJson ? { ...prev, brokenJson } : prev,
            )
          }
          onDirtyChange={(dirty) =>
            excalidraw.setModal((prev) => (prev && prev.dirty !== dirty ? { ...prev, dirty } : prev))
          }
        />
      )}

      {excalidraw.modal?.conflict && excalidraw.modal.filePath && (
        <ExcalidrawConflictModal
          fileName={excalidraw.modal.fileName}
          copyNamePreview={excalidraw.modal.conflict.copyName}
          busy={excalidraw.modal.conflict.busy}
          error={excalidraw.modal.conflict.error}
          onExportSvg={() => void excalidraw.modalPanelRef.current?.exportCleanSvgFile()}
          onConvertToJson={
            isExcalidrawSvgFileName(excalidraw.modal.filePath)
              ? () => {
                  const json = excalidraw.modalPanelRef.current?.exportLiveJson();
                  if (json) void excalidraw.onConvertModalToJson(json);
                }
              : undefined
          }
          onReloadFromDisk={() => {
            const targetPath = excalidraw.modal!.filePath!;
            excalidraw.setModal((prev) =>
              prev && prev.conflict
                ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } }
                : prev,
            );
            void readFile(targetPath)
              .then((fresh) => {
                excalidraw.bumpVersion(fresh.path, fresh.etag);
                excalidraw.setModal((prev) =>
                  prev && prev.filePath === targetPath
                    ? {
                        ...prev,
                        svg: fresh.content,
                        etag: fresh.etag,
                        externalVersion: prev.externalVersion + 1,
                        dirty: false,
                        saveError: null,
                        conflict: null,
                      }
                    : prev,
                );
                showToast(() => translate('workspace.reloadedTheSketchFromDisk'));
              })
              .catch((err) => {
                excalidraw.setModal((prev) =>
                  prev && prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotReload')),
                        },
                      }
                    : prev,
                );
              });
          }}
          onOverwriteWithMine={() => {
            const targetPath = excalidraw.modal!.filePath!;
            const fallbackSvg = excalidraw.modal!.conflict!.localSvg;
            void (async () => {
              try {
                const liveSvg =
                  (await excalidraw.modalPanelRef.current?.exportLiveContent()) ?? fallbackSvg;
                const saved = await saveFile(targetPath, liveSvg, '', true);
                excalidraw.bumpVersion(targetPath, saved.etag);
                excalidraw.setModal((prev) =>
                  prev && prev.filePath === targetPath
                    ? {
                        ...prev,
                        etag: saved.etag,
                        svg: liveSvg,
                        dirty: false,
                        saveError: null,
                        conflict: null,
                      }
                    : prev,
                );
                showToast(() => translate('workspace.overwroteTheSketchWithYourVersion'));
              } catch (err) {
                excalidraw.setModal((prev) =>
                  prev && prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotOverwrite')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
          onSaveAsCopy={() => {
            const targetPath = excalidraw.modal!.filePath!;
            const fallbackSvg = excalidraw.modal!.conflict!.localSvg;
            const copyBase = formatSketchCopyBaseName(targetPath);
            excalidraw.setModal((prev) =>
              prev && prev.conflict
                ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } }
                : prev,
            );
            void (async () => {
              try {
                const liveSvg =
                  (await excalidraw.modalPanelRef.current?.exportLiveContent()) ?? fallbackSvg;
                const copied = await createExcalidraw(getParentDir(targetPath), {
                  baseName: copyBase,
                  ext: getExcalidrawFileExtension(targetPath),
                  content: liveSvg,
                });
                excalidraw.bumpVersion(copied.path, copied.etag);
                void refreshIndex();
                excalidraw.setModal((prev) =>
                  prev
                    ? {
                        ...prev,
                        filePath: copied.path,
                        fileName: copied.name,
                        targetDir: getParentDir(copied.path),
                        etag: copied.etag,
                        svg: liveSvg,
                        dirty: false,
                        saveError: null,
                        conflict: null,
                      }
                    : prev,
                );
                showToast(() => translate('workspace.savedACopy', { value1: copied.name }));
              } catch (err) {
                excalidraw.setModal((prev) =>
                  prev && prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotSaveACopy')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
        />
      )}

      {excalidraw.tabState.conflict && (
        <ExcalidrawConflictModal
          fileName={excalidraw.tabState.conflict.fileName}
          copyNamePreview={excalidraw.tabState.conflict.copyName}
          busy={excalidraw.tabState.conflict.busy}
          error={excalidraw.tabState.conflict.error}
          onExportSvg={() => void excalidraw.tabPanelRef.current?.exportCleanSvgFile()}
          onConvertToJson={
            isExcalidrawSvgFileName(excalidraw.tabState.conflict.filePath)
              ? () => {
                  const json = excalidraw.tabPanelRef.current?.exportLiveJson();
                  if (json) void excalidraw.onConvertTabToJson(json);
                }
              : undefined
          }
          onReloadFromDisk={() => {
            const c = excalidraw.tabState.conflict!;
            excalidraw.setTabState((prev) =>
              prev.conflict
                ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } }
                : prev,
            );
            void readFile(c.filePath)
              .then((fresh) => {
                excalidraw.bumpVersion(fresh.path, fresh.etag);
                setDoc((prev) =>
                  prev && prev.path === fresh.path
                    ? {
                        ...prev,
                        etag: fresh.etag,
                        mtime: fresh.mtime,
                        content: fresh.content,
                        savedContent: fresh.content,
                        docVersion: prev.docVersion + 1,
                      }
                    : prev,
                );
                excalidraw.setTabState({
                  saving: false,
                  dirty: false,
                  saveError: null,
                  externalVersion: excalidraw.tabState.externalVersion + 1,
                  conflict: null,
                });
                showToast(() => translate('workspace.reloadedTheSketchFromDisk'));
              })
              .catch((err) => {
                excalidraw.setTabState((prev) =>
                  prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotReload')),
                        },
                      }
                    : prev,
                );
              });
          }}
          onOverwriteWithMine={() => {
            const c = excalidraw.tabState.conflict!;
            excalidraw.setTabState((prev) =>
              prev.conflict
                ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } }
                : prev,
            );
            void (async () => {
              try {
                const liveSvg =
                  (await excalidraw.tabPanelRef.current?.exportLiveContent()) ?? c.localSvg;
                const saved = await saveFile(c.filePath, liveSvg, '', true);
                excalidraw.bumpVersion(c.filePath, saved.etag);
                setDoc((prev) =>
                  prev && prev.path === c.filePath
                    ? {
                        ...prev,
                        etag: saved.etag,
                        mtime: saved.mtime,
                        content: liveSvg,
                        savedContent: liveSvg,
                      }
                    : prev,
                );
                if (isDesktopApp) {
                  const matchingTab = findTabByPath(tabsStateRef.current, c.filePath);
                  if (matchingTab) {
                    commitTabsState((prev) =>
                      updateTab(prev, matchingTab.id, (t) => ({
                        ...t,
                        etag: saved.etag,
                        mtime: saved.mtime,
                        content: liveSvg,
                        savedContent: liveSvg,
                        hasConflict: false,
                        saveError: null,
                      })),
                    );
                  }
                }
                excalidraw.setTabState((prev) => ({
                  ...prev,
                  saving: false,
                  dirty: false,
                  saveError: null,
                  conflict: null,
                }));
                showToast(() => translate('workspace.overwroteTheSketchWithYourVersion'));
              } catch (err) {
                excalidraw.setTabState((prev) =>
                  prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotOverwrite')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
          onSaveAsCopy={() => {
            const c = excalidraw.tabState.conflict!;
            const copyBase = formatSketchCopyBaseName(c.filePath);
            excalidraw.setTabState((prev) =>
              prev.conflict
                ? { ...prev, conflict: { ...prev.conflict, busy: true, error: null } }
                : prev,
            );
            void (async () => {
              try {
                const liveSvg =
                  (await excalidraw.tabPanelRef.current?.exportLiveContent()) ?? c.localSvg;
                const copied = await createExcalidraw(getParentDir(c.filePath), {
                  baseName: copyBase,
                  ext: getExcalidrawFileExtension(c.filePath),
                  content: liveSvg,
                });
                excalidraw.bumpVersion(copied.path, copied.etag);
                void refreshIndex();
                if (isDesktopApp) {
                  const matchingTab = findTabByPath(tabsStateRef.current, c.filePath);
                  if (matchingTab) {
                    commitTabsState((prev) =>
                      updateTab(prev, matchingTab.id, (t) => ({
                        ...t,
                        hasConflict: false,
                        saveError: null,
                      })),
                    );
                  }
                }
                excalidraw.setTabState((prev) => ({
                  ...prev,
                  saving: false,
                  dirty: false,
                  conflict: null,
                }));
                showToast(() => translate('workspace.savedACopy', { value1: copied.name }));
                void openFile(copied.path, { mode: isDesktopApp ? 'new-tab' : 'active' });
              } catch (err) {
                excalidraw.setTabState((prev) =>
                  prev.conflict
                    ? {
                        ...prev,
                        conflict: {
                          ...prev.conflict,
                          busy: false,
                          error: translateError(err, translate('workspace.couldNotSaveACopy')),
                        },
                      }
                    : prev,
                );
              }
            })();
          }}
        />
      )}

      {kanbanConfirm.deactivateBoardTarget && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('workspace.disableKanbanBoard')}
          onClick={(e) => {
            if (e.target === e.currentTarget) kanbanConfirm.onDismissDeactivate();
          }}
        >
          <div className="modal-card kanban-confirm-modal">
            <div className="modal-header">
              <h2 className="modal-title">{translate('workspace.disableKanbanBoard2')}</h2>
            </div>
            <div className="modal-body">
              <p>
                {translate('workspace.disableBoardExplanation', {
                  board: getBaseName(kanbanConfirm.deactivateBoardTarget),
                })}
              </p>
              <p style={{ marginTop: 8 }}>
                {translate('workspace.allMarkdownFilesAndTheirFront')}
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={kanbanConfirm.onDismissDeactivate}
              >
                {translate('workspace.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void kanbanConfirm.onConfirmDeactivate()}
              >
                {translate('workspace.disable')}
              </button>
            </div>
          </div>
        </div>
      )}

      {kanbanConfirm.dependentsConfirm && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('workspace.confirmActionOnReferencedCard')}
          onClick={(e) => {
            if (e.target === e.currentTarget) kanbanConfirm.onDismissDependents();
          }}
        >
          <div className="modal-card kanban-confirm-modal">
            <div className="modal-header">
              <h2 className="modal-title">
                {kanbanConfirm.dependentsConfirm.action === 'trash'
                  ? translate('workspace.moveReferencedCardToTrash')
                  : translate('workspace.moveReferencedCard')}
              </h2>
            </div>
            <div className="modal-body">
              <p>
                <strong>{kanbanConfirm.dependentsConfirm.dependentPaths.length}</strong>{' '}
                {kanbanConfirm.dependentsConfirm.dependentPaths.length === 1
                  ? translate('workspace.otherCardOnTheBoardReferences')
                  : translate('workspace.otherCardsOnTheBoardReference')}{' '}
                <strong>{getBaseName(kanbanConfirm.dependentsConfirm.filePath)}</strong>.
              </p>
              <p style={{ marginTop: 8 }}>
                {translate('workspace.theReferencesWillAppearAsWarnings')}
              </p>
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                onClick={kanbanConfirm.onDismissDependents}
              >
                {translate('workspace.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const current = kanbanConfirm.dependentsConfirm!;
                  kanbanConfirm.onDismissDependents();
                  if (current.action === 'trash') {
                    void kanbanConfirm.onConfirmTrash(current.filePath);
                  } else {
                    void kanbanConfirm.onConfirmMove(current.filePath, current.targetDir ?? '');
                  }
                }}
              >
                {translate('workspace.continueAnyway')}
              </button>
            </div>
          </div>
        </div>
      )}

      {relogin.open && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={translate('workspace.signInAgain')}
        >
          <LoginForm
            title={translate('workspace.signInAgain')}
            subtitle={translate('workspace.yourUnsavedChangesAreStillIn')}
            onSuccess={relogin.onSuccess}
            onCancel={relogin.onCancel}
          />
        </div>
      )}

      {toastElement}
    </>
  );
}
