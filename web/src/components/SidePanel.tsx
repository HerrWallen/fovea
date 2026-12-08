import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  SIDE_PANEL_TRANSITION_MS,
  computeSidePanelFrame,
  type SidePanelFrame,
} from '../lib/side-panel';
import './SidePanel.css';

interface SidePanelProps {
  open: boolean;
  skipExitAnimation?: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  canClose?: boolean;
  onEscape?: () => boolean | void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  className?: string;
  backdropClassName?: string;
  panelRef?: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function SidePanel({
  open,
  skipExitAnimation = false,
  anchorRef,
  onClose,
  canClose = true,
  onEscape,
  ariaLabel,
  ariaLabelledBy,
  className,
  backdropClassName,
  panelRef,
  children,
}: SidePanelProps) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);
  const [sessionKey, setSessionKey] = useState(0);
  const prevOpenRef = useRef(open);
  const [frame, setFrame] = useState<SidePanelFrame>(() =>
    computeSidePanelFrame(null, {
      width: typeof window !== 'undefined' ? window.innerWidth : 1280,
      height: typeof window !== 'undefined' ? window.innerHeight : 800,
    }),
  );

  const internalPanelRef = useRef<HTMLDivElement | null>(null);
  const exitTimerRef = useRef<number | null>(null);
  const enterRafRef = useRef<number | null>(null);

  const setCombinedPanelRef = useCallback(
    (node: HTMLDivElement | null) => {
      internalPanelRef.current = node;
      if (panelRef) {
        (panelRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    [panelRef],
  );

  useEffect(() => {
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (enterRafRef.current !== null) {
      window.cancelAnimationFrame(enterRafRef.current);
      enterRafRef.current = null;
    }

    const reduced = prefersReducedMotion();
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open) {
      if (!wasOpen) {
        setSessionKey((k) => k + 1);
      }
      setMounted(true);
      if (reduced) {
        setVisible(true);
      } else {
        setVisible(false);
        enterRafRef.current = window.requestAnimationFrame(() => {
          enterRafRef.current = window.requestAnimationFrame(() => {
            setVisible(true);
            enterRafRef.current = null;
          });
        });
      }
      return;
    }

    if (!mounted) return;

    if (skipExitAnimation || reduced) {
      setVisible(false);
      setMounted(false);
      return;
    }

    setVisible(false);
    exitTimerRef.current = window.setTimeout(() => {
      setMounted(false);
      exitTimerRef.current = null;
    }, SIDE_PANEL_TRANSITION_MS);

    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
      if (enterRafRef.current !== null) {
        window.cancelAnimationFrame(enterRafRef.current);
        enterRafRef.current = null;
      }
    };
  }, [open, skipExitAnimation, mounted]);

  useLayoutEffect(() => {
    if (!mounted) return;

    const applyFrame = (next: SidePanelFrame) => {
      setFrame((prev) =>
        prev.mode === next.mode &&
        prev.top === next.top &&
        prev.right === next.right &&
        prev.width === next.width &&
        prev.height === next.height &&
        prev.borderTopRightRadius === next.borderTopRightRadius &&
        prev.borderBottomRightRadius === next.borderBottomRightRadius
          ? prev
          : next,
      );
    };

    const updateFrame = () => {
      const anchor = anchorRef.current;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      if (!anchor) {
        applyFrame(computeSidePanelFrame(null, viewport));
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const computed = window.getComputedStyle(anchor);
      applyFrame(
        computeSidePanelFrame(rect, viewport, {
          topRight: computed.borderTopRightRadius,
          bottomRight: computed.borderBottomRightRadius,
        }),
      );
    };

    const handleScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && internalPanelRef.current?.contains(target)) {
        return;
      }
      updateFrame();
    };

    const paperStage = anchorRef.current?.closest('.paper-stage') ?? null;
    const handleTransitionEnd = (event: Event) => {
      if (event.target === paperStage) {
        updateFrame();
      }
    };

    updateFrame();

    const anchor = anchorRef.current;
    const ro =
      typeof ResizeObserver !== 'undefined' && anchor
        ? new ResizeObserver(() => updateFrame())
        : null;
    if (ro && anchor) {
      ro.observe(anchor);
    }

    window.addEventListener('resize', updateFrame);
    window.addEventListener('scroll', handleScroll, true);
    paperStage?.addEventListener('transitionend', handleTransitionEnd);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', updateFrame);
      window.removeEventListener('scroll', handleScroll, true);
      paperStage?.removeEventListener('transitionend', handleTransitionEnd);
    };
  }, [mounted, anchorRef]);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (onEscape?.() === true) {
          return;
        }
        if (canClose) {
          onClose();
        }
        return;
      }

      if (e.key === 'Tab') {
        const root = internalPanelRef.current;
        if (!root) return;
        const focusables = Array.from(
          root.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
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

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, canClose, onClose, onEscape]);

  if (!mounted) {
    return null;
  }

  const isExiting = !open;
  const isFullscreen = frame.mode === 'fullscreen';

  const panelStyle: React.CSSProperties = isFullscreen
    ? {
        top: 0,
        right: 0,
        width: '100vw',
        height: '100dvh',
        borderTopRightRadius: '0px',
        borderBottomRightRadius: '0px',
      }
    : {
        top: `${frame.top}px`,
        right: `${frame.right}px`,
        width: `${frame.width}px`,
        height: `${frame.height}px`,
        borderTopRightRadius: frame.borderTopRightRadius,
        borderBottomRightRadius: frame.borderBottomRightRadius,
      };

  return (
    <div
      className={[
        'side-panel-backdrop',
        isExiting ? 'is-exiting' : '',
        backdropClassName ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && open && canClose) {
          onClose();
        }
      }}
    >
      <div
        ref={setCombinedPanelRef}
        className={[
          'side-panel',
          visible ? 'is-open' : '',
          isExiting ? 'is-exiting' : '',
          isFullscreen ? 'is-fullscreen' : '',
          className ?? '',
        ]
          .filter(Boolean)
          .join(' ')}
        style={panelStyle}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
      >
        <Fragment key={sessionKey}>{children}</Fragment>
      </div>
    </div>
  );
}
