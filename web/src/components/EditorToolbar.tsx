import {
  AlignCenterVertical,
  ArrowSquareOut,
  Check,
  CheckCircle,
  CheckSquare,
  CloudSlash,
  Code,
  CornersOut,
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
import type { RefObject } from 'react';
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
  themeMode: ThemeMode;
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
  onToggleMenu: () => void;
  onOpenRename: () => void;
  onOpenMove: () => void;
  onOpenInDefaultApp?: () => void;
  onRevealInFinder?: () => void;
  onTrashFile?: () => void;
  onOpenTrash?: () => void;
  onPickMainFolder?: () => void;
  onOpenDesktopSettings?: () => void;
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
  themeMode,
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
  onToggleMenu,
  onOpenRename,
  onOpenMove,
  onOpenInDefaultApp,
  onRevealInFinder,
  onTrashFile,
  onOpenTrash,
  onPickMainFolder,
  onOpenDesktopSettings,
  onChangeTheme,
  onLogout,
}: EditorToolbarProps) {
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
    ? 'Sparar…'
    : queuedWaiting
      ? 'Väntar på anslutning — klicka för att försöka igen'
      : isUnsavedVisual
        ? 'Osparade ändringar — klicka för att spara nu (⌘S)'
        : 'Allt är sparat';

  const preventBlur = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  return (
    <header className="editor-toolbar sm-chrome">
      {/* Vänster: Panel-toggle + diskret brödsmula */}
      <div className="toolbar-left">
        {viewport === 'mobile' ? (
          <button type="button" className="btn" onClick={onMobileBack}>
            ← Filer
          </button>
        ) : (
          <button
            type="button"
            className={`sm-icon-btn ${
              (viewport === 'desktop' ? sidebarOpen : tabletDrawerOpen) ? 'active' : ''
            }`}
            onClick={onToggleSidebar}
            title="Visa/dölj filpanel (⌘B)"
            aria-label="Visa eller dölj filpanel"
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

        <div className="file-breadcrumb" title={hasDoc ? docPath || docName : 'simp-md'}>
          {!hasDoc ? (
            <span className="file-breadcrumb-name">simp-md</span>
          ) : isDraft ? (
            <span className="file-breadcrumb-name">Ny anteckning</span>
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
      {hasDoc && viewport === 'desktop' && fileCategory === 'markdown' && !isReadOnly && (
        <div className="toolbar-center" role="toolbar" aria-label="Textformatering">
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-bold"
            title="Fetstil (**text**)"
            aria-label="Fetstil"
            onMouseDown={preventBlur}
            onClick={() => onFormat('bold')}
          >
            B
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-italic"
            title="Kursiv (*text*)"
            aria-label="Kursiv"
            onMouseDown={preventBlur}
            onClick={() => onFormat('italic')}
          >
            I
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-underline"
            title="Understruken (<u>text</u>)"
            aria-label="Understruken"
            onMouseDown={preventBlur}
            onClick={() => onFormat('underline')}
          >
            U
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-text-btn fmt-strike"
            title="Genomstruken (~~text~~)"
            aria-label="Genomstruken"
            onMouseDown={preventBlur}
            onClick={() => onFormat('strikethrough')}
          >
            S
          </button>

          <span className="toolbar-divider" aria-hidden="true" />

          <button
            type="button"
            className="sm-icon-btn fmt-heading-btn"
            title="Rubrik 1"
            aria-label="Rubrik 1"
            onMouseDown={preventBlur}
            onClick={() => onFormat('h1')}
          >
            H1
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-heading-btn"
            title="Rubrik 2"
            aria-label="Rubrik 2"
            onMouseDown={preventBlur}
            onClick={() => onFormat('h2')}
          >
            H2
          </button>
          <button
            type="button"
            className="sm-icon-btn fmt-heading-btn"
            title="Rubrik 3"
            aria-label="Rubrik 3"
            onMouseDown={preventBlur}
            onClick={() => onFormat('h3')}
          >
            H3
          </button>

          <span className="toolbar-divider" aria-hidden="true" />

          <button
            type="button"
            className="sm-icon-btn"
            title="Punktlista"
            aria-label="Punktlista"
            onMouseDown={preventBlur}
            onClick={() => onFormat('bullet')}
          >
            <ListBullets size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title="Numrerad lista"
            aria-label="Numrerad lista"
            onMouseDown={preventBlur}
            onClick={() => onFormat('ordered')}
          >
            <ListNumbers size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title="Bockruta"
            aria-label="Bockruta"
            onMouseDown={preventBlur}
            onClick={() => onFormat('checkbox')}
          >
            <CheckSquare size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title="Citat"
            aria-label="Citat"
            onMouseDown={preventBlur}
            onClick={() => onFormat('quote')}
          >
            <Quotes size={16} weight="regular" />
          </button>
          <button
            type="button"
            className="sm-icon-btn"
            title="Kod"
            aria-label="Kod"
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
                  title="Infoga ny skiss"
                  aria-label="Infoga ny skiss"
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
                  title="Infoga befintlig skiss"
                  aria-label="Infoga befintlig skiss"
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
              aria-label="Radbredd"
              title="Radbredd: Smalt / Normalt / Brett (80 %)"
            >
              {(
                [
                  ['narrow', 'Smalt'],
                  ['normal', 'Normalt'],
                  ['wide', 'Brett'],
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

            <button
              type="button"
              className={`sm-icon-btn ${typewriterMode ? 'active' : ''}`}
              title="Skrivmaskinsrullning"
              aria-label="Skrivmaskinsrullning"
              aria-pressed={typewriterMode}
              onMouseDown={preventBlur}
              onClick={onToggleTypewriter}
            >
              <AlignCenterVertical size={16} weight={typewriterMode ? 'duotone' : 'regular'} />
            </button>

            <button
              type="button"
              className={`sm-icon-btn ${focusMode ? 'active' : ''}`}
              title="Fokusläge (Esc för att avsluta)"
              aria-label="Fokusläge"
              aria-pressed={focusMode}
              onMouseDown={preventBlur}
              onClick={onToggleFocus}
            >
              <CornersOut size={16} weight={focusMode ? 'duotone' : 'regular'} />
            </button>
          </>
        )}

        {hasDoc &&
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
                ? 'Fler val (Huvudmapp, Inställningar, Ljust/mörkt)'
                : 'Fler val (Döp om, Flytta, Ljust/mörkt, Logga ut)'
            }
            aria-label="Fler val"
            aria-expanded={menuOpen}
            onClick={onToggleMenu}
          >
            <DotsThree size={18} weight="bold" />
          </button>

          {menuOpen && (
            <div className="dropdown-menu" role="menu">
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
                      <span>Döp om…</span>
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
                      <span>Flytta till mapp…</span>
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
                        <span>Öppna i standardapp</span>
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
                        <span>Visa i Finder</span>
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
                        <span>Flytta till papperskorg</span>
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
                      <span>{hasMainFolder ? 'Byt huvudmapp…' : 'Välj huvudmapp…'}</span>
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
                        <span>Inställningar…</span>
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
                      <span>Öppna papperskorg</span>
                    </span>
                  </button>
                  <div className="dropdown-separator" />
                </>
              )}

              <div className="dropdown-section-label">Ljust/mörkt</div>
              {(
                [
                  ['system', 'System', Monitor],
                  ['light', 'Ljust', Sun],
                  ['dark', 'Mörkt', Moon],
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

              {!isDesktopApp && (
                <>
                  <div className="dropdown-separator" />
                  <button
                    type="button"
                    role="menuitem"
                    className="dropdown-item dropdown-item-row"
                    onClick={onLogout}
                  >
                    <span className="dropdown-item-left">
                      <SignOut size={15} weight="regular" />
                      <span>Logga ut</span>
                    </span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
