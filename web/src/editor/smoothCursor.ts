import { Annotation, Extension, findClusterBreak, RangeSetBuilder } from '@codemirror/state';
import {
  Decoration,
  DecorationSet,
  drawSelection,
  EditorView,
  layer,
  RectangleMarker,
  ViewPlugin,
  ViewUpdate,
} from '@codemirror/view';
import { externalReloadAnnotation } from './contentSync';

export type SmoothCursorMode = 'off' | 'fast' | 'normal' | 'smooth';
export type CursorStyle = 'line' | 'block';

export const DEFAULT_SMOOTH_CURSOR_MODE: SmoothCursorMode = 'normal';
export const DEFAULT_CURSOR_STYLE: CursorStyle = 'line';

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

const VALID_CURSOR_STYLES = new Set<CursorStyle>(['line', 'block']);

export function normalizeSmoothCursorMode(value: unknown): SmoothCursorMode {
  if (typeof value === 'string' && VALID_SMOOTH_CURSOR_MODES.has(value as SmoothCursorMode)) {
    return value as SmoothCursorMode;
  }
  return DEFAULT_SMOOTH_CURSOR_MODE;
}

export function normalizeCursorStyle(value: unknown): CursorStyle {
  if (typeof value === 'string' && VALID_CURSOR_STYLES.has(value as CursorStyle)) {
    return value as CursorStyle;
  }
  return DEFAULT_CURSOR_STYLE;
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

export function resolveEffectiveCursorStyle(params: {
  isDesktopViewport: boolean;
  style: CursorStyle;
}): CursorStyle {
  if (!params.isDesktopViewport) {
    return 'line';
  }
  return params.style;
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

const BLOCK_CURSOR_MIN_WIDTH = 8;
const BLOCK_CURSOR_FALLBACK_WIDTH = 9;
const BLINK_A_CLASS = 'cm-block-cursor-blink-a';
const BLINK_B_CLASS = 'cm-block-cursor-blink-b';

const blockCursorCharDecoration = Decoration.mark({
  class: 'cm-block-cursor-char',
});

function buildBlockCursorCharDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  if (!view.hasFocus || view.composing) {
    return builder.finish();
  }
  const main = view.state.selection.main;
  if (!main.empty) {
    return builder.finish();
  }
  const head = main.head;
  const line = view.state.doc.lineAt(head);
  if (head >= line.to) {
    return builder.finish();
  }
  const nextOffset = findClusterBreak(line.text, head - line.from, true);
  const nextHead = Math.min(line.to, line.from + nextOffset);
  if (nextHead > head) {
    builder.add(head, nextHead, blockCursorCharDecoration);
  }
  return builder.finish();
}

function createBlockCursorCharPlugin(): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      parityA = true;

      constructor(view: EditorView) {
        this.decorations = buildBlockCursorCharDecorations(view);
      }

      update(update: ViewUpdate) {
        if (update.selectionSet || update.focusChanged) {
          this.parityA = !this.parityA;
        }
        if (
          update.docChanged ||
          update.selectionSet ||
          update.focusChanged ||
          update.viewportChanged
        ) {
          this.decorations = buildBlockCursorCharDecorations(update.view);
        }
      }
    },
    {
      decorations: (p) => p.decorations,
      provide: (p) =>
        EditorView.editorAttributes.of((view) => ({
          class: view.plugin(p)?.parityA === false ? BLINK_B_CLASS : BLINK_A_CLASS,
        })),
    },
  );
  return plugin;
}

function createBlockCursorLayer(): Extension {
  return layer({
    above: true,
    class: 'cm-block-cursor-layer',
    update(update) {
      return (
        update.docChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.geometryChanged ||
        update.viewportChanged
      );
    },
    markers(view) {
      if (!view.hasFocus) {
        return [];
      }
      const main = view.state.selection.main;
      if (!main.empty) {
        return [];
      }
      const head = main.head;
      const line = view.state.doc.lineAt(head);
      const scaleX = view.scaleX || 1;
      const scaleY = view.scaleY || 1;
      const base = view.scrollDOM.getBoundingClientRect();

      let left: number;
      let top: number;
      let width: number;
      let height: number;

      const charRect = head < line.to ? view.coordsForChar(head) : null;
      if (charRect && charRect.right >= charRect.left && charRect.bottom > charRect.top) {
        left = (charRect.left - base.left) / scaleX + view.scrollDOM.scrollLeft;
        top = (charRect.top - base.top) / scaleY + view.scrollDOM.scrollTop;
        width = Math.max(BLOCK_CURSOR_MIN_WIDTH, (charRect.right - charRect.left) / scaleX);
        height = (charRect.bottom - charRect.top) / scaleY;
      } else {
        const posRect = view.coordsAtPos(head, main.assoc || 1);
        if (!posRect) {
          return [];
        }
        left = (posRect.left - base.left) / scaleX + view.scrollDOM.scrollLeft;
        top = (posRect.top - base.top) / scaleY + view.scrollDOM.scrollTop;
        width = BLOCK_CURSOR_FALLBACK_WIDTH;
        height = Math.max(1, (posRect.bottom - posRect.top) / scaleY);
      }

      return [new RectangleMarker('cm-block-cursor-rect', left, top, width, height)];
    },
  });
}

export function createSmoothCursorExtension(
  mode: SmoothCursorMode,
  style: CursorStyle = DEFAULT_CURSOR_STYLE,
): Extension {
  if (mode === 'off' && style === 'line') {
    return [];
  }

  const classes: string[] = [];
  if (mode !== 'off') {
    classes.push('cm-smooth-cursor', `cm-smooth-cursor-${mode}`);
  }
  if (style === 'block') {
    classes.push('cm-block-cursor');
  }

  const extensions: Extension[] = [
    drawSelection(),
    EditorView.editorAttributes.of({
      class: classes.join(' '),
    }),
  ];

  if (mode !== 'off') {
    extensions.push(createCursorTransitionSuppressorPlugin());
  }

  if (style === 'block') {
    extensions.push(createBlockCursorLayer(), createBlockCursorCharPlugin());
  }

  return extensions;
}
