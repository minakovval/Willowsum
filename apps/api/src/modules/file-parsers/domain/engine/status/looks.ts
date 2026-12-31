// IMP-17@engine: what a balance that does not add up looks like. Operations missing from the file do not stop the
// import; a misread amount (many broken rows, a swapped sign, a shifted decimal point) keeps the question.
import type { Decimal } from "@willowsum/domain-kernel";

import type { BalanceMeaning } from "../direction/decide.ts";
import type { BalancePlace } from "../facts/checks.ts";

export type Looks = "missing" | "half" | "sign" | "comma";

export interface LooksInput {
  /** In time order, the oldest first. */
  readonly operations: readonly { readonly amount: Decimal | null; readonly balance: Decimal | null }[];
  /** Where a row's balance stands; null — not proven, both places are tried. */
  readonly place: BalancePlace | null;
  readonly means: BalanceMeaning;
  /** The balances of rows cannot be laid out: which operation is older is not known. */
  readonly orderUnknown: boolean;
  /** The figures of lines of their own, never a row's balance. */
  readonly opening: Decimal | null;
  readonly closing: Decimal | null;
  /** The printed figure minus what the rows give, of the failed check. */
  readonly difference: Decimal;
}

interface Segment {
  /** One row beside a row's balance: a comparison of that row alone. */
  readonly single: boolean;
  readonly amounts: readonly Decimal[];
  readonly sum: Decimal;
  /** The change of the balance, signed as an amount. */
  readonly change: Decimal;
}

const SHIFTS = ["10", "100", "1000"] as const;

/** The stretches between two neighbouring known balances whose operations all have an amount. */
function segmentsOf(input: LooksInput, place: BalancePlace): Segment[] {
  const { operations, means, opening, closing, orderUnknown } = input;
  const anchors: { at: number; value: Decimal; row: boolean }[] = [];
  if (opening) anchors.push({ at: 0, value: opening, row: false });
  if (!orderUnknown)
    operations.forEach(({ balance }, i) => {
      if (balance) anchors.push({ at: place === "after" ? i + 1 : i, value: balance, row: true });
    });
  if (closing) anchors.push({ at: operations.length, value: closing, row: false });
  anchors.sort((a, b) => a.at - b.at);
  const out: Segment[] = [];
  for (let i = 1; i < anchors.length; i++) {
    const [from, to] = [anchors[i - 1]!, anchors[i]!];
    const rows = operations.slice(from.at, to.at);
    const amounts = rows.flatMap(({ amount }) => (amount ? [amount] : []));
    if (rows.length === 0 || amounts.length !== rows.length) continue;
    out.push({
      single: rows.length === 1 && (from.row || to.row),
      amounts,
      sum: amounts.slice(1).reduce((sum, a) => sum.plus(a), amounts[0]!),
      change: means === "debt" ? from.value.minus(to.value) : to.value.minus(from.value),
    });
  }
  return out;
}

const broken = (s: Segment) => !s.sum.equals(s.change);

/** One amount read with the wrong sign moves the sum by twice itself. */
const doubled = (amounts: readonly Decimal[], off: Decimal) =>
  amounts.some((a) => !a.isZero() && a.abs().plus(a.abs()).equals(off.abs()));

function ofSegment({ amounts, sum, change }: Segment): Looks | null {
  if (amounts.length > 1) return doubled(amounts, sum.minus(change)) ? "sign" : null;
  if (sum.equals(change.negated())) return "sign";
  const shifted =
    !change.isZero() &&
    !sum.isZero() &&
    SHIFTS.some((by) => sum.equals(change.times(by)) || change.equals(sum.times(by)));
  return shifted ? "comma" : null;
}

export function looksOf(input: LooksInput): Looks {
  const places: BalancePlace[] = input.place ? [input.place] : ["after", "before"];
  const share = (all: readonly Segment[]) => (all.length === 0 ? 0 : all.filter(broken).length / all.length);
  // Of an unproven place, the one the balances follow better.
  const [segments] = places.map((p) => segmentsOf(input, p)).sort((a, b) => share(a) - share(b));
  const singles = segments!.filter((s) => s.single);
  if (singles.length > 0 && singles.filter(broken).length * 2 >= singles.length) return "half";
  const off = segments!.filter(broken);
  for (const segment of off) {
    const found = ofSegment(segment);
    if (found) return found;
  }
  const amounts = input.operations.flatMap(({ amount }) => (amount ? [amount] : []));
  return off.length === 0 && doubled(amounts, input.difference) ? "sign" : "missing";
}
