// Which part of an agent's last message a card shows. The end of a message tells "finished" from "asked whether to
// go on", so the card keeps the end; and the owner wants it to read from the start of a sentence (2026-11-25), not
// from the middle of one where the card's lines happen to begin. Pure; the card supplies the measure.

/** The end of a sentence and the white space after it, or a line break: the next character starts a sentence. */
const BOUNDARY = /(?:[.!?…]["'”’»)\]]*[ \t]+|\n[ \t\n]*)(?=\S)/g;
/** What a text cut to the card length starts with (`clampText`). */
const CUT = '…';

/**
 * Where a sentence begins in `text`: at its start, after a full stop, a question or exclamation mark or an ellipsis
 * followed by white space (a closing quote or bracket may come between), and at the start of a line. The start of
 * a text that was cut is the middle of a sentence, and is left out.
 */
export function sentenceStarts(text: string): number[] {
  const starts = text.startsWith(CUT) || text === '' || /^\s/.test(text) ? [] : [0];
  for (const match of text.matchAll(BOUNDARY)) starts.push(match.index + match[0].length);
  return starts;
}

/** The text a card shows; `overflows` when it is one sentence longer than the card, to be cut at its end. */
export interface Fitted { text: string; overflows: boolean }

/**
 * The last sentences of `text` that `fits`, from the start of the first of them: the earliest sentence start whose
 * rest fits. A later start leaves less text, so the search halves the starts at each step. When even the last
 * sentence does not fit, that sentence from its start, to be cut at its end. A text with no sentence start at all
 * (one cut out of the middle of a long line) stays as it is.
 */
export function fitTail(text: string, fits: (shown: string) => boolean): Fitted {
  const starts = sentenceStarts(text);
  if (starts.length === 0) return { text, overflows: false };
  const from = (index: number): string => text.slice(starts[index]);
  let last = starts.length - 1;
  if (!fits(from(last))) return { text: from(last), overflows: true };
  let first = 0;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (fits(from(middle))) last = middle;
    else first = middle + 1;
  }
  return { text: from(last), overflows: false };
}
