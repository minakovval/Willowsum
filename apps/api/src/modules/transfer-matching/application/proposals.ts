import type { ExchangeRate } from "@willowsum/domain-kernel";
import {
  candidateQuery,
  identifierCandidateQuery,
  transferDate,
  pairDays,
  MATCH_WINDOW_DAYS,
  proposalOf,
  chooseProposals,
  rateRequestOf,
  withOtherAccountIban,
  scored,
  type ChosenProposal,
  type PairCandidate,
  type ScoredProposal,
} from "../domain/index.ts";

/**
 * «Пари · N» (FIN-03@PoC FR 5, FR 6; wave 2 row 16b): the proposals of transfers between own accounts, found each time
 * they are read from the space's transactions as they are now — a transaction entered, changed, hidden, deleted or
 * marked is in the next read at once, and nothing is stored or marked by the search itself. «Підтвердити» is the
 * transactions module's «Позначити як переказ» of the pair, «Не пара» its «Не пара» (IMP-03 FR 12: the pair is never a
 * candidate again). IMP-03@PoC b) (row 48): each pair is scored (FR 3; below 55 — none) and the open proposals are
 * one-to-one with «неоднозначно з…» (FR 7, FR 12).
 */

/** The most candidate pairs one read looks at; `more` tells there were others (newest first). */
export const CANDIDATES_MAX = 500;

export interface ProposalDeps {
  /**
   * IMP-03@PoC FR 12: the transactions of the space's confirmed «повернення» pairs (`RefundPairLookup.pairedIds`) — no
   * side of a transfer proposal or counterpart; every consumer of the proposals gets the same answer. Absent — none.
   */
  readonly paired?: (householdId: string) => Promise<ReadonlySet<string>>;
  /** The transactions module's public `TransferCandidates`. */
  readonly candidates: {
    candidatePairs(
      householdId: string,
      query: {
        readonly windowDays: number;
        readonly sameCurrencyMinShare: string;
        readonly limit: number;
        readonly identifierBeyondDays?: number;
      },
    ): Promise<readonly PairCandidate[]>;
  };
  /**
   * IMP-03@import FR 26: of the transactions of the space, which name which of its accounts by the full IBAN of the
   * counterparty in their file (the transactions module's `CounterpartyAccounts.named` over module accounts' numbers).
   * Absent — no IBAN evidence.
   */
  readonly ibanAccounts?: (
    householdId: string,
    transactionIds: readonly string[],
  ) => Promise<ReadonlyMap<string, ReadonlySet<string>>>;
  /** fx-rates' `rates`: the rate of each date or the nearest earlier one; null when there is none. */
  readonly rates: (
    requests: readonly { readonly from: string; readonly to: string; readonly date: string }[],
  ) => Promise<readonly (ExchangeRate | null)[]>;
}

export async function listProposals(
  deps: ProposalDeps,
  householdId: string,
): Promise<{
  readonly proposals: readonly ChosenProposal[];
  /** Every scored candidate of the read (the proposals among them), for the card payments' unambiguity (BUD-01 FR 7). */
  readonly candidates: readonly ScoredProposal[];
  readonly more: boolean;
}> {
  const found = await deps.candidates.candidatePairs(householdId, {
    ...candidateQuery,
    limit: CANDIDATES_MAX + 1,
  });
  // FR 9: up to 5 days apart with the IBAN — a search of its own, so that it takes no room of the 3 days' one.
  const further = deps.ibanAccounts
    ? await deps.candidates.candidatePairs(householdId, {
        ...identifierCandidateQuery,
        limit: CANDIDATES_MAX + 1,
      })
    : [];
  const paired = deps.paired ? await deps.paired(householdId) : null;
  const free = [...found.slice(0, CANDIDATES_MAX), ...further.slice(0, CANDIDATES_MAX)].filter(
    (c) => !paired?.has(c.outflow.transactionId) && !paired?.has(c.inflow.transactionId),
  );
  const sideIds = [...new Set(free.flatMap((c) => [c.outflow.transactionId, c.inflow.transactionId]))];
  const named =
    deps.ibanAccounts && sideIds.length > 0 ? await deps.ibanAccounts(householdId, sideIds) : new Map();
  const candidates = free
    .map((c) => withOtherAccountIban(c, named))
    .filter((c) => pairDays(c) <= MATCH_WINDOW_DAYS || c.otherAccountIban);
  // Newest first across both searches.
  if (further.length > 0) candidates.sort((a, b) => transferDate(b).localeCompare(transferDate(a)));
  const requests = candidates.map(rateRequestOf);
  const wanted = requests.filter((r) => r !== null);
  // Every rate of the read in one query of the history; none at all when every pair is in one currency.
  const rates = wanted.length === 0 ? [] : await deps.rates(wanted);
  let next = 0;
  const scoredPairs: ScoredProposal[] = [];
  candidates.forEach((candidate, i) => {
    const rate = requests[i] === null ? null : (rates[next++] ?? null);
    const proposal = proposalOf(candidate, rate);
    const withScore = proposal && scored(proposal);
    if (withScore) scoredPairs.push(withScore);
  });
  return {
    proposals: chooseProposals(scoredPairs),
    candidates: scoredPairs,
    more: found.length > CANDIDATES_MAX || further.length > CANDIDATES_MAX,
  };
}
