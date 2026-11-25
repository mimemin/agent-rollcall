// Which part of an agent's last message a card shows: the last sentences that fit, from the start of one.
import { describe, expect, it } from 'vitest';
import { fitTail, sentenceStarts } from '../../src/webview/fitText';

/** A card that holds `max` characters, standing in for the rendered lines. */
const holds = (max: number) => (shown: string): boolean => shown.length <= max;

describe('sentenceStarts', () => {
  it('finds where each sentence begins, after a full stop, a question or an exclamation mark', () => {
    const text = 'I read the files. Two bugs were fixed! Shall I merge?';
    expect(sentenceStarts(text).map((at) => text.slice(at, at + 3))).toEqual(['I r', 'Two', 'Sha']);
  });

  it('counts a line start as a sentence start, and a closing quote or bracket after the mark', () => {
    const text = 'Done:\n- the cart\n- the tax\nIt said "ready." Then (it stopped.) Next';
    expect(sentenceStarts(text).map((at) => text.slice(at, at + 4))).toEqual(['Done', '- th', '- th', 'It s', 'Then', 'Next']);
  });

  it('does not take a mark inside a word, as in a version or a file name', () => {
    const text = 'Updated to v1.2.3 in cart.ts and checked it.';
    expect(sentenceStarts(text)).toEqual([0]);
  });

  it('leaves out the start of a text that was cut, which is the middle of a sentence', () => {
    const text = '…ed the files. Two bugs fixed.';
    expect(sentenceStarts(text).map((at) => text.slice(at, at + 3))).toEqual(['Two']);
  });
});

describe('fitTail', () => {
  it('shows a message that fits as it is', () => {
    expect(fitTail('Done. Shall I merge?', holds(100))).toEqual({ text: 'Done. Shall I merge?', overflows: false });
  });

  it('shows the last sentences that fit, from the start of the first of them', () => {
    const text = 'I read the files in the cart folder. Two bugs were fixed. The tests pass. Shall I merge?';
    expect(fitTail(text, holds(40))).toEqual({ text: 'The tests pass. Shall I merge?', overflows: false });
    expect(fitTail(text, holds(60))).toEqual({ text: 'Two bugs were fixed. The tests pass. Shall I merge?', overflows: false });
  });

  it('never shows the cut start of a message cut to the card length', () => {
    expect(fitTail('…ed the files. Two bugs fixed.', holds(1_000))).toEqual({ text: 'Two bugs fixed.', overflows: false });
  });

  it('shows the last sentence from its start when even that one does not fit, and says it overflows', () => {
    const text = 'Done. This last sentence is far longer than the card can hold in its lines.';
    expect(fitTail(text, holds(20))).toEqual({ text: 'This last sentence is far longer than the card can hold in its lines.', overflows: true });
  });

  it('keeps a cut text with no sentence start in it as it is, anchored at its end', () => {
    expect(fitTail('…xxxxxxxxxxxxxxxxxxxx', holds(5))).toEqual({ text: '…xxxxxxxxxxxxxxxxxxxx', overflows: false });
  });

  it('reads Turkish text the same way', () => {
    const text = 'Dosyaları inceledim. İki hata buldum ve düzelttim. Testler geçiyor. Birleştireyim mi?';
    expect(fitTail(text, holds(40)).text).toBe('Testler geçiyor. Birleştireyim mi?');
  });

  it('asks the measure only a few times for a long message', () => {
    const text = Array.from({ length: 60 }, (_, i) => `Step ${i} is done.`).join(' ');
    let asked = 0;
    const fitted = fitTail(text, (shown) => {
      asked++;
      return shown.length <= 60;
    });
    expect(fitted.text.startsWith('Step')).toBe(true);
    expect(fitted.text.length).toBeLessThanOrEqual(60);
    expect(asked).toBeLessThanOrEqual(8);
  });
});
