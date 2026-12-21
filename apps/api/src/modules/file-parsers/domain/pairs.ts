/**
 * IMP-06@main-flows FR 1: a debit and a credit column known by what they hold, when no header word names them — two
 * columns of amounts without a sign, filled by turns. Which of them is the outflow is told by the balance chain, and
 * without one the column filled more often is taken (the person can swap the two in the parsing rules). Pure; money is
 * `Decimal`, no cell is kept.
 */
import { Decimal } from "@willowsum/domain-kernel";
import { headerCurrency } from "./currency.ts";
import { normalizeHeaderCell } from "./format.ts";
import { numberCell } from "./values.ts";

/** Words of a header that names an account of the row, or a column that is one account's (IMP-15@main-flows FR 1). */
export const ACCOUNT_HEADER_WORDS: ReadonlySet<string> = new Set([
  "рахунок",
  "рахунки",
  "рахунку",
  "рахунків",
  "рах",
  "картка",
  "картки",
  "картку",
  "карта",
  "карти",
  "гаманець",
  "account",
  "accounts",
  "acct",
  "card",
  "wallet",
  // IMP-06@main-flows FR 1: a table's «Source» («Джерело») names the account the row belongs to.
  "source",
  "джерело",
  "iban",
  "cuenta",
  "konto",
  "karta",
  "compte",
  "conto",
]);

/** Cash is an account too: «Готівка», «Cash» name a column of the wide format, never a direction. */
const CASH_WORDS: ReadonlySet<string> = new Set(["готівка", "cash", "gotówka", "gotowka", "наличные"]);

export const PAIR_LIMITS = {
  /** Rows with a value needed before the fill pattern says anything. */
  minRows: 10,
  /** Shares of the sampled rows with a value in both columns, and in none. */
  maxBoth: 0.01,
  maxNone: 0.1,
  /** Links of the balance chain needed, and the share of them that must add up. */
  minLinks: 5,
  minLinkShare: 0.8,
} as const;

export interface PairColumn {
  readonly header: string | null;
  readonly cells: readonly string[];
}

/** A cell of a side: empty, or zero («0,00» printed beside the other side's amount). */
const blank = (cell: string): boolean => cell.trim() === "" || /^[0\s.,]+$/.test(cell.trim());

const namesAccount = (header: string | null): boolean =>
  header !== null &&
  (headerCurrency(header) !== null ||
    normalizeHeaderCell(header)
      .split(" ")
      .some((w) => ACCOUNT_HEADER_WORDS.has(w) || CASH_WORDS.has(w)));

/** Whether the two columns are filled by turns with amounts without a sign. */
export function exclusivePair(a: PairColumn, b: PairColumn): boolean {
  if (namesAccount(a.header) || namesAccount(b.header)) return false;
  for (const column of [a, b])
    for (const cell of column.cells) {
      if (blank(cell)) continue;
      const n = numberCell(cell);
      if (n === null || n.negative) return false;
    }
  const rows = Math.max(a.cells.length, b.cells.length);
  let onlyA = 0;
  let onlyB = 0;
  let both = 0;
  for (let i = 0; i < rows; i++) {
    const x = !blank(a.cells[i] ?? "");
    const y = !blank(b.cells[i] ?? "");
    if (x && y) both++;
    else if (x) onlyA++;
    else if (y) onlyB++;
  }
  const none = rows - onlyA - onlyB - both;
  return (
    onlyA > 0 &&
    onlyB > 0 &&
    onlyA + onlyB >= PAIR_LIMITS.minRows &&
    both <= rows * PAIR_LIMITS.maxBoth &&
    none <= rows * PAIR_LIMITS.maxNone
  );
}

/** How many rows of a column hold an amount. */
export const amountsIn = (cells: readonly string[]): number => cells.filter((c) => !blank(c)).length;

/**
 * The share of the rows whose balance is the balance beside them plus the inflow less the outflow, read in the rows'
 * order or the reverse (a statement newest first), whichever adds up more; 0 — too few links.
 */
export function chainShare(
  balance: readonly (string | null)[],
  outflow: readonly (string | null)[],
  inflow: readonly (string | null)[],
): number {
  const moved = (i: number): Decimal =>
    new Decimal(inflow[i] ?? "0").abs().minus(new Decimal(outflow[i] ?? "0").abs());
  let links = 0;
  let forward = 0;
  let backward = 0;
  for (let i = 1; i < balance.length; i++) {
    const before = balance[i - 1];
    const after = balance[i];
    if (before == null || after == null) continue;
    links++;
    if (new Decimal(before).plus(moved(i)).equals(after)) forward++;
    if (new Decimal(after).plus(moved(i - 1)).equals(before)) backward++;
  }
  return links < PAIR_LIMITS.minLinks ? 0 : Math.max(forward, backward) / links;
}
