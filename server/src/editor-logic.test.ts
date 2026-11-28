import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeFormatEdit } from '../../web/src/lib/markdown-format.js';
import {
  computeDocumentStats,
  computeFocusParagraphRange,
  countWords,
} from '../../web/src/lib/editor-stats.js';
import { AutosaveController } from '../../web/src/lib/autosave.js';

describe('Markdown-formateringskommandon', () => {
  it('applicerar och tar bort fetstil, kursiv, understruken (<u>...</u>) och genomstruken', () => {
    // Fetstil
    const boldOn = computeFormatEdit('Hej världen', 4, 11, 'bold');
    expect(boldOn.doc).toBe('Hej **världen**');
    const boldOff = computeFormatEdit(boldOn.doc, boldOn.selectionFrom, boldOn.selectionTo, 'bold');
    expect(boldOff.doc).toBe('Hej världen');

    // Kursiv
    const italicOn = computeFormatEdit('Hej världen', 4, 11, 'italic');
    expect(italicOn.doc).toBe('Hej *världen*');
    const italicOff = computeFormatEdit(
      italicOn.doc,
      italicOn.selectionFrom,
      italicOn.selectionTo,
      'italic',
    );
    expect(italicOff.doc).toBe('Hej världen');

    // Understruken som <u>...</u>
    const uOn = computeFormatEdit('Viktigt ord', 0, 7, 'underline');
    expect(uOn.doc).toBe('<u>Viktigt</u> ord');
    const uOff = computeFormatEdit(uOn.doc, uOn.selectionFrom, uOn.selectionTo, 'underline');
    expect(uOff.doc).toBe('Viktigt ord');

    // Genomstruken
    const sOn = computeFormatEdit('Gammalt', 0, 7, 'strikethrough');
    expect(sOn.doc).toBe('~~Gammalt~~');
    const sOff = computeFormatEdit(sOn.doc, sOn.selectionFrom, sOn.selectionTo, 'strikethrough');
    expect(sOff.doc).toBe('Gammalt');
  });

  it('hanterar rubriker H1–H3 med byte av nivå och toggle av', () => {
    const h1 = computeFormatEdit('Min rubrik', 0, 0, 'h1');
    expect(h1.doc).toBe('# Min rubrik');

    const h2 = computeFormatEdit(h1.doc, 2, 2, 'h2');
    expect(h2.doc).toBe('## Min rubrik');

    const h3 = computeFormatEdit(h2.doc, 3, 3, 'h3');
    expect(h3.doc).toBe('### Min rubrik');

    const off = computeFormatEdit(h3.doc, 4, 4, 'h3');
    expect(off.doc).toBe('Min rubrik');
  });

  it('hanterar punktlista, numrerad lista, bockruta, citat och kod', () => {
    const text = 'Rad ett\nRad två';

    const bullet = computeFormatEdit(text, 0, text.length, 'bullet');
    expect(bullet.doc).toBe('- Rad ett\n- Rad två');
    expect(computeFormatEdit(bullet.doc, 0, bullet.doc.length, 'bullet').doc).toBe(text);

    const ordered = computeFormatEdit(text, 0, text.length, 'ordered');
    expect(ordered.doc).toBe('1. Rad ett\n2. Rad två');
    expect(computeFormatEdit(ordered.doc, 0, ordered.doc.length, 'ordered').doc).toBe(text);

    const checkbox = computeFormatEdit(text, 0, text.length, 'checkbox');
    expect(checkbox.doc).toBe('- [ ] Rad ett\n- [ ] Rad två');
    expect(computeFormatEdit(checkbox.doc, 0, checkbox.doc.length, 'checkbox').doc).toBe(text);

    const quote = computeFormatEdit('Ett citat', 0, 9, 'quote');
    expect(quote.doc).toBe('> Ett citat');
    expect(computeFormatEdit(quote.doc, 0, quote.doc.length, 'quote').doc).toBe('Ett citat');

    // Inline-kod på enkel rad, kodblock på flera rader
    const inlineCode = computeFormatEdit('const x = 1', 0, 11, 'code');
    expect(inlineCode.doc).toBe('`const x = 1`');
    const blockCode = computeFormatEdit('a\nb', 0, 3, 'code');
    expect(blockCode.doc).toBe('```\na\nb\n```');
  });
});

describe('Dokumentstatistik (ord, tecken, markörposition)', () => {
  it('beräknar rad, kolumn, markerade tecken, ord och tecken korrekt', () => {
    const doc = '# Rubrik\nAndra raden med ord';
    expect(countWords('')).toBe(0);
    expect(countWords('   \n\t ')).toBe(0);
    expect(countWords(doc)).toBe(6);

    // Markör på rad 2, tecken 6 (efter "Andra")
    const stats = computeDocumentStats(doc, 9, 14, 14);
    expect(stats.line).toBe(2);
    expect(stats.column).toBe(6);
    expect(stats.selectedChars).toBe(5);
    expect(stats.words).toBe(6);
    expect(stats.chars).toBe(doc.length);
  });
});

describe('AutosaveController (debounce, flush och paus vid 409/401)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debouncar skrivningar och sparar efter paus', async () => {
    const onSave = vi.fn().mockResolvedValue('saved' as const);
    const ctrl = new AutosaveController({ delayMs: 1700, onSave });

    ctrl.schedule();
    vi.advanceTimersByTime(1000);
    ctrl.schedule(); // nollställer timern
    vi.advanceTimersByTime(1000);
    expect(onSave).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(750);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('sparar direkt vid flush() (t.ex. flikbyte) utan att vänta på paus', async () => {
    const onSave = vi.fn().mockResolvedValue('saved' as const);
    const ctrl = new AutosaveController({ delayMs: 1700, onSave });

    ctrl.schedule();
    await ctrl.flush();
    expect(onSave).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(3000);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('pausar autospar automatiskt vid 409/401 ("pause") tills resume() anropas', async () => {
    const onSave = vi.fn().mockResolvedValueOnce('pause' as const).mockResolvedValue('saved' as const);
    const ctrl = new AutosaveController({ delayMs: 1700, onSave });

    ctrl.schedule();
    await vi.advanceTimersByTimeAsync(1700);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(ctrl.isPaused).toBe(true);

    // Nya ändringar eller flush medan pausad ska INTE trigga fler sparningar
    ctrl.schedule();
    await vi.advanceTimersByTimeAsync(5000);
    await ctrl.flush();
    expect(onSave).toHaveBeenCalledTimes(1);

    // Efter återinloggning / konfliktlösning återupptas autospar
    ctrl.resume();
    expect(ctrl.isPaused).toBe(false);
    ctrl.schedule();
    await vi.advanceTimersByTimeAsync(1700);
    expect(onSave).toHaveBeenCalledTimes(2);
  });
});

describe('Fokusläge – styckeintervall (computeFocusParagraphRange)', () => {
  const rangeFor = (lines: string[], headLine: number) =>
    computeFocusParagraphRange(lines.length, (ln) => lines[ln - 1], headLine);

  it('håller hela aktiva stycket i fokus vid ett enkelt radbryt (Enter) och tonar ned först vid dubbelt Enter', () => {
    // Aktivt stycke på rad 1–2
    expect(rangeFor(['Rad ett', 'Rad två'], 2)).toEqual({ start: 1, end: 2 });

    // Ett tryck på Enter efter rad 2 -> tom rad 3 direkt efter stycket: behåll rad 1–3 i fokus
    expect(rangeFor(['Rad ett', 'Rad två', ''], 3)).toEqual({ start: 1, end: 3 });

    // Ytterligare ett tryck på Enter -> tom rad 3 + tom rad 4: nu lämnar användaren stycket
    expect(rangeFor(['Rad ett', 'Rad två', '', ''], 4)).toEqual({ start: 4, end: 4 });

    // När användaren börjar skriva på rad 4 förblir rad 1–2 nedtonat
    expect(rangeFor(['Rad ett', 'Rad två', '', 'Nytt stycke'], 4)).toEqual({ start: 4, end: 4 });
  });

  it('håller intilliggande stycken nedtonade när man trycker Enter i slutet av första stycket före ett annat stycke', () => {
    // Mellan Stycke A och Stycke B efter ett Enter på Stycke A
    expect(rangeFor(['Stycke A', '', '', 'Stycke B'], 2)).toEqual({ start: 1, end: 2 });
    // Efter andra Enter
    expect(rangeFor(['Stycke A', '', '', '', 'Stycke B'], 3)).toEqual({ start: 3, end: 3 });
    // Tom första rad före ett stycke
    expect(rangeFor(['', 'Stycke'], 1)).toEqual({ start: 1, end: 1 });
  });
});
