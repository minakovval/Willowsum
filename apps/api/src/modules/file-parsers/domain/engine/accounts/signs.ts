// Signs that a file holds several accounts where nothing proves it (ENG-05@engine FR 8, 11): a column that may name
// them, amounts in a column per account, blocks under bare headings. A sign only asks «one account or several».
import { monthOfName } from "../dates/month-names.ts";
import type { LedgerRecord } from "../ledger.ts";
import { mentionsBalance, wordingOf } from "../table/totals.ts";
import { DIRECTION_WORDS } from "../table/figure-words.ts";
import { isNoValue, rowShape } from "../table/values.ts";
import { addedWords } from "../words/hints.ts";
import { DICTIONARIES, normalizeHeader, rolesOfHeader } from "../words/roles.ts";
import type { Dictionary, HeaderRole } from "../words/types.ts";
import { isPeriodName, lineAccount } from "./identity.ts";
import {
  ACCOUNT_HEADERS,
  ACCOUNT_STEMS,
  CARD_HEADERS,
  CARD_OF_OPERATION,
  CARD_WORD,
  MAY_NAME_ACCOUNTS,
  NOT_ACCOUNT,
  NOT_OWN_CARD,
  NUMBER_HEADER,
  OTHER_FIGURES,
  SECTION_WORDS,
  WALLET_WORD,
} from "./words.ts";

/** How a column that only may name accounts is read; null for any other. `name` is its header as compared. */
export function doubtfulColumn(header: string, name: string): "card" | "other" | null {
  if (ACCOUNT_HEADERS.has(name)) return null;
  if (CARD_HEADERS.has(name) || rolesOfHeader(header).some(({ role }) => role === "card")) return "card";
  // ENG-08@engine FR 16: no older reading asks for the engine, so a card or a wallet beside other words asks here.
  if (CARD_OF_OPERATION.test(name)) return "card";
  if (!NOT_OWN_CARD.test(name)) {
    if (CARD_WORD.test(name)) return "card";
    if (WALLET_WORD.test(name)) return "other";
  }
  return MAY_NAME_ACCOUNTS.has(name) || (ACCOUNT_STEMS.test(name) && !NOT_ACCOUNT.test(name))
    ? "other"
    : null;
}

/** A sum with its decimals; a sign, a currency and groups of thousands may stand with it. */
const MONEY =
  /^[-+−(]?\s?(?:\p{Sc}\s?)?(?:\d{1,3}(?:[\s,.'’]\d{3})+|\d+)[.,]\d{1,2}\)?-?(?:\s?(?:\p{Sc}|[A-Z]{3}))?$/u;
/** An empty side of a row may be printed as a dash or a zero. */
const NOTHING = /^(?:[-–—]|0(?:[.,]0{1,2})?)?$/;
/** «00123456.01» is a sub-account, not a sum. */
const NUMBERED = /^(?:0\d|\d{6})\d*[.,]/;

/** A date printed with numbers. */
export const DATE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/;

/**
 * Whether the column holds sums of money (or the other figures `also` tells) and nothing else: such a column names no
 * account.
 */
export function holdsMoney(
  cells: readonly (readonly string[])[],
  rows: Iterable<number>,
  column: number,
  also?: RegExp,
  atLeast = 1,
): boolean {
  let found = 0;
  for (const row of rows) {
    const text = (cells[row]![column] ?? "").trim();
    if (NOTHING.test(text)) continue;
    if (!also?.test(text) && (!MONEY.test(text) || NUMBERED.test(text))) return false;
    found++;
  }
  return found >= atLeast;
}

const FIGURE_ROLES: readonly HeaderRole[] = [
  ..."date booking value amount credit debit balance fee currency reference".split(" "),
] as HeaderRole[];

/** Every name of a column that is no account, as `normalizeHeader` writes it. */
const KNOWN_FIGURES: ReadonlySet<string> = new Set(
  [
    ...(Object.values(DICTIONARIES) as Dictionary[]).flatMap(({ headers }) =>
      FIGURE_ROLES.flatMap((role) => headers[role] ?? []),
    ),
    ...DIRECTION_WORDS.in,
    ...DIRECTION_WORDS.out,
    ...addedWords("balance"),
    ...addedWords("total"),
    ...addedWords("in"),
    ...addedWords("out"),
    ...OTHER_FIGURES,
  ].map(normalizeHeader),
);
const LONGEST_HEADER = 60;
const LONGEST_PHRASE = 4;

function namesFigure(header: string): boolean {
  const words = normalizeHeader(header).split(" ");
  return words.some((_, at) =>
    Array.from({ length: LONGEST_PHRASE }, (_, size) => words.slice(at, at + size + 1).join(" ")).some(
      (phrase) => KNOWN_FIGURES.has(phrase),
    ),
  );
}

/** The sum of a cell in cents, zero for an empty one. */
function centsOf(text: string): bigint {
  const trimmed = text.trim();
  if (NOTHING.test(trimmed)) return 0n;
  const fraction = /[.,](\d{1,2})(?!\d)/g;
  const decimals = [...trimmed.matchAll(fraction)].at(-1)?.[1]?.length ?? 0;
  const cents = BigInt(trimmed.replace(/\D/g, "")) * 10n ** BigInt(2 - decimals);
  return /^[-−(]|-$/.test(trimmed) ? -cents : cents;
}

/** Whether the column is the running balance of the others, in either order of rows: then it is no account. */
function isBalanceOf(
  cells: readonly (readonly string[])[],
  rows: readonly number[],
  column: number,
  rowCents: ReadonlyMap<number, bigint>,
): boolean {
  const at = (row: number, one: number) => centsOf(cells[row]![one] ?? "");
  const moved = (row: number) => rowCents.get(row)! - at(row, column);
  const follows = (newestFirst: boolean) =>
    rows.every((row, i) => {
      if (i === 0) return true;
      const before = rows[i - 1]!;
      const step = at(row, column) - at(before, column);
      return newestFirst ? -step === moved(before) : step === moved(row);
    });
  return rows.length > 2 && (follows(false) || follows(true));
}

/**
 * A wide table (FR 8): two or more columns of money under names that are none of the known figures. A column with one
 * sum is not counted, nor a balance under a name no dictionary knows.
 */
export function columnsPerAccount(
  headers: readonly string[],
  cells: readonly (readonly string[])[],
  rows: readonly number[],
): number[] {
  // With no header the dictionaries know (another language, a wrong encoding) no name is known to be an account's.
  if (!headers.some((header) => rolesOfHeader(header).length > 0)) return [];
  const found = headers.flatMap((header, column) => {
    const name = header.trim();
    if (name === "" || name.length > LONGEST_HEADER || !/\p{L}/u.test(name) || namesFigure(name)) return [];
    return holdsMoney(cells, rows, column, undefined, 2) ? [column] : [];
  });
  if (found.length < 2) return [];
  // Each row is summed once: a sum of the others for every column costs the square of the columns.
  const rowCents = new Map(
    rows.map((row) => [row, found.reduce((sum, one) => sum + centsOf(cells[row]![one] ?? ""), 0n)]),
  );
  const balance = found.find((column) => isBalanceOf(cells, rows, column, rowCents));
  const sums = found.filter((column) => column !== balance);
  return sums.length > 1 ? sums : [];
}

export const columnPerAccount = (...table: Parameters<typeof columnsPerAccount>): boolean =>
  columnsPerAccount(...table).length > 0;

/** Of `rows`, those with money in two or more of `columns`. */
export const rowsOfTwoSums = (
  cells: readonly (readonly string[])[],
  rows: readonly number[],
  columns: readonly number[],
): number[] =>
  columns.length === 0
    ? []
    : rows.filter((row) => columns.filter((column) => centsOf(cells[row]![column] ?? "") !== 0n).length > 1);

/** «0012» and a long run of digits are codes, not sums. */
const CODE = /^(?:0\d|\d{10})/;

/**
 * Whether nine in ten of the filled cells of a column are figures, as the old reading told a column of an account: with
 * or without decimals («-10», «150000.00»), with a currency or its word («-500 грн»), among a few remarks.
 */
function holdsFigures(
  cells: readonly (readonly string[])[],
  rows: readonly number[],
  column: number,
): boolean {
  let figures = 0;
  let others = 0;
  for (const row of rows) {
    const text = (cells[row]![column] ?? "").trim();
    if (NOTHING.test(text) || isNoValue(text)) continue;
    if (!CODE.test(text) && rowShape(text) === "figure") figures++;
    else if (++others * 10 > rows.length) return false;
  }
  return figures > 0 && others * 9 <= figures;
}

/**
 * ENG-08@engine AC 20: the columns beside the column of the sum that may hold another account's sums, when the sum
 * itself stands under a name of its own («Cash», not «Amount»). For a look alone, never for the account question: one
 * sum is enough, and it may be printed without decimals.
 */
export function columnsBesideSum(
  headers: readonly string[],
  cells: readonly (readonly string[])[],
  rows: readonly number[],
  taken: number,
): number[] {
  if (!headers.some((header) => rolesOfHeader(header).length > 0)) return [];
  const named = (column: number) => {
    const name = (headers[column] ?? "").trim();
    return name !== "" && name.length <= LONGEST_HEADER && /\p{L}/u.test(name) && !namesFigure(name);
  };
  if (!named(taken)) return [];
  const others = headers.flatMap((header, column) => {
    if (column === taken || !named(column) || NUMBER_HEADER.test(header.toLowerCase())) return [];
    if (!holdsFigures(cells, rows, column)) return [];
    const at = (row: number, one: number) => centsOf(cells[row]![one] ?? "");
    const cents = new Map(rows.map((row) => [row, at(row, taken) + at(row, column)]));
    return isBalanceOf(cells, rows, column, cents) ? [] : [column];
  });
  return others.length > 0 ? [taken, ...others] : [];
}

const SECTION: ReadonlySet<string> = new Set(
  [
    ...SECTION_WORDS,
    ...DIRECTION_WORDS.in,
    ...DIRECTION_WORDS.out,
    ...(Object.values(DICTIONARIES) as Dictionary[]).flatMap(({ states }) => Object.values(states).flat()),
  ].flatMap((phrase) => phrase.split(" ")),
);

/** A line of one cell of words that may head the block of an account. */
function isHeading(cells: readonly string[]): boolean {
  const text = (cells[0] ?? "").trim();
  if (text === "" || text.length > LONGEST_HEADER || cells.some((cell, i) => i > 0 && cell.trim() !== ""))
    return false;
  if (!/\p{L}/u.test(text) || /\p{N}/u.test(text) || isPeriodName(text) || lineAccount(cells)) return false;
  if (wordingOf(text) !== "other" || mentionsBalance(text)) return false;
  const words = text.toLowerCase().match(/\p{L}+/gu)!;
  return !words.every((word) => SECTION.has(word) || monthOfName(word) !== null);
}

const lineOf = (cells: readonly string[]): string => cells.join("\u0000");

/**
 * The headings of the blocks of a sheet, by their record, when two or more differ: a line of words above column names
 * that the sheet repeats, or one that says «account» above column names or between operations.
 */
export function blockHeadings(
  cells: readonly (readonly string[])[],
  records: readonly LedgerRecord[],
  start: number,
  end: number,
  columnLines: readonly number[],
): ReadonlyMap<number, string> {
  const names = columnLines.filter((index) => index >= start && index < end).map((index) => cells[index]!);
  const lines = new Set(names.map(lineOf));
  const firsts = new Set(names.map((line) => line[0]));
  const seen = new Map<string, number>();
  const found: { readonly at: number; readonly below: string | null }[] = [];
  let above = -1;
  for (let index = start; lines.size > 0 && index < end; index++) {
    const row = cells[index]!;
    if (row.every((cell) => cell.trim() === "")) continue;
    const line = firsts.has(row[0]!) ? lineOf(row) : null;
    const header = line !== null && lines.has(line);
    if (header) seen.set(line, (seen.get(line) ?? 0) + 1);
    if (above >= 0 && (header || records[index]!.class === "operation"))
      found.push({ at: above, below: header ? line : null });
    above = isHeading(row) ? index : -1;
  }
  const headings = new Map<number, string>();
  for (const { at, below } of found) {
    const text = cells[at]![0]!.trim();
    if (ACCOUNT_STEMS.test(text.toLowerCase()) || (below !== null && seen.get(below)! > 1))
      headings.set(at, text);
  }
  const different = new Set([...headings.values()].map((text) => text.toLowerCase()));
  return different.size > 1 ? headings : new Map();
}
