// The column of «DR»/«CR» that stands beside a balance printed without a sign (ENG-06 FR 3; ENG-07 FR 5). It may be the
// sign of the balance or the direction of the amount: the sizes alone then prove nothing. Every pass is linear.
import { chainOf, type ChainState, type DirectionInput } from "../direction/decide.ts";
import { sideOfBalanceMark, sideOfWord, type Side } from "../direction/words.ts";

export interface BalanceSign {
  /** The direction is read from the signed balances. */
  readonly signed?: {
    readonly direction: DirectionInput;
    readonly chain: ChainState;
    readonly rows: Set<number>;
  };
  /** The marks may be the balance's sign or the amount's: nothing is proven from the balance. */
  readonly doubt: boolean;
}

const NONE: BalanceSign = { doubt: false };

/** Whether the chain holds with the amounts read as the file itself signs them. */
const agrees = (chain: ChainState): boolean =>
  chain.state === "holds" && chain.holding.some((way) => way.choice === "as-marked");

/** The direction without the column of marks: its amounts speak for themselves. */
const bare = (direction: DirectionInput): DirectionInput => ({
  ...direction,
  rows: direction.rows.map((row) => ({ ...row, type: null })),
});

/** Whether some balance is printed with a minus and every mark beside a balance says just the sign it has. */
const repeats = ({ rows }: DirectionInput, marks: readonly string[], against: Side): boolean =>
  rows.some(({ balance }) => balance?.isNegative() && !balance.isZero()) &&
  rows.every(({ balance }, i) => {
    const side = sideOfBalanceMark(marks[i]!);
    return !balance || balance.isZero() || !side || balance.isNegative() === (side === against);
  });

/**
 * `beside`: by each column of marks right beside the balance, its cell in each row of `direction`. `marked`: the column
 * of marks the direction reads, if any. `against` is the side that puts the balance on the other side of zero.
 */
export function balanceSignOf(
  direction: DirectionInput,
  chain: ChainState,
  beside: ReadonlyMap<number, readonly string[]>,
  marked: number | null,
): BalanceSign {
  if (direction.balanceMeans === null) return NONE;
  const against: Side = direction.balanceMeans === "debt" ? "in" : "out";
  const negative = direction.rows.some((row) => row.cells.some((cell) => cell?.value.isNegative()));
  let doubt = false;
  for (const [column, marks] of beside) {
    const rows = new Set<number>();
    direction.rows.forEach((row, i) => {
      // A balance printed with a minus has its sign already.
      const size = row.balance && !row.balance.isZero() && !row.balance.isNegative();
      if (size && sideOfBalanceMark(marks[i]!) === against) rows.add(i);
    });
    const own = column === marked;
    const printed = own ? bare(direction) : direction;
    if (own && repeats(direction, marks, against)) {
      // The column repeats the signs the balances print: it says nothing of the amounts.
      const chained = chainOf(printed);
      if (chained.state === "holds")
        return { signed: { direction: printed, chain: chained, rows: new Set() }, doubt: false };
    }
    if (rows.size === 0) continue;
    const turned: DirectionInput = {
      ...printed,
      rows: printed.rows.map((row, i) => ({
        ...row,
        balance: rows.has(i) ? row.balance!.negated() : row.balance,
      })),
    };
    const signed = chainOf(turned);
    if (signed.state !== "holds") continue;
    // What says the side of an amount beside this column: its signs, a pair of columns or another column of marks.
    const said = negative || direction.headers.length === 2 || (marked !== null && !own);
    let take: boolean;
    if (said) {
      const [now, before] = [agrees(signed), agrees(own ? chainOf(printed) : chain)];
      if (before && !now) continue;
      take = now && !before;
    } else {
      // Marks the direction does not read («OD», «DR.») may as well be those of the amounts: they only make a doubt.
      const read = marks.every((mark) => !sideOfBalanceMark(mark) || sideOfWord(mark) !== null);
      take = read && !(own && agrees(chain));
    }
    if (take) return { signed: { direction: turned, chain: signed, rows }, doubt: false };
    doubt = true;
  }
  return { doubt };
}
