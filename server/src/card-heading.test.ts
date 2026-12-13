import { describe, expect, it, vi } from 'vitest';
import {
  replaceFirstMarkdownH1,
  stripMarkdownExtension,
  syncRenamedCardHeading,
} from '../../web/src/lib/card-heading.js';

describe('card-heading (web/src/lib/card-heading.ts)', () => {
  it('strips .md extension case-insensitively and trims whitespace', () => {
    expect(stripMarkdownExtension('Ny titel.md')).toBe('Ny titel');
    expect(stripMarkdownExtension('Notes/Ny titel.MD')).toBe('Ny titel');
    expect(stripMarkdownExtension('  Anteckning  .md')).toBe('Anteckning');
  });

  it('replaces the first H1 after YAML frontmatter while keeping frontmatter and body intact', () => {
    const input = [
      '---',
      '# Kommentar i YAML',
      'tags: [kaffe, ide]',
      '---',
      '',
      '# Gammal rubrik',
      '',
      'Brödtext som inte ska ändras.',
      '',
      '# Andra H1 förblir orörd',
    ].join('\n');

    const result = replaceFirstMarkdownH1(input, 'Ny titel');
    expect(result.changed).toBe(true);
    expect(result.content).toBe(
      [
        '---',
        '# Kommentar i YAML',
        'tags: [kaffe, ide]',
        '---',
        '',
        '# Ny titel',
        '',
        'Brödtext som inte ska ändras.',
        '',
        '# Andra H1 förblir orörd',
      ].join('\n'),
    );
  });

  it('supports YAML frontmatter terminated with ... and leaves unterminated frontmatter untouched', () => {
    const withDots = '---\ntitle: test\n...\n# Gammal\n';
    expect(replaceFirstMarkdownH1(withDots, 'Ny')).toEqual({
      changed: true,
      content: '---\ntitle: test\n...\n# Ny\n',
    });

    const unterminated = '---\ntitle: test\n# Gammal\n';
    expect(replaceFirstMarkdownH1(unterminated, 'Ny')).toEqual({
      changed: false,
      content: unterminated,
    });
  });

  it('leaves documents without an H1 or with only H2+ headings unchanged', () => {
    const noHeading = 'Bara vanlig brödtext utan rubrik.\n\nAndra stycket.\n';
    expect(replaceFirstMarkdownH1(noHeading, 'Ny anteckning')).toEqual({
      changed: false,
      content: noHeading,
    });

    const onlyH2 = '## Underrubrik\n### Nivå tre\n#InteEnRubrik\n    # Indenterat kodblock\n';
    expect(replaceFirstMarkdownH1(onlyH2, 'Ny anteckning')).toEqual({
      changed: false,
      content: onlyH2,
    });
  });

  it('skips # lines inside fenced code blocks (backticks and tildes) before the real H1', () => {
    const input = [
      '```bash',
      '# Kommentar i kodblock',
      'echo hej',
      '```',
      '',
      '~~~markdown',
      '# Inte heller denna',
      '~~~',
      '',
      '# Riktig rubrik',
      '',
      'Text efter.',
    ].join('\n');

    const result = replaceFirstMarkdownH1(input, 'Uppdaterad');
    expect(result.changed).toBe(true);
    expect(result.content).toBe(
      [
        '```bash',
        '# Kommentar i kodblock',
        'echo hej',
        '```',
        '',
        '~~~markdown',
        '# Inte heller denna',
        '~~~',
        '',
        '# Uppdaterad',
        '',
        'Text efter.',
      ].join('\n'),
    );

    const onlyCodeBlock = '```bash\n# Bara i kod\n```\n';
    expect(replaceFirstMarkdownH1(onlyCodeBlock, 'Uppdaterad')).toEqual({
      changed: false,
      content: onlyCodeBlock,
    });

    const listCodeBlock = [
      '- ```bash',
      '  # Kommentar i listans kodblock',
      '  echo hej',
      '  ```',
      '',
      '> ```python',
      '> # Kommentar i blockcitat',
      '> ```',
      '',
      '# Riktig rubrik efter listan',
    ].join('\n');
    expect(replaceFirstMarkdownH1(listCodeBlock, 'Ny rubrik')).toEqual({
      changed: true,
      content: [
        '- ```bash',
        '  # Kommentar i listans kodblock',
        '  echo hej',
        '  ```',
        '',
        '> ```python',
        '> # Kommentar i blockcitat',
        '> ```',
        '',
        '# Ny rubrik',
      ].join('\n'),
    });
  });

  it('preserves CRLF line endings and UTF-8 BOM', () => {
    const input = '\uFEFF---\r\ncreated: 2026-12-13\r\n---\r\n\r\n# Gammal rubrik\r\n\r\nRad två.\r\n';
    const result = replaceFirstMarkdownH1(input, 'Ny rubrik');
    expect(result.changed).toBe(true);
    expect(result.content).toBe(
      '\uFEFF---\r\ncreated: 2026-12-13\r\n---\r\n\r\n# Ny rubrik\r\n\r\nRad två.\r\n',
    );
  });

  it('handles leading/trailing spaces, closing hashes, and unchanged NFC-equivalent titles', () => {
    const spaced = '  #   Gammal rubrik   ###  \nText\n';
    expect(replaceFirstMarkdownH1(spaced, 'Ny titel')).toEqual({
      changed: true,
      content: '# Ny titel\nText\n',
    });

    const alreadySame = '#   Id\u00e9 om kaffe   \nText\n';
    expect(replaceFirstMarkdownH1(alreadySame, 'Ide\u0301 om kaffe')).toEqual({
      changed: false,
      content: alreadySame,
    });
  });

  it('syncs renamed card heading via readFile + saveFile with etag and reports updated format meta', async () => {
    const readFile = vi.fn(async () => ({
      path: 'Notes/Ny titel.md',
      name: 'Ny titel.md',
      etag: 'etag-1',
      mtime: '2026-12-13T10:00:00.000Z',
      content: '# Gammal\r\n\r\nText\r\n',
    }));
    const saveFile = vi.fn(async () => ({
      path: 'Notes/Ny titel.md',
      etag: 'etag-2',
      mtime: '2026-12-13T10:00:01.000Z',
      size: 20,
    }));

    const result = await syncRenamedCardHeading({
      path: 'Notes/Ny titel.md',
      name: 'Ny titel.md',
      readFile,
      saveFile,
    });

    expect(saveFile).toHaveBeenCalledWith(
      'Notes/Ny titel.md',
      '# Ny titel\r\n\r\nText\r\n',
      'etag-1',
      false,
    );
    expect(result).toMatchObject({
      status: 'updated',
      etag: 'etag-2',
      mtime: '2026-12-13T10:00:01.000Z',
      size: 20,
      content: '# Ny titel\n\nText\n',
      savedContent: '# Ny titel\n\nText\n',
      hasBom: false,
      lineEnding: '\r\n',
    });
  });

  it('returns read content and metadata on unchanged (protecting external edits) and returns error on conflict', async () => {
    const readNoH1 = vi.fn(async () => ({
      path: 'Notes/Utan.md',
      name: 'Utan.md',
      etag: 'etag-external-2',
      mtime: '2026-12-13T10:05:00.000Z',
      size: 32,
      content: 'Externt uppdaterad brödtext.\r\n',
    }));
    const saveFile = vi.fn();
    expect(
      await syncRenamedCardHeading({
        path: 'Notes/Utan.md',
        name: 'Utan.md',
        readFile: readNoH1,
        saveFile,
      }),
    ).toMatchObject({
      status: 'unchanged',
      etag: 'etag-external-2',
      mtime: '2026-12-13T10:05:00.000Z',
      size: 32,
      content: 'Externt uppdaterad brödtext.\n',
      savedContent: 'Externt uppdaterad brödtext.\n',
      hasBom: false,
      lineEnding: '\r\n',
    });
    expect(saveFile).not.toHaveBeenCalled();

    const conflict = new Error('Conflict');
    const readWithH1 = vi.fn(async () => ({
      path: 'Notes/Ny.md',
      name: 'Ny.md',
      etag: 'etag-1',
      mtime: '2026-12-13T10:00:00.000Z',
      content: '# Gammal\n',
    }));
    const failingSave = vi.fn(async () => {
      throw conflict;
    });
    expect(
      await syncRenamedCardHeading({
        path: 'Notes/Ny.md',
        name: 'Ny.md',
        readFile: readWithH1,
        saveFile: failingSave,
      }),
    ).toEqual({ status: 'error', error: conflict });
  });
});
