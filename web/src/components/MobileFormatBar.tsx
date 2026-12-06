import { translate } from '../i18n/translations';
import { useEffect, useState } from 'react';
import {
  ArrowCounterClockwise,
  CaretDown,
  CheckSquare,
  Keyboard,
  ListBullets,
  TextIndent,
  TextOutdent,
} from '@phosphor-icons/react';
import type { FormatCommand } from '../lib/markdown-format';

interface MobileFormatBarProps {
  visible: boolean;
  onFormat: (cmd: FormatCommand) => void;
  onIndent: (direction: 'indent' | 'outdent') => void;
  onUndo: () => void;
  onDismissKeyboard: () => void;
}

/**
 * Compact, horizontally scrollable single-row formatting bar anchored directly above the
 * touch soft keyboard via `window.visualViewport` (with safe-area bottom fallback).
 * Uses `onPointerDown` + `preventDefault` so tapping format buttons never dismisses the keyboard.
 */
export function MobileFormatBar({
  visible,
  onFormat,
  onIndent,
  onUndo,
  onDismissKeyboard,
}: MobileFormatBarProps) {
  const [bottomOffset, setBottomOffset] = useState(0);

  useEffect(() => {
    if (!visible) {
      setBottomOffset(0);
      return;
    }

    const vv = window.visualViewport;
    if (!vv) return;

    const updatePosition = () => {
      // Distance between layout viewport bottom and visual viewport bottom = soft keyboard height
      const keyboardHeight = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setBottomOffset(Math.round(keyboardHeight));
    };

    updatePosition();
    vv.addEventListener('resize', updatePosition);
    vv.addEventListener('scroll', updatePosition);
    window.addEventListener('resize', updatePosition);

    return () => {
      vv.removeEventListener('resize', updatePosition);
      vv.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
    };
  }, [visible]);

  if (!visible) return null;

  const keepFocus = (e: React.PointerEvent) => {
    e.preventDefault();
  };

  return (
    <div
      className="mobile-format-bar"
      role="toolbar"
      aria-label={translate('mobileFormatBar.mobileFormatting')}
      style={{
        bottom: `${bottomOffset}px`,
        paddingBottom: bottomOffset > 0 ? '4px' : 'max(4px, env(safe-area-inset-bottom))',
      }}
    >
      <div className="mobile-format-scroll no-scrollbar">
        <button
          type="button"
          className="mobile-fmt-btn mobile-fmt-text"
          aria-label={translate('mobileFormatBar.heading')}
          title={translate('mobileFormatBar.switchHeadingLevel')}
          onPointerDown={keepFocus}
          onClick={() => onFormat('headingCycle')}
        >
          H
        </button>
        <button
          type="button"
          className="mobile-fmt-btn mobile-fmt-text fmt-bold"
          aria-label={translate('toolbar.bold')}
          onPointerDown={keepFocus}
          onClick={() => onFormat('bold')}
        >
          B
        </button>
        <button
          type="button"
          className="mobile-fmt-btn mobile-fmt-text fmt-italic"
          aria-label={translate('toolbar.italic')}
          onPointerDown={keepFocus}
          onClick={() => onFormat('italic')}
        >
          {translate('toolbar.italicSymbol')}
        </button>
        <button
          type="button"
          className="mobile-fmt-btn mobile-fmt-text fmt-underline"
          aria-label={translate('toolbar.underline')}
          onPointerDown={keepFocus}
          onClick={() => onFormat('underline')}
        >
          U
        </button>

        <span className="mobile-fmt-sep" aria-hidden="true" />

        <button
          type="button"
          className="mobile-fmt-btn"
          aria-label={translate('toolbar.bulletedList')}
          onPointerDown={keepFocus}
          onClick={() => onFormat('bullet')}
        >
          <ListBullets size={18} weight="regular" />
        </button>
        <button
          type="button"
          className="mobile-fmt-btn"
          aria-label={translate('toolbar.checkbox')}
          onPointerDown={keepFocus}
          onClick={() => onFormat('checkbox')}
        >
          <CheckSquare size={18} weight="regular" />
        </button>
        <button
          type="button"
          className="mobile-fmt-btn"
          aria-label={translate('mobileFormatBar.indentListItem')}
          onPointerDown={keepFocus}
          onClick={() => onIndent('indent')}
        >
          <TextIndent size={18} weight="regular" />
        </button>
        <button
          type="button"
          className="mobile-fmt-btn"
          aria-label={translate('mobileFormatBar.outdentListItem')}
          onPointerDown={keepFocus}
          onClick={() => onIndent('outdent')}
        >
          <TextOutdent size={18} weight="regular" />
        </button>

        <span className="mobile-fmt-sep" aria-hidden="true" />

        <button
          type="button"
          className="mobile-fmt-btn"
          aria-label={translate('workspace.undo')}
          onPointerDown={keepFocus}
          onClick={onUndo}
        >
          <ArrowCounterClockwise size={17} weight="regular" />
        </button>
      </div>

      <button
        type="button"
        className="mobile-fmt-btn mobile-fmt-dismiss"
        aria-label={translate('mobileFormatBar.hideKeyboard')}
        title={translate('mobileFormatBar.hideKeyboard')}
        onPointerDown={keepFocus}
        onClick={onDismissKeyboard}
      >
        <span className="mobile-fmt-dismiss-icon" aria-hidden="true">
          <Keyboard size={16} weight="regular" />
          <CaretDown size={10} weight="bold" />
        </span>
      </button>
    </div>
  );
}
