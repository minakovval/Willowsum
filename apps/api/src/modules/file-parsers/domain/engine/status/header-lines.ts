// The lines of the block above the column names that need no look (ENG-07 FR 4, FR 7, FR 9): those that only inform,
// and the opening and closing balances a check used and confirmed. In doubt a line is neither: it may be a row of money,
// so every filled cell of it must be read. The cells are file content; each line is read a bounded number of times.
import { isCurrencyText } from "../currency/mention.ts";
import { parseDate } from "../dates/parse.ts";
import { MAX_SHAPED_CHARS } from "../table/shape.ts";
import { isNoValue } from "../table/values.ts";
import type { GroupStatus } from "./decide.ts";
import { figureLines, readRow, wordsOf } from "./figures.ts";
import * as words from "./words.ts";

const setOf = (list: readonly string[]) => new Set(list.map((entry) => wordsOf(entry).join(" ")));
const INFORMATIONAL = setOf(words.INFORMATIONAL_PHRASES);
const AS_OF = setOf(words.AS_OF_PHRASES);
const LONGEST = Math.max(...[...INFORMATIONAL].map((entry) => entry.split(" ").length));
const MAX_CELLS = 16;
const DATE_LIKE = /\d{1,4}([./-])\d{1,2}\1\d{1,4}/g;

/**
 * A line read to its last cell: each is a label without a digit, a number, or a label and its number, with one date at
 * most. Null otherwise: a date in a cell of its own, «12.05» or a cell too long would be money passed over.
 */
function wholeLine(row: readonly string[]) {
  let filled = 0;
  for (const cell of row) {
    if (isNoValue(cell.trim())) continue;
    if (++filled > MAX_CELLS || cell.length > MAX_SHAPED_CHARS) return null;
  }
  const { pieces, days, dateFirst } = readRow(row);
  if (pieces.length !== filled || days.length > 1) return null;
  // «10.50.500» has the shape of a date and is no day: it may be a sum.
  if (row.some((cell) => cell.match(DATE_LIKE)?.some((found) => !parseDate(found)?.candidates.length)))
    return null;
  // «#####» and «***» stand for a sum the file does not show.
  if (pieces.some(({ label, numbered }) => label !== null && !numbered && !/[\p{L}\p{Sc}]/u.test(label)))
    return null;
  if (pieces.some(({ label }) => label !== null && /\p{N}/u.test(label))) return null;
  return { numbered: pieces.filter((piece) => piece.numbered), pieces, days, dateFirst };
}

/** A credit limit, an available balance or an indebtedness with its one number. */
export function onlyInforms(row: readonly string[]): boolean {
  const line = wholeLine(row);
  // A date before the words begins a row of money, not a label.
  if (!line || line.dateFirst || line.numbered.length !== 1) return false;
  const own = wordsOf(line.pieces.flatMap(({ label }) => label ?? []).join(" "));
  for (let size = Math.min(LONGEST, own.length); size > 0; size--) {
    if (!INFORMATIONAL.has(own.slice(0, size).join(" "))) continue;
    const rest = own
      .slice(size)
      .filter((word) => !isCurrencyText(word.toUpperCase()))
      .join(" ");
    return line.days.length === 0 ? rest === "" : AS_OF.has(rest);
  }
  return false;
}

/**
 * Of these records, the opening and closing lines whose every number a passed check of a verified group compared, and
 * that print nothing else.
 */
export function confirmedLines(
  cells: readonly (readonly string[])[],
  records: readonly number[],
  group: GroupStatus,
): ReadonlySet<number> {
  if (group.status !== "verified") return new Set();
  const compared = new Set(
    group.checks.flatMap(({ kind, state, reference }) =>
      state === "passed" && reference?.origin === "printed" && "column" in reference
        ? [`${kind}:${reference.record}:${reference.column}`]
        : [],
    ),
  );
  return new Set(
    records.filter((record) => {
      const figures = figureLines(cells, [record]);
      if (figures.length === 0) return false;
      const line = wholeLine(cells[record]!);
      return (
        line?.numbered.length === figures.length &&
        figures.every(({ kind, column }) => compared.has(`${kind}-balance:${record}:${column}`))
      );
    }),
  );
}
