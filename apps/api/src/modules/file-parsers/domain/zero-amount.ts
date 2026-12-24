/**
 * IMP-02@PoC FR 4 (#2327; lead, 2026-12-23): a column that is nearly always zero is not the amount beside the one column
 * of sums («Intl.Amount» beside «Amount(in Rs)»), or every operation is written as zero without a mark. Pure;
 * `analysis.ts` passes in its own readings of the cells.
 */
import { Decimal } from "@willowsum/domain-kernel";

export interface SumColumn {
  readonly cells: readonly string[];
}

type Read = (cell: string) => string | null;

const isZero = (cell: string, read: Read): boolean => {
  const value = read(cell);
  return value !== null && new Decimal(value).isZero();
};
/** A cell that holds a sum other than zero; an empty one holds none. */
const holdsSum = (cell: string, read: Read): boolean => {
  const value = read(cell);
  return value !== null && !new Decimal(value).isZero();
};

export const anySum = (column: SumColumn, read: Read): boolean => column.cells.some((c) => holdsSum(c, read));

/** Filled cells, every one of them zero: beside a sum it is no balance by its content. */
export function allZero(column: SumColumn, read: Read): boolean {
  const filled = column.cells.filter((c) => c.trim() !== "");
  return filled.length > 0 && filled.every((c) => isZero(c, read));
}

/**
 * The column that is the amount instead of the chosen one (`chosen`): it holds a sum on every row where the chosen one
 * is not zero or empty, and the chosen one is zero on more than half of the rows where it holds a sum. `candidates` are
 * the columns named as an amount; exactly one of them must fit, else the choice stays.
 */
export function insteadOfZeros(
  facts: readonly SumColumn[],
  chosen: number,
  candidates: readonly number[],
  read: Read,
): number | null {
  const own = facts[chosen]!.cells;
  const fitting = candidates.filter((j) => {
    const rows = facts[j]!.cells.map((b, row) => ({ a: own[row] ?? "", b: holdsSum(b, read) }));
    if (rows.some(({ a, b }) => !b && a.trim() !== "" && !isZero(a, read))) return false;
    const sums = rows.filter(({ b }) => b);
    return sums.filter(({ a }) => isZero(a, read)).length * 2 > sums.length;
  });
  return fitting.length === 1 ? fitting[0]! : null;
}

/** A row with a fee where the other column is the chosen one and the fee together: it is the amount with the fee. */
export function holdsFee(chosen: SumColumn, other: SumColumn, fee: SumColumn, read: Read): boolean {
  const size = (cell: string) => new Decimal(read(cell) ?? "0").abs();
  return fee.cells.some((cell, row) => {
    const sum = other.cells[row] ?? "";
    if (!holdsSum(cell, read) || !holdsSum(sum, read)) return false;
    return size(sum).eq(size(chosen.cells[row] ?? "").plus(size(cell)));
  });
}
