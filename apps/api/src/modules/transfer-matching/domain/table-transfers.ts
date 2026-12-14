import { MATCH_WINDOW_DAYS, pairDays, type PairCandidate, type TransferSide } from "./matching.ts";

/**
 * IMP-03@main-flows FR 1, FR 2, AC1 (G6 part 3), pure: of the transactions one import batch wrote from rows the user's
 * table marked as transfers, the pairs whose two sides are both there — a debit and a credit on two different accounts
 * of the space, in one currency and of the same size, dated at most `MATCH_WINDOW_DAYS` apart. Such a pair is recorded
 * as a confirmed transfer at once; it is never a proposal.
 *
 * A pair is made only when it is the only one for both of its sides: a debit with two possible credits (or the other
 * way round) is left to «Пари», where the person chooses — nothing is paired by a guess. A side with no such partner
 * stays one-sided (FR 2: a proposal against the space's other transactions, or «односторонній переказ», FR 3).
 * Two currencies, a fee or any difference of the amounts are no table pair either: they stay proposals with their rate
 * and difference.
 */
export function tableTransferPairs(sides: readonly TransferSide[]): PairCandidate[] {
  const debits = sides.filter((s) => s.amount.isNegative());
  const credits = sides.filter((s) => !s.amount.isNegative() && !s.amount.isZero());
  const fits = (outflow: TransferSide, inflow: TransferSide): boolean =>
    outflow.accountId !== inflow.accountId &&
    outflow.amount.currency === inflow.amount.currency &&
    outflow.amount.negated().equals(inflow.amount) &&
    pairDays({ outflow, inflow }) <= MATCH_WINDOW_DAYS;
  const partners = (side: TransferSide, others: readonly TransferSide[], debit: boolean) =>
    others.filter((o) => (debit ? fits(side, o) : fits(o, side)));
  const pairs: PairCandidate[] = [];
  for (const outflow of debits) {
    const inflows = partners(outflow, credits, true);
    if (inflows.length !== 1) continue;
    const inflow = inflows[0]!;
    if (partners(inflow, debits, false).length === 1) pairs.push({ outflow, inflow });
  }
  return pairs;
}
