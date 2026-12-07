import { Annotation, Extension } from '@codemirror/state';
import { drawSelection, EditorView, ViewPlugin, ViewUpdate } from '@codemirror/view';
import { externalReloadAnnotation } from './contentSync';

export type SmoothCursorMode = 'off' | 'fast' | 'normal' | 'smooth';

export const DEFAULT_SMOOTH_CURSOR_MODE: SmoothCursorMode = 'normal';

export const SMOOTH_CURSOR_MS: Record<Exclude<SmoothCursorMode, 'off'>, number> = {
  fast: 80,
  normal: 130,
  smooth: 180,
};

const VALID_SMOOTH_CURSOR_MODES = new Set<SmoothCursorMode>([
  'off',
  'fast',
  'normal',
  'smooth',
]);

export function normalizeSmoothCursorMode(value: unknown): SmoothCursorMode {
  if (typeof value === 'string' && VALID_SMOOTH_CURSOR_MODES.has(value as SmoothCursorMode)) {
    return value as SmoothCursorMode;
  }
  return DEFAULT_SMOOTH_CURSOR_MODE;
}

export function resolveEffectiveSmoothCursorMode(params: {
  isDesktopViewport: boolean;
  reducedMotion: boolean;
  mode: SmoothCursorMode;
}): SmoothCursorMode {
  if (!params.isDesktopViewport || params.reducedMotion) {
    return 'off';
  }
  return params.mode;
}

/**
 * Annotation marking programmatic cursor jumps (e.g. tab view-state restoration
 * or jump-to-line) so the cursor snaps immediately without gliding across the editor.
 */
export const suppressCursorTransitionAnnotation = Annotation.define<boolean>();

const NO_TRANSITION_CLASS = 'cm-cursor-no-transition';

function createCursorTransitionSuppressorPlugin(): Extension {
  return ViewPlugin.fromClass(
    class {
      private pendingRaf1: number | null = null;
      private pendingRaf2: number | null = null;
      private destroyed = false;

      constructor(private readonly view: EditorView) {
        this.suppressForFrames(2);
      }

      update(update: ViewUpdate) {
        const shouldSuppress = update.transactions.some(
          (tr) =>
            Boolean(tr.annotation(suppressCursorTransitionAnnotation)) ||
            Boolean(tr.annotation(externalReloadAnnotation)),
        );
        if (shouldSuppress) {
          this.view.scrollDOM.classList.add(NO_TRANSITION_CLASS);
          this.cancelPendingFrames();
          this.view.requestMeasure({
            read: () => undefined,
            write: () => {
              if (this.destroyed) return;
              this.scheduleClearAfterFrames(1);
            },
          });
        }
      }

      destroy() {
        this.destroyed = true;
        this.cancelPendingFrames();
        this.view.scrollDOM.classList.remove(NO_TRANSITION_CLASS);
      }

      private suppressForFrames(frames: number) {
        this.view.scrollDOM.classList.add(NO_TRANSITION_CLASS);
        this.cancelPendingFrames();
        this.scheduleClearAfterFrames(frames);
      }

      private scheduleClearAfterFrames(frames: number) {
        if (typeof requestAnimationFrame !== 'function') {
          this.view.scrollDOM.classList.remove(NO_TRANSITION_CLASS);
          return;
        }
        if (frames <= 1) {
          this.pendingRaf1 = requestAnimationFrame(() => {
            this.pendingRaf1 = null;
            if (!this.destroyed) {
              this.view.scrollDOM.classList.remove(NO_TRANSITION_CLASS);
            }
          });
          return;
        }
        this.pendingRaf1 = requestAnimationFrame(() => {
          this.pendingRaf1 = null;
          if (this.destroyed) return;
          this.pendingRaf2 = requestAnimationFrame(() => {
            this.pendingRaf2 = null;
            if (!this.destroyed) {
              this.view.scrollDOM.classList.remove(NO_TRANSITION_CLASS);
            }
          });
        });
      }

      private cancelPendingFrames() {
        if (typeof cancelAnimationFrame !== 'function') return;
        if (this.pendingRaf1 !== null) {
          cancelAnimationFrame(this.pendingRaf1);
          this.pendingRaf1 = null;
        }
        if (this.pendingRaf2 !== null) {
          cancelAnimationFrame(this.pendingRaf2);
          this.pendingRaf2 = null;
        }
      }
    },
  );
}

export function createSmoothCursorExtension(mode: SmoothCursorMode): Extension {
  if (mode === 'off') {
    return [];
  }

  return [
    drawSelection(),
    EditorView.editorAttributes.of({
      class: `cm-smooth-cursor cm-smooth-cursor-${mode}`,
    }),
    createCursorTransitionSuppressorPlugin(),
  ];
}
