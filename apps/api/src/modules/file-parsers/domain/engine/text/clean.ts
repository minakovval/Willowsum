/** Direction marks, zero-width characters and a byte-order mark inside a cell. */
const INVISIBLE = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** ENG-01 FR 6: a cell as numbers, dates and headers read it; the caller keeps the source text. */
export const stripInvisible = (cell: string): string => cell.replace(INVISIBLE, "");
