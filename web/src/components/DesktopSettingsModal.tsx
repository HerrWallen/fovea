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
import type { ThemeMode } from '../lib/storage';

export interface AppearanceSettings {
  mode: ThemeMode;
  paletteId: PaletteId;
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

const THEME_OPTIONS: readonly { mode: ThemeMode; label: string; Icon: typeof Monitor }[] = [
  { mode: 'system', label: 'System', Icon: Monitor },
  { mode: 'light', label: 'Ljust', Icon: Sun },
  { mode: 'dark', label: 'Mörkt', Icon: Moon },
];

export function DesktopSettingsModal({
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
}: DesktopSettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>('general');
  const [inboxDir, setInboxDir] = useState(settings.inboxDir);
  const [assetsDir, setAssetsDir] = useState(settings.assetsDir);
  const [focusWithTypewriter, setFocusWithTypewriter] = useState(settings.focusWithTypewriter);
  const [excalidrawOpenMode, setExcalidrawOpenMode] = useState<'modal' | 'tab'>(
    settings.excalidrawOpenMode ?? 'modal',
  );
  const [draftMode, setDraftMode] = useState<ThemeMode>(committedAppearance.mode);
  const [draftPaletteId, setDraftPaletteId] = useState<PaletteId>(
    normalizePaletteId(committedAppearance.paletteId),
  );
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
          typeof error === 'string' ? error : 'Kunde inte uppdatera ChatGPT. Försök igen.',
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

  const modalCardRef = useRef<HTMLDivElement | null>(null);
  const generalTabRef = useRef<HTMLButtonElement | null>(null);
  const appearanceTabRef = useRef<HTMLButtonElement | null>(null);
  const aiTabRef = useRef<HTMLButtonElement | null>(null);
  const withoutTypewriterBtnRef = useRef<HTMLButtonElement | null>(null);
  const withTypewriterBtnRef = useRef<HTMLButtonElement | null>(null);
  const modeBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        const root = modalCardRef.current;
        if (!root) return;
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.tabIndex >= 0 && el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (!active || !root.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const updateAppearanceDraft = (nextMode: ThemeMode, nextPaletteId: PaletteId) => {
    setDraftMode(nextMode);
    setDraftPaletteId(nextPaletteId);
    onPreviewAppearance({ mode: nextMode, paletteId: nextPaletteId });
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
    <div
      className={`modal-backdrop ${activeTab === 'appearance' ? 'is-appearance-preview' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="Lokala inställningar"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div ref={modalCardRef} className="modal-card desktop-settings-card">
        <div className="modal-header">
          <h2 className="modal-title desktop-settings-title">
            <GearSix size={16} weight="regular" />
            <span>Inställningar</span>
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label="Stäng"
          >
            <X size={15} weight="regular" />
          </button>
        </div>

        <div
          className="desktop-settings-tabs"
          role="tablist"
          aria-label="Inställningsflikar"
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
            <span>Allmänt</span>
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
            <span>Utseende</span>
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
            <span>AI</span>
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
                  <div className="desktop-settings-label">Huvudmapp</div>
                  <div className="desktop-settings-folder-row">
                    <div
                      className={`desktop-settings-path ${
                        settings.mainFolderStatus === 'missing' ? 'is-missing' : ''
                      }`}
                      title={settings.mainFolder ?? 'Ingen huvudmapp vald'}
                    >
                      {settings.mainFolder ?? 'Ingen huvudmapp vald'}
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy}
                      onClick={() => void onPickMainFolder()}
                    >
                      <FolderOpen size={14} weight="regular" />
                      <span>{settings.mainFolder ? 'Byt mapp…' : 'Välj mapp…'}</span>
                    </button>
                  </div>
                  {settings.mainFolderStatus === 'missing' && settings.mainFolderError && (
                    <div className="error-inline">{settings.mainFolderError}</div>
                  )}
                </div>

                <label className="desktop-settings-field">
                  <span className="desktop-settings-label">Inkorg</span>
                  <input
                    type="text"
                    className="text-input"
                    placeholder="Tom = huvudmappens rot (eller inbox)"
                    value={inboxDir}
                    onChange={(e) => {
                      inboxTouchedRef.current = true;
                      setInboxDir(e.target.value);
                    }}
                    disabled={busy}
                  />
                  <span className="desktop-settings-hint">
                    Relativ sökväg inuti huvudmappen för nya anteckningar och snabbnoteringar. Skapas
                    automatiskt vid behov.
                  </span>
                </label>

                <label className="desktop-settings-field">
                  <span className="desktop-settings-label">Bilagemapp</span>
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
                    Relativ sökväg inuti huvudmappen där inklistrade och släppta bilder sparas
                    (standard: attachments).
                  </span>
                </label>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-focus-label">
                    Fokusläge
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
                      Utan skrivmaskinsrullning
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
                      Med skrivmaskinsrullning
                    </button>
                  </div>
                  <span className="desktop-settings-hint">
                    Välj om skrivmaskinsrullning ska slås på automatiskt i fokusläge. Föregående läge
                    återställs när fokusläge avslutas.
                  </span>
                </div>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-sketch-label">
                    Skisser (.excalidraw.svg)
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
                      Modal (standard)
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
                      Ny flik
                    </button>
                  </div>
                  <span className="desktop-settings-hint">
                    Välj hur skisser öppnas vid klick på skisslänk eller bild i en anteckning.
                  </span>
                </div>
              </>
            )}

            {activeTab === 'appearance' && (
              <>
                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-mode-label">
                    Ljust/mörkt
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
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="desktop-settings-field">
                  <span className="desktop-settings-label" id="desktop-settings-palette-label">
                    Palett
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
                            <span className="palette-card-name">{palette.name}</span>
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
                    Förhandsvisningen uppdateras direkt. Klicka på Spara för att behålla valet,
                    eller Avbryt för att återgå.
                  </span>
                </div>
              </>
            )}

            {activeTab === 'ai' && (
              <>
                <span className="desktop-settings-hint">
                  API-nycklar sparas separat i datorappens inställningar.
                </span>
                <div className="ai-settings-list">
                  <div className="ai-provider-card">
                    <div className="ai-provider-card-head">
                      <span className="desktop-settings-label">ChatGPT (abonnemang)</span>
                      {chatGpt?.configured && <span className="ai-provider-badge">Kopplad</span>}
                    </div>
                    <span className="desktop-settings-hint">
                      Följer datainställningarna i ditt ChatGPT-konto
                    </span>
                    {chatGpt?.configured && (
                      <span className="ai-provider-account">
                        {chatGpt.accountLabel ?? 'Inloggad med ChatGPT'}
                      </span>
                    )}
                    {chatGptAction === 'start' && (
                      <span className="desktop-settings-hint" role="status">
                        Fortsätt inloggningen i webbläsaren.
                      </span>
                    )}
                    <div className="ai-provider-account-actions">
                      {chatGptAction === 'start' ? (
                        <button type="button" className="btn"
                          onClick={() => void handleChatGptAction('cancel')}
                        >
                          Avbryt
                        </button>
                      ) : (
                        <>
                          <button type="button" className="btn"
                            disabled={busy || chatGptAction !== null}
                            onClick={() => void handleChatGptAction('start')}
                          >
                            {chatGpt?.configured ? 'Logga in igen' : 'Logga in med ChatGPT'}
                          </button>
                          {chatGpt?.configured && (
                            <button type="button" className="btn"
                              disabled={busy || chatGptAction !== null}
                              onClick={() => void handleChatGptAction('disconnect')}
                            >
                              Koppla från
                            </button>
                          )}
                        </>
                      )}
                    </div>
                    {chatGptError && <div className="error-inline" role="alert">{chatGptError}</div>}
                    <label className="ai-provider-field">
                      <span className="ai-provider-sublabel">Valfri egen modell</span>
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
                          <span className="desktop-settings-label">{id === 'openai' ? 'OpenAI (API-nyckel)' : preset.label}</span>
                          {isActive && <span className="ai-provider-badge">Aktiv</span>}
                        </div>

                        {preset.requiresApiKey && (
                          <div className="ai-provider-field">
                            <span className="ai-provider-sublabel">API-nyckel</span>
                            <div className="ai-provider-key-row">
                              <input
                                type="password"
                                className="text-input"
                                autoComplete="off"
                                placeholder={
                                  hasStoredKey
                                    ? 'Sparad nyckel (lämna tom för att behålla)'
                                    : 'Klistra in API-nyckel…'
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
                                  Ta bort
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        <label className="ai-provider-field">
                          <span className="ai-provider-sublabel">
                            {preset.requiresApiKey ? 'Bas-URL' : 'Bas-URL (krävs för lokal Ollama)'}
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
                          <span className="ai-provider-sublabel">Valfri egen modell</span>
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
              Avbryt
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || chatGptAction !== null}>
              {busy ? 'Sparar…' : 'Spara'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
