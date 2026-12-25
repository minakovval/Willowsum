// Whether two figures are equal (ENG-03 FR 7): exactly, or within the rounding of printed balances. «Within rounding»
// checks a file but is never the basis of anything.
import { Decimal } from "@willowsum/domain-kernel";

export type Equality = "equal" | "within-rounding" | "different";

export interface Rounding {
  /** The most digits after the mark among the printed amounts of the equality. */
  readonly amountDigits: number;
  /** The digits after the mark of the printed balances. */
  readonly balanceDigits: number;
  /** The digits of the currency's minor unit: a balance printed without zeros is not thereby rounded. */
  readonly minorDigits: number;
  /** How many rounded balances the equality holds. */
  readonly roundedCount: number;
}

/**
 * Both figures must be exact: sums of figures within the limits of an amount. The allowance is half a minor unit for
 * each rounded balance, and only when an amount is printed with more digits than the balances.
 */
export function compareWithRounding(left: Decimal, right: Decimal, rounding: Rounding): Equality {
  if (left.equals(right)) return "equal";
  const digits = Math.max(rounding.balanceDigits, rounding.minorDigits);
  if (rounding.amountDigits <= digits) return "different";
  const allowed = new Decimal("10").pow(-digits).times("0.5").times(rounding.roundedCount);
  return left.minus(right).abs().lte(allowed) ? "within-rounding" : "different";
}
