// The amount column proven by the printed rate (ENG-05 FR 4), and the columns that are never offered as an amount. A
// wrong proof is a silent error of money, so every doubt gives no proof. It proves the column only, never a direction.
// Linear in the rows. The cells and amounts here are file content: never logged or put in an error.
import { Decimal } from "@willowsum/domain-kernel";

import { headerKind, mentionOf, minorDigits } from "../currency/mention.ts";
import { wordingOf } from "../table/totals.ts";
import { isNoValue } from "../table/values.ts";
import type { RoleSet } from "./enumerate.ts";
import { isRateOrNumber } from "./fee.ts";
import { moves, namesFee, type Figure, type Table } from "./roles.ts";

/** Rows of different sums, each at a rate other than 1, that must agree: one or two may agree by chance. */
const MIN_RATE_ROWS = 3;
/** A row whose rounding leaves more room than this share of the sum is no evidence: a markup would fit in it. */
const MAX_DOUBT = new Decimal("0.001");

const wordsOf = (header: string): string[] => header.toLowerCase().split(/[^\p{L}]+/u);
const filled = (cells: readonly (readonly string[])[], table: Table, column: number): string[] =>
  table.data.map((record) => cells[record]![column] ?? "").filter((cell) => !isNoValue(cell));

const isRate = (table: Table, { column, values, unread }: Figure): boolean =>
  isRateOrNumber(table.headers[column]!) &&
  wordsOf(table.headers[column]!).some((word) => word === "rate" || word === "курс") &&
  !unread.includes(true) &&
  values.some(Boolean) &&
  values.every((value) => !value || value.gt(0));

/** A column of merchant codes, by its header and its values: never money. A sheet drops the zero of «0742». */
export const isMcc = (cells: readonly (readonly string[])[], table: Table, column: number): boolean =>
  wordsOf(table.headers[column]!).includes("mcc") &&
  filled(cells, table, column).every((cell) => /^\d{3,4}$/.test(cell.trim()));

const namesBalance = ({ hint }: Figure): boolean => hint.balance && !hint.amount;

/** A rate, a merchant code or a running balance, by its header and its values, or the balance the chain has settled. */
export function isNoAmount(
  cells: readonly (readonly string[])[],
  table: Table,
  column: number,
  settled: RoleSet["balance"] | undefined,
): boolean {
  const figure = table.figures.get(column)!;
  return column === settled || namesBalance(figure) || isRate(table, figure) || isMcc(cells, table, column);
}

/**
 * A total or a balance line: no date stands in it, or its words are only a balance's. Words of a total in a dated row
 * prove nothing: a shop may be named so.
 */
const isSumLine = (cells: readonly (readonly string[])[], table: Table, record: number): boolean => {
  const at = (column: number) => cells[record]![column] ?? "";
  return (
    table.dates.every((column) => isNoValue(at(column)) || wordingOf(at(column)) !== "other") ||
    wordingOf(table.texts.map(at).join(" ")) === "balance"
  );
};

/** Digits printed after the decimal mark, trailing zeros too: they say how far the true rate may be from this one. */
function printedPlaces(cell: string, value: Decimal): number {
  const digits = /[.,](\d+)\D*$/u.exec(cell)?.[1] ?? "";
  return digits !== "" && value.toFixed(digits.length).endsWith(digits)
    ? digits.length
    : value.decimalPlaces();
}

/**
 * The amount column of the account where purchase × rate, or purchase ÷ rate, one way for the whole file, gives it to
 * the minor unit in every row, and rows of one currency print the two sums equal. Only two columns of money may stand in
 * the file, one of them named as the account's, and no fee may move: a third sum or a fee could be what parts the debit
 * from the conversion. `balance` is the column named a running balance, null without one.
 */
export function rateProofOf(cells: readonly (readonly string[])[], table: Table): RoleSet | null {
  const proof = proofOf(cells, table);
  return proof && { amount: proof.amount, balance: proof.balance };
}

/** The column the rate proves to hold the purchase of this amount, whatever its name says; null without a proof. */
export function ratePurchaseOf(
  cells: readonly (readonly string[])[],
  table: Table,
  amount: RoleSet["amount"],
): number | null {
  const proof = proofOf(cells, table);
  return proof && proof.amount === amount ? proof.purchase : null;
}

function proofOf(
  cells: readonly (readonly string[])[],
  table: Table,
): (RoleSet & { readonly purchase: number }) | null {
  const figures = [...table.figures.values()];
  const rates = figures.filter((figure) => isRate(table, figure));
  const balances = figures.filter((figure) => figure.sameAs === figure.column && namesBalance(figure));
  if (rates.length !== 1 || balances.length > 1) return null;
  if (table.unreadColumns.some((own) => !own.balance && own.filled.includes(true))) return null;
  const fees = [...table.fees, ...table.looseFees].map((column) => table.figures.get(column)!);
  const charged = (row: number) =>
    fees.some((figure) => moves(figure, row)) || table.textFees.some((own) => own.filled[row]);
  if (table.data.some((_, row) => charged(row))) return null;
  const [rate] = rates as [Figure];
  const money = figures.filter(
    (figure) =>
      figure.sameAs === figure.column &&
      !figure.excluded &&
      !table.fees.includes(figure.column) &&
      !isNoAmount(cells, table, figure.column, null) &&
      (figure.unread.includes(true) || figure.values.some((value) => value && !value.isZero())),
  );
  if (money.length !== 2) return null;

  const kind = (figure: Figure) => headerKind(table.headers[figure.column]!);
  // The name of the purchase alone is not enough: «Transaction amount» of an account in dollars stands beside its
  // equivalent in hryvnias at the official rate, and the account moved by the first.
  const isAccount = (x: Figure, p: Figure) => kind(x) === "account" && kind(p) !== "account";
  const [a, b] = money as [Figure, Figure];
  const ways = [
    { x: a, p: b },
    { x: b, p: a },
  ].filter(({ x, p }) => isAccount(x, p));
  if (ways.length !== 1) return null;
  const [{ x, p }] = ways as [{ x: Figure; p: Figure }];

  const codeOf = (text: string, place: "header" | "cell"): string | null => {
    const { codes } = mentionOf(text, place);
    return codes.length === 1 ? codes[0]! : null;
  };
  const currencyColumns = table.currencies.filter((column) => !namesFee(table.headers[column]!));
  const named = (account: boolean) =>
    currencyColumns.filter((column) => (headerKind(table.headers[column]!) === "account") === account);
  const [bought, own] = [named(false), named(true)];
  if (bought.length > 1 || own.length > 1) return null;
  const nameCode = codeOf(table.headers[x.column]!, "header");

  const seen = new Set<string>();
  let [times, over] = [true, true];
  for (const [row, record] of table.data.entries()) {
    const [sum, spent, by] = [x.values[row]!, p.values[row]!, rate.values[row]!];
    if (x.unread[row] || p.unread[row]) return null;
    // A total or a balance line without a rate is no row of a purchase.
    if (!sum && !spent) continue;
    if (!by && isSumLine(cells, table, record)) continue;
    if (!sum || !spent || (!sum.isZero() && !spent.isZero() && sum.isNegative() !== spent.isNegative()))
      return null;
    const textAt = (column: number | undefined) =>
      column === undefined ? "" : (cells[record]![column] ?? "");
    const account = nameCode ?? codeOf(textAt(own[0]), "cell");
    const purchase = codeOf(textAt(bought[0]), "cell");
    const known = account !== null && purchase !== null;
    const atPar = !by || by.equals(1);
    if (known && account === purchase && !atPar) return null;
    if (!by || (atPar && (!known || account === purchase))) {
      if ((known && account !== purchase) || !sum.equals(spent)) return null;
      continue;
    }
    const places = account === null ? 2 : minorDigits(account);
    if (sum.decimalPlaces() > places) return null;
    const rounding = new Decimal("10").pow(-places).div("2");
    const step = new Decimal("10").pow(-printedPlaces(cells[record]![rate.column] ?? "", by)).div("2");
    if (by.lte(step)) return null;
    const [size, base] = [sum.abs(), spent.abs()];
    const within = (low: Decimal, high: Decimal) =>
      size.gte(low.minus(rounding)) && size.lte(high.plus(rounding));
    const product = within(base.times(by.minus(step)), base.times(by.plus(step)));
    const quotient = within(base.div(by.plus(step)), base.div(by.minus(step)));
    times &&= product;
    over &&= quotient;
    if (!times && !over) return null;
    if (atPar || size.isZero()) continue;
    const room = (product ? base.times(step) : base.times(step).div(by.times(by))).plus(rounding);
    if (room.lte(size.times(MAX_DOUBT))) seen.add(base.toString());
  }
  if (times === over || seen.size < MIN_RATE_ROWS) return null;
  return { amount: x.column, balance: balances[0]?.column ?? null, purchase: p.column };
}
