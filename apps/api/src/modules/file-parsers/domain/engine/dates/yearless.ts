// A column of dates written without a year that the shape of a row does not tell (ENG-04 FR 5): «Mar 5», «05.03».
import { isNoValue } from "../table/values.ts";
import { rolesOfHeader } from "../words/roles.ts";
import { wordHint } from "../words/hints.ts";
import { parseDate, type ParsedDate } from "./parse.ts";

/** Two digits after the point: «12.5» is a number. */
const DOTTED = /^\d{1,2}\.\d{2}$/;
const DATE_ROLES: ReadonlySet<string> = new Set(["date", "booking", "value"]);

const mostly = (part: number, whole: number): boolean => part * 2 > whole;

/**
 * A month's name tells which number is the day, not that the column is of dates: «May 1» is also a name of a thing. So
 * the header names a date or nothing at all. Digits and a point alone are a number as well («12.05» is a price, a time, a
 * version), so such a column is of dates only where its header names a date, names no money, and every figure in it is a
 * day and a month in one order. A spreadsheet's number stays a number: the caller leaves those columns out.
 */
export function isYearlessDates(cells: readonly string[], header: string): boolean {
  // The cells first: a column of money or of words is left at its first cell, its header not looked up.
  let filled = 0;
  const figured: string[] = [];
  const parsed: ParsedDate[] = [];
  for (const cell of cells) {
    if (isNoValue(cell)) continue;
    filled += 1;
    if (!/\d/.test(cell)) continue;
    const date = parseDate(cell);
    if (!date?.candidates.length || date.candidates.some(({ year }) => year !== null)) return false;
    figured.push(cell);
    parsed.push(date);
  }
  if (!mostly(figured.length, filled)) return false;
  const dated = rolesOfHeader(header).some(({ role }) => DATE_ROLES.has(role));
  if (!dated && header !== "") return false;
  if (parsed.every(({ own }) => own === "month-name")) return true;
  if (!dated || !figured.every((cell) => DOTTED.test(cell.trim()))) return false;
  const { amount, balance, credit, debit, fee } = wordHint(header);
  if (amount || balance || credit || debit || fee) return false;
  return (["dmy", "mdy"] as const).some((order) =>
    parsed.every(({ candidates }) => candidates.some((candidate) => candidate.order === order)),
  );
}
