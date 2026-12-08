import { describe, expect, it } from 'vitest';
import { listenDesktopMenuAction, type DesktopMenuAction } from '../../web/src/lib/desktop.js';
import {
  SIDE_PANEL_DEFAULT_WIDTH,
  SIDE_PANEL_MOBILE_BREAKPOINT,
  computeSidePanelFrame,
  resolveSidePanelTransition,
} from '../../web/src/lib/side-panel.js';

describe('computeSidePanelFrame', () => {
  it('docks to the right edge of the editor card on desktop with fixed 520px width and matching radii', () => {
    const frame = computeSidePanelFrame(
      { top: 84, left: 16, right: 1264, bottom: 760, width: 1248, height: 676 },
      { width: 1280, height: 800 },
      { topRight: '7px', bottomRight: '0px' },
    );

    expect(frame).toEqual({
      mode: 'docked',
      top: 84,
      right: 16,
      width: SIDE_PANEL_DEFAULT_WIDTH,
      height: 676,
      borderTopRightRadius: '7px',
      borderBottomRightRadius: '0px',
    });
  });

  it('matches focus mode and empty-state bottom corner radii', () => {
    const focusFrame = computeSidePanelFrame(
      { top: 38, left: 21, right: 1259, bottom: 783, width: 1238, height: 745 },
      { width: 1280, height: 800 },
      { topRight: '12px', bottomRight: '12px' },
    );

    expect(focusFrame.mode).toBe('docked');
    expect(focusFrame.borderTopRightRadius).toBe('12px');
    expect(focusFrame.borderBottomRightRadius).toBe('12px');
  });

  it('clamps docked width to anchor width on narrow desktop windows >= 640px', () => {
    const frame = computeSidePanelFrame(
      { top: 84, left: 240, right: 680, bottom: 700, width: 440, height: 616 },
      { width: 700, height: 740 },
    );

    expect(frame.mode).toBe('docked');
    expect(frame.width).toBe(440);
    expect(frame.right).toBe(20);
  });

  it('switches to fullscreen drawer below the mobile breakpoint', () => {
    const frame = computeSidePanelFrame(
      { top: 56, left: 0, right: 390, bottom: 844, width: 390, height: 788 },
      { width: SIDE_PANEL_MOBILE_BREAKPOINT - 1, height: 844 },
      { topRight: '7px', bottomRight: '7px' },
    );

    expect(frame).toEqual({
      mode: 'fullscreen',
      top: 0,
      right: 0,
      width: SIDE_PANEL_MOBILE_BREAKPOINT - 1,
      height: 844,
      borderTopRightRadius: '0px',
      borderBottomRightRadius: '0px',
    });
  });

  it('falls back cleanly when anchor rect is unavailable', () => {
    const frame = computeSidePanelFrame(null, { width: 1024, height: 768 });

    expect(frame).toEqual({
      mode: 'docked',
      top: 0,
      right: 0,
      width: SIDE_PANEL_DEFAULT_WIDTH,
      height: 768,
      borderTopRightRadius: '0px',
      borderBottomRightRadius: '0px',
    });
  });
});

describe('resolveSidePanelTransition', () => {
  it('resets settings preview and skips exit animation when switching directly from settings to about', () => {
    expect(resolveSidePanelTransition('settings', 'about')).toEqual({
      next: 'about',
      shouldResetSettingsPreview: true,
      skipExitAnimation: true,
      blocked: false,
    });
  });

  it('blocks switching from settings to about while settings are busy saving', () => {
    expect(resolveSidePanelTransition('settings', 'about', { settingsBusy: true })).toEqual({
      next: 'settings',
      shouldResetSettingsPreview: false,
      skipExitAnimation: false,
      blocked: true,
    });
  });

  it('skips exit animation without resetting settings preview when switching from about to settings', () => {
    expect(resolveSidePanelTransition('about', 'settings')).toEqual({
      next: 'settings',
      shouldResetSettingsPreview: false,
      skipExitAnimation: true,
      blocked: false,
    });
  });

  it('resets settings preview and preserves exit animation when closing settings', () => {
    expect(resolveSidePanelTransition('settings', 'none')).toEqual({
      next: 'none',
      shouldResetSettingsPreview: true,
      skipExitAnimation: false,
      blocked: false,
    });
  });

  it('preserves animation when opening a panel from closed state', () => {
    expect(resolveSidePanelTransition('none', 'about')).toEqual({
      next: 'about',
      shouldResetSettingsPreview: false,
      skipExitAnimation: false,
      blocked: false,
    });
  });
});

describe('listenDesktopMenuAction', () => {
  it('forwards settings and about menu actions and ignores unknown payloads', async () => {
    let registeredEvent = '';
    let registeredHandler: ((event: { payload: unknown }) => void) | null = null;
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      __TAURI__: {
        event: {
          listen: async (event: string, handler: (evt: { payload: unknown }) => void) => {
            registeredEvent = event;
            registeredHandler = handler;
            return () => {};
          },
        },
      },
    };

    try {
      const received: DesktopMenuAction[] = [];
      await listenDesktopMenuAction((action) => received.push(action));

      expect(registeredEvent).toBe('fovea:menu-action');
      expect(registeredHandler).not.toBeNull();

      registeredHandler!({ payload: 'settings' });
      registeredHandler!({ payload: 'about' });
      registeredHandler!({ payload: 'unknown-action' });

      expect(received).toEqual(['settings', 'about']);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });
});
