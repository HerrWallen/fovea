import { Compartment, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import {
  createSmoothCursorExtension,
  DEFAULT_SMOOTH_CURSOR_MODE,
  normalizeSmoothCursorMode,
  resolveEffectiveSmoothCursorMode,
  SMOOTH_CURSOR_MS,
  suppressCursorTransitionAnnotation,
} from '../../web/src/editor/smoothCursor.js';
import { loadSmoothCursor, saveSmoothCursor } from '../../web/src/lib/storage.js';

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
});
