import { describe, expect, it } from 'vitest';
import { parseCalloutHeader } from '../../web/src/lib/callout.js';

describe('Callout-parser i Live Preview (callout.ts)', () => {
  it('tolkar standardtyper skiftlägesokänsligt med rätt färgfamilj och standardtitel', () => {
    expect(parseCalloutHeader('> [!note]')).toEqual({
      type: 'note',
      family: 'info',
      title: 'Note',
      foldModifier: undefined,
    });

    expect(parseCalloutHeader('> [!TIP] Egen titel')).toEqual({
      type: 'tip',
      family: 'tip',
      title: 'Egen titel',
      foldModifier: undefined,
    });

    expect(parseCalloutHeader('> [!danger] Akta')).toEqual({
      type: 'danger',
      family: 'danger',
      title: 'Akta',
      foldModifier: undefined,
    });

    expect(parseCalloutHeader('> [!important]')).toEqual({
      type: 'important',
      family: 'important',
      title: 'Important',
      foldModifier: undefined,
    });
  });

  it('strippar Obsidians viktecken + och - ur rubriken', () => {
    expect(parseCalloutHeader('> [!warning]-')).toEqual({
      type: 'warning',
      family: 'warning',
      title: 'Warning',
      foldModifier: '-',
    });

    expect(parseCalloutHeader('> [!important]+ Titel med plus')).toEqual({
      type: 'important',
      family: 'important',
      title: 'Titel med plus',
      foldModifier: '+',
    });

    expect(parseCalloutHeader('> [!note]- Rubrik')).toEqual({
      type: 'note',
      family: 'info',
      title: 'Rubrik',
      foldModifier: '-',
    });
  });

  it('ger okänd typ ett neutralt standardutseende med stor begynnelsebokstav', () => {
    expect(parseCalloutHeader('> [!custom]')).toEqual({
      type: 'custom',
      family: 'neutral',
      title: 'Custom',
      foldModifier: undefined,
    });

    expect(parseCalloutHeader('> [!egen] Min rubrik')).toEqual({
      type: 'egen',
      family: 'neutral',
      title: 'Min rubrik',
      foldModifier: undefined,
    });
  });

  it('tolkar INTE vanliga citat eller länkar som callouts', () => {
    expect(parseCalloutHeader('> vanlig text')).toBeNull();
    expect(parseCalloutHeader('> [länk](https://example.com)')).toBeNull();
    expect(parseCalloutHeader('> [ ] ej callout')).toBeNull();
    expect(parseCalloutHeader('vanlig text [!note]')).toBeNull();
  });
});
