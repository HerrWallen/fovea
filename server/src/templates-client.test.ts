import { history, isolateHistory, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
  buildTemplateInsertion,
  frontmatterEnd,
  listTemplates,
  renderTemplate,
} from '../../web/src/lib/templates';
import { commandForShortcut, filterQuickCommands } from '../../web/src/lib/quick-commands';

const now = new Date(2026, 0, 3, 4, 5, 6);
const template = '---\ntitle: {{title}}\ndate: {{date}}\n---\nBODY';
const header = '---\ntitle: Möte\ndate: 2026-01-03\n---\n';

describe('template rendering', () => {
  it('uses the local date and time and supports all numeric codes', () => {
    expect(renderTemplate(
      '{{date}} {{time}} {{date:YYYY YY MM M DD D}} {{time:HH H mm m ss s}}',
      'Möte.md',
      now,
    )).toBe('2026-01-03 04:05 2026 26 01 1 03 3 04 4 05 5 06 6');
    expect(renderTemplate('{{date:DD/MM/YYYY}} {{time:HH:mm:ss}}', 'Möte.md', now))
      .toBe('03/01/2026 04:05:06');
  });

  it('expands unquoted titles, preserves unknown syntax, and uses an empty draft title', () => {
    expect(renderTemplate(template, 'Möten/Möte.MD', now)).toBe(header + 'BODY');
    expect(renderTemplate('{{title}}|{{foo}}|<% {{date}} %>|{{title:bad}}', '', now))
      .toBe('|{{foo}}|<% {{date}} %>|{{title:bad}}');
    expect(renderTemplate(template, 'Möte: Uppföljning.md', now)).toContain('title: Möte: Uppföljning\n');
  });
});

describe('frontmatter insertion', () => {
  it.each([
    '# Intro\n---\ntitle: later\n---\n',
    '---\nNo closing delimiter',
    '---\nOrdinary text\n---\n',
    '---\n# Markdown heading\n---\n',
    '---\nfoo: [\n---\n',
    ' ---\nfoo: bar\n---\n',
  ])('does not recognize a rule or invalid YAML in %j', (text) => {
    expect(frontmatterEnd(text)).toBeNull();
  });

  it.each([
    '---\n---',
    '\uFEFF---\r\ntitle: {{title}}\r\n---\r\n',
    '---\nkey: |\n  ---\n---\n',
  ])('finds the complete frontmatter in %j', (text) => {
    expect(frontmatterEnd(text + (text.endsWith('\n') ? 'body' : ''))).toBe(text.length);
  });

  function insert(doc: string, from: number, to = from, source = template, at = false) {
    const edit = buildTemplateInsertion(doc, from, to, source, 'Möte.md', now, at);
    let result = doc;
    for (const change of [...edit.changes].reverse()) {
      result = result.slice(0, change.from) + change.insert + result.slice(change.to);
    }
    return { result, anchor: edit.selection.anchor };
  }

  it('prepends the header and replaces the selection with the body', () => {
    expect(insert('left [selection] right', 5, 16)).toEqual({
      result: header + 'left BODY right',
      anchor: header.length + 'left BODY'.length,
    });
    expect(insert('tail', 0).result).toBe(header + 'BODYtail');
    expect(insert('', 0).result).toBe(header + 'BODY');
    expect(insert('tail', 4, 4, '---\ntitle: test\n---').result).toBe('---\ntitle: test\n---\ntail');
  });

  it('preserves existing frontmatter if the cursor or selection crosses it', () => {
    const existing = '---\ntags: [keep]\n---\n';
    const doc = existing + 'first second';
    expect(insert(doc, 4, existing.length + 5).result).toBe(existing + 'BODYfirst second');
    expect(insert(doc, existing.length + 6, doc.length).result).toBe(existing + 'first BODY');
    expect(insert(doc, existing.length, doc.length).result).toBe(existing + 'BODY');
    expect(insert(doc, 4, 4, 'No header').result).toBe(existing + 'No headerfirst second');
    const eof = existing.trimEnd();
    expect(insert(eof, eof.length).result).toBe(existing + 'BODY');
  });

  it('retains the document BOM and line endings and handles a BOM in the template', () => {
    const source = '\uFEFF---\r\ntitle: {{title}}\r\n---\r\nA\r\nB';
    const doc = '\uFEFFfirst\r\nsecond';
    expect(insert(doc, 6, 6, source).result).toBe('\uFEFF---\r\ntitle: Möte\r\n---\r\nfirstA\r\nB\r\nsecond');
    expect(insert('first', 2, 2, source).result).toBe('---\ntitle: Möte\n---\nfiA\nBrst');
    expect(insert('ordinary', 8, 8, 'before\n---\nafter').result).toBe('ordinarybefore\n---\nafter');
  });

  it('removes a quick-command trigger from frontmatter while preserving the original header', () => {
    const existing = '---\ntags: [keep]\n---\n';
    const doc = '---\n@mal\ntags: [keep]\n---\ntext';
    // The trigger was entered onto an existing blank line.
    expect(insert(doc, 4, 8, template, true).result)
      .toBe(existing.replace('tags', '\ntags') + 'BODYtext');
  });

  it('undoes both insertions and the trigger replacement in one isolated transaction', () => {
    const doc = 'left @mal right';
    let state = EditorState.create({ doc, extensions: [history()] });
    const dispatch = (transaction: ReturnType<EditorState['update']>) => { state = transaction.state; };
    dispatch(state.update({
      ...buildTemplateInsertion(doc, 5, 9, template, 'Möte.md', now, true),
      annotations: isolateHistory.of('full'),
    }));
    expect(state.doc.toString()).toBe(header + 'left BODY right');
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe(doc);
  });
});

describe('template picker data and quick commands', () => {
  it('lists only recursive Markdown files within the configured directory', () => {
    const files = ['Templates/Möten/Vecka.MD', 'Templates/Möte.md', 'Templates/notes.txt',
      'TemplatesOld/no.md', 'Projekt/other.md'];
    expect(listTemplates({ files, templatesDir: 'Templates', templatesDirStatus: 'autodetected' }))
      .toEqual([
        { path: 'Templates/Möten/Vecka.MD', folder: 'Möten', name: 'Vecka' },
        { path: 'Templates/Möte.md', folder: '', name: 'Möte' },
      ]);
    expect(listTemplates({ files, templatesDir: '', templatesDirStatus: 'none' })).toEqual([]);
    expect(listTemplates({ files, templatesDir: 'Templates', templatesDirStatus: 'missing' })).toEqual([]);
  });

  it('appends the template action after sketches, without a digit shortcut', () => {
    const base = filterQuickCommands('', { includeSketches: true });
    const extra = filterQuickCommands('', { includeSketches: true, includeTemplates: true });
    expect(extra.slice(0, -1)).toEqual(base);
    expect(extra.at(-1)).toMatchObject({ id: 'insertTemplate', shortcutDigit: null });
    for (const digit of '1234567890') {
      expect(commandForShortcut(digit)?.id).toBe(base.find((command) => command.shortcutDigit === digit)?.id);
    }
  });
});
