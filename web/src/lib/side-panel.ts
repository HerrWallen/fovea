export const SIDE_PANEL_DEFAULT_WIDTH = 520;
export const SIDE_PANEL_MOBILE_BREAKPOINT = 640;
export const SIDE_PANEL_TRANSITION_MS = 180;

export type ActiveSidePanel = 'none' | 'settings' | 'about';

export interface SidePanelAnchorRect {
  top: number;
  right: number;
  bottom: number;
  left: number;
  width: number;
  height: number;
}

export interface SidePanelViewport {
  width: number;
  height: number;
}

export interface SidePanelCornerRadii {
  topRight?: string;
  bottomRight?: string;
}

export interface SidePanelFrame {
  mode: 'fullscreen' | 'docked';
  top: number;
  right: number;
  width: number;
  height: number;
  borderTopRightRadius: string;
  borderBottomRightRadius: string;
}

export interface SidePanelTransitionOptions {
  settingsBusy?: boolean;
}

export interface SidePanelTransitionResult {
  next: ActiveSidePanel;
  shouldResetSettingsPreview: boolean;
  skipExitAnimation: boolean;
  blocked: boolean;
}

export function computeSidePanelFrame(
  anchorRect: SidePanelAnchorRect | null,
  viewport: SidePanelViewport,
  radii?: SidePanelCornerRadii,
): SidePanelFrame {
  const viewportWidth = Math.max(0, Math.round(viewport.width));
  const viewportHeight = Math.max(0, Math.round(viewport.height));

  if (viewportWidth < SIDE_PANEL_MOBILE_BREAKPOINT) {
    return {
      mode: 'fullscreen',
      top: 0,
      right: 0,
      width: viewportWidth,
      height: viewportHeight,
      borderTopRightRadius: '0px',
      borderBottomRightRadius: '0px',
    };
  }

  if (anchorRect && anchorRect.width > 0 && anchorRect.height > 0) {
    const top = Math.round(anchorRect.top);
    const height = Math.round(anchorRect.height);
    const right = Math.max(0, Math.round(viewportWidth - anchorRect.right));
    const width = Math.min(
      SIDE_PANEL_DEFAULT_WIDTH,
      Math.round(anchorRect.width),
      viewportWidth,
    );

    return {
      mode: 'docked',
      top,
      right,
      width,
      height,
      borderTopRightRadius: radii?.topRight ?? '7px',
      borderBottomRightRadius: radii?.bottomRight ?? '0px',
    };
  }

  return {
    mode: 'docked',
    top: 0,
    right: 0,
    width: Math.min(SIDE_PANEL_DEFAULT_WIDTH, viewportWidth),
    height: viewportHeight,
    borderTopRightRadius: '0px',
    borderBottomRightRadius: '0px',
  };
}

export function resolveSidePanelTransition(
  current: ActiveSidePanel,
  target: ActiveSidePanel,
  options?: SidePanelTransitionOptions,
): SidePanelTransitionResult {
  if (current === 'settings' && target !== 'settings' && options?.settingsBusy) {
    return {
      next: 'settings',
      shouldResetSettingsPreview: false,
      skipExitAnimation: false,
      blocked: true,
    };
  }

  const shouldResetSettingsPreview = current === 'settings' && target !== 'settings';
  const skipExitAnimation = current !== 'none' && target !== 'none' && current !== target;

  return {
    next: target,
    shouldResetSettingsPreview,
    skipExitAnimation,
    blocked: false,
  };
}
