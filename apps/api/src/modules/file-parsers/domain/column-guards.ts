/**
 * IMP-02@PoC FR 9 (#2290, #2303; lead, 2026-12-24): what a column of numbers may not be taken for. Pure; `analysis.ts`
 * passes in its own readings of the headers and the cells.
 */
import { Decimal } from "@willowsum/domain-kernel";
import { headerCurrency, isCurrencyCell } from "./currency.ts";
import { normalizeHeaderCell } from "./format.ts";

interface Column {
  readonly header: string | null;
  readonly cells: readonly string[];
}

type Read = (cell: string) => string | null;

const headerTokens = (header: string | null): readonly string[] =>
  header === null ? [] : normalizeHeaderCell(header).split(" ");
const filledCells = (column: Column): string[] => column.cells.map((c) => c.trim()).filter((c) => c !== "");
const NUMERIC_CODE = /^\d{3}$/;

/** «Валюта», «Код валюти», «Currency», «CCY»: the column says it holds currencies. */
const CURRENCY_NAME =
  /^(?:валют|currenc|curr$|cur$|ccy$|divisa$|devise$|waluta$|moneda$|valuta$|moeda$|wahrung$|waehrung$|whg$|monnaie$)/;
/** Words of a header that names another content than a currency: a cheque's, an account's or an operation's number. */
const OTHER_CONTENT: ReadonlySet<string> = new Set(
  (
    "cheque check chq чек чека number no num nr номер numero account acc рахунок рахунку card картки mcc operation " +
    "операції операціі ref reference id branch terminal atm phone tel телефон філії відділення"
  )
    .split(" ")
    .map((w) => normalizeHeaderCell(w)),
);

/**
 * Whether a three-digit number of the column is a currency's numeric code: under a currency's name; under no name, or
 * one that says nothing, only when every cell is filled with a code. Under another name it never is: one cheque number
 * «203» is not the koruna. `namesRole` — the header names a role other than a currency.
 */
export function numericCodes(column: Column, namesRole: boolean): boolean {
  const words = headerTokens(column.header);
  if (words.some((w) => CURRENCY_NAME.test(w))) return true;
  if (namesRole || words.some((w) => OTHER_CONTENT.has(w))) return false;
  return column.cells.length > 0 && column.cells.every((c) => c.trim() !== "" && isCurrencyCell(c));
}

/** Numbers that would pass for currency codes and are none here: not money either, unless the header says so. */
export function refusedCodes(column: Column, namesRole: boolean): boolean {
  const values = filledCells(column);
  return (
    values.some((c) => NUMERIC_CODE.test(c)) &&
    values.every(isCurrencyCell) &&
    !numericCodes(column, namesRole)
  );
}

/** Most filled cells of the column hold digits that do not read as a number («฿ 450»). */
export function unreadNumbers(column: Column, isNumber: (cell: string) => boolean): boolean {
  const values = filledCells(column);
  return values.filter((c) => /\p{Nd}/u.test(c) && !isNumber(c)).length * 2 > values.length;
}

/** Whether the other columns' sums make this one's running balance on at least half of its links. */
function chains(balance: Column, others: readonly Column[], read: Read): boolean {
  const value = (cell: string | undefined) => {
    const v = cell === undefined ? null : read(cell);
    return v === null ? null : new Decimal(v);
  };
  const held = balance.cells.map(value);
  let links = 0;
  let holding = 0;
  for (let i = 1; i < held.length; i++) {
    const [before, after] = [held[i - 1], held[i]];
    if (!before || !after) continue;
    links++;
    const step = after.minus(before).abs();
    // Either end's sum: the rows may run oldest or newest first; a debit and a credit share the links.
    const is = (sum: Decimal | null) => !!sum && !sum.isZero() && sum.abs().eq(step);
    if (others.some((o) => is(value(o.cells[i])) || is(value(o.cells[i - 1])))) holding++;
  }
  return holding > 0 && holding * 2 >= links;
}

const NUMBER_NAMES: ReadonlySet<string> = new Set(["no", "number", "num", "nr", "номер", "numero"]);

/** «UTR No», «Cheque Number», «Чек №»: the header says the column holds numbers of something. */
export const numberNamed = (header: string | null): boolean =>
  headerTokens(header).some((w) => NUMBER_NAMES.has(w));

/**
 * Whole numbers of nine digits or more, or whole numbers under a number's name («UTR No», «Cheque Number»): no balance
 * unless the sums of another column add up to it. The caller has already seen that no header names it a balance.
 */
export function identifiers(column: Column, others: readonly Column[], read: Read): boolean {
  const values = filledCells(column);
  if (values.length === 0 || !values.every((c) => /^\d+$/.test(c))) return false;
  if (!numberNamed(column.header) && !values.every((c) => c.length >= 9)) return false;
  return !chains(column, others, read);
}

/** A header that is a currency's code and nothing more («CAD», «CAD$»): the sums of that currency. */
export function codeHeader(header: string | null): string | null {
  if (header === null || !/^\s*[A-Z]{3}\s*\$?\s*$/.test(header)) return null;
  return headerCurrency(header);
}

/** No row fills both columns. */
export function byTurns(a: Column, b: Column): boolean {
  return a.cells.every((cell, row) => cell.trim() === "" || (b.cells[row] ?? "").trim() === "");
}
