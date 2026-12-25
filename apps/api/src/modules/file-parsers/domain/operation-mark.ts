import { Decimal } from "@willowsum/domain-kernel";
import { isAmbiguousInteger, numberCell, readNumber, type DecimalSeparator } from "./values.ts";

const MARKS = [".", ","] as const;
const otherMark = (mark: DecimalSeparator): DecimalSeparator => (mark === "." ? "," : ".");

/** The marks the column's cells can be read under one way only («-12,50», «1.234.567»): how the column is written. */
function shownMarks(column: readonly string[]): ReadonlySet<DecimalSeparator> {
  const shown = new Set<DecimalSeparator>();
  for (const cell of column) {
    const n = numberCell(cell);
    if (!n || !/[.,]/.test(n.body)) continue;
    const reads = MARKS.filter((mark) => readNumber(n, mark) !== null);
    if (reads.length === 1) shown.add(reads[0]!);
  }
  return shown;
}

/**
 * IMP-05@PoC FR 7 (#2446, #2471): how the operation's amount column is written, by its own cells and by its pairs — rows
 * that hold a card amount and an operation amount in one currency. Each pair is the card's cell, the sum read from it
 * and the operation's cell.
 * - `mark`: the decimal mark under which a cell like «-950.000» is the card's amount of the same row («-950»);
 * - `asCard`: no such pair, and every operation's cell of a pair that prints a mark prints it as the card's cell of its
 *   row does — what proves the card's column holds for this one too. A whole number alike («-950») shows no format;
 * - `doubt`: the marks of the cells like «-8.400» to ask about even where the file's decimal mark (`file`) is proven:
 *   the proof is not this column's where its cells or pairs disagree or show the other mark, and with no proof of its
 *   own a cell printed with the other mark than the file's would be read as thousands.
 * Pairs that disagree give neither `mark` nor `asCard`; where only the cells deny the pairs, `mark` stands with a `doubt`.
 */
export function operationMark(
  pairs: readonly { readonly card: string; readonly sum: string; readonly operation: string }[],
  column: readonly string[],
  file: DecimalSeparator,
): {
  readonly mark: DecimalSeparator | null;
  readonly asCard: boolean;
  readonly doubt: readonly DecimalSeparator[];
} {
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
    for (const mark of MARKS) {
      const value = readNumber(n, mark)?.value;
      if (value !== undefined && new Decimal(value).abs().equals(size)) marks.add(mark);
    }
  }
  const shown = shownMarks(column);
  if (new Set([...proven, ...alike, ...shown]).size > 1 && (proven.size > 0 || shown.size > 0))
    return {
      mark: new Set([...proven, ...alike]).size === 1 ? ([...proven][0] ?? null) : null,
      asCard: false,
      doubt: MARKS,
    };
  if (proven.size > 0) return { mark: [...proven][0]!, asCard: false, doubt: [] };
  const asCard = printed.length > 0 && printed.every(Boolean);
  if (shown.size > 0) return { mark: null, asCard, doubt: shown.has(file) ? [] : MARKS };
  return { mark: null, asCard, doubt: asCard ? [] : [otherMark(file)] };
}
