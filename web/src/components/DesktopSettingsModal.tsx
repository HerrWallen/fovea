import { translate, translateError, type TranslationKey } from '../i18n/translations';
import { useI18n } from '../i18n';
import { LanguageSelect } from '../i18n/LanguageSelect';
import { FormEvent, KeyboardEvent as ReactKeyboardEvent, useEffect, useRef, useState } from 'react';
import {
  Brain,
  Check,
  FolderOpen,
  GearSix,
  Monitor,
  Moon,
  Palette,
  SlidersHorizontal,
  Sun,
  X,
} from '@phosphor-icons/react';
import {
  AI_PROVIDER_IDS,
  AI_PROVIDER_PRESETS,
  type AiProviderId,
} from '../lib/ai';
import type {
  ChatGptAccountAction,
  DesktopAiConfigResponse,
  DesktopSettings,
  UpdateAiProviderInput,
  UpdateAiSettingsInput,
  UpdateDesktopSettingsInput,
} from '../lib/desktop';
import { PALETTES, normalizePaletteId, type PaletteId } from '../lib/palettes';
import type { CursorStyle, SmoothCursorMode } from '../editor/smoothCursor';
import type { ThemeMode } from '../lib/storage';
import { SidePanel } from './SidePanel';

export interface AppearanceSettings {
  mode: ThemeMode;
  paletteId: PaletteId;
  bulletThreads: boolean;
  smoothCursor: SmoothCursorMode;
  cursorStyle: CursorStyle;
}

type SettingsTabId = 'general' | 'appearance' | 'ai';

interface AiProviderDraft {
  enabled: boolean;
  apiKey: string;
  clearApiKey: boolean;
  baseUrl: string;
  customModel: string;
}

type AiDraftMap = Record<AiProviderId, AiProviderDraft>;

function buildInitialAiDraft(aiConfig: DesktopAiConfigResponse | null): AiDraftMap {
  const result = {} as AiDraftMap;
  for (const id of AI_PROVIDER_IDS) {
    const preset = AI_PROVIDER_PRESETS[id];
    const existing = aiConfig?.providers.find((p) => p.id === id);
    result[id] = {
      enabled: existing ? existing.configured || !existing.requiresApiKey : true,
      apiKey: '',
      clearApiKey: false,
      baseUrl: existing?.baseUrl ?? (preset.requiresApiKey ? preset.defaultBaseUrl : ''),
      customModel: existing?.customModel ?? '',
    };
  }
  return result;
}

interface DesktopSettingsModalProps {
  open: boolean;
  skipExitAnimation?: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  settings: DesktopSettings;
  aiConfig: DesktopAiConfigResponse | null;
  onChatGptAccountAction: (action: ChatGptAccountAction) => Promise<void>;
  committedAppearance: AppearanceSettings;
  systemDark: boolean;
  busy: boolean;
  error: string | null;
  onPickMainFolder: () => Promise<void>;
  onPreviewAppearance: (draft: AppearanceSettings) => void;
  onSaveSettings: (
    generalInput: UpdateDesktopSettingsInput,
    aiInput: UpdateAiSettingsInput | null,
  ) => Promise<void>;
  onClose: () => void;
}

const THEME_OPTIONS: readonly { mode: ThemeMode; label: TranslationKey; Icon: typeof Monitor }[] = [
  { mode: 'system', label: 'settings.system', Icon: Monitor },
  { mode: 'light', label: 'settings.light', Icon: Sun },
  { mode: 'dark', label: 'settings.dark', Icon: Moon },
];

const SMOOTH_CURSOR_OPTIONS: readonly { mode: SmoothCursorMode; label: TranslationKey }[] = [
  { mode: 'off', label: 'settings.off' },
  { mode: 'fast', label: 'settings.smoothCursorFast' },
  { mode: 'normal', label: 'settings.smoothCursorNormal' },
  { mode: 'smooth', label: 'settings.smoothCursorSmooth' },
];

const CURSOR_STYLE_OPTIONS: readonly { style: CursorStyle; label: TranslationKey }[] = [
  { style: 'line', label: 'settings.cursorStyleLine' },
  { style: 'block', label: 'settings.cursorStyleBlock' },
];

export function DesktopSettingsModal({
  open,
  skipExitAnimation,
  anchorRef,
  ...bodyProps
}: DesktopSettingsModalProps) {
  useI18n();

  return (
    <SidePanel
      open={open}
      skipExitAnimation={skipExitAnimation}
      anchorRef={anchorRef}
      onClose={bodyProps.onClose}
      canClose={!bodyProps.busy}
      ariaLabel={translate('settings.localSettings')}
      className="desktop-settings-panel"
    >
      <DesktopSettingsModalBody {...bodyProps} />
    </SidePanel>
  );
}

type DesktopSettingsModalBodyProps = Omit<
  DesktopSettingsModalProps,
  'open' | 'skipExitAnimation' | 'anchorRef'
>;

function DesktopSettingsModalBody({
  settings,
  aiConfig,
  onChatGptAccountAction,
  committedAppearance,
  systemDark,
  busy,
  error,
  onPickMainFolder,
  onPreviewAppearance,
  onSaveSettings,
  onClose,
}: DesktopSettingsModalBodyProps) {
  const { languageError, t } = useI18n();
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [inboxDir, setInboxDir] = useState(settings.inboxDir);
  const [assetsDir, setAssetsDir] = useState(settings.assetsDir);
  const [templatesDir, setTemplatesDir] = useState(settings.templatesDir);
  const [focusWithTypewriter, setFocusWithTypewriter] = useState(settings.focusWithTypewriter);
  const [excalidrawOpenMode, setExcalidrawOpenMode] = useState<'modal' | 'tab'>(
    settings.excalidrawOpenMode ?? 'modal',
  );
  const [draftMode, setDraftMode] = useState<ThemeMode>(committedAppearance.mode);
  const [draftPaletteId, setDraftPaletteId] = useState<PaletteId>(
    normalizePaletteId(committedAppearance.paletteId),
  );
  const [draftBulletThreads, setDraftBulletThreads] = useState(committedAppearance.bulletThreads);
  const [draftSmoothCursor, setDraftSmoothCursor] = useState<SmoothCursorMode>(
    committedAppearance.smoothCursor,
  );
  const [draftCursorStyle, setDraftCursorStyle] = useState<CursorStyle>(
    committedAppearance.cursorStyle,
  );
  const [cursorPreviewToggle, setCursorPreviewToggle] = useState(false);
  const [aiDraft, setAiDraft] = useState<AiDraftMap>(() => buildInitialAiDraft(aiConfig));

  const chatGpt = aiConfig?.providers.find((provider) => provider.id === 'chatgpt');
  const [chatGptModel, setChatGptModel] = useState(chatGpt?.customModel ?? '');
  const [chatGptAction, setChatGptAction] = useState<ChatGptAccountAction | null>(null);
  const [chatGptError, setChatGptError] = useState<string | null>(null);
  const accountOperation = useRef<{ action: ChatGptAccountAction } | null>(null);

  useEffect(() => () => {
    const operation = accountOperation.current;
    accountOperation.current = null;
    if (operation?.action === 'start') {
      void onChatGptAccountAction('cancel').catch(() => {});
    }
  }, [onChatGptAccountAction]);

  const handleChatGptAction = async (action: ChatGptAccountAction) => {
    const previous = accountOperation.current;
    if (previous && !(previous.action === 'start' && action === 'cancel')) return;
    const operation = { action };
    accountOperation.current = operation;
    setChatGptAction(action);
    setChatGptError(null);
    try {
      await onChatGptAccountAction(action);
    } catch (error) {
      if (accountOperation.current === operation) {
        setChatGptError(
          translateError(error, translate('settings.couldNotUpdateChatgptTryAgain')),
        );
      }
    } finally {
      if (accountOperation.current === operation) {
        accountOperation.current = null;
        setChatGptAction(null);
      }
    }
  };

  const inboxTouchedRef = useRef(false);
  const assetsTouchedRef = useRef(false);
  const prevMainFolderRef = useRef(settings.mainFolder);

  const generalTabRef = useRef<HTMLButtonElement | null>(null);
  const appearanceTabRef = useRef<HTMLButtonElement | null>(null);
  const aiTabRef = useRef<HTMLButtonElement | null>(null);
  const withoutTypewriterBtnRef = useRef<HTMLButtonElement | null>(null);
  const withTypewriterBtnRef = useRef<HTMLButtonElement | null>(null);
  const modeBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const smoothCursorBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const cursorStyleBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const paletteCardRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Sync folder fields only when mainFolder actually changes via "Byt mapp…"
  useEffect(() => {
    if (prevMainFolderRef.current !== settings.mainFolder) {
      prevMainFolderRef.current = settings.mainFolder;
      if (!inboxTouchedRef.current) {
        setInboxDir(settings.inboxDir);
      }
      if (!assetsTouchedRef.current) {
        setAssetsDir(settings.assetsDir);
      }
    }
  }, [settings.mainFolder, settings.inboxDir, settings.assetsDir]);

  useEffect(() => {
    generalTabRef.current?.focus();
  }, []);

  const updateAppearanceDraft = (nextMode: ThemeMode, nextPaletteId: PaletteId) => {
    setDraftMode(nextMode);
    setDraftPaletteId(nextPaletteId);
    onPreviewAppearance({
      mode: nextMode,
      paletteId: nextPaletteId,
      bulletThreads: draftBulletThreads,
      smoothCursor: draftSmoothCursor,
      cursorStyle: draftCursorStyle,
    });
  };

  const toggleBulletThreads = () => {
    const next = !draftBulletThreads;
    setDraftBulletThreads(next);
    onPreviewAppearance({
      mode: draftMode,
      paletteId: draftPaletteId,
      bulletThreads: next,
      smoothCursor: draftSmoothCursor,
      cursorStyle: draftCursorStyle,
    });
  };

  const updateSmoothCursorDraft = (nextSmoothCursor: SmoothCursorMode) => {
    setDraftSmoothCursor(nextSmoothCursor);
    setCursorPreviewToggle((v) => !v);
    onPreviewAppearance({
      mode: draftMode,
      paletteId: draftPaletteId,
      bulletThreads: draftBulletThreads,
      smoothCursor: nextSmoothCursor,
      cursorStyle: draftCursorStyle,
    });
  };

  const updateCursorStyleDraft = (nextCursorStyle: CursorStyle) => {
    setDraftCursorStyle(nextCursorStyle);
    setCursorPreviewToggle((v) => !v);
    onPreviewAppearance({
      mode: draftMode,
      paletteId: draftPaletteId,
      bulletThreads: draftBulletThreads,
      smoothCursor: draftSmoothCursor,
      cursorStyle: nextCursorStyle,
    });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (accountOperation.current) return;
    const payload: UpdateDesktopSettingsInput = {};

    if (inboxDir !== settings.inboxDir || (inboxTouchedRef.current && settings.inboxDirCustom)) {
      payload.inboxDir = inboxDir;
    }
    if (assetsDir !== settings.assetsDir) {
      payload.assetsDir = assetsDir;
    }
    if (templatesDir !== settings.templatesDir) {
      payload.templatesDir = templatesDir;
    }
    if (focusWithTypewriter !== settings.focusWithTypewriter) {
      payload.focusWithTypewriter = focusWithTypewriter;
    }
    if (excalidrawOpenMode !== settings.excalidrawOpenMode) {
      payload.excalidrawOpenMode = excalidrawOpenMode;
    }
    if (draftMode !== committedAppearance.mode) {
      payload.themeMode = draftMode;
    }
    if (draftPaletteId !== committedAppearance.paletteId) {
      payload.paletteId = draftPaletteId;
    }
    if (draftBulletThreads !== committedAppearance.bulletThreads) {
      payload.bulletThreads = draftBulletThreads;
    }
    if (draftSmoothCursor !== committedAppearance.smoothCursor) {
      payload.smoothCursor = draftSmoothCursor;
    }
    if (draftCursorStyle !== committedAppearance.cursorStyle) {
      payload.cursorStyle = draftCursorStyle;
    }

    const aiProvidersUpdates: UpdateAiProviderInput[] = [];
    for (const id of AI_PROVIDER_IDS) {
      const d = aiDraft[id];
      const existing = aiConfig?.providers.find((p) => p.id === id);
      const preset = AI_PROVIDER_PRESETS[id];
      const origUrl = existing?.baseUrl ?? (preset.requiresApiKey ? preset.defaultBaseUrl : '');
      const origModel = existing?.customModel ?? '';

      const item: UpdateAiProviderInput = { id };
      let changed = false;

      if (d.clearApiKey && existing?.hasApiKey) {
        item.clearApiKey = true;
        changed = true;
      } else if (d.apiKey.trim()) {
        item.apiKey = d.apiKey.trim();
        changed = true;
      }
      if (d.baseUrl.trim() !== origUrl.trim()) {
        item.baseUrl = d.baseUrl.trim();
        changed = true;
      }
      if (d.customModel.trim() !== origModel.trim()) {
        item.customModel = d.customModel.trim();
        changed = true;
      }
      if (changed) {
        aiProvidersUpdates.push(item);
      }
    }

    if (chatGptModel.trim() !== (chatGpt?.customModel ?? '')) {
      aiProvidersUpdates.push({ id: 'chatgpt', customModel: chatGptModel.trim() });
    }

    void onSaveSettings(
      payload,
      aiProvidersUpdates.length > 0 ? { providers: aiProvidersUpdates } : null,
    );
  };

  const handleTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const order: SettingsTabId[] = ['general', 'appearance', 'ai'];
    const idx = order.indexOf(activeTab);
    const nextIdx =
      e.key === 'ArrowRight' ? (idx + 1) % order.length : (idx - 1 + order.length) % order.length;
    const next = order[nextIdx];
    setActiveTab(next);
    if (next === 'general') {
      generalTabRef.current?.focus();
    } else if (next === 'appearance') {
      appearanceTabRef.current?.focus();
    } else {
      aiTabRef.current?.focus();
    }
  };

  const handleFocusRadioKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusWithTypewriter(false);
      withoutTypewriterBtnRef.current?.focus();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusWithTypewriter(true);
      withTypewriterBtnRef.current?.focus();
    }
  };

  const handleModeRadioKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    const currentIndex = THEME_OPTIONS.findIndex((o) => o.mode === draftMode);
    let nextIndex = -1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % THEME_OPTIONS.length;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextMode = THEME_OPTIONS[nextIndex].mode;
    updateAppearanceDraft(nextMode, draftPaletteId);
    modeBtnRefs.current[nextIndex]?.focus();
  };

  const handleSmoothCursorRadioKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    const currentIndex = SMOOTH_CURSOR_OPTIONS.findIndex((o) => o.mode === draftSmoothCursor);
    let nextIndex = -1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex =
        (currentIndex - 1 + SMOOTH_CURSOR_OPTIONS.length) % SMOOTH_CURSOR_OPTIONS.length;
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % SMOOTH_CURSOR_OPTIONS.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = SMOOTH_CURSOR_OPTIONS.length - 1;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextMode = SMOOTH_CURSOR_OPTIONS[nextIndex].mode;
    updateSmoothCursorDraft(nextMode);
    smoothCursorBtnRefs.current[nextIndex]?.focus();
  };

  const handleCursorStyleRadioKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    const currentIndex = CURSOR_STYLE_OPTIONS.findIndex((opt) => opt.style === draftCursorStyle);
    let nextIndex = -1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex =
        (currentIndex - 1 + CURSOR_STYLE_OPTIONS.length) % CURSOR_STYLE_OPTIONS.length;
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % CURSOR_STYLE_OPTIONS.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = CURSOR_STYLE_OPTIONS.length - 1;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextStyle = CURSOR_STYLE_OPTIONS[nextIndex].style;
    updateCursorStyleDraft(nextStyle);
    cursorStyleBtnRefs.current[nextIndex]?.focus();
  };

  const handlePaletteGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    const currentIndex = PALETTES.findIndex((p) => p.id === draftPaletteId);
    let nextIndex = -1;
    if (e.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + PALETTES.length) % PALETTES.length;
    } else if (e.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % PALETTES.length;
    } else if (e.key === 'ArrowUp') {
      nextIndex = (currentIndex - 2 + PALETTES.length) % PALETTES.length;
    } else if (e.key === 'ArrowDown') {
      nextIndex = (currentIndex + 2) % PALETTES.length;
    }
    if (nextIndex === -1) return;
    e.preventDefault();
    const nextPalette = PALETTES[nextIndex].id;
    updateAppearanceDraft(draftMode, nextPalette);
    const btn = paletteCardRefs.current[nextIndex];
    btn?.focus();
    btn?.scrollIntoView({ block: 'nearest' });
  };

  const resolvedPreviewVariant =
    draftMode === 'system' ? (systemDark ? 'dark' : 'light') : draftMode;

  return (
    <>
      <div className="modal-header">
          <h2 className="modal-title desktop-settings-title">
            <GearSix size={16} weight="regular" />
            <span>{translate('settings.settings')}</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label={translate('workspace.close')}
          >
            <X size={15} weight="regular" />
          </button>
        </div>

        <div
          className="desktop-settings-tabs"
          role="tablist"
          aria-label={translate('settings.settingsTabs')}
          onKeyDown={handleTabKeyDown}
        >
          <button
            ref={generalTabRef}
            type="button"
            role="tab"
            id="desktop-tab-general"
            aria-selected={activeTab === 'general'}
            aria-controls="desktop-panel-general"
            tabIndex={activeTab === 'general' ? 0 : -1}
            className={`desktop-settings-tab ${activeTab === 'general' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('general')}
          >
            <SlidersHorizontal size={14} weight={activeTab === 'general' ? 'duotone' : 'regular'} />
            <span>{translate('settings.general')}</span>
          </button>
          <button
            ref={appearanceTabRef}
            type="button"
            role="tab"
            id="desktop-tab-appearance"
            aria-selected={activeTab === 'appearance'}
            aria-controls="desktop-panel-appearance"
            tabIndex={activeTab === 'appearance' ? 0 : -1}
            className={`desktop-settings-tab ${activeTab === 'appearance' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('appearance')}
          >
            <Palette size={14} weight={activeTab === 'appearance' ? 'duotone' : 'regular'} />
            <span>{translate('settings.appearance')}</span>
          </button>
          <button
            ref={aiTabRef}
            type="button"
            role="tab"
            id="desktop-tab-ai"
            aria-selected={activeTab === 'ai'}
            aria-controls="desktop-panel-ai"
            tabIndex={activeTab === 'ai' ? 0 : -1}
            className={`desktop-settings-tab ${activeTab === 'ai' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('ai')}
          >
            <Brain size={14} weight={activeTab === 'ai' ? 'duotone' : 'regular'} />
            <span>{translate('settings.ai')}</span>
          </button>
        </div>

        <form className="desktop-settings-form" onSubmit={handleSubmit}>
          <div
            className="modal-body"
            role="tabpanel"
            id={
              activeTab === 'general'
                ? 'desktop-panel-general'
                : activeTab === 'appearance'
                  ? 'desktop-panel-appearance'
                  : 'desktop-panel-ai'
            }
            aria-labelledby={
              activeTab === 'general'
                ? 'desktop-tab-general'
                : activeTab === 'appearance'
                  ? 'desktop-tab-appearance'
                  : 'desktop-tab-ai'
            }
          >
            {activeTab === 'general' && (
              <>
                <div className="desktop-settings-section">
                  <LanguageSelect disabled={busy} />
                  {languageError && <p role="alert">{t('errors.generic')}</p>}
                </div>
                <div className="desktop-settings-section">
                  <div className="desktop-settings-label">{translate('workspace.mainFolder')}</div>
                  <div className="desktop-settings-folder-row">
                    <div
                      className={`desktop-settings-path ${
                        settings.mainFolderStatus === 'missing' ? 'is-missing' : ''
                      }`}
                      title={settings.mainFolder ?? translate('settings.noMainFolderSelected')}
                    >
                      {settings.mainFolder ?? translate('settings.noMainFolderSelected')}
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void onPickMainFolder()}
                    >
                      <FolderOpen size={14} weight="regular" />
                      <span>{settings.mainFolder ? translate('settings.changeFolder') : translate('settings.chooseFolder')}</span>
                    </button>
                  </div>
                  {settings.mainFolderStatus === 'missing' && settings.mainFolderError && (
                    <div className="error-inline">{settings.mainFolderError}</div>
                  )}
                </div>

                <label className="desktop-settings-field">
                  <span className="desktop-settings-label">{translate('settings.inbox')}</span>
                  <input
                    type="text"
                    className="text-input"
                    placeholder={translate('settings.blankMainFolderOrInbox')}
                    value={inboxDir}
                    onChange={(e) => {
                      inboxTouchedRef.current = true;
                      setInboxDir(e.target.value);
                    }}
                    disabled={busy}
                  />
                  <span className="desktop-settings-hint">
                    {translate('settings.relativePathInsideTheMainFolder')}
                  </span>
                </label>

                <label className="desktop-settings-field">
                  <span className="desktop-settings-label">{translate('settings.attachmentsFolder')}</span>
                  <input
                    type="text"
                    className="text-input"
                    placeholder="attachments"
                    value={assetsDir}
                    onChange={(e) => {
                      assetsTouchedRef.current = true;
                      setAssetsDir(e.target.value);
                    }}
                    disabled={busy}
                  />
                  <span className="desktop-settings-hint">
                    {translate('settings.relativePathInsideTheMainFolder2')}
                  </span>
                </label>

                <label className="desktop-settings-field">
                  <span className="desktop-settings-label">{translate('settings.templatesFolder')}</span>
                  <input
                    type="text"
                    className="text-input"
                    placeholder="Templates"
                    value={templatesDir}
                    onChange={(e) => setTemplatesDir(e.target.value)}
                    disabled={busy}
                  />
                  <span className="desktop-settings-hint">
                    {translate('settings.templatesFolderHint')}
                  </span>
                </label>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-focus-label">
                    {translate('settings.focusMode')}
                  </span>
                  <div
                    className="desktop-settings-segmented"
                    role="radiogroup"
                    aria-labelledby="desktop-settings-focus-label"
                    onKeyDown={handleFocusRadioKeyDown}
                  >
                    <button
                      ref={withoutTypewriterBtnRef}
                      type="button"
                      role="radio"
                      aria-checked={!focusWithTypewriter}
                      tabIndex={!focusWithTypewriter ? 0 : -1}
                      className={`desktop-settings-segment-btn ${
                        !focusWithTypewriter ? 'is-active' : ''
                      }`}
                      onClick={() => setFocusWithTypewriter(false)}
                      disabled={busy}
                    >
                      {translate('settings.withoutTypewriterScrolling')}
                    </button>
                    <button
                      ref={withTypewriterBtnRef}
                      type="button"
                      role="radio"
                      aria-checked={focusWithTypewriter}
                      tabIndex={focusWithTypewriter ? 0 : -1}
                      className={`desktop-settings-segment-btn ${
                        focusWithTypewriter ? 'is-active' : ''
                      }`}
                      onClick={() => setFocusWithTypewriter(true)}
                      disabled={busy}
                    >
                      {translate('settings.withTypewriterScrolling')}
                    </button>
                  </div>
                  <span className="desktop-settings-hint">
                    {translate('settings.chooseWhetherToEnableTypewriterScrolling')}
                  </span>
                </div>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-sketch-label">
                    {translate('settings.sketchesExcalidrawSvg')}
                  </span>
                  <div
                    className="desktop-settings-segmented"
                    role="radiogroup"
                    aria-labelledby="desktop-settings-sketch-label"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={excalidrawOpenMode === 'modal'}
                      className={`desktop-settings-segment-btn ${
                        excalidrawOpenMode === 'modal' ? 'is-active' : ''
                      }`}
                      onClick={() => setExcalidrawOpenMode('modal')}
                      disabled={busy}
                    >
                      {translate('settings.dialogDefault')}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={excalidrawOpenMode === 'tab'}
                      className={`desktop-settings-segment-btn ${
                        excalidrawOpenMode === 'tab' ? 'is-active' : ''
                      }`}
                      onClick={() => setExcalidrawOpenMode('tab')}
                      disabled={busy}
                    >
                      {translate('bigSearchModal.newTab')}
                    </button>
                  </div>
                  <span className="desktop-settings-hint">
                    {translate('settings.chooseHowSketchesOpenWhenYou')}
                  </span>
                </div>
              </>
            )}

            {activeTab === 'appearance' && (
              <>
                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-mode-label">
                    {translate('settings.lightDark')}
                  </span>
                  <div
                    className="desktop-settings-segmented is-three"
                    role="radiogroup"
                    aria-labelledby="desktop-settings-mode-label"
                    onKeyDown={handleModeRadioKeyDown}
                  >
                    {THEME_OPTIONS.map(({ mode, label, Icon }, idx) => {
                      const active = draftMode === mode;
                      return (
                        <button
                          key={mode}
                          ref={(el) => {
                            modeBtnRefs.current[idx] = el;
                          }}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={`desktop-settings-segment-btn ${active ? 'is-active' : ''}`}
                          onClick={() => updateAppearanceDraft(mode, draftPaletteId)}
                          disabled={busy}
                        >
                          <Icon size={14} weight={active ? 'duotone' : 'regular'} />
                          <span>{translate(label)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-bullet-threads-label">
                    {translate('settings.bulletThreads')}
                  </span>
                  <div className="desktop-settings-segmented">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={draftBulletThreads}
                      aria-labelledby="desktop-settings-bullet-threads-label"
                      aria-describedby="desktop-settings-bullet-threads-hint"
                      className={`desktop-settings-segment-btn ${draftBulletThreads ? 'is-active' : ''}`}
                      style={{ gridColumn: '1 / -1' }}
                      onClick={toggleBulletThreads}
                      disabled={busy}
                    >
                      {translate(draftBulletThreads ? 'settings.on' : 'settings.off')}
                    </button>
                  </div>
                  <span className="desktop-settings-hint" id="desktop-settings-bullet-threads-hint">
                    {translate('settings.bulletThreadsHint')}
                  </span>
                </div>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-smooth-cursor-label">
                    {translate('settings.smoothCursor')}
                  </span>
                  <div
                    className="desktop-settings-segmented is-four"
                    role="radiogroup"
                    aria-labelledby="desktop-settings-smooth-cursor-label"
                    aria-describedby="desktop-settings-smooth-cursor-hint"
                    onKeyDown={handleSmoothCursorRadioKeyDown}
                  >
                    {SMOOTH_CURSOR_OPTIONS.map(({ mode, label }, idx) => {
                      const active = draftSmoothCursor === mode;
                      return (
                        <button
                          key={mode}
                          ref={(el) => {
                            smoothCursorBtnRefs.current[idx] = el;
                          }}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={`desktop-settings-segment-btn ${active ? 'is-active' : ''}`}
                          onClick={() => updateSmoothCursorDraft(mode)}
                          disabled={busy}
                        >
                          {translate(label)}
                        </button>
                      );
                    })}
                  </div>
                  <span className="desktop-settings-hint" id="desktop-settings-smooth-cursor-hint">
                    {translate('settings.smoothCursorHint')}
                  </span>
                </div>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-cursor-style-label">
                    {translate('settings.cursorStyle')}
                  </span>
                  <div
                    className="desktop-settings-segmented"
                    role="radiogroup"
                    aria-labelledby="desktop-settings-cursor-style-label"
                    aria-describedby="desktop-settings-cursor-style-hint"
                    onKeyDown={handleCursorStyleRadioKeyDown}
                  >
                    {CURSOR_STYLE_OPTIONS.map(({ style, label }, idx) => {
                      const active = draftCursorStyle === style;
                      return (
                        <button
                          key={style}
                          ref={(el) => {
                            cursorStyleBtnRefs.current[idx] = el;
                          }}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={`desktop-settings-segment-btn ${active ? 'is-active' : ''}`}
                          onClick={() => updateCursorStyleDraft(style)}
                          disabled={busy}
                        >
                          {translate(label)}
                        </button>
                      );
                    })}
                  </div>
                  <span className="desktop-settings-hint" id="desktop-settings-cursor-style-hint">
                    {translate('settings.cursorStyleHint')}
                  </span>
                  <div className="desktop-settings-cursor-preview" aria-hidden="true">
                    <span className="desktop-settings-cursor-preview-text">Fovea</span>
                    <span
                      className={`desktop-settings-cursor-preview-caret is-${draftSmoothCursor} ${
                        draftCursorStyle === 'block' ? 'is-block' : 'is-line'
                      } ${cursorPreviewToggle ? 'is-step-b' : 'is-step-a'}`}
                    >
                      {draftCursorStyle === 'block' ? 'a' : null}
                    </span>
                  </div>
                </div>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-palette-label">
                    {translate('settings.palette')}
                  </span>
                  <div
                    className="palette-grid"
                    role="radiogroup"
                    aria-labelledby="desktop-settings-palette-label"
                    onKeyDown={handlePaletteGridKeyDown}
                  >
                    {PALETTES.map((palette, idx) => {
                      const active = draftPaletteId === palette.id;
                      const variantTokens =
                        resolvedPreviewVariant === 'dark' ? palette.dark : palette.light;
                      const swatches = [
                        variantTokens['--sm-paper'],
                        variantTokens['--sm-panel'],
                        variantTokens['--sm-text'],
                        variantTokens['--sm-accent'],
                      ];
                      return (
                        <button
                          key={palette.id}
                          ref={(el) => {
                            paletteCardRefs.current[idx] = el;
                          }}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          tabIndex={active ? 0 : -1}
                          className={`palette-card ${active ? 'is-active' : ''}`}
                          onClick={() => updateAppearanceDraft(draftMode, palette.id)}
                          disabled={busy}
                        >
                          <div className="palette-card-header">
                            <span className="palette-card-name">{palette.name === 'Salvia' ? translate('settings.sage')
                              : palette.name === 'Papper & Bläck' ? translate('settings.paperInk') : palette.name}</span>
                            {active && (
                              <span className="palette-card-check" aria-hidden="true">
                                <Check size={11} weight="bold" />
                              </span>
                            )}
                          </div>
                          <div className="palette-swatches" aria-hidden="true">
                            {swatches.map((color, swatchIdx) => (
                              <span
                                key={swatchIdx}
                                className="palette-swatch"
                                style={{ backgroundColor: color }}
                              />
                            ))}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  <span className="desktop-settings-hint">
                    {translate('settings.thePreviewUpdatesImmediatelySaveTo')}
                  </span>
                </div>
              </>
            )}

            {activeTab === 'ai' && (
              <>
                <span className="desktop-settings-hint">
                  {translate('settings.apiKeysAreStoredSeparatelyIn')}
                </span>
                <div className="ai-settings-list">
                  <div className="ai-provider-card">
                    <div className="ai-provider-card-head">
                      <span className="desktop-settings-label">{translate('settings.chatgptSubscription')}</span>
                      {chatGpt?.configured && <span className="ai-provider-badge">{translate('settings.connected')}</span>}
                    </div>
                    <span className="desktop-settings-hint">
                      {translate('settings.usesTheDataSettingsInYour')}
                    </span>
                    {chatGpt?.configured && (
                      <span className="ai-provider-account">
                        {chatGpt.accountLabel ?? translate('settings.signedInWithChatgpt')}
                      </span>
                    )}
                    {chatGptAction === 'start' && (
                      <span className="desktop-settings-hint" role="status">
                        {translate('settings.continueSigningInInYourBrowser')}
                      </span>
                    )}
                    <div className="ai-provider-account-actions">
                      {chatGptAction === 'start' ? (
                        <button type="button" className="btn"
                          onClick={() => void handleChatGptAction('cancel')}
                        >
                          {translate('workspace.cancel')}
                        </button>
                      ) : (
                        <>
                          <button type="button" className="btn"
                            disabled={busy || chatGptAction !== null}
                            onClick={() => void handleChatGptAction('start')}
                          >
                            {chatGpt?.configured ? translate('workspace.signInAgain') : translate('settings.signInWithChatgpt')}
                          </button>
                          {chatGpt?.configured && (
                            <button type="button" className="btn"
                              disabled={busy || chatGptAction !== null}
                              onClick={() => void handleChatGptAction('disconnect')}
                            >
                              {translate('settings.disconnect')}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    {chatGptError && <div className="error-inline" role="alert">{chatGptError}</div>}
                    <label className="ai-provider-field">
                      <span className="ai-provider-sublabel">{translate('settings.optionalCustomModel')}</span>
                      <input
                        className="text-input"
                        placeholder={chatGpt?.fallbackModels.find((model) => model !== chatGpt.customModel)}
                        value={chatGptModel}
                        disabled={busy}
                        onChange={(event) => setChatGptModel(event.target.value)}
                      />
                    </label>
                  </div>
                  {AI_PROVIDER_IDS.map((id) => {
                    const preset = AI_PROVIDER_PRESETS[id];
                    const existing = aiConfig?.providers.find((p) => p.id === id);
                    const draft = aiDraft[id];
                    const hasStoredKey = Boolean(existing?.hasApiKey && !draft.clearApiKey);
                    const isActive = preset.requiresApiKey
                      ? hasStoredKey || draft.apiKey.trim().length > 0
                      : draft.baseUrl.trim().length > 0;

                    return (
                      <div key={id} className="ai-provider-card">
                        <div className="ai-provider-card-head">
                          <span className="desktop-settings-label">{id === 'openai' ? translate('settings.openAiApiKeyProvider') : preset.label}</span>
                          {isActive && <span className="ai-provider-badge">{translate('settings.enabled')}</span>}
                        </div>

                        {preset.requiresApiKey && (
                          <div className="ai-provider-field">
                            <span className="ai-provider-sublabel">{translate('settings.apiKey')}</span>
                            <div className="ai-provider-key-row">
                              <input
                                type="password"
                                className="text-input"
                                autoComplete="off"
                                placeholder={
                                  hasStoredKey
                                    ? translate('settings.savedKeyLeaveBlankToKeep')
                                    : translate('settings.pasteApiKey')
                                }
                                value={draft.apiKey}
                                disabled={busy}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setAiDraft((prev) => ({
                                    ...prev,
                                    [id]: { ...prev[id], apiKey: val, clearApiKey: false },
                                  }));
                                }}
                              />
                              {hasStoredKey && (
                                <button
                                  type="button"
                                  className="btn"
                                  disabled={busy}
                                  onClick={() =>
                                    setAiDraft((prev) => ({
                                      ...prev,
                                      [id]: { ...prev[id], apiKey: '', clearApiKey: true },
                                    }))
                                  }
                                >
                                  {translate('settings.remove')}
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        <label className="ai-provider-field">
                          <span className="ai-provider-sublabel">
                            {preset.requiresApiKey ? translate('settings.baseUrl') : translate('settings.baseUrlRequiredForLocalOllama')}
                          </span>
                          <input
                            type="text"
                            className="text-input"
                            placeholder={preset.defaultBaseUrl}
                            value={draft.baseUrl}
                            disabled={busy}
                            onChange={(e) => {
                              const val = e.target.value;
                              setAiDraft((prev) => ({
                                ...prev,
                                [id]: { ...prev[id], baseUrl: val },
                              }));
                            }}
                          />
                        </label>

                        <label className="ai-provider-field">
                          <span className="ai-provider-sublabel">{translate('settings.optionalCustomModel')}</span>
                          <input
                            type="text"
                            className="text-input"
                            placeholder={preset.defaultModel}
                            value={draft.customModel}
                            disabled={busy}
                            onChange={(e) => {
                              const val = e.target.value;
                              setAiDraft((prev) => ({
                                ...prev,
                                [id]: { ...prev[id], customModel: val },
                              }));
                            }}
                          />
                        </label>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {error && <div className="error-inline">{error}</div>}
          </div>

          <div className="modal-footer">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              {translate('workspace.cancel')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || chatGptAction !== null}>
              {busy ? translate('comparison.saving') : translate('settings.save')}
            </button>
          </div>
        </form>
    </>
  );
}
