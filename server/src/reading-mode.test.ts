import { describe, expect, it } from 'vitest';
import { containsReadingAnchor, lexReadingMarkdown, parseReadingDocument } from '../../web/src/lib/reading-mode';

describe('parseReadingDocument', () => {
  it('hides YAML and keeps the H1 and intro above H2 sections', () => {
    const source = [
      '\uFEFF---', 'title: A document', 'tags:', '  - guide', '---',
      '# Title', '', 'Introduction.', '', '## First', 'First paragraph.',
      '', '### Nested', 'Nested paragraph.', '', '## Second', 'Last paragraph.',
    ].join('\r\n');
    const { intro, sections } = parseReadingDocument(source);

    expect(intro.filter(({ type }) => type !== 'space')).toMatchObject([
      { type: 'heading', depth: 1, text: 'Title' },
      { type: 'paragraph', text: 'Introduction.' },
    ]);
    expect(sections.map(({ heading }) => heading.text)).toEqual(['First', 'Second']);
    expect(sections[0].body).toContainEqual(expect.objectContaining({ type: 'heading', depth: 3, text: 'Nested' }));
    expect(sections[1].body).toContainEqual(expect.objectContaining({ type: 'paragraph', text: 'Last paragraph.' }));
  });

  it('uses the shallowest available subheading depth if H2 is absent', () => {
    const { intro, sections } = parseReadingDocument('# Title\n\nIntro\n\n### Alpha\n#### Child\n### Beta');
    expect(intro[0]).toMatchObject({ type: 'heading', depth: 1, text: 'Title' });
    expect(sections.map(({ heading }) => heading.text)).toEqual(['Alpha', 'Beta']);
    expect(sections[0].body[0]).toMatchObject({ type: 'heading', depth: 4, text: 'Child' });
  });

  it('keeps the first H1 open and folds subsequent H1 headings when repeated without H2', () => {
    const { intro, sections } = parseReadingDocument('# Title\nIntro\n# Part A\n### Detail\n# Part B');
    expect(intro[0]).toMatchObject({ text: 'Title' });
    expect(sections.map(({ heading }) => heading.text)).toEqual(['Part A', 'Part B']);
    expect(sections[0].body[0]).toMatchObject({ text: 'Detail' });
    expect(parseReadingDocument('# Title\n\nWhole document').sections).toEqual([]);
  });

  it('renders documents without headings as a single flow', () => {
    const { intro, sections } = parseReadingDocument('Plain text\n\n- One\n- Two');
    expect(sections).toEqual([]);
    expect(intro.map(({ type }) => type)).toEqual(['paragraph', 'space', 'list']);
  });

  it('ignores headings inside backtick, tilde and indented code blocks and quotes', () => {
    const source = [
      '```md', '# Not the title', '## Not a section', '```', '',
      '~~~markdown', '## Also code', '~~~', '',
      '    ## Indented code', '', '> ## Quoted heading', '',
      '## Actual section', '', 'Body',
    ].join('\n');
    const { intro, sections } = parseReadingDocument(source);
    expect(sections.map(({ heading }) => heading.text)).toEqual(['Actual section']);
    expect(intro.filter(({ type }) => type === 'code')).toHaveLength(3);
    expect(intro).toContainEqual(expect.objectContaining({ type: 'blockquote' }));
  });

  it('keeps a horizontal rule and resolves reference links across sections', () => {
    const { intro, sections } = parseReadingDocument('---\n\n## One\n[Link][ref]\n\n## Two\n\n[ref]: https://example.com');
    expect(intro[0].type).toBe('hr');
    expect(sections[0].body[0]).toMatchObject({ tokens: [{ type: 'link', href: 'https://example.com' }] });
  });

  it('keeps section identities stable when prose changes, including duplicate headings', () => {
    const first = parseReadingDocument('## Same\n\n## Same').sections;
    const updated = parseReadingDocument('## Same\nNew prose\n\n## Same').sections;
    expect(first[0].id).not.toBe(first[1].id);
    expect(updated.map(({ id }) => id)).toEqual(first.map(({ id }) => id));
  });

  it('resolves reference links when parsing a callout body with the document definitions', () => {
    const { links } = parseReadingDocument('> [!NOTE]\n> [Read][ref]\n\n[ref]: https://example.com');
    expect(lexReadingMarkdown('[Read][ref]', links)[0]).toMatchObject({
      type: 'paragraph',
      tokens: [{ type: 'link', href: 'https://example.com' }],
    });
  });

  it('finds anchor targets in nested blocks of a section', () => {
    const { sections } = parseReadingDocument('## First\n\n> ### Quoted heading');
    expect(containsReadingAnchor(sections[0].body, 'quoted-heading')).toBe(true);
    expect(containsReadingAnchor(sections[0].body, 'missing')).toBe(false);
  });
});
