import { asSigns } from "../currency/beside.ts";
import { figureLines } from "../status/figures.ts";
import { parseDate } from "../dates/parse.ts";
import { MAX_SHAPED_CHARS } from "./shape.ts";
import { isNoValue } from "./values.ts";

/** A number and nothing else, its currency taken off. */
const FIGURE = /^[-\u2212+(]?\s*\d[\d\s.,'\u2019]*\)?$/u;
const CURRENCY = /\p{Sc}|(?<!\p{L})[A-Z]{3}(?!\p{L})/gu;
/** «#REF!», «#N/A»: a sheet program could not count the value, and it may be a sum. */
const ERROR = /^#[A-Z][A-Z\d/]{1,8}[!?]?$/;
/** A date with its year: «4.5», «1/5» and «20260513» may be sums as well, and a sum is never passed over as a date. */
const isDated = (part: string): boolean =>
  /\D/.test(part.trim()) && (parseDate(part)?.candidates.some(({ year }) => year !== null) ?? false);
/**
 * «13.05.2026» or «13.05.2026 - 16.05.2026»: a date, or a period of two, says nothing of operations. A longer cell is
 * neither: the bound keeps the split, which tries every run of spaces from each of its places, linear in the file.
 */
const isDates = (cell: string): boolean =>
  cell.length <= MAX_SHAPED_CHARS && cell.split(/\s*(?:[–—]|\s-\s)\s*/u).every(isDated);

/**
 * Whether a sheet of a workbook is a summary and no table of operations (ENG-02 FR 7): every row that prints a number is
 * a pair of a name in words and that number, and one name at least is that of a balance or a total. A row of any other
 * shape (a date beside money, three filled cells, digits inside the name) may be an operation, and the sheet stays.
 */
export function summaryRows(cells: readonly (readonly string[])[]): readonly number[] | null {
  const numbered: number[] = [];
  for (const [record, row] of cells.entries()) {
    const filled = row.map((cell) => cell.trim()).filter((cell) => cell !== "" && !isNoValue(cell));
    const rest = filled.filter((cell) => !isDates(cell));
    // A date alone on its row may date the operations under it (ENG-02 FR 4).
    if (rest.length === 0 && filled.length > 0 && filled.every((cell) => parseDate(cell) !== null))
      return null;
    // A date beside two cells more is a row of operations, though its sum is an error or is not there.
    if (rest.length > 1 && rest.length < filled.length) return null;
    if (filled.some((cell) => ERROR.test(cell))) return null;
    // Digits of any script: a row whose sum is written in others is not passed over in silence.
    if (!rest.some((cell) => /\p{N}/u.test(cell))) continue;
    if (filled.length !== 2 || rest.length !== 2) return null;
    const name = rest.filter((cell) => /\p{L}/u.test(cell) && !/\p{N}/u.test(cell));
    const figure = rest.filter((cell) => FIGURE.test(asSigns(cell).replace(CURRENCY, "").trim()));
    if (name.length !== 1 || figure.length !== 1) return null;
    numbered.push(record);
  }
  // A sheet with nothing to tell would vanish without a review.
  return numbered.length > 0 && figureLines(cells, cells.keys()).length > 0 ? numbered : null;
}
