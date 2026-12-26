// The bank's fee (ENG-03 FR 8). The account moves by the signed amount, less the fee where the amount does not hold it
// yet; which of the two it is, only a balance chain or the person says. A fee is taken off once, whatever its sign.
import { isCurrencyCode, type Decimal } from "@willowsum/domain-kernel";

import { rolesOfHeader } from "../words/roles.ts";
import { HEADER_WORDS, moves, named, type Figure, type Table } from "./roles.ts";

export interface FeeCell {
  /** Without a sign; null for an empty cell, a zero and an unread one. */
  readonly fee: Decimal | null;
  readonly unread: boolean;
}

const RATE_WORDS: readonly string[] = ["rate", "курс"];
/** What may stand beside a rate or a number without making the figure a sum («Exchange rate», «Card number»). */
const BESIDE_RATE: readonly string[] = [
  ...["bank", "exchange", "foreign", "conversion", "transaction", "fx", "reference", "document", "card"],
  ...["банку", "нбу", "обміну", "валют", "документа", "картки", "операції"],
];
/**
 * Whether the name says a rate or a number and nothing else. Any other word («Total (no VAT)», «Net at bank rate») may
 * make the column a sum.
 */
export function isRateOrNumber(header: string): boolean {
  const own: readonly string[] = [...RATE_WORDS, ...HEADER_WORDS.counter];
  const known = (word: string) =>
    own.includes(word) || BESIDE_RATE.includes(word) || isCurrencyCode(word.toUpperCase());
  const words = header.toLowerCase().split(/[^\p{L}№]+/u);
  return named(header, own) && words.every((word) => word === "" || known(word));
}

/** A column of a rate or of a reference is no money of the row, whatever figures it holds. */
const isNoPartner = (header: string): boolean =>
  isRateOrNumber(header) || rolesOfHeader(header).some(({ role }) => role === "reference");

/** Whether a loose column outside these amounts has money in the row. */
export const looseFee = (table: Table, taken: readonly number[], row: number): boolean =>
  table.looseFees.some((column) => !taken.includes(column) && moves(table.figures.get(column)!, row)) ||
  table.textFees.some(({ filled }) => filled[row]);

/** The fees of one data row; `null` where the table has no fee column. */
export function feeCell(table: Table, row: number): FeeCell | null {
  const own = table.fees.map((column) => table.figures.get(column)!);
  if (own.length === 0) return null;
  const filled = own.filter((figure) => moves(figure, row));
  const unread = filled.some((figure) => figure.unread[row]);
  // Several fees in one row are not added up.
  const sole = table.feeDoubt || unread || filled.length !== 1 ? null : filled[0]!.values[row]!.abs();
  return { fee: sole, unread: unread || (filled.length > 0 && sole === null) };
}

/** Columns that may print the same money before or after the fee. */
const partners = (table: Table, amountColumns: readonly number[], balanceColumn: number | null): Figure[] =>
  [...table.figures.values()].filter(
    (f) =>
      !amountColumns.includes(f.column) &&
      f.column !== balanceColumn &&
      !f.excluded &&
      !f.hint.balance &&
      !f.hint.fee,
  );

/** «gross − |fee| = net», or «gross + fee as printed = net». */
function reconciles(table: Table, row: number, gross: Decimal | null, net: Decimal | null): boolean {
  if (!gross || !net) return false;
  const printed = table.fees.map((column) => table.figures.get(column)!.values[row]!);
  const fee = printed.find((value) => value && !value.isZero());
  return fee ? gross.minus(fee.abs()).equals(net) || gross.plus(fee).equals(net) : gross.equals(net);
}

/** Whether another column is this one before the fee in every row: then the fee is in these amounts already. */
export function isNet(
  table: Table,
  amountColumn: number,
  balanceColumn: number | null,
  of?: number,
): boolean {
  const net = table.figures.get(amountColumn)!.values;
  const columns = partners(table, [amountColumn], balanceColumn).filter(
    (f) => of === undefined || f.column === of,
  );
  return columns.some((gross) =>
    net.every((value, row) => {
      const cell = feeCell(table, row)!;
      if (cell.unread) return false;
      const before = gross.values[row];
      return cell.fee
        ? !!before && !!value && before.minus(cell.fee).equals(value)
        : reconciles(table, row, before!, value);
    }),
  );
}

/**
 * Whether a column the engine does not know to be something else holds anything in the row: it may be the money before
 * or after the fee.
 */
function otherMoney(table: Table, amountColumns: readonly number[], balanceColumn: number | null) {
  const figures = partners(table, amountColumns, balanceColumn).filter(
    (f) => !isNoPartner(table.headers[f.column]!),
  );
  const unread = table.unreadColumns.filter(
    ({ column, balance }) => !balance && !isNoPartner(table.headers[column]!),
  );
  return (row: number): boolean =>
    figures.some((figure) => moves(figure, row)) || unread.some(({ filled }) => filled[row]);
}

/**
 * The data rows whose fee does not check against a third column (FR 8): neither equality holds, whichever of the two
 * columns is the gross one. A column is such a third one when one row with a fee, or at least half of all rows, agrees
 * with it. Where no column agrees at all, every row with a fee and other money beside it is one of them.
 */
export function uncheckedFees(
  table: Table,
  amountColumns: readonly number[],
  balanceColumn: number | null,
  /** By record: the signed amounts, where the fee is taken off beside them. */
  signed: ReadonlyMap<number, Decimal | null> | null,
): ReadonlySet<number> {
  const figures = amountColumns.map((column) => table.figures.get(column)!);
  // Of a pair, the side that is filled.
  const own = table.data.map(
    (_, row) => (figures.find((f) => moves(f, row)) ?? figures[0]!).values[row] ?? null,
  );
  const charged = own.flatMap((_, row) => (feeCell(table, row)?.fee ? [row] : []));
  const agrees = (other: Figure, row: number) =>
    reconciles(table, row, own[row]!, other.values[row] ?? null) ||
    reconciles(table, row, other.values[row] ?? null, own[row]!);
  const printed = own.flatMap((value, row) => (value ? [row] : []));
  const mostly = (other: Figure, rows: readonly number[]) =>
    rows.filter((row) => agrees(other, row)).length * 2 >= rows.length;
  // One agreeing row with a fee is enough: the rows that fail must never hide the column.
  const third = partners(table, amountColumns, balanceColumn).find(
    (other) => charged.length > 0 && (charged.some((row) => agrees(other, row)) || mostly(other, printed)),
  );
  const beside = otherMoney(table, amountColumns, balanceColumn);
  const failed = own.flatMap((value, row) => {
    const cell = feeCell(table, row);
    if (!cell) return [];
    if (cell.unread) return [table.data[row]!];
    if (!third) return cell.fee && beside(row) ? [table.data[row]!] : [];
    if (!value) return cell.fee ? [table.data[row]!] : [];
    // What is read must be what the third column prints: a fee given back is not taken off.
    const other = third.values[row];
    const amount = signed?.get(table.data[row]!);
    const told = !amount || !cell.fee || (!!other && amount.minus(cell.fee).abs().equals(other.abs()));
    return agrees(third, row) && told ? [] : [table.data[row]!];
  });
  return new Set(failed);
}
