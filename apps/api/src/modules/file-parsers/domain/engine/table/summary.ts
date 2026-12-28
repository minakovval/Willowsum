import { figureLines } from "../status/figures.ts";
import { parseDate } from "../dates/parse.ts";
import { isNoValue } from "./values.ts";

/** A number and nothing else, its currency taken off. */
const FIGURE = /^[-\u2212+(]?\s*\d[\d\s.,'\u2019]*\)?$/u;
const CURRENCY = /\p{Sc}|(?<!\p{L})[A-Z]{3}(?!\p{L})/gu;
/** «13.05.2026» or «13.05.2026 - 16.05.2026»: a date, or a period of two, says nothing of operations. */
const isDates = (cell: string): boolean =>
  cell.split(/\s*(?:[–—]|\s-\s)\s*/u).every((part) => parseDate(part) !== null);

/**
 * Whether a sheet of a workbook is a summary and no table of operations (ENG-02 FR 7): every row that prints a number is
 * a pair of a name in words and that number, and one name at least is that of a balance or a total. A row of any other
 * shape (a date beside money, three filled cells, digits inside the name) may be an operation, and the sheet stays.
 */
export function isSummarySheet(cells: readonly (readonly string[])[]): boolean {
  for (const row of cells) {
    const filled = row.map((cell) => cell.trim()).filter((cell) => cell !== "" && !isNoValue(cell));
    const rest = filled.filter((cell) => !isDates(cell));
    if (!rest.some((cell) => /\d/.test(cell))) continue;
    if (filled.length !== 2 || rest.length !== 2) return false;
    const name = rest.filter((cell) => /\p{L}/u.test(cell) && !/\d/.test(cell));
    const figure = rest.filter((cell) => FIGURE.test(cell.replace(CURRENCY, "").trim()));
    if (name.length !== 1 || figure.length !== 1) return false;
  }
  return figureLines(cells, cells.keys()).length > 0;
}
