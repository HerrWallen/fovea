import { translate } from '../i18n/translations';
import {
  computeFormatEdit,
  computeMinimalSingleEdit,
  FormatCommand,
  FormatEditResult,
} from './markdown-format';

export type QuickCommandId =
  | 'checkbox'
  | 'link'
  | 'codeBlock'
  | 'inlineCode'
  | 'quote'
  | 'hr'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'ordered'
  | 'newSketch'
  | 'existingSketch'
  | 'insertTemplate';

export type QuickCommandMode = 'at' | 'shortcut';

export interface QuickCommandDef {
  id: QuickCommandId;
  shortcutDigit: '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | '0' | null;
  label: string;
  syntaxHint: string;
  keywords: string[];
  formatCommand?: FormatCommand;
}

function quickCommands(): QuickCommandDef[] {
  return [
    {
      id: 'checkbox',
      shortcutDigit: '1',
      label: translate('toolbar.checkbox'),
      syntaxHint: '- [ ]',
      keywords: ['checkbox', 'check', 'kryssruta', 'todo', 'uppgift', 'task', 'att göra'],
      formatCommand: 'checkbox',
    },
    {
      id: 'link',
      shortcutDigit: '2',
      label: translate('documentLinkPickerModal.linkToDocument'),
      syntaxHint: translate('quickCommands.linkSyntax'),
      keywords: ['länk', 'link', 'dokument', 'fil', 'doc', 'wiki'],
    },
    {
      id: 'codeBlock',
      shortcutDigit: '3',
      label: translate('quick-commands.codeBlock'),
      syntaxHint: '```',
      keywords: ['kodblock', 'kod', 'code', 'codeblock', 'fence', 'pre'],
      formatCommand: 'codeBlock',
    },
    {
      id: 'inlineCode',
      shortcutDigit: '4',
      label: translate('quickCommands.inlineCode'),
      syntaxHint: translate('quickCommands.codeSyntax'),
      keywords: ['inline', 'kod', 'code', 'backtick'],
      formatCommand: 'inlineCode',
    },
    {
      id: 'quote',
      shortcutDigit: '5',
      label: translate('toolbar.quote'),
      syntaxHint: '>',
      keywords: ['citat', 'quote', 'blockquote'],
      formatCommand: 'quote',
    },
    {
      id: 'hr',
      shortcutDigit: '6',
      label: translate('quick-commands.divider'),
      syntaxHint: '---',
      keywords: ['avskiljare', 'linje', 'hr', 'divider', 'separator', 'streck'],
      formatCommand: 'hr',
    },
    {
      id: 'h1',
      shortcutDigit: '7',
      label: translate('toolbar.heading1'),
      syntaxHint: '#',
      keywords: ['rubrik', 'rubrik 1', 'h1', 'heading', 'titel'],
      formatCommand: 'h1',
    },
    {
      id: 'h2',
      shortcutDigit: '8',
      label: translate('toolbar.heading2'),
      syntaxHint: '##',
      keywords: ['rubrik', 'rubrik 2', 'h2', 'heading', 'underrubrik'],
      formatCommand: 'h2',
    },
    {
      id: 'h3',
      shortcutDigit: '9',
      label: translate('toolbar.heading3'),
      syntaxHint: '###',
      keywords: ['rubrik', 'rubrik 3', 'h3', 'heading'],
      formatCommand: 'h3',
    },
    {
      id: 'bullet',
      shortcutDigit: '0',
      label: translate('toolbar.bulletedList'),
      syntaxHint: '-',
      keywords: ['punktlista', 'lista', 'bullet', 'punkter'],
      formatCommand: 'bullet',
    },
    {
      id: 'ordered',
      shortcutDigit: null,
      label: translate('toolbar.numberedList'),
      syntaxHint: '1.',
      keywords: ['numrerad', 'nummer', 'lista', 'ordered', '1.'],
      formatCommand: 'ordered',
    },
  ];
}

function sketchQuickCommands(): QuickCommandDef[] {
  return [
    {
      id: 'newSketch',
      shortcutDigit: null,
      label: translate('toolbar.insertNewSketch'),
      syntaxHint: translate('quickCommands.sketchSyntax'),
      keywords: ['skiss', 'rita', 'diagram', 'excalidraw', 'ny', 'sketch'],
    },
    {
      id: 'existingSketch',
      shortcutDigit: null,
      label: translate('toolbar.insertExistingSketch'),
      syntaxHint: '[…](.excalidraw.svg)',
      keywords: ['skiss', 'befintlig', 'diagram', 'excalidraw', 'länk', 'sketch'],
    },
  ];
}

/**
 * Returns true if an `@` typed at `atPos` is at the start of a line or
 * immediately preceded by a space or tab (never inside words or emails).
 */
export function canTriggerAtQuickCommand(doc: string, atPos: number): boolean {
  if (atPos < 0 || atPos >= doc.length || doc[atPos] !== '@') return false;
  if (atPos === 0) return true;
  const prev = doc[atPos - 1];
  return prev === '\n' || prev === ' ' || prev === '\t';
}

/**
 * Extracts the live filter text between `atPos` and `cursorPos`.
 * Returns `active: false` if `@` was removed, the cursor moved away,
 * or the user typed whitespace (space/newline).
 */
export function extractAtFilter(
  doc: string,
  atPos: number,
  cursorPos: number,
): { active: boolean; query: string } {
  if (atPos < 0 || atPos >= doc.length || doc[atPos] !== '@') {
    return { active: false, query: '' };
  }
  if (!canTriggerAtQuickCommand(doc, atPos)) {
    return { active: false, query: '' };
  }
  if (cursorPos <= atPos || cursorPos > doc.length) {
    return { active: false, query: '' };
  }
  const query = doc.slice(atPos + 1, cursorPos);
  if (/[\s\r\n]/.test(query)) {
    return { active: false, query: '' };
  }
  return { active: true, query };
}

export function commandForShortcut(digit: string): QuickCommandDef | undefined {
  return quickCommands().find((command) => command.shortcutDigit === digit);
}

/** Filters commands by label, syntax hint, and keywords. */
export function filterQuickCommands(
  query: string,
  options?: { includeSketches?: boolean; includeTemplates?: boolean },
): QuickCommandDef[] {
  const pool = quickCommands();
  if (options?.includeSketches) pool.push(...sketchQuickCommands());
  if (options?.includeTemplates) {
    pool.push({
      id: 'insertTemplate',
      shortcutDigit: null,
      label: translate('templates.insert'),
      syntaxHint: '',
      keywords: ['template', 'mall'],
    });
  }
  const q = query.trim().toLowerCase();
  if (!q) return pool;
  return pool.filter(
    (cmd) =>
      cmd.label.toLowerCase().includes(q) ||
      cmd.syntaxHint.toLowerCase().includes(q) ||
      cmd.keywords.some((kw) => kw.toLowerCase().includes(q)),
  );
}

/**
 * Applies a quick command to `doc` as a single minimal `FormatEditResult`
 * so CodeMirror records a single undoable step.
 *
 * In `'at'` mode, `[triggerFrom, triggerTo]` (`@` + filter text) is stripped
 * before running the command at `triggerFrom`.
 */
export function applyQuickCommandToDoc(
  doc: string,
  triggerFrom: number,
  triggerTo: number,
  commandId: QuickCommandId,
  mode: QuickCommandMode,
): FormatEditResult | null {
  const def = quickCommands().find((c) => c.id === commandId);
  if (!def || !def.formatCommand) return null;

  if (mode === 'at') {
    const cleanedDoc = doc.slice(0, triggerFrom) + doc.slice(triggerTo);
    const formatted = computeFormatEdit(
      cleanedDoc,
      triggerFrom,
      triggerFrom,
      def.formatCommand,
    );
    return computeMinimalSingleEdit(
      doc,
      formatted.doc,
      formatted.selectionFrom,
      formatted.selectionTo,
    );
  }

  return computeFormatEdit(doc, triggerFrom, triggerTo, def.formatCommand);
}

/**
 * Remaps an open quick-command / link-picker text range across a CodeMirror
 * `ChangeSet` (e.g. when a background image upload finishes while the modal is open).
 * Returns `null` if the change overlapped the range or invalidated `expectedSlice`.
 */
export function remapQuickSessionRange(
  changes: {
    iterChangedRanges: (fn: (fromA: number, toA: number) => void) => void;
    mapPos: (pos: number, assoc?: number) => number;
  },
  docStr: string,
  from: number,
  to: number,
  expectedSlice: string,
): { from: number; to: number } | null {
  let overlaps = false;
  changes.iterChangedRanges((fromA, toA) => {
    if (from === to) {
      if (fromA <= from && toA >= from) overlaps = true;
    } else if (fromA < to && toA > from) {
      overlaps = true;
    }
  });
  if (overlaps) return null;

  const nextFrom = changes.mapPos(from, 1);
  const nextTo = from === to ? nextFrom : changes.mapPos(to, -1);
  if (nextFrom < 0 || nextTo > docStr.length || nextFrom > nextTo) return null;
  if (docStr.slice(nextFrom, nextTo) !== expectedSlice) return null;
  return { from: nextFrom, to: nextTo };
}
