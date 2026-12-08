import { ReadingModeButton } from './ReadingModeView';
import { translate } from '../i18n/translations';
import { LanguageSelect } from '../i18n/LanguageSelect';
import {
  AlignCenterVertical,
  ArrowSquareOut,
  Check,
  CheckCircle,
  CheckSquare,
  CloudSlash,
  Code,
  CornersOut,
  CursorText,
  DotsThree,
  FolderOpen,
  Folders,
  GearSix,
  ListBullets,
  ListNumbers,
  MagnifyingGlass,
  Monitor,
  Moon,
  PencilSimple,
  Quotes,
  ScribbleLoop,
  Shapes,
  SidebarSimple,
  SignOut,
  Sun,
  Trash,
} from '@phosphor-icons/react';
import { useId, type RefObject } from 'react';
import type { FileCategory } from '../lib/file-types';
import type { FormatCommand } from '../lib/markdown-format';
import { getBaseName, getParentDir, LineWidthMode, ThemeMode } from '../lib/storage';

interface EditorToolbarProps {
  viewport: 'mobile' | 'tablet' | 'desktop';
  sidebarOpen: boolean;
  tabletDrawerOpen: boolean;
  hasDoc: boolean;
  docPath: string;
  docName: string;
  isDraft: boolean;
  fileCategory?: FileCategory;
  isReadOnly?: boolean;
  tooLarge?: boolean;
  missingOnDisk: boolean;
  isDirty: boolean;
  saving: boolean;
  queuedWaiting: boolean;
  hasErrorState: boolean;
  lineWidth: LineWidthMode;
  typewriterMode: boolean;
  focusMode: boolean;
  reading: boolean;
  onToggleReading?: () => void;
  themeMode: ThemeMode;
  bulletThreads?: boolean;
  onToggleBulletThreads?: () => void;
  smoothCursor?: boolean;
  onToggleSmoothCursor?: () => void;
  blockCursor?: boolean;
  onToggleBlockCursor?: () => void;
  menuOpen: boolean;
  menuRef: RefObject<HTMLDivElement | null>;
  isDesktopApp?: boolean;
  hasMainFolder?: boolean;
  onToggleSidebar: () => void;
  onMobileBack: () => void;
  onFormat: (cmd: FormatCommand) => void;
  onInsertNewSketch?: () => void;
  onInsertExistingSketch?: () => void;
  onChangeLineWidth: (mode: LineWidthMode) => void;
  onToggleTypewriter: () => void;
  onToggleFocus: () => void;
  onSaveClick: () => void;
  onCaptureTemplatePosition?: () => void;
  onInsertTemplate?: () => void;
  onToggleMenu: () => void;
  onOpenRename: () => void;
  onOpenMove: () => void;
  onOpenInDefaultApp?: () => void;
  onRevealInFinder?: () => void;
  onTrashFile?: () => void;
  onOpenTrash?: () => void;
  onPickMainFolder?: () => void;
  onOpenDesktopSettings?: () => void;
  onOpenAbout?: () => void;
  onChangeTheme: (mode: ThemeMode) => void;
  onLogout: () => void;
}

export function EditorToolbar({
  viewport,
  sidebarOpen,
  tabletDrawerOpen,
  hasDoc,
  docPath,
  docName,
  isDraft,
  fileCategory = 'markdown',
  isReadOnly = false,
  tooLarge = false,
  missingOnDisk,
  isDirty,
  saving,
  queuedWaiting,
  hasErrorState,
  lineWidth,
  typewriterMode,
  focusMode,
  reading,
  onToggleReading,
  themeMode,
  bulletThreads = true,
  onToggleBulletThreads,
  smoothCursor = true,
  onToggleSmoothCursor,
  blockCursor = false,
  onToggleBlockCursor,
  menuOpen,
  menuRef,
  isDesktopApp = false,
  hasMainFolder = true,
  onToggleSidebar,
  onMobileBack,
  onFormat,
  onInsertNewSketch,
  onInsertExistingSketch,
  onChangeLineWidth,
  onToggleTypewriter,
  onToggleFocus,
  onSaveClick,
  onCaptureTemplatePosition,
  onInsertTemplate,
  onToggleMenu,
  onOpenRename,
  onOpenMove,
  onOpenInDefaultApp,
  onRevealInFinder,
  onTrashFile,
  onOpenTrash,
  onPickMainFolder,
  onOpenDesktopSettings,
  onOpenAbout,
  onChangeTheme,
  onLogout,
}: EditorToolbarProps) {
  const versionId = useId();
  const parentDir = docPath ? getParentDir(docPath) : '';
  const baseName = docPath ? getBaseName(docPath) : docName;

  const isUnsavedVisual = isDirty || hasErrorState;
  const saveButtonState = saving
    ? 'saving'
    : queuedWaiting
      ? 'queued'
      : isUnsavedVisual
        ? 'unsaved'
        : 'saved';

  const saveTitle = saving
    ? translate('comparison.saving')
    : queuedWaiting
      ? translate('toolbar.waitingForAConnectionClickTo')
      : isUnsavedVisual
        ? translate('toolbar.unsavedChangesClickToSaveNow')
        : translate('toolbar.allChangesSaved');

  const preventBlur = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  return (
    <header className="editor-toolbar sm-chrome">
      {/* Vänster: Panel-toggle + diskret brödsmula */}
      <div className="toolbar-left">
        {viewport === 'mobile' ? (
          <button type="button" className="btn" onClick={onMobileBack}>
            {translate('toolbar.files')}
          </button>
        ) : (
          <button
            type="button"
            className={`sm-icon-btn ${
              (viewport === 'desktop' ? sidebarOpen : tabletDrawerOpen) ? 'active' : ''
            }`}
            onClick={onToggleSidebar}
            title={translate('toolbar.toggleFileSidebarB')}
            aria-label={translate('toolbar.toggleFileSidebar')}
            aria-pressed={viewport === 'desktop' ? sidebarOpen : tabletDrawerOpen}
          >
            <SidebarSimple
              size={16}
              weight={
                (viewport === 'desktop' ? sidebarOpen : tabletDrawerOpen) ? 'duotone' : 'regular'
              }
            />
          </button>
        )}

        <div className="file-breadcrumb" title={hasDoc ? docPath || docName : undefined}>
          {!hasDoc ? null : isDraft ? (
            <span className="file-breadcrumb-name">{translate('workspace.newNote')}</span>
          ) : (
            <>
              {parentDir && viewport !== 'mobile' && (
                <span className="file-breadcrumb-dir">
                  {parentDir.split('/').join(' / ')} /
                </span>
              )}
              <span className="file-breadcrumb-name">{baseName}</span>
            </>
          )}
        </div>
      </div>

      {/* Mitten: Visuella grundformat (dator & liggande surfplatta; enbart för redigerbar Markdown) */}
      {hasDoc && viewport === 'desktop' && fileCategory === 'markdown' && !isReadOnly && !reading && (
        <div className="toolbar-center" role="toolbar" aria-label={translate('toolbar.textFormatting')}>
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-bold"
            title={translate('toolbar.boldSyntax')}
            aria-label={translate('toolbar.bold')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('bold')}
          >
            B
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-italic"
            title={translate('toolbar.italicSyntax')}
            aria-label={translate('toolbar.italic')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('italic')}
          >
            {translate('toolbar.italicSymbol')}
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-underline"
            title={translate('toolbar.underlineSyntax')}
            aria-label={translate('toolbar.underline')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('underline')}
          >
            U
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-strike"
            title={translate('toolbar.strikeSyntax')}
            aria-label={translate('toolbar.strikethrough')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('strikethrough')}
          >
            S
          </button>

          <span className="toolbar-divider" aria-hidden="true" />

          <button
            type="button"
            className="sm-icon-btn fmt-heading-btn"
            title={translate('toolbar.heading1')}
            aria-label={translate('toolbar.heading1')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('h1')}
          >
            H1
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-heading-btn"
            title={translate('toolbar.heading2')}
            aria-label={translate('toolbar.heading2')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('h2')}
          >
            H2
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-heading-btn"
            title={translate('toolbar.heading3')}
            aria-label={translate('toolbar.heading3')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('h3')}
          >
            H3
          </button>

          <span className="toolbar-divider" aria-hidden="true" />

          <button
            type="button"
            className="sm-icon-btn"
            title={translate('toolbar.bulletedList')}
            aria-label={translate('toolbar.bulletedList')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('bullet')}
          >
            <ListBullets size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title={translate('toolbar.numberedList')}
            aria-label={translate('toolbar.numberedList')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('ordered')}
          >
            <ListNumbers size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title={translate('toolbar.checkbox')}
            aria-label={translate('toolbar.checkbox')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('checkbox')}
          >
            <CheckSquare size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title={translate('toolbar.quote')}
            aria-label={translate('toolbar.quote')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('quote')}
          >
            <Quotes size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title={translate('toolbar.code')}
            aria-label={translate('toolbar.code')}
            onMouseDown={preventBlur}
            onClick={() => onFormat('code')}
          >
            <Code size={16} weight="regular" />
          </button>

          {(onInsertNewSketch || onInsertExistingSketch) && (
            <>
              <span className="toolbar-divider" aria-hidden="true" />
              {onInsertNewSketch && (
                <button
                  type="button"
                  className="sm-icon-btn"
                  title={translate('toolbar.insertNewSketch')}
                  aria-label={translate('toolbar.insertNewSketch')}
                  onMouseDown={preventBlur}
                  onClick={onInsertNewSketch}
                >
                  <ScribbleLoop size={16} weight="regular" />
                </button>
              )}
              {onInsertExistingSketch && (
                <button
                  type="button"
                  className="sm-icon-btn"
                  title={translate('toolbar.insertExistingSketch')}
                  aria-label={translate('toolbar.insertExistingSketch')}
                  onMouseDown={preventBlur}
                  onClick={onInsertExistingSketch}
                >
                  <Shapes size={16} weight="regular" />
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Höger: Radbredd, Skrivmaskin, Fokusläge, Sparstatus-knapp, ⋯-meny */}
      <div className="toolbar-right">
        {hasDoc &&
          viewport === 'desktop' &&
          !tooLarge &&
          (fileCategory === 'markdown' || fileCategory === 'text' || fileCategory === 'log') && (
          <>
            <div
              className="width-segmented"
              role="group"
              aria-label={translate('toolbar.lineWidth')}
              title={translate('toolbar.widthOptions')}
            >
              {(
                [
                  ['narrow', translate('toolbar.narrow')],
                  ['normal', translate('toolbar.normal')],
                  ['wide', translate('toolbar.wide')],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={`width-seg-btn ${lineWidth === mode ? 'active' : ''}`}
                  aria-pressed={lineWidth === mode}
                  onMouseDown={preventBlur}
                  onClick={() => onChangeLineWidth(mode)}
                >
                  {label}
                </button>
              ))}
            </div>

            {!reading && <button
              type="button"
              className={`sm-icon-btn ${typewriterMode ? 'active' : ''}`}
              title={translate('toolbar.typewriterScrolling')}
              aria-label={translate('toolbar.typewriterScrolling')}
              aria-pressed={typewriterMode}
              onMouseDown={preventBlur}
              onClick={onToggleTypewriter}
            >
              <AlignCenterVertical size={16} weight={typewriterMode ? 'duotone' : 'regular'} />
            </button>}

            <button
              type="button"
              className={`sm-icon-btn ${focusMode ? 'active' : ''}`}
              title={translate('toolbar.focusModeEscToExit')}
              aria-label={translate('settings.focusMode')}
              aria-pressed={focusMode}
              onMouseDown={preventBlur}
              onClick={onToggleFocus}
            >
              <CornersOut size={16} weight={focusMode ? 'duotone' : 'regular'} />
            </button>
          </>
        )}

        {onToggleReading && <ReadingModeButton active={reading} onToggle={onToggleReading} />}

        {hasDoc &&
          !reading &&
          !isReadOnly &&
          !tooLarge &&
          (fileCategory === 'markdown' || fileCategory === 'text') && (
          <button
            type="button"
            className={`save-dot-btn save-dot-${saveButtonState}`}
            title={saveTitle}
            aria-label={saveTitle}
            disabled={saving || missingOnDisk}
            onClick={onSaveClick}
          >
            {queuedWaiting && !saving ? (
              <CloudSlash size={15} weight="regular" />
            ) : saveButtonState === 'unsaved' ? (
              <Check size={14} weight="bold" />
            ) : (
              <CheckCircle size={17} weight="duotone" />
            )}
          </button>
        )}

        <div className="menu-wrapper" ref={menuRef}>
          <button
            type="button"
            className="sm-icon-btn"
            title={
              isDesktopApp
                ? translate('toolbar.moreOptionsMainFolderSettingsLight')
                : translate('toolbar.moreOptionsRenameMoveLightDark')
            }
            aria-label={translate('toolbar.moreOptions')}
            aria-expanded={menuOpen}
            onPointerDown={(event) => {
              if (!menuOpen && event.button === 0) onCaptureTemplatePosition?.();
            }}
            onClick={(event) => {
              if (!menuOpen && event.detail === 0) onCaptureTemplatePosition?.();
              onToggleMenu();
            }}
          >
            <DotsThree size={18} weight="bold" />
          </button>

          {menuOpen && (
            <div className="dropdown-menu" role="menu" aria-describedby={versionId}>
              {onInsertTemplate && (
                <button type="button" role="menuitem" className="dropdown-item dropdown-item-row"
                  onClick={onInsertTemplate}>
                  {translate('templates.insert')}
                </button>
              )}
              {hasDoc && !isDraft && !missingOnDisk && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="dropdown-item dropdown-item-row"
                    onClick={onOpenRename}
                  >
                    <span className="dropdown-item-left">
                      <PencilSimple size={15} weight="regular" />
                      <span>{translate('desktopSidebar.rename')}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="dropdown-item dropdown-item-row"
                    onClick={onOpenMove}
                  >
                    <span className="dropdown-item-left">
                      <Folders size={15} weight="regular" />
                      <span>{translate('desktopSidebar.moveToFolder')}</span>
                    </span>
                  </button>
                  {isDesktopApp && onOpenInDefaultApp && (
                    <button
                      type="button"
                      role="menuitem"
                      className="dropdown-item dropdown-item-row"
                      onClick={onOpenInDefaultApp}
                    >
                      <span className="dropdown-item-left">
                        <ArrowSquareOut size={15} weight="regular" />
                        <span>{translate('workspace.openInDefaultApp')}</span>
                      </span>
                    </button>
                  )}
                  {isDesktopApp && onRevealInFinder && (
                    <button
                      type="button"
                      role="menuitem"
                      className="dropdown-item dropdown-item-row"
                      onClick={onRevealInFinder}
                    >
                      <span className="dropdown-item-left">
                        <MagnifyingGlass size={15} weight="regular" />
                        <span>{translate('desktopSidebar.revealInFinder')}</span>
                      </span>
                    </button>
                  )}
                  {viewport === 'desktop' && onTrashFile && (
                    <button
                      type="button"
                      role="menuitem"
                      className="dropdown-item dropdown-item-row dropdown-item-danger"
                      onClick={onTrashFile}
                    >
                      <span className="dropdown-item-left">
                        <Trash size={15} weight="regular" />
                        <span>{translate('desktopSidebar.moveToTrash')}</span>
                      </span>
                    </button>
                  )}
                  <div className="dropdown-separator" />
                </>
              )}

              {isDesktopApp && onPickMainFolder && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="dropdown-item dropdown-item-row"
                    onClick={onPickMainFolder}
                  >
                    <span className="dropdown-item-left">
                      <FolderOpen size={15} weight="regular" />
                      <span>{hasMainFolder ? translate('toolbar.changeMainFolder') : translate('workspace.chooseMainFolder')}</span>
                    </span>
                  </button>
                  {onOpenDesktopSettings && (
                    <button
                      type="button"
                      role="menuitem"
                      className="dropdown-item dropdown-item-row"
                      onClick={onOpenDesktopSettings}
                    >
                      <span className="dropdown-item-left">
                        <GearSix size={15} weight="regular" />
                        <span>{translate('toolbar.settings')}</span>
                      </span>
                    </button>
                  )}
                  <div className="dropdown-separator" />
                </>
              )}

              {viewport === 'desktop' && onOpenTrash && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="dropdown-item dropdown-item-row"
                    disabled={isDesktopApp && !hasMainFolder}
                    onClick={onOpenTrash}
                  >
                    <span className="dropdown-item-left">
                      <Trash size={15} weight="regular" />
                      <span>{translate('toolbar.openTrash')}</span>
                    </span>
                  </button>
                  <div className="dropdown-separator" />
                </>
              )}

              <div className="dropdown-section-label">{translate('settings.lightDark')}</div>
              {(
                [
                  ['system', translate('settings.system'), Monitor],
                  ['light', translate('settings.light'), Sun],
                  ['dark', translate('settings.dark'), Moon],
                ] as const
              ).map(([mode, label, Icon]) => (
                <button
                  key={mode}
                  type="button"
                  role="menuitemradio"
                  aria-checked={themeMode === mode}
                  className={`dropdown-item dropdown-item-row ${
                    themeMode === mode ? 'active' : ''
                  }`}
                  onClick={() => onChangeTheme(mode)}
                >
                  <span className="dropdown-item-left">
                    <Icon size={15} weight={themeMode === mode ? 'duotone' : 'regular'} />
                    <span>{label}</span>
                  </span>
                  {themeMode === mode && <Check size={14} weight="bold" />}
                </button>
              ))}

              {!isDesktopApp && onToggleBulletThreads && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={bulletThreads}
                  className={`dropdown-item dropdown-item-row ${bulletThreads ? 'active' : ''}`}
                  onClick={onToggleBulletThreads}
                >
                  <span className="dropdown-item-left">
                    <ListBullets size={15} weight={bulletThreads ? 'duotone' : 'regular'} />
                    <span>{translate('settings.bulletThreads')}</span>
                  </span>
                  {bulletThreads && <Check size={14} weight="bold" />}
                </button>
              )}

              {!isDesktopApp && onToggleSmoothCursor && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={smoothCursor}
                  className={`dropdown-item dropdown-item-row ${smoothCursor ? 'active' : ''}`}
                  onClick={onToggleSmoothCursor}
                >
                  <span className="dropdown-item-left">
                    <CursorText size={15} weight={smoothCursor ? 'duotone' : 'regular'} />
                    <span>{translate('settings.smoothCursor')}</span>
                  </span>
                  {smoothCursor && <Check size={14} weight="bold" />}
                </button>
              )}

              {!isDesktopApp && onToggleBlockCursor && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={blockCursor}
                  className={`dropdown-item dropdown-item-row ${blockCursor ? 'active' : ''}`}
                  onClick={onToggleBlockCursor}
                >
                  <span className="dropdown-item-left">
                    <CursorText size={15} weight={blockCursor ? 'fill' : 'regular'} />
                    <span>{translate('settings.blockCursor')}</span>
                  </span>
                  {blockCursor && <Check size={14} weight="bold" />}
                </button>
              )}

              {!isDesktopApp && (
                <>
                  <div className="dropdown-separator" />
                  <div className="dropdown-section-label">
                    <LanguageSelect />
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    className="dropdown-item dropdown-item-row"
                    onClick={onLogout}
                  >
                    <span className="dropdown-item-left">
                      <SignOut size={15} weight="regular" />
                      <span>{translate('toolbar.signOut')}</span>
                    </span>
                  </button>
                </>
              )}

              <div className="dropdown-separator" role="separator" />
              <button
                type="button"
                id={versionId}
                role="menuitem"
                className="dropdown-item dropdown-version"
                onClick={() => onOpenAbout?.()}
              >
                {translate('toolbar.version')} {__APP_VERSION__}
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
