import { Decimal } from "@willowsum/domain-kernel";
import { isAmbiguousInteger, numberCell, readNumber, type DecimalSeparator } from "./values.ts";

/**
 * IMP-05@PoC FR 7 (#2446): how the operation's amount column is written, by its own pairs — rows that hold a card amount
 * and an operation amount in one currency. Each pair is the card's cell, the sum read from it and the operation's cell.
 * - `mark`: the decimal mark under which a cell like «-950.000» is the card's amount of the same row («-950»);
 * - `asCard`: no such pair, and every operation's cell that prints a mark prints it as the card's cell of its row does —
 *   what proves the card's column holds for this one too. A whole number alike («-950») shows no format.
 * Pairs that disagree give neither.
 */
export function operationMark(
  pairs: readonly { readonly card: string; readonly sum: string; readonly operation: string }[],
): { readonly mark: DecimalSeparator | null; readonly asCard: boolean } {
  const proven = new Set<DecimalSeparator>();
  const alike = new Set<DecimalSeparator>();
  const printed: boolean[] = [];
  for (const { card, sum, operation } of pairs) {
    const [n, own] = [numberCell(operation), numberCell(card)];
    const identical = card.trim() === operation.trim();
    if (/\d[.,]\d/.test(operation)) printed.push(identical);
    if (!n || !own || !isAmbiguousInteger(n)) continue;
    // A card's cell of the same doubtful form («-13.300» beside «-13.300») proves no mark by itself.
    const marks = isAmbiguousInteger(own) ? (identical ? alike : null) : proven;
    const size = new Decimal(sum).abs();
    if (!marks || size.isZero()) continue;
    for (const mark of [".", ","] as const) {
      const value = readNumber(n, mark)?.value;
      if (value !== undefined && new Decimal(value).abs().equals(size)) marks.add(mark);
    }
  }
  if (proven.size === 0) return { mark: null, asCard: printed.length > 0 && printed.every(Boolean) };
  const mark = new Set([...proven, ...alike]).size === 1 ? [...proven][0]! : null;
  return { mark, asCard: false };
}
