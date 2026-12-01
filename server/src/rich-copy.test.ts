import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { markdownToSemanticHtml } from '../../web/src/lib/markdown-to-html.js';
import {
  appendRichHtmlToClipboard,
  extractSelectedMarkdown,
} from '../../web/src/editor/richCopy.js';

describe('markdownToSemanticHtml', () => {
  it('omvandlar rubriker h1–h6 och setext-rubriker samt strippar avslutande #', () => {
    const md = [
      '# Rubrik 1',
      '## Rubrik 2 ##',
      '### Rubrik 3',
      '#### Rubrik 4',
      '##### Rubrik 5',
      '###### Rubrik 6',
      '',
      'Setext 1',
      '===',
      '',
      'Setext 2',
      '---',
    ].join('\n');

    expect(markdownToSemanticHtml(md)).toBe(
      [
        '<h1>Rubrik 1</h1>',
        '<h2>Rubrik 2</h2>',
        '<h3>Rubrik 3</h3>',
        '<h4>Rubrik 4</h4>',
        '<h5>Rubrik 5</h5>',
        '<h6>Rubrik 6</h6>',
        '<h1>Setext 1</h1>',
        '<h2>Setext 2</h2>',
      ].join('\n'),
    );
  });

  it('omvandlar stycken, radbrytningar och inline-formatering utan temastyling', () => {
    const md =
      'Text med **fetstil**, *kursiv*, ~~genomstruken~~, <u>understruken</u>, `inline-kod` och radbrytning  \npå nästa rad.';
    const html = markdownToSemanticHtml(md);

    expect(html).toBe(
      '<p>Text med <strong>fetstil</strong>, <em>kursiv</em>, <del>genomstruken</del>, <u>understruken</u>, <code>inline-kod</code> och radbrytning<br>på nästa rad.</p>',
    );
    expect(html).not.toMatch(/style=|color:|background|font-family/i);
  });

  it('omvandlar kodblock (fenced, indragna och nästlade i blockcitat/listor) och HTML-escapar innehållet', () => {
    const fenced = '```ts\nconst ok = a < b && c > d;\n```';
    expect(markdownToSemanticHtml(fenced)).toBe(
      '<pre><code>const ok = a &lt; b &amp;&amp; c &gt; d;</code></pre>',
    );

    const indented = '    const x = "<tag>";\n    const y = 1 & 2;';
    expect(markdownToSemanticHtml(indented)).toBe(
      '<pre><code>const x = "&lt;tag&gt;";\nconst y = 1 &amp; 2;</code></pre>',
    );

    const quotedFenced = [
      '> ```ts',
      '> line 1',
      '>',
      '> line 2',
      '> ```',
    ].join('\n');
    expect(markdownToSemanticHtml(quotedFenced)).toBe(
      '<blockquote><pre><code>line 1\n\nline 2</code></pre></blockquote>',
    );

    const listFenced = [
      '- item',
      '  ```js',
      '  a()',
      '  b()',
      '  ```',
    ].join('\n');
    expect(markdownToSemanticHtml(listFenced)).toBe(
      '<ul><li><p>item</p><pre><code>a()\nb()</code></pre></li></ul>',
    );
  });

  it('omvandlar punktlistor, numrerade listor (inkl. start) och nästlade listor', () => {
    const md = [
      '- Ett',
      '  - Under 1',
      '  - Under 2',
      '- Två',
      '',
      '3. Tredje',
      '4. Fjärde',
    ].join('\n');

    expect(markdownToSemanticHtml(md)).toBe(
      [
        '<ul><li>Ett<ul><li>Under 1</li><li>Under 2</li></ul></li><li>Två</li></ul>',
        '<ol start="3"><li>Tredje</li><li>Fjärde</li></ol>',
      ].join('\n'),
    );
  });

  it('omvandlar checklistor till Unicode-rutor (☐ / ☑), inklusive nästlade checklistor', () => {
    const md = [
      '- [ ] Oklart',
      '  - [x] Delsteg klart',
      '- [x] Klart',
      '- [X] Versalt X',
    ].join('\n');

    expect(markdownToSemanticHtml(md)).toBe(
      '<ul><li>☐ Oklart<ul><li>☑ Delsteg klart</li></ul></li><li>☑ Klart</li><li>☑ Versalt X</li></ul>',
    );
  });

  it('omvandlar flerradiga och nästlade blockcitat utan läckande >-tecken samt horisontella linjer', () => {
    const md = [
      '> Första raden',
      '> andra raden',
      '>',
      '> > Nästlat citat',
      '',
      '---',
    ].join('\n');

    expect(markdownToSemanticHtml(md)).toBe(
      [
        '<blockquote><p>Första raden\nandra raden</p>\n<blockquote><p>Nästlat citat</p></blockquote></blockquote>',
        '<hr>',
      ].join('\n'),
    );
  });

  it('omvandlar GFM-tabeller med inline-formatering, tomma celler, korta och långa rader', () => {
    const md = [
      '| Namn | Status | Kod |',
      '| :--- | :---: | ---: |',
      '| **Alpha** | [Länk](https://example.com) | `a \\| b` |',
      '| | X | |',
      '| 1 |',
      '| 1 | 2 | 3 | 4 |',
    ].join('\n');

    expect(markdownToSemanticHtml(md)).toBe(
      [
        '<table><thead><tr><th>Namn</th><th>Status</th><th>Kod</th></tr></thead><tbody>',
        '<tr><td><strong>Alpha</strong></td><td><a href="https://example.com">Länk</a></td><td><code>a | b</code></td></tr>',
        '<tr><td></td><td>X</td><td></td></tr>',
        '<tr><td>1</td><td></td><td></td></tr>',
        '<tr><td>1</td><td>2</td><td>3</td></tr>',
        '</tbody></table>',
      ].join(''),
    );
  });

  it('behåller externa länkar (inkl. avkodning av &-entiteter) och gör interna/wikilänkar till vanlig text', () => {
    const md =
      [
        '[HTTPS](https://example.com/path?a=1&amp;b=2 "Titel &amp; info")',
        '[HTTP](http://example.org)',
        '[Mail](mailto:test@example.se)',
        '<https://auto.example.com?x=1&amp;y=2>',
        '<user@example.se>',
        '[Ref][r1]',
        '[Anteckning](anteckning.md)',
        '[Relativ](./mapp/fil.md)',
        '[[Min anteckning]]',
        '[[mål|Visningsnamn]]',
      ].join(' · ') + '\n\n[r1]: https://ref.example.com?r=1&amp;v=2';

    const html = markdownToSemanticHtml(md);
    expect(html).toContain(
      '<a href="https://example.com/path?a=1&amp;b=2" title="Titel &amp; info">HTTPS</a>',
    );
    expect(html).not.toContain('&amp;amp;');
    expect(html).toContain('<a href="http://example.org">HTTP</a>');
    expect(html).toContain('<a href="mailto:test@example.se">Mail</a>');
    expect(html).toContain(
      '<a href="https://auto.example.com?x=1&amp;y=2">https://auto.example.com?x=1&amp;y=2</a>',
    );
    expect(html).toContain('<a href="mailto:user@example.se">user@example.se</a>');
    expect(html).toContain('<a href="https://ref.example.com?r=1&amp;v=2">Ref</a>');

    expect(html).toContain('Anteckning · Relativ · Min anteckning · Visningsnamn');
    expect(html).not.toContain('anteckning.md');
    expect(html).not.toContain('./mapp/fil.md');
    expect(html).not.toContain('[[Min anteckning]]');
    expect(html).not.toContain('mål');
  });

  it('behåller externa bilder (inkl. avkodade &-entiteter) och utelämnar lokala bilder utan att lämna tomma stycken', () => {
    const md = [
      '![Extern bild](https://example.com/foto.png?w=800&amp;h=600 "Min bild")',
      '',
      '![Ref bild][img1]',
      '',
      '![Lokal bild](bilagor/foto.png)',
      '',
      '![[lokal-obsidian.png]]',
      '',
      'Text före ![lokal](a.png) och efter.',
      '',
      '[img1]: https://example.com/ref.png?a=1&amp;b=2',
    ].join('\n');

    expect(markdownToSemanticHtml(md)).toBe(
      [
        '<p><img src="https://example.com/foto.png?w=800&amp;h=600" alt="Extern bild" title="Min bild"></p>',
        '<p><img src="https://example.com/ref.png?a=1&amp;b=2" alt="Ref bild"></p>',
        '<p>Text före  och efter.</p>',
      ].join('\n'),
    );
  });

  it('escapar rå HTML/XSS, blockerar kodade javascript:-länkar och har ingen temastyling', () => {
    const md = [
      '<script>alert("xss")</script>',
      '',
      '[Klicka](javascript:alert(1)) [Entitet](&#106;avascript:alert(1)) och ![img](data:image/png;base64,AAAA)',
      '',
      '<img src="https://evil.test/x.png" onerror="alert(1)">',
    ].join('\n');

    const html = markdownToSemanticHtml(md);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="&#106;');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert("xss")&lt;/script&gt;');
    expect(html).toContain('<p>Klicka Entitet och</p>');
    expect(html).not.toMatch(/style=|color:|background|font-family/i);
  });

  it('hanterar extremt djup nästling utan RangeError', () => {
    const deepQuotes = `${'> '.repeat(4000)}hej`;
    expect(() => markdownToSemanticHtml(deepQuotes)).not.toThrow();
    const html = markdownToSemanticHtml(deepQuotes);
    expect(html).toContain('hej');
    expect(html).toContain('<blockquote>');
  });
});

describe('richCopy CodeMirror-hjälpare', () => {
  it('extraherar markerad Markdown och returnerar null vid tom markering', () => {
    const doc = '# Rubrik\n\nHej **världen**!';
    const emptyState = EditorState.create({
      doc,
      selection: EditorSelection.cursor(2),
    });
    expect(extractSelectedMarkdown(emptyState)).toBeNull();

    const rangeState = EditorState.create({
      doc,
      selection: EditorSelection.range(10, 25),
    });
    expect(extractSelectedMarkdown(rangeState)).toBe('Hej **världen**');

    const multiState = EditorState.create({
      doc,
      selection: EditorSelection.create([
        EditorSelection.range(0, 8),
        EditorSelection.range(10, 13),
      ]),
      extensions: [EditorState.allowMultipleSelections.of(true)],
    });
    expect(extractSelectedMarkdown(multiState)).toBe('# Rubrik\nHej');
  });

  it('skriver text/html till clipboardData utan att skada text/plain och tål omvandlingsfel', () => {
    const store = new Map<string, string>([['text/plain', '# Rubrik\n\n**Fet**']]);
    const fakeEvent = {
      clipboardData: {
        setData: (type: string, value: string) => {
          store.set(type, value);
        },
        getData: (type: string) => store.get(type) ?? '',
      },
    } as unknown as ClipboardEvent;

    const ok = appendRichHtmlToClipboard(fakeEvent, store.get('text/plain')!);
    expect(ok).toBe(true);
    expect(store.get('text/plain')).toBe('# Rubrik\n\n**Fet**');
    expect(store.get('text/html')).toBe('<h1>Rubrik</h1>\n<p><strong>Fet</strong></p>');

    // Om HTML-omvandlingen kastar fel behålls text/plain orört
    const errStore = new Map<string, string>([['text/plain', 'Rå text']]);
    const errEvent = {
      clipboardData: {
        setData: (type: string, value: string) => {
          errStore.set(type, value);
        },
      },
    } as unknown as ClipboardEvent;

    const failed = appendRichHtmlToClipboard(errEvent, 'Rå text', () => {
      throw new Error('simulated failure');
    });
    expect(failed).toBe(false);
    expect(errStore.get('text/plain')).toBe('Rå text');
    expect(errStore.has('text/html')).toBe(false);
  });
});
