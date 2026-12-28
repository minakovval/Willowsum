// ENG-07@engine FR 12: the closing balance the person types against the start and the operations. Exact equality only.
import type { Decimal } from "@willowsum/domain-kernel";

export interface EnteredBalance {
  readonly start: Decimal;
  /** Signed, every operation that moves the balance. */
  readonly amounts: readonly Decimal[];
  readonly closing: Decimal;
  /** The closing balance the file prints, where it prints one. */
  readonly printed: Decimal | null;
}

/** Null — they agree; else the typed figure minus the one it does not agree with: what the rows give, then the file's. */
export function enteredDifference({ start, amounts, closing, printed }: EnteredBalance): string | null {
  const computed = amounts.reduce((sum, amount) => sum.plus(amount), start);
  if (!closing.equals(computed)) return closing.minus(computed).toFixed();
  return printed && !closing.equals(printed) ? closing.minus(printed).toFixed() : null;
}
