import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import {
  createSmoothCursorExtension,
  DEFAULT_CURSOR_STYLE,
  DEFAULT_SMOOTH_CURSOR_MODE,
  normalizeCursorStyle,
  normalizeSmoothCursorMode,
  resolveEffectiveCursorStyle,
  resolveEffectiveSmoothCursorMode,
  SMOOTH_CURSOR_MS,
  suppressCursorTransitionAnnotation,
} from '../../web/src/editor/smoothCursor.js';
import {
  loadCursorStyle,
  loadSmoothCursor,
  saveCursorStyle,
  saveSmoothCursor,
} from '../../web/src/lib/storage.js';
import svLocale from '../../web/src/i18n/locales/sv.json' with { type: 'json' };
import enLocale from '../../web/src/i18n/locales/en.json' with { type: 'json' };

describe('smoothCursor helpers', () => {
  it('normalizes valid modes and falls back to normal', () => {
    expect(DEFAULT_SMOOTH_CURSOR_MODE).toBe('normal');
    expect(SMOOTH_CURSOR_MS).toEqual({ fast: 80, normal: 130, smooth: 180 });

    expect(normalizeSmoothCursorMode('off')).toBe('off');
    expect(normalizeSmoothCursorMode('fast')).toBe('fast');
    expect(normalizeSmoothCursorMode('normal')).toBe('normal');
    expect(normalizeSmoothCursorMode('smooth')).toBe('smooth');

    expect(normalizeSmoothCursorMode('turbo')).toBe('normal');
    expect(normalizeSmoothCursorMode(undefined)).toBe('normal');
    expect(normalizeSmoothCursorMode(null)).toBe('normal');
    expect(normalizeSmoothCursorMode(130)).toBe('normal');
  });

  it('disables smooth cursor on non-desktop viewports or reduced motion', () => {
    expect(
      resolveEffectiveSmoothCursorMode({
        isDesktopViewport: true,
        reducedMotion: false,
        mode: 'smooth',
      }),
    ).toBe('smooth');

    expect(
      resolveEffectiveSmoothCursorMode({
        isDesktopViewport: false,
        reducedMotion: false,
        mode: 'smooth',
      }),
    ).toBe('off');

    expect(
      resolveEffectiveSmoothCursorMode({
        isDesktopViewport: true,
        reducedMotion: true,
        mode: 'normal',
      }),
    ).toBe('off');

    expect(
      resolveEffectiveSmoothCursorMode({
        isDesktopViewport: true,
        reducedMotion: false,
        mode: 'off',
      }),
    ).toBe('off');
  });

  it('normalizes cursor style and resolves desktop-only effective style', () => {
    expect(DEFAULT_CURSOR_STYLE).toBe('line');
    expect(normalizeCursorStyle('line')).toBe('line');
    expect(normalizeCursorStyle('block')).toBe('block');
    expect(normalizeCursorStyle('underline')).toBe('line');
    expect(normalizeCursorStyle(undefined)).toBe('line');
    expect(normalizeCursorStyle(null)).toBe('line');

    expect(resolveEffectiveCursorStyle({ isDesktopViewport: true, style: 'block' })).toBe('block');
    expect(resolveEffectiveCursorStyle({ isDesktopViewport: true, style: 'line' })).toBe('line');
    expect(resolveEffectiveCursorStyle({ isDesktopViewport: false, style: 'block' })).toBe('line');
  });
});

describe('createSmoothCursorExtension', () => {
  it('returns empty extension for off and configures drawSelection + classes for active modes', () => {
    expect(createSmoothCursorExtension('off')).toEqual([]);

    const comp = new Compartment();
    let state = EditorState.create({
      doc: 'Hej världen',
      extensions: [comp.of(createSmoothCursorExtension('off'))],
    });
    const offStyleModules = state.facet(EditorView.styleModule).length;
    expect(state.facet(EditorView.editorAttributes)).toEqual([]);

    state = state.update({
      effects: comp.reconfigure(createSmoothCursorExtension('fast')),
    }).state;
    expect(state.facet(EditorView.editorAttributes)).toEqual([
      { class: 'cm-smooth-cursor cm-smooth-cursor-fast' },
    ]);
    expect(state.facet(EditorView.styleModule).length).toBeGreaterThan(offStyleModules);

    state = state.update({
      effects: comp.reconfigure(createSmoothCursorExtension('smooth')),
    }).state;
    expect(state.facet(EditorView.editorAttributes)).toEqual([
      { class: 'cm-smooth-cursor cm-smooth-cursor-smooth' },
    ]);

    state = state.update({
      effects: comp.reconfigure(createSmoothCursorExtension('off')),
    }).state;
    expect(state.facet(EditorView.editorAttributes)).toEqual([]);

    const tr = state.update({
      selection: { anchor: 2 },
      annotations: suppressCursorTransitionAnnotation.of(true),
    });
    expect(tr.annotation(suppressCursorTransitionAnnotation)).toBe(true);
  });

  it('activates drawSelection and cm-block-cursor for block style even when smooth cursor is off', () => {
    const comp = new Compartment();
    let state = EditorState.create({
      doc: 'Hej världen',
      extensions: [comp.of(createSmoothCursorExtension('off', 'line'))],
    });
    const offStyleModules = state.facet(EditorView.styleModule).length;
    expect(state.facet(EditorView.editorAttributes)).toEqual([]);

    state = state.update({
      effects: comp.reconfigure(createSmoothCursorExtension('off', 'block')),
    }).state;
    const offBlockAttrs = state.facet(EditorView.editorAttributes);
    expect(offBlockAttrs.some((a) => typeof a === 'object' && a?.class === 'cm-block-cursor')).toBe(true);
    expect(offBlockAttrs.some((a) => typeof a === 'function')).toBe(true);
    expect(state.facet(EditorView.styleModule).length).toBeGreaterThan(offStyleModules);

    state = state.update({
      effects: comp.reconfigure(createSmoothCursorExtension('normal', 'block')),
    }).state;
    const normalBlockAttrs = state.facet(EditorView.editorAttributes);
    expect(
      normalBlockAttrs.some(
        (a) =>
          typeof a === 'object' &&
          a?.class === 'cm-smooth-cursor cm-smooth-cursor-normal cm-block-cursor',
      ),
    ).toBe(true);
    expect(normalBlockAttrs.some((a) => typeof a === 'function')).toBe(true);
  });
});

describe('smooth cursor web storage', () => {
  it('defaults to true, persists false/true, and handles storage errors gracefully', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(loadSmoothCursor(mockStorage)).toBe(true);
    saveSmoothCursor(false, mockStorage);
    expect(store.get('fovea:smooth-cursor')).toBe('false');
    expect(loadSmoothCursor(mockStorage)).toBe(false);

    saveSmoothCursor(true, mockStorage);
    expect(store.get('fovea:smooth-cursor')).toBe('true');
    expect(loadSmoothCursor(mockStorage)).toBe(true);

    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(loadSmoothCursor(throwingStorage)).toBe(true);
    expect(() => saveSmoothCursor(false, throwingStorage)).not.toThrow();
  });

  it('defaults cursor style to line, persists block/line, and handles storage errors gracefully', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(loadCursorStyle(mockStorage)).toBe('line');
    saveCursorStyle('block', mockStorage);
    expect(store.get('fovea:cursor-style')).toBe('block');
    expect(loadCursorStyle(mockStorage)).toBe('block');

    saveCursorStyle('line', mockStorage);
    expect(store.get('fovea:cursor-style')).toBe('line');
    expect(loadCursorStyle(mockStorage)).toBe('line');

    store.set('fovea:cursor-style', 'invalid');
    expect(loadCursorStyle(mockStorage)).toBe('line');

    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(loadCursorStyle(throwingStorage)).toBe('line');
    expect(() => saveCursorStyle('block', throwingStorage)).not.toThrow();
  });
});

describe('cursor style i18n keys', () => {
  it('defines all cursor style keys in both sv and en locales', () => {
    const requiredKeys = [
      'settings.cursorStyle',
      'settings.cursorStyleHint',
      'settings.cursorStyleLine',
      'settings.cursorStyleBlock',
      'settings.blockCursor',
      'errors.invalid_cursor_style',
    ] as const;

    for (const key of requiredKeys) {
      expect(svLocale[key]).toBeTruthy();
      expect(enLocale[key]).toBeTruthy();
    }
  });
});
