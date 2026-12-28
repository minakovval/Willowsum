/**
 * Direction marks, zero-width characters, a byte-order mark inside a cell, the soft hyphen, joiners, deprecated format
 * characters, variation selectors and tags.
 */
// The combining ones (U+034F, the variation selectors) stand apart: a class must not hold them beside letters.
const INVISIBLE =
  /\u034f|[\ufe00-\ufe0f]|[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

const ANY_INVISIBLE = new RegExp(INVISIBLE.source, "u");

/** ENG-01 FR 6: a cell as numbers, dates and headers read it; the caller keeps the source text. */
export const stripInvisible = (cell: string): string =>
  ANY_INVISIBLE.test(cell) ? cell.replace(INVISIBLE, "") : cell;

const BETWEEN_DIGITS = new RegExp(`[0-9](?:${INVISIBLE.source})+[0-9]`, "u");

/** Whether removing the invisible characters would join two digits into one number. */
export const hidesDigitBreak = (cell: string): boolean => BETWEEN_DIGITS.test(cell);
