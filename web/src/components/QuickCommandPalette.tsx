import { translate } from '../i18n/translations';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  Code,
  CodeBlock,
  FileText,
  LinkSimple,
  ListBullets,
  ListNumbers,
  MagnifyingGlass,
  Minus,
  Quotes,
  ScribbleLoop,
  Shapes,
  TextHOne,
  TextHThree,
  TextHTwo,
} from '@phosphor-icons/react';
import {
  commandForShortcut,
  QuickCommandDef,
  QuickCommandId,
  QuickCommandMode,
} from '../lib/quick-commands';

export interface AnchorCoords {
  left: number;
  top: number;
  bottom: number;
}

interface QuickCommandPaletteProps {
  mode: QuickCommandMode;
  anchorCoords: AnchorCoords;
  query: string;
  onQueryChange: (nextQuery: string) => void;
  commands: QuickCommandDef[];
  activeIndex: number;
  onActiveIndexChange: (nextIndex: number) => void;
  onSelect: (commandId: QuickCommandId) => void;
  onDigitShortcutTriggered?: (digit: string) => void;
  onClose: () => void;
}

function CommandIcon({ id }: { id: QuickCommandId }) {
  switch (id) {
    case 'checkbox':
      return <CheckSquare size={15} weight="regular" />;
    case 'link':
      return <LinkSimple size={15} weight="regular" />;
    case 'codeBlock':
      return <CodeBlock size={15} weight="regular" />;
    case 'inlineCode':
      return <Code size={15} weight="regular" />;
    case 'quote':
      return <Quotes size={15} weight="regular" />;
    case 'hr':
      return <Minus size={15} weight="regular" />;
    case 'h1':
      return <TextHOne size={15} weight="regular" />;
    case 'h2':
      return <TextHTwo size={15} weight="regular" />;
    case 'h3':
      return <TextHThree size={15} weight="regular" />;
    case 'bullet':
      return <ListBullets size={15} weight="regular" />;
    case 'ordered':
      return <ListNumbers size={15} weight="regular" />;
    case 'newSketch':
      return <ScribbleLoop size={15} weight="regular" />;
    case 'insertTemplate':
      return <FileText size={15} weight="regular" />;
    case 'existingSketch':
      return <Shapes size={15} weight="regular" />;
  }
}

export function QuickCommandPalette({
  mode,
  anchorCoords,
  query,
  onQueryChange,
  commands,
  activeIndex,
  onActiveIndexChange,
  onSelect,
  onDigitShortcutTriggered,
  onClose,
}: QuickCommandPaletteProps) {
  const paletteRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: anchorCoords.left,
    top: anchorCoords.bottom + 6,
  });

  useEffect(() => {
    if (mode === 'shortcut') {
      inputRef.current?.focus();
    }
  }, [mode]);

  // Close when clicking outside the palette
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (paletteRef.current && target && !paletteRef.current.contains(target)) {
        onClose();
      }
    };
    window.addEventListener('mousedown', onMouseDown, true);
    return () => window.removeEventListener('mousedown', onMouseDown, true);
  }, [onClose]);

  useLayoutEffect(() => {
    const el = paletteRef.current;
    if (!el) return;
    const margin = 12;
    const gap = 6;
    const width = el.offsetWidth || 286;
    const height = el.offsetHeight || 320;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = anchorCoords.left;
    if (left + width > vw - margin) {
      left = Math.max(margin, vw - width - margin);
    }
    if (left < margin) {
      left = margin;
    }

    let top = anchorCoords.bottom + gap;
    if (top + height > vh - margin && anchorCoords.top - height - gap >= margin) {
      top = anchorCoords.top - height - gap;
    } else if (top + height > vh - margin) {
      top = Math.max(margin, vh - height - margin);
    }

    setPos({ left, top });
  }, [anchorCoords, commands.length, mode]);

  useEffect(() => {
    const listEl = listRef.current;
    if (!listEl) return;
    const activeEl = listEl.querySelector<HTMLElement>('.quick-command-item.is-selected');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, commands.length]);

  const digitsActive = query.trim().length === 0;
  const clampedIndex =
    commands.length > 0 ? Math.max(0, Math.min(activeIndex, commands.length - 1)) : -1;

  const handleShortcutInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (commands.length > 0) {
        onActiveIndexChange((clampedIndex + 1) % commands.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (commands.length > 0) {
        onActiveIndexChange((clampedIndex - 1 + commands.length) % commands.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (clampedIndex >= 0 && commands[clampedIndex]) {
        onSelect(commands[clampedIndex].id);
      }
      return;
    }
    if (
      digitsActive &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      /^[0-9]$/.test(e.key)
    ) {
      const match = commandForShortcut(e.key);
      if (match) {
        onDigitShortcutTriggered?.(e.key);
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent.stopImmediatePropagation();
        onSelect(match.id);
      }
    }
  };

  return (
    <div
      ref={paletteRef}
      className="quick-command-palette"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      role="dialog"
      aria-label={translate('quickCommandPalette.quickCommands')}
      onMouseDown={(e) => {
        if (mode === 'at') {
          // Keep editor focus intact while clicking in @-mode
          e.preventDefault();
        }
      }}
    >
      {mode === 'shortcut' && (
        <div className="quick-command-search">
          <MagnifyingGlass size={14} weight="regular" className="quick-command-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="quick-command-search-input"
            value={query}
            onChange={(e) => {
              onQueryChange(e.target.value);
              onActiveIndexChange(0);
            }}
            onKeyDown={handleShortcutInputKeyDown}
            placeholder={translate('quickCommandPalette.filterCommands')}
            aria-label={translate('quickCommandPalette.filterQuickCommands')}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      )}

      <div
        ref={listRef}
        className="quick-command-list"
        role="listbox"
        aria-label={translate('quickCommandPalette.availableCommands')}
      >
        {commands.length === 0 ? (
          <div className="quick-command-empty">{translate('quickCommandPalette.noCommandsMatch')}{query}”</div>
        ) : (
          commands.map((cmd, idx) => {
            const isSelected = idx === clampedIndex;
            return (
              <button
                key={cmd.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`quick-command-item${isSelected ? ' is-selected' : ''}`}
                onMouseEnter={() => onActiveIndexChange(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onSelect(cmd.id);
                }}
              >
                <span className="quick-command-item-icon">
                  <CommandIcon id={cmd.id} />
                </span>
                <span className="quick-command-item-label">{cmd.label}</span>
                <span className="quick-command-item-syntax">{cmd.syntaxHint}</span>
                {cmd.shortcutDigit && (
                  <kbd
                    className={`quick-command-kbd${digitsActive ? '' : ' is-dimmed'}`}
                    aria-hidden={!digitsActive}
                  >
                    {cmd.shortcutDigit}
                  </kbd>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
