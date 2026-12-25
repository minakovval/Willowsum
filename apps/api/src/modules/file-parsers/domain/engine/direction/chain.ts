// What a balance chain may prove about direction: the order of the rows (ENG-06 FR 3) and the thresholds under which
// the chain only orders the variants (ENG-06 FR 4). Pure, so the search over column roles can use the same.
import type { Decimal } from "@willowsum/domain-kernel";

export const MIN_CHAIN_LINKS = 6;
export const MIN_DISTINCT_AMOUNTS = 3;

export type RowOrder = "oldest-first" | "newest-first";

/** One date column: every reading of day and month still possible, each with an ISO date or null per row. */
export type DateColumn = readonly (readonly (string | null)[])[];

/** The direction one reading of dates runs in; null when it does not move or goes both ways. */
function runOf(dates: readonly (string | null)[]): RowOrder | null {
  let previous: string | null = null;
  let up = false;
  let down = false;
  for (const date of dates) {
    if (date === null) continue;
    if (previous !== null && date > previous) up = true;
    if (previous !== null && date < previous) down = true;
    previous = date;
  }
  if (up === down) return null;
  return up ? "oldest-first" : "newest-first";
}

/**
 * The order the dates prove, or null. A column speaks when all its readings run one way; two columns that speak
 * differently prove nothing.
 */
export function rowOrder(columns: readonly DateColumn[]): RowOrder | null {
  const spoken = new Set<RowOrder>();
  for (const readings of columns) {
    const runs = new Set(readings.map(runOf));
    const [run] = runs;
    if (runs.size === 1 && run) spoken.add(run);
  }
  const [order] = spoken;
  return spoken.size === 1 ? order! : null;
}

export type ChainDoubt =
  | "too-few-links"
  | "too-few-amounts"
  | "balance-is-counter"
  | "amount-is-running-total"
  | "header-contradicts";

export interface ChainEvidence {
  /** Pairs of printed balances whose equality really tests a direction. */
  readonly links: number;
  /** The amounts inside those links, without sign. */
  readonly linkedAmounts: readonly Decimal[];
  /** The whole balance and amount columns in file order. */
  readonly balances: readonly (Decimal | null)[];
  readonly amounts: readonly (Decimal | null)[];
  /** The other numeric columns: an amount may be a running total of one of them. */
  readonly others: readonly (readonly (Decimal | null)[])[];
  /** The header words contradict the roles (a quantity, a number, a price, a securities position). */
  readonly headerContradicts: boolean;
}

/** The difference of neighbouring printed balances never changes: a counter or a row number. */
function isCounter(balances: readonly (Decimal | null)[]): boolean {
  const printed = balances.filter((value) => value !== null);
  if (printed.length < 3) return false;
  const step = printed[1]!.minus(printed[0]!);
  return printed.every((value, i) => i === 0 || value.minus(printed[i - 1]!).equals(step));
}

/** Monotonic, and each value is the one before it, down the file or up it, plus the value of another column. */
function isRunningTotal(
  amounts: readonly (Decimal | null)[],
  other: readonly (Decimal | null)[],
  step: 1 | -1,
): boolean {
  let up = true;
  let down = true;
  const first = step === 1 ? 0 : amounts.length - 1;
  for (let n = 1; n < amounts.length; n++) {
    const i = first + n * step;
    const [before, value, added] = [amounts[i - step], amounts[i], other[i]];
    if (!before || !value || !added || !before.plus(added).equals(value)) return false;
    up &&= value.gte(before);
    down &&= value.lte(before);
  }
  return amounts.length > 2 && (up || down);
}

/** Why the chain only orders the variants; empty when it may prove. */
export function chainDoubts(evidence: ChainEvidence): readonly ChainDoubt[] {
  const doubts: ChainDoubt[] = [];
  if (evidence.links < MIN_CHAIN_LINKS) doubts.push("too-few-links");
  const distinct = new Set<string>();
  for (const amount of evidence.linkedAmounts) if (!amount.isZero()) distinct.add(amount.abs().toFixed());
  if (distinct.size < MIN_DISTINCT_AMOUNTS) doubts.push("too-few-amounts");
  if (isCounter(evidence.balances)) doubts.push("balance-is-counter");
  // As printed and without the sign: a total of expenses may be printed with minuses over a column without them.
  const columns = [evidence.amounts, evidence.amounts.map((amount) => amount?.abs() ?? null)];
  const isTotalOf = (other: readonly (Decimal | null)[]) =>
    columns.some((column) => isRunningTotal(column, other, 1) || isRunningTotal(column, other, -1));
  if (evidence.others.some(isTotalOf)) {
    doubts.push("amount-is-running-total");
  }
  if (evidence.headerContradicts) doubts.push("header-contradicts");
  return doubts;
}
