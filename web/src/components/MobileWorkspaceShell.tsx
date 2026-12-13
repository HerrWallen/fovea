import type {
  Dispatch,
  FormEvent,
  MutableRefObject,
  ReactNode,
  RefObject,
  SetStateAction,
} from 'react';
import { WarningCircle } from '@phosphor-icons/react';
import { buildAssetUrl, uploadAsset } from '../api';
import type { CursorStyle, SmoothCursorMode } from '../editor/smoothCursor';
import { translate } from '../i18n/translations';
import type { DocumentStats } from '../lib/editor-stats';
import {
  formatFileSize,
  isCodeFontTextFile,
  isExcalidrawJsonFileName,
} from '../lib/file-types';
import type { SaveQueueItem } from '../lib/save-queue';
import { type LineWidthMode, type ThemeMode, getBaseName } from '../lib/storage';
import type { OpenDocument } from '../App';
import type { AppearanceSettings } from './DesktopSettingsModal';
import { EditorToolbar } from './EditorToolbar';
import { ExcalidrawPreviewViewer } from './ExcalidrawPreviewViewer';
import { FileCard } from './FileCard';
import { FoveaLogo } from './FoveaLogo';
import { ImageViewer } from './ImageViewer';
import {
  MarkdownEditor,
  type MarkdownEditorHandle,
  type PendingJumpTarget,
  type TemplateInsertion,
} from './MarkdownEditor';
import { MobileFormatBar } from './MobileFormatBar';
import { MobileFileBrowser, MobileStartScreen } from './MobileViews';
import { PdfViewer } from './PdfViewer';
import { ReadingModeView } from './ReadingModeView';
import { WebAppearanceMenu } from './WebAppearanceMenu';

export interface MobileWorkspaceShellProps {
  screen: 'start' | 'browser' | 'editor';
  language: 'sv' | 'en';
  themeMode: ThemeMode;
  onChangeTheme: (mode: ThemeMode) => void;
  blockedItems: Array<Extract<SaveQueueItem, { kind: 'file' }>>;
  onOpenBlockedFile: (path: string) => void;
  start: {
    recentFiles: string[];
    pendingQueueCount: number;
    onQuickCreate: () => void;
    onOpenBrowser: () => void;
    onOpenFile: (path: string) => void;
    onLogout: () => void;
  };
  browser: {
    dirs: string[];
    files: string[];
    initialDir: string;
    loading: boolean;
    error: string | null;
    onBackToStart: () => void;
    onOpenFile: (path: string) => void;
    onOpenCreate: (contextDir: string) => void;
  };
  editor: {
    paperCardRef: RefObject<HTMLDivElement | null>;
    paperCardMainRef: RefObject<HTMLDivElement | null>;
    doc: OpenDocument | null;
    draftDir: string;
    finePointer: boolean;
    fineHover: boolean;
    reading: boolean;
    readingRef: MutableRefObject<boolean>;
    canRead: boolean;
    onToggleReading: () => void;
    sessionExpired: boolean;
    onOpenRelogin: () => void;
    queueStorageWarning: string | null;
    missingOnDisk: boolean;
    showSaveAs: boolean;
    saveAsDir: string;
    setSaveAsDir: Dispatch<SetStateAction<string>>;
    saveAsName: string;
    setSaveAsName: Dispatch<SetStateAction<string>>;
    saveAsError: string | null;
    saving: boolean;
    isDirty: boolean;
    isOpenDocQueued: boolean;
    conflictActive: boolean;
    compareLoading: boolean;
    showReloginModal: boolean;
    editorError: string | null;
    lineWidth: LineWidthMode;
    typewriterMode: boolean;
    activeAppearance: AppearanceSettings;
    bulletThreadsEnabled: boolean;
    effectiveSmoothCursorMode: SmoothCursorMode;
    effectiveCursorStyle: CursorStyle;
    menuOpen: boolean;
    menuRef: RefObject<HTMLDivElement | null>;
    canInsertTemplate: boolean;
    templateMenuInsertRef: MutableRefObject<TemplateInsertion | null>;
    editorHandleRef: MutableRefObject<MarkdownEditorHandle | null>;
    quickOverlayOpenRef: MutableRefObject<boolean>;
    editorFocused: boolean;
    setEditorFocused: Dispatch<SetStateAction<boolean>>;
    pendingJump: PendingJumpTarget | null;
    setPendingJump: Dispatch<SetStateAction<PendingJumpTarget | null>>;
    setDocStats: Dispatch<SetStateAction<DocumentStats>>;
    setImageDimensions: Dispatch<SetStateAction<{ width: number; height: number } | null>>;
    excalidrawVersions: Record<string, string>;
    excalidrawReadOnlyReasons: Record<string, string>;
    previewRootKey: string;
    files: string[];
    zoomedDir: string | null;
    rootFolderLabel: string;
    onOpenSaveAs: () => void;
    onCloseMissingDoc: () => void;
    onSaveAsSubmit: (e: FormEvent) => Promise<void>;
    onCancelSaveAs: () => void;
    onToggleBulletThreads?: () => void;
    onMobileBack: () => void;
    onChangeLineWidth: (mode: LineWidthMode) => void;
    onToggleTypewriter: () => void;
    onToggleFocus: () => void;
    onSaveClick: () => void;
    onOpenTemplateInsertion: (insert: TemplateInsertion) => void;
    onToggleMenu: () => void;
    onCloseMenu: () => void;
    onOpenRename: () => void;
    onOpenMove: () => void;
    onOpenAbout: () => void;
    onChangeThemeFromMenu: (mode: ThemeMode) => void;
    onLogout: () => void;
    onOpenCompare: () => void;
    onReloadFromDisk: () => void;
    onForceSave: () => void;
    onOpenImage: (src: string, alt: string) => void;
    onOpenMarkdownLink: (href: string, fromPath?: string) => void;
    onOpenWikiLink: (target: string) => void;
    onEditorChange: (nextContent: string) => void;
    onSaveDoc: () => void;
    onValidateLinkTarget: (sourceFilePath: string, targetFilePath: string) => Promise<boolean>;
    onImageError: (message: string) => void;
    onImageUnauthorized: () => void;
    onDocMutation: () => void;
    onStartQuickInbox: () => void;
  };
  children?: ReactNode;
}

export function MobileWorkspaceShell({
  screen,
  language,
  themeMode,
  onChangeTheme,
  blockedItems,
  onOpenBlockedFile,
  start,
  browser,
  editor,
  children,
}: MobileWorkspaceShellProps) {
  const blockedNotice = blockedItems.map((item) => (
    <div key={item.path} className="banner banner-conflict" role="alert">
      <span>
        {translate('workspace.couldNotSave')} <strong>{getBaseName(item.path)}</strong> (
        {item.blocked === 'conflict'
          ? translate('workspace.changedOnDisk')
          : translate('workspace.fileMissingFromDisk')}
        )
      </span>
      <div className="banner-actions">
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onOpenBlockedFile(item.path)}
        >
          {translate('workspace.open')}
        </button>
      </div>
    </div>
  ));

  if (screen === 'start') {
    return (
      <>
        {blockedNotice}
        <MobileStartScreen
          appearanceMenu={
            <WebAppearanceMenu themeMode={themeMode} onChangeTheme={onChangeTheme} />
          }
          recentFiles={start.recentFiles}
          pendingQueueCount={start.pendingQueueCount}
          onQuickCreate={start.onQuickCreate}
          onOpenBrowser={start.onOpenBrowser}
          onOpenFile={start.onOpenFile}
          onLogout={start.onLogout}
        />
        {children}
      </>
    );
  }

  if (screen === 'browser') {
    return (
      <>
        {blockedNotice}
        <MobileFileBrowser
          appearanceMenu={
            <WebAppearanceMenu themeMode={themeMode} onChangeTheme={onChangeTheme} />
          }
          dirs={browser.dirs}
          files={browser.files}
          initialDir={browser.initialDir}
          loading={browser.loading}
          error={browser.error}
          onBackToStart={browser.onBackToStart}
          onOpenFile={browser.onOpenFile}
          onOpenCreate={browser.onOpenCreate}
        />
        {children}
      </>
    );
  }

  const { doc, reading, missingOnDisk, editorHandleRef } = editor;

  return (
    <div className="app-shell sidebar-collapsed">
      <main className="editor-pane">
        <div className="chassis-card">
          {editor.sessionExpired && doc && (
            <div className="banner banner-auth" role="alert">
              <span>
                <strong>{translate('workspace.yourSessionHasExpired')}</strong>{' '}
                {translate('workspace.yourChangesAreStillInThe')}
              </span>
              <div className="banner-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={editor.onOpenRelogin}
                >
                  {translate('workspace.signInAgain')}
                </button>
              </div>
            </div>
          )}

          {editor.queueStorageWarning && (
            <div className="banner banner-missing" role="alert">
              <span>{editor.queueStorageWarning}</span>
            </div>
          )}

          {blockedNotice}

          {missingOnDisk && doc && (
            <div className="banner banner-missing" role="alert">
              <span>
                <strong>{translate('workspace.theFileIsNoLongerOn3')}</strong>{' '}
                {translate('workspace.movedOrDeletedOutsideFoveaChoose')}
              </span>
              <div className="banner-actions">
                {!reading && (
                  <button type="button" className="btn btn-primary" onClick={editor.onOpenSaveAs}>
                    {translate('workspace.saveAs')}
                  </button>
                )}
                <button type="button" className="btn" onClick={editor.onCloseMissingDoc}>
                  {translate('workspace.close')}
                </button>
              </div>
            </div>
          )}

          {!reading && missingOnDisk && editor.showSaveAs && doc && (
            <form className="save-as-box" onSubmit={(e) => void editor.onSaveAsSubmit(e)}>
              <label>
                {translate('workspace.folder')}
                <input
                  type="text"
                  className="text-input"
                  placeholder={translate('workspace.mainFolderPlaceholder')}
                  value={editor.saveAsDir}
                  onChange={(e) => editor.setSaveAsDir(e.target.value)}
                  style={{ marginLeft: 6 }}
                />
              </label>
              <label>
                {translate('workspace.filename')}
                <input
                  type="text"
                  className="text-input"
                  placeholder={translate('workspace.filenameExample')}
                  value={editor.saveAsName}
                  onChange={(e) => editor.setSaveAsName(e.target.value)}
                  style={{ marginLeft: 6 }}
                  autoFocus
                />
              </label>
              <button type="submit" className="btn btn-primary" disabled={editor.saving}>
                {translate('workspace.saveNewFile')}
              </button>
              <button
                type="button"
                className="btn"
                onClick={editor.onCancelSaveAs}
                disabled={editor.saving}
              >
                {translate('workspace.cancel')}
              </button>
              {editor.saveAsError && <div className="error-inline">{editor.saveAsError}</div>}
            </form>
          )}

          <EditorToolbar
            viewport="mobile"
            sidebarOpen={false}
            tabletDrawerOpen={false}
            hasDoc={Boolean(doc)}
            docPath={doc?.path ?? ''}
            docName={doc?.isDraft ? translate('workspace.newNote') : doc?.name ?? ''}
            isDraft={Boolean(doc?.isDraft)}
            fileCategory={doc?.fileCategory ?? 'markdown'}
            isReadOnly={Boolean(doc?.readOnly)}
            tooLarge={Boolean(doc?.tooLargeError || doc?.readError)}
            missingOnDisk={missingOnDisk}
            isDirty={editor.isDirty}
            saving={editor.saving}
            queuedWaiting={
              editor.isOpenDocQueued &&
              !editor.conflictActive &&
              !missingOnDisk &&
              !editor.sessionExpired
            }
            hasErrorState={editor.conflictActive || editor.sessionExpired || missingOnDisk}
            lineWidth={editor.lineWidth}
            typewriterMode={editor.typewriterMode}
            focusMode={false}
            reading={reading}
            onToggleReading={editor.canRead ? editor.onToggleReading : undefined}
            themeMode={editor.activeAppearance.mode}
            bulletThreads={editor.activeAppearance.bulletThreads}
            onToggleBulletThreads={editor.onToggleBulletThreads}
            smoothCursor={editor.activeAppearance.smoothCursor !== 'off'}
            blockCursor={editor.activeAppearance.cursorStyle === 'block'}
            menuOpen={editor.menuOpen}
            menuRef={editor.menuRef}
            isDesktopApp={false}
            hasMainFolder
            onToggleSidebar={() => {}}
            onMobileBack={editor.onMobileBack}
            onFormat={(cmd) => editorHandleRef.current?.runFormat(cmd)}
            onChangeLineWidth={editor.onChangeLineWidth}
            onToggleTypewriter={editor.onToggleTypewriter}
            onToggleFocus={editor.onToggleFocus}
            onSaveClick={editor.onSaveClick}
            onCaptureTemplatePosition={
              editor.canInsertTemplate
                ? () => {
                    editor.templateMenuInsertRef.current =
                      editorHandleRef.current?.captureTemplateInsertion() ?? null;
                  }
                : undefined
            }
            onInsertTemplate={
              editor.canInsertTemplate
                ? () => {
                    const insert =
                      editor.templateMenuInsertRef.current ??
                      editorHandleRef.current?.captureTemplateInsertion() ??
                      null;
                    editor.templateMenuInsertRef.current = null;
                    editor.onCloseMenu();
                    if (insert) editor.onOpenTemplateInsertion(insert);
                  }
                : undefined
            }
            onToggleMenu={editor.onToggleMenu}
            onOpenRename={editor.onOpenRename}
            onOpenMove={editor.onOpenMove}
            onOpenAbout={editor.onOpenAbout}
            onChangeTheme={editor.onChangeThemeFromMenu}
            onLogout={editor.onLogout}
          />

          <div className="paper-stage">
            <div ref={editor.paperCardRef} className="paper-card">
              <div ref={editor.paperCardMainRef} className="paper-card-main">
                {doc ? (
                  <>
                    {editor.conflictActive && !missingOnDisk && (
                      <div className="banner banner-conflict" role="alert">
                        <span>
                          <strong>{translate('errors.conflict')}</strong>{' '}
                          {translate('workspace.yourLocalChangesAreStillIntact')}
                        </span>
                        <div className="banner-actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={editor.onOpenCompare}
                            disabled={editor.compareLoading}
                          >
                            {editor.compareLoading
                              ? translate('workspace.loading2')
                              : translate('workspace.compareChanges')}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={editor.onReloadFromDisk}
                          >
                            {translate('workspace.reloadFromDisk')}
                          </button>
                          {!reading && (
                            <button
                              type="button"
                              className="btn btn-danger"
                              onClick={editor.onForceSave}
                            >
                              {translate('workspace.overwriteAnyway')}
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {editor.editorError && (
                      <div className="error-inline">{editor.editorError}</div>
                    )}

                    {doc.readOnly &&
                      !doc.tooLargeError &&
                      !doc.readError &&
                      (doc.fileCategory === 'log' || doc.encodingWarning) && (
                        <div className="readonly-notice-banner" role="status">
                          <WarningCircle size={15} weight="regular" aria-hidden="true" />
                          <span>
                            {doc.encodingWarning
                              ? translate('workspace.theFileCouldNotBeDecoded')
                              : translate('workspace.logFilesLogOpenInReading')}
                          </span>
                        </div>
                      )}

                    {reading && (
                      <ReadingModeView
                        key={doc.path}
                        filePath={doc.path}
                        rootKey={editor.previewRootKey}
                        knownFiles={editor.files}
                        content={doc.content}
                        lineWidth={editor.lineWidth}
                        excalidrawVersions={editor.excalidrawVersions}
                        onOpenImage={editor.onOpenImage}
                        onOpenLink={editor.onOpenMarkdownLink}
                        onOpenWikiLink={editor.onOpenWikiLink}
                      />
                    )}

                    {doc.tooLargeError || doc.readError ? (
                      <FileCard
                        fileName={doc.name}
                        filePath={doc.path}
                        size={doc.tooLargeError?.size ?? doc.size}
                        reason={
                          doc.tooLargeError
                            ? translate('workspace.theFileExceedsTheInApp', {
                                value1: formatFileSize(doc.tooLargeError.maxBytes, language) ?? '',
                              })
                            : doc.readError ?? translate('workspace.couldNotOpenTheFileIn2')
                        }
                        isError
                        primaryLabel={translate('workspace.download')}
                        primaryKind="download"
                        primaryHref={buildAssetUrl(doc.path, '', { download: true })}
                      />
                    ) : doc.fileCategory === 'excalidraw' &&
                      isExcalidrawJsonFileName(doc.path) ? (
                      <ExcalidrawPreviewViewer
                        key={`${doc.path}:${doc.docVersion}`}
                        rootKey={editor.previewRootKey}
                        filePath={doc.path}
                        fileName={doc.name}
                        size={doc.size}
                        cacheKey={doc.etag || editor.excalidrawVersions[doc.path] || doc.mtime}
                        isDesktopApp={false}
                        onDimensionsChange={editor.setImageDimensions}
                      />
                    ) : doc.fileCategory === 'image' || doc.fileCategory === 'excalidraw' ? (
                      <>
                        {doc.fileCategory === 'excalidraw' &&
                          editor.excalidrawReadOnlyReasons[doc.path] && (
                            <div className="banner excalidraw-readonly-banner" role="status">
                              <span>{editor.excalidrawReadOnlyReasons[doc.path]}</span>
                            </div>
                          )}
                        <ImageViewer
                          key={`${doc.path}:${doc.docVersion}`}
                          filePath={doc.path}
                          fileName={doc.name}
                          size={doc.size}
                          cacheKey={doc.etag || editor.excalidrawVersions[doc.path] || doc.mtime}
                          isDesktopApp={false}
                          onDimensionsChange={editor.setImageDimensions}
                        />
                      </>
                    ) : doc.fileCategory === 'pdf' ? (
                      <PdfViewer
                        key={`${doc.path}:${doc.docVersion}`}
                        filePath={doc.path}
                        fileName={doc.name}
                        size={doc.size}
                        cacheKey={doc.mtime || doc.etag}
                        finePointer={editor.finePointer}
                        isDesktopApp={false}
                      />
                    ) : (
                      <div
                        inert={reading || undefined}
                        className={reading ? 'reading-hidden-editor' : 'editor-cm-wrapper'}
                      >
                        <MarkdownEditor
                          filePath={
                            doc.isDraft
                              ? [editor.draftDir, '__draft__.md'].filter(Boolean).join('/')
                              : doc.path
                          }
                          isDraft={doc.isDraft}
                          inboxDir={editor.draftDir}
                          docVersion={doc.docVersion}
                          initialContent={doc.content}
                          mode={
                            (doc.fileCategory ?? 'markdown') === 'markdown'
                              ? 'markdown'
                              : 'plain-text'
                          }
                          readOnly={Boolean(doc.readOnly)}
                          isCodeFont={!doc.isDraft && isCodeFontTextFile(doc.name)}
                          bulletThreadsEnabled={!reading && editor.bulletThreadsEnabled}
                          bulletThreadsHover={editor.fineHover}
                          smoothCursorMode={editor.effectiveSmoothCursorMode}
                          cursorStyle={editor.effectiveCursorStyle}
                          lineWidth={editor.lineWidth}
                          focusMode={false}
                          typewriterMode={editor.typewriterMode}
                          aiPromptOpen={false}
                          desktopHelpers={false}
                          quickCommandsEnabled={false}
                          onRequestTemplateInsert={
                            editor.canInsertTemplate ? editor.onOpenTemplateInsertion : undefined
                          }
                          missingOnDisk={missingOnDisk}
                          pendingJump={editor.pendingJump}
                          onJumpHandled={() => editor.setPendingJump(null)}
                          onChange={editor.onEditorChange}
                          onSave={() => {
                            if (
                              !editor.readingRef.current &&
                              !missingOnDisk &&
                              !editor.showReloginModal &&
                              !doc.readOnly &&
                              !doc.tooLargeError &&
                              !doc.readError
                            ) {
                              editor.onSaveDoc();
                            }
                          }}
                          onStatsChange={editor.setDocStats}
                          onOpenWikiLink={editor.onOpenWikiLink}
                          onValidateLinkTarget={editor.onValidateLinkTarget}
                          onOpenImage={editor.onOpenImage}
                          onImageError={editor.onImageError}
                          onUnauthorized={editor.onImageUnauthorized}
                          onUploadAsset={uploadAsset}
                          onFocusChange={editor.setEditorFocused}
                          onQuickOverlayOpenChange={(open) => {
                            editor.quickOverlayOpenRef.current = open;
                          }}
                          onDocMutation={editor.onDocMutation}
                          excalidrawVersions={editor.excalidrawVersions}
                          rootKey={editor.previewRootKey}
                          files={editor.files}
                          zoomedDir={editor.zoomedDir}
                          rootLabel={editor.rootFolderLabel}
                          editorHandleRef={editorHandleRef}
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <div className="editor-placeholder">
                    <FoveaLogo />
                    <strong>{translate('workspace.noFileOpen')}</strong>
                    <span>{translate('workspace.chooseAMarkdownFileInThe')}</span>
                    <div style={{ marginTop: 8, display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={editor.onStartQuickInbox}
                      >
                        {translate('workspace.createNew')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {!reading &&
          doc &&
          (doc.fileCategory ?? 'markdown') === 'markdown' &&
          !doc.readOnly &&
          !doc.tooLargeError &&
          !doc.readError && (
            <MobileFormatBar
              visible={editor.editorFocused}
              onFormat={(cmd) => editorHandleRef.current?.runFormat(cmd)}
              onIndent={(dir) => editorHandleRef.current?.indentList(dir)}
              onUndo={() => editorHandleRef.current?.undo()}
              onDismissKeyboard={() => editorHandleRef.current?.blur()}
            />
          )}
      </main>

      {children}
    </div>
  );
}
