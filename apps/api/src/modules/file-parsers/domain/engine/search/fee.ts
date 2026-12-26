// The bank's fee (ENG-03 FR 8). The account moves by the signed amount, less the fee where the amount does not hold it
// yet; which of the two it is, only a balance chain or the person says. A fee is taken off once, whatever its sign.
import type { Decimal } from "@willowsum/domain-kernel";

import { moves, type Figure, type Table } from "./roles.ts";

export interface FeeCell {
  /** Without a sign; null for an empty cell, a zero and an unread one. */
  readonly fee: Decimal | null;
  readonly unread: boolean;
}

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
const partners = (table: Table, amountColumn: number, balanceColumn: number | null): Figure[] =>
  [...table.figures.values()].filter(
    (f) =>
      f.column !== amountColumn &&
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
  const columns = partners(table, amountColumn, balanceColumn).filter(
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
 * The data rows whose fee does not check against a third column (FR 8): neither equality holds, whichever of the two
 * columns is the gross one. A column is such a third one when one row with a fee, or at least half of all rows, agrees with it.
 */
export function uncheckedFees(
  table: Table,
  amountColumn: number,
  balanceColumn: number | null,
  /** By record: the signed amounts, where the fee is taken off beside them. */
  signed: ReadonlyMap<number, Decimal | null> | null,
): ReadonlySet<number> {
  const own = table.figures.get(amountColumn)!.values;
  const charged = own.flatMap((_, row) => (feeCell(table, row)?.fee ? [row] : []));
  const agrees = (other: Figure, row: number) =>
    reconciles(table, row, own[row]!, other.values[row] ?? null) ||
    reconciles(table, row, other.values[row] ?? null, own[row]!);
  const printed = own.flatMap((value, row) => (value ? [row] : []));
  const mostly = (other: Figure, rows: readonly number[]) =>
    rows.filter((row) => agrees(other, row)).length * 2 >= rows.length;
  // One agreeing row with a fee is enough: the rows that fail must never hide the column.
  const third = partners(table, amountColumn, balanceColumn).find(
    (other) => charged.length > 0 && (charged.some((row) => agrees(other, row)) || mostly(other, printed)),
  );
  const failed = own.flatMap((value, row) => {
    const cell = feeCell(table, row);
    if (!cell) return [];
    if (cell.unread) return [table.data[row]!];
    if (!third || !value) return [];
    // What is read must be what the third column prints: a fee given back is not taken off.
    const other = third.values[row];
    const amount = signed?.get(table.data[row]!);
    const told = !amount || !cell.fee || (!!other && amount.minus(cell.fee).abs().equals(other.abs()));
    return agrees(third, row) && told ? [] : [table.data[row]!];
  });
  return new Set(failed);
}
