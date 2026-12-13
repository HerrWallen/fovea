import {
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { AiConfigResponse } from '../api';
import type { AppearanceSettings } from '../components/DesktopSettingsModal';
import {
  normalizeCursorStyle,
  normalizeSmoothCursorMode,
  resolveEffectiveCursorStyle,
  resolveEffectiveSmoothCursorMode,
} from '../editor/smoothCursor';
import { useI18n } from '../i18n';
import { translate, translateError } from '../i18n/translations';
import {
  type ChatGptAccountAction,
  type DesktopSettings,
  type UpdateAiSettingsInput,
  type UpdateDesktopSettingsInput,
  changeChatGptAccount,
  clearDesktopChatGptModelPreference,
  getDesktopAiConfig,
  setDesktopWindowTheme,
  updateDesktopAiSettings,
  updateDesktopSettings,
} from '../lib/desktop';
import { DEFAULT_PALETTE_ID, normalizePaletteId } from '../lib/palettes';
import { DESKTOP_PLATFORM } from '../lib/platform';
import { resolveSidePanelTransition } from '../lib/side-panel';
import {
  type LineWidthMode,
  type ThemeMode,
  loadBulletThreads,
  loadCursorStyle,
  loadLineWidth,
  loadPaletteId,
  loadRawThemeMode,
  loadSmoothCursor,
  loadThemeMode,
  saveBulletThreads,
  saveCursorStyle,
  saveLineWidth,
  savePaletteId,
  saveSmoothCursor,
  saveThemeMode,
} from '../lib/storage';
import { useFocusMode } from '../lib/useFocusMode';
import type { ViewportMode } from '../App';

export interface UseThemeAndSettingsParams {
  isDesktopApp: boolean;
  viewport: ViewportMode;
  finePointer: boolean;
  fineHover: boolean;
  hasSettingsBlockingModalRef: MutableRefObject<boolean>;
  hasBlockingModalRef: MutableRefObject<boolean>;
  lightboxImageRef: MutableRefObject<{ src: string; alt: string } | null>;
  docSearchOpenRef: MutableRefObject<boolean>;
  bigSearchOpenRef: MutableRefObject<boolean>;
  quickOverlayOpenRef: MutableRefObject<boolean>;
  aiPromptOpenRef: MutableRefObject<boolean>;
  excalidrawModalRef: MutableRefObject<unknown>;
  aiConfigGeneration: MutableRefObject<number>;
  setAiConfig: Dispatch<SetStateAction<AiConfigResponse>>;
  setMenuOpen: Dispatch<SetStateAction<boolean>>;
  refreshIndex: () => Promise<unknown>;
  showToast: (
    message: string | (() => string),
    options?: {
      durationMs?: number;
      actionLabel?: () => string;
      onAction?: () => void | Promise<void>;
    },
  ) => void;
}

export function useThemeAndSettings({
  isDesktopApp,
  viewport,
  finePointer,
  fineHover,
  hasSettingsBlockingModalRef,
  hasBlockingModalRef,
  lightboxImageRef,
  docSearchOpenRef,
  bigSearchOpenRef,
  quickOverlayOpenRef,
  aiPromptOpenRef,
  excalidrawModalRef,
  aiConfigGeneration,
  setAiConfig,
  setMenuOpen,
  refreshIndex,
  showToast,
}: UseThemeAndSettingsParams) {
  const { applyLanguage, language } = useI18n();

  // Desktop app (Tauri) local settings & About panel state
  const [desktopSettings, setDesktopSettings] = useState<DesktopSettings | null>(null);
  const desktopSettingsRef = useRef<DesktopSettings | null>(null);
  desktopSettingsRef.current = desktopSettings;

  const [showDesktopSettings, setShowDesktopSettings] = useState(false);
  const showDesktopSettingsRef = useRef(false);
  showDesktopSettingsRef.current = showDesktopSettings;

  const [showAbout, setShowAbout] = useState(false);
  const showAboutRef = useRef(false);
  showAboutRef.current = showAbout;

  const [skipSettingsExit, setSkipSettingsExit] = useState(false);
  const [skipAboutExit, setSkipAboutExit] = useState(false);
  const aboutReturnFocusRef = useRef<HTMLElement | null>(null);
  const settingsReturnFocusRef = useRef<HTMLElement | null>(null);

  const [desktopSettingsBusy, setDesktopSettingsBusy] = useState(false);
  const desktopSettingsBusyRef = useRef(false);
  desktopSettingsBusyRef.current = desktopSettingsBusy;

  const [desktopSettingsError, setDesktopSettingsError] = useState<string | null>(null);

  const hasMainFolder = !isDesktopApp || desktopSettings?.mainFolderStatus === 'ok';
  const hasMainFolderRef = useRef<boolean>(hasMainFolder);
  hasMainFolderRef.current = hasMainFolder;
  const mainFolderRef = useRef<string | null>(desktopSettings?.mainFolder ?? null);
  mainFolderRef.current = desktopSettings?.mainFolder ?? null;

  // Theme, palette, cursor & writing modes state
  const [committedAppearance, setCommittedAppearance] = useState<AppearanceSettings>(() => ({
    mode: loadThemeMode(),
    paletteId: isDesktopApp ? loadPaletteId() : DEFAULT_PALETTE_ID,
    bulletThreads: loadBulletThreads(),
    smoothCursor: isDesktopApp ? 'normal' : loadSmoothCursor() ? 'normal' : 'off',
    cursorStyle: isDesktopApp ? 'line' : loadCursorStyle(),
  }));
  const [previewAppearance, setPreviewAppearance] = useState<AppearanceSettings | null>(null);
  const activeAppearance = previewAppearance ?? committedAppearance;
  const bulletThreadsEnabled = !isDesktopApp && !fineHover ? true : activeAppearance.bulletThreads;

  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  const effectiveSmoothCursorMode = resolveEffectiveSmoothCursorMode({
    isDesktopViewport: viewport === 'desktop' && finePointer,
    reducedMotion: prefersReducedMotion,
    mode: activeAppearance.smoothCursor,
  });
  const effectiveCursorStyle = resolveEffectiveCursorStyle({
    isDesktopViewport: viewport === 'desktop' && finePointer,
    style: activeAppearance.cursorStyle,
  });

  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );
  const resolvedTheme: 'light' | 'dark' =
    activeAppearance.mode === 'system' ? (systemDark ? 'dark' : 'light') : activeAppearance.mode;

  const userChangedAppearanceRef = useRef<boolean>(false);
  const appearancePersistSeqRef = useRef<number>(0);
  const appearancePersistChainRef = useRef<Promise<void>>(Promise.resolve());
  const lastConfirmedAppearanceRef = useRef<AppearanceSettings>(committedAppearance);
  const lastWindowThemeModeRef = useRef<ThemeMode | null>(null);
  const windowThemeSeqRef = useRef<number>(0);

  const [lineWidth, setLineWidth] = useState<LineWidthMode>(loadLineWidth);
  const { focusMode, setFocusMode, typewriterMode, setTypewriterMode } = useFocusMode({
    autoTypewriterInFocus: Boolean(isDesktopApp && desktopSettings?.focusWithTypewriter),
  });

  // Mark root element in Tauri desktop mode so desktop-only frosted chrome CSS applies cleanly
  useEffect(() => {
    if (!isDesktopApp) return;
    document.documentElement.setAttribute('data-desktop', 'true');
    document.documentElement.setAttribute('data-desktop-platform', DESKTOP_PLATFORM);
    return () => {
      document.documentElement.removeAttribute('data-desktop');
      document.documentElement.removeAttribute('data-desktop-platform');
    };
  }, [isDesktopApp]);

  // Keep system color scheme listener active so switching back to "system" always resolves cleanly
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemDark(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Track prefers-reduced-motion for smooth cursor
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onReducedMotionChange = () =>
      setPrefersReducedMotion(Boolean(reducedMotionQuery.matches));
    reducedMotionQuery.addEventListener('change', onReducedMotionChange);
    onReducedMotionChange();
    return () => {
      reducedMotionQuery.removeEventListener('change', onReducedMotionChange);
    };
  }, []);

  // Apply light/dark theme + desktop palette to <html> and <meta name="theme-color"> for PWA
  useEffect(() => {
    const resolved =
      activeAppearance.mode === 'system' ? (systemDark ? 'dark' : 'light') : activeAppearance.mode;
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.style.colorScheme = resolved;
    if (isDesktopApp) {
      document.documentElement.setAttribute('data-desktop', 'true');
      document.documentElement.setAttribute('data-palette', activeAppearance.paletteId);
      if (lastWindowThemeModeRef.current !== activeAppearance.mode) {
        lastWindowThemeModeRef.current = activeAppearance.mode;
        const seq = ++windowThemeSeqRef.current;
        void setDesktopWindowTheme(activeAppearance.mode).catch(() => {
          if (windowThemeSeqRef.current === seq) {
            lastWindowThemeModeRef.current = null;
          }
        });
      }
    } else {
      document.documentElement.removeAttribute('data-palette');
      const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.content = resolved === 'dark' ? '#1A1A1D' : '#FCFCFB';
      }
    }
  }, [isDesktopApp, activeAppearance.mode, activeAppearance.paletteId, systemDark]);

  // Exit focus mode on Escape or if viewport shrinks below desktop
  useEffect(() => {
    if (!focusMode) return;
    if (viewport !== 'desktop') {
      setFocusMode(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          hasBlockingModalRef.current ||
          lightboxImageRef.current ||
          docSearchOpenRef.current ||
          bigSearchOpenRef.current ||
          quickOverlayOpenRef.current ||
          aiPromptOpenRef.current ||
          Boolean(excalidrawModalRef.current)
        ) {
          return;
        }
        e.preventDefault();
        setFocusMode(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    focusMode,
    viewport,
    setFocusMode,
    hasBlockingModalRef,
    lightboxImageRef,
    docSearchOpenRef,
    bigSearchOpenRef,
    quickOverlayOpenRef,
    aiPromptOpenRef,
    excalidrawModalRef,
  ]);

  const handleOpenAbout = useCallback(() => {
    if (showAboutRef.current) return;
    const transition = resolveSidePanelTransition(
      showDesktopSettingsRef.current ? 'settings' : 'none',
      'about',
      { settingsBusy: desktopSettingsBusyRef.current },
    );
    if (transition.blocked) return;
    let returnTarget: HTMLElement | null = null;
    if (transition.skipExitAnimation) {
      returnTarget = settingsReturnFocusRef.current;
      settingsReturnFocusRef.current = null;
      setSkipSettingsExit(true);
      setShowDesktopSettings(false);
    } else {
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement) {
        const wrapper = activeEl.closest('.menu-wrapper');
        const triggerBtn = wrapper?.querySelector<HTMLElement>('button');
        returnTarget =
          triggerBtn && activeEl.closest('.dropdown-menu') ? triggerBtn : activeEl;
      }
    }
    if (transition.shouldResetSettingsPreview) {
      setPreviewAppearance(null);
      setDesktopSettingsError(null);
    }
    aboutReturnFocusRef.current = returnTarget;
    setSkipAboutExit(false);
    setMenuOpen(false);
    setShowAbout(true);
  }, [setMenuOpen]);

  const handleCloseAbout = useCallback(() => {
    setSkipAboutExit(false);
    setShowAbout(false);
    const returnEl = aboutReturnFocusRef.current;
    aboutReturnFocusRef.current = null;
    if (returnEl) {
      requestAnimationFrame(() => {
        if (returnEl.isConnected) returnEl.focus();
      });
    }
  }, []);

  const handleOpenDesktopSettings = useCallback(() => {
    if (showDesktopSettingsRef.current || !desktopSettingsRef.current) return;
    if (hasSettingsBlockingModalRef.current) return;
    const transition = resolveSidePanelTransition(
      showAboutRef.current ? 'about' : 'none',
      'settings',
    );
    let returnTarget: HTMLElement | null = null;
    if (transition.skipExitAnimation) {
      returnTarget = aboutReturnFocusRef.current;
      aboutReturnFocusRef.current = null;
      setSkipAboutExit(true);
      setShowAbout(false);
    } else {
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement) {
        const wrapper = activeEl.closest('.menu-wrapper');
        const triggerBtn = wrapper?.querySelector<HTMLElement>('button');
        returnTarget =
          triggerBtn && activeEl.closest('.dropdown-menu') ? triggerBtn : activeEl;
      }
    }
    settingsReturnFocusRef.current = returnTarget;
    setSkipSettingsExit(false);
    setMenuOpen(false);
    setDesktopSettingsError(null);
    setPreviewAppearance(null);
    setShowDesktopSettings(true);
  }, [hasSettingsBlockingModalRef, setMenuOpen]);

  const handleCloseDesktopSettings = useCallback(() => {
    setSkipSettingsExit(false);
    setPreviewAppearance(null);
    setDesktopSettingsError(null);
    setShowDesktopSettings(false);
    const returnEl = settingsReturnFocusRef.current;
    settingsReturnFocusRef.current = null;
    if (returnEl) {
      requestAnimationFrame(() => {
        if (returnEl.isConnected) returnEl.focus();
      });
    }
  }, []);

  const handleChangeLineWidth = useCallback((mode: LineWidthMode) => {
    setLineWidth(mode);
    saveLineWidth(mode);
  }, []);

  const handleChangeTheme = useCallback(
    (mode: ThemeMode) => {
      userChangedAppearanceRef.current = true;
      if (!isDesktopApp) {
        setCommittedAppearance((prev) => ({ ...prev, mode }));
        saveThemeMode(mode);
        return;
      }

      const seq = ++appearancePersistSeqRef.current;
      setCommittedAppearance((prev) => ({ ...prev, mode }));

      appearancePersistChainRef.current = appearancePersistChainRef.current
        .then(async () => {
          const updated = await updateDesktopSettings({ themeMode: mode });
          const nextAppearance: AppearanceSettings = {
            mode: updated.themeMode,
            paletteId: normalizePaletteId(updated.paletteId),
            bulletThreads: updated.bulletThreads,
            smoothCursor: normalizeSmoothCursorMode(updated.smoothCursor),
            cursorStyle: normalizeCursorStyle(updated.cursorStyle),
          };
          lastConfirmedAppearanceRef.current = nextAppearance;
          saveThemeMode(nextAppearance.mode);
          savePaletteId(nextAppearance.paletteId);
          saveBulletThreads(nextAppearance.bulletThreads);
          setDesktopSettings(updated);
          if (appearancePersistSeqRef.current === seq) {
            setCommittedAppearance(nextAppearance);
          }
        })
        .catch((err) => {
          if (appearancePersistSeqRef.current !== seq) return;
          const rollback = lastConfirmedAppearanceRef.current;
          setCommittedAppearance(rollback);
          saveThemeMode(rollback.mode);
          savePaletteId(rollback.paletteId);
          showToast(() => translateError(err, translate('workspace.couldNotSaveLightDarkMode')), {
            durationMs: 5000,
          });
        });
    },
    [isDesktopApp, showToast],
  );

  const handleToggleBulletThreads = useCallback(() => {
    if (isDesktopApp) return;
    const next = !committedAppearance.bulletThreads;
    setCommittedAppearance((prev) => ({ ...prev, bulletThreads: next }));
    saveBulletThreads(next);
  }, [isDesktopApp, committedAppearance.bulletThreads]);

  const handleToggleSmoothCursor = useCallback(() => {
    if (isDesktopApp) return;
    const nextEnabled = committedAppearance.smoothCursor === 'off';
    setCommittedAppearance((prev) => ({
      ...prev,
      smoothCursor: nextEnabled ? 'normal' : 'off',
    }));
    saveSmoothCursor(nextEnabled);
  }, [isDesktopApp, committedAppearance.smoothCursor]);

  const handleToggleBlockCursor = useCallback(() => {
    if (isDesktopApp) return;
    const nextStyle = committedAppearance.cursorStyle === 'block' ? 'line' : 'block';
    setCommittedAppearance((prev) => ({
      ...prev,
      cursorStyle: nextStyle,
    }));
    saveCursorStyle(nextStyle);
  }, [isDesktopApp, committedAppearance.cursorStyle]);

  const handleChatGptAccountAction = useCallback(
    async (action: ChatGptAccountAction) => {
      const generation = ++aiConfigGeneration.current;
      try {
        const updated = await changeChatGptAccount(action);
        if (action === 'disconnect') {
          clearDesktopChatGptModelPreference();
        }
        if (aiConfigGeneration.current === generation) setAiConfig(updated);
      } catch (error) {
        // A local disconnection can succeed even if deleting a backup reports an error.
        if (action === 'disconnect' && aiConfigGeneration.current === generation) {
          const updated = await getDesktopAiConfig().catch(() => null);
          if (updated && !updated.providers.some((p) => p.id === 'chatgpt' && p.configured)) {
            clearDesktopChatGptModelPreference();
          }
          if (updated && aiConfigGeneration.current === generation) setAiConfig(updated);
        }
        throw error;
      }
    },
    [aiConfigGeneration, setAiConfig],
  );

  const handleSaveDesktopSettings = useCallback(
    async (
      input: UpdateDesktopSettingsInput,
      aiInput: UpdateAiSettingsInput | null = null,
    ) => {
      if (!isDesktopApp) return;
      userChangedAppearanceRef.current = true;
      const hasGeneralChanges = Object.keys(input).length > 0;
      if (!hasGeneralChanges && !aiInput) {
        handleCloseDesktopSettings();
        return;
      }

      const hasFolderChanges =
        input.mainFolder !== undefined ||
        input.inboxDir !== undefined ||
        input.assetsDir !== undefined ||
        input.templatesDir !== undefined;
      setDesktopSettingsBusy(true);
      setDesktopSettingsError(null);
      try {
        if (hasGeneralChanges) {
          await appearancePersistChainRef.current;
          const updated = await updateDesktopSettings(input);
          setDesktopSettings(updated);
          const nextAppearance: AppearanceSettings = {
            mode: updated.themeMode,
            paletteId: normalizePaletteId(updated.paletteId),
            bulletThreads: updated.bulletThreads,
            smoothCursor: normalizeSmoothCursorMode(updated.smoothCursor),
            cursorStyle: normalizeCursorStyle(updated.cursorStyle),
          };
          lastConfirmedAppearanceRef.current = nextAppearance;
          setCommittedAppearance(nextAppearance);
          saveThemeMode(nextAppearance.mode);
          savePaletteId(nextAppearance.paletteId);
          saveBulletThreads(nextAppearance.bulletThreads);
          if (hasFolderChanges && updated.mainFolderStatus === 'ok') {
            void refreshIndex();
          }
        }
        if (aiInput) {
          ++aiConfigGeneration.current;
          const updatedAi = await updateDesktopAiSettings(aiInput);
          setAiConfig(updatedAi);
        }
        setPreviewAppearance(null);
        setShowDesktopSettings(false);
        const returnEl = settingsReturnFocusRef.current;
        settingsReturnFocusRef.current = null;
        if (returnEl) {
          requestAnimationFrame(() => {
            if (returnEl.isConnected) returnEl.focus();
          });
        }
        showToast(() => translate('workspace.settingsSaved'));
      } catch (err) {
        const msg =
          typeof err === 'string'
            ? err
            : translateError(err, translate('workspace.couldNotSaveSettings'));
        setDesktopSettingsError(msg);
      } finally {
        setDesktopSettingsBusy(false);
      }
    },
    [isDesktopApp, handleCloseDesktopSettings, refreshIndex, aiConfigGeneration, setAiConfig, showToast],
  );

  const applyBootstrappedDesktopSettings = useCallback(
    (settings: DesktopSettings) => {
      if (settings.language === 'en' || settings.language === 'sv') {
        applyLanguage(settings.language);
      }
      setDesktopSettings(settings);
      if (!userChangedAppearanceRef.current) {
        const filePalette = normalizePaletteId(settings.paletteId);
        const rawLocalMode = loadRawThemeMode();
        saveBulletThreads(settings.bulletThreads);
        if (!settings.themeModePresent && !settings.corruptReset && rawLocalMode) {
          const migratedDraft: AppearanceSettings = {
            mode: rawLocalMode,
            paletteId: filePalette,
            bulletThreads: settings.bulletThreads,
            smoothCursor: normalizeSmoothCursorMode(settings.smoothCursor),
            cursorStyle: normalizeCursorStyle(settings.cursorStyle),
          };
          lastConfirmedAppearanceRef.current = migratedDraft;
          setCommittedAppearance(migratedDraft);
          savePaletteId(filePalette);
          appearancePersistChainRef.current = updateDesktopSettings({ themeMode: rawLocalMode })
            .then((migrated) => {
              if (userChangedAppearanceRef.current) return;
              const confirmed: AppearanceSettings = {
                mode: migrated.themeMode,
                paletteId: normalizePaletteId(migrated.paletteId),
                bulletThreads: migrated.bulletThreads,
                smoothCursor: normalizeSmoothCursorMode(migrated.smoothCursor),
                cursorStyle: normalizeCursorStyle(migrated.cursorStyle),
              };
              lastConfirmedAppearanceRef.current = confirmed;
              saveThemeMode(confirmed.mode);
              savePaletteId(confirmed.paletteId);
              saveBulletThreads(confirmed.bulletThreads);
              setDesktopSettings(migrated);
              setCommittedAppearance(confirmed);
            })
            .catch(() => {});
        } else {
          const confirmed: AppearanceSettings = {
            mode: settings.themeMode,
            paletteId: filePalette,
            bulletThreads: settings.bulletThreads,
            smoothCursor: normalizeSmoothCursorMode(settings.smoothCursor),
            cursorStyle: normalizeCursorStyle(settings.cursorStyle),
          };
          lastConfirmedAppearanceRef.current = confirmed;
          setCommittedAppearance(confirmed);
          saveThemeMode(confirmed.mode);
          savePaletteId(confirmed.paletteId);
        }
      }
      mainFolderRef.current = settings.mainFolder ?? null;
      hasMainFolderRef.current = settings.mainFolderStatus === 'ok';
    },
    [applyLanguage],
  );

  return {
    language,
    applyLanguage,
    desktopSettings,
    setDesktopSettings,
    desktopSettingsRef,
    showDesktopSettings,
    showAbout,
    skipSettingsExit,
    skipAboutExit,
    desktopSettingsBusy,
    setDesktopSettingsBusy,
    desktopSettingsError,
    setDesktopSettingsError,
    hasMainFolder,
    hasMainFolderRef,
    mainFolderRef,
    committedAppearance,
    setPreviewAppearance,
    activeAppearance,
    bulletThreadsEnabled,
    effectiveSmoothCursorMode,
    effectiveCursorStyle,
    systemDark,
    resolvedTheme,
    lineWidth,
    handleChangeLineWidth,
    focusMode,
    setFocusMode,
    typewriterMode,
    setTypewriterMode,
    handleOpenAbout,
    handleCloseAbout,
    handleOpenDesktopSettings,
    handleCloseDesktopSettings,
    handleChangeTheme,
    handleToggleBulletThreads,
    handleToggleSmoothCursor,
    handleToggleBlockCursor,
    handleChatGptAccountAction,
    handleSaveDesktopSettings,
    applyBootstrappedDesktopSettings,
  };
}
