/** Direction marks, zero-width characters and a byte-order mark inside a cell. */
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

const ANY_INVISIBLE = new RegExp(INVISIBLE.source);

/** ENG-01 FR 6: a cell as numbers, dates and headers read it; the caller keeps the source text. */
export const stripInvisible = (cell: string): string =>
  ANY_INVISIBLE.test(cell) ? cell.replace(INVISIBLE, "") : cell;

const BETWEEN_DIGITS = new RegExp(`[0-9]${INVISIBLE.source}+[0-9]`);

/** Whether removing the invisible characters would join two digits into one number. */
export const hidesDigitBreak = (cell: string): boolean => BETWEEN_DIGITS.test(cell);
