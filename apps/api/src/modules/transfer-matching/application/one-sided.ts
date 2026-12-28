import type { ExchangeRate, Money } from "@willowsum/domain-kernel";
import {
  ONE_SIDED_MARKERS,
  oneSidedToFlag,
  readsAsCardPayment,
  type OneSidedMarkers,
  type OwnAccountNumber,
  type SingleTransaction,
  type TransferSide,
} from "../domain/index.ts";
import type { ObviousPairs } from "./auto-join.ts";
import { listProposals, type ProposalDeps } from "./proposals.ts";

/**
 * IMP-03@PoC FR 14, FR 15, FR 18, FR 22, FR 23 (row 242) — the one-sided transfers and the confirmed pairs of «Пари»,
 * and the search that flags. The flag itself, «Це переказ» and «Це не переказ» are the transactions module's (its row,
 * version and audit entry); here: which free transactions to flag (domain one-sided.ts), when — after new transactions
 * arrive (`markCardPayments`' caller) and on «Шукати пари знову» — and the reads of the two lists.
 */

/** The free single transactions one page of the check reads (newest first); the check reads page after page (keyset). */
export const SINGLES_PAGE = 2000;
/** The most rows one read of «Односторонні» or «Підтверджені» lists; `count` tells how many there are. */
export const PAIR_LIST_MAX = 200;

export interface OneSidedSide extends TransferSide {
  readonly counterparty: string | null;
  readonly description: string | null;
  readonly state: "flagged" | "marked";
  readonly evidence: readonly string[];
}

export interface ConfirmedPair {
  readonly id: string;
  readonly outflow: TransferSide & {
    readonly counterparty: string | null;
    readonly description: string | null;
  };
  readonly inflow: TransferSide & {
    readonly counterparty: string | null;
    readonly description: string | null;
  };
  readonly date: string;
  readonly rate: ExchangeRate | null;
  readonly difference: { readonly amount: Money; readonly side: "outflow" | "inflow" } | null;
  readonly feeCategoryId: string | null;
  /** IMP-03@PoC FR 29: the system joined the pair («Очевидна пара»). */
  readonly joinedBySystem: boolean;
}

/** What the one-sided check and the lists need besides the proposals' ports (wired in src/main.ts). */
export interface OneSidedDeps {
  /** The transactions module's `TransferCandidates.singles`. */
  readonly singles: (
    householdId: string,
    limit: number,
    after?: { readonly date: string; readonly id: string },
    /** Only the rows the user's table marked and those whose texts have these fragments; absent — every row. */
    markers?: OneSidedMarkers,
  ) => Promise<readonly SingleTransaction[]>;
  /** The transactions module's `TransferCandidates.oneSided`. */
  readonly oneSided: (
    householdId: string,
    limit: number,
  ) => Promise<{ readonly items: readonly OneSidedSide[]; readonly count: number }>;
  /** The transactions module's `TransferCandidates.confirmed`. */
  readonly confirmed: (
    householdId: string,
    limit: number,
  ) => Promise<{ readonly items: readonly ConfirmedPair[]; readonly count: number }>;
  /** The ids among `accountIds` that are credit cards of the space (module accounts' kind `credit-card`). */
  readonly cards: (householdId: string, accountIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** The transactions module's `OneSidedFlagging.flag`: how many it flagged. */
  readonly flag: (
    householdId: string,
    actorAccountId: string,
    items: readonly {
      readonly transactionId: string;
      readonly evidence: readonly string[];
      readonly mark?: boolean;
    }[],
  ) => Promise<number>;
  /** IMP-03 FR 15, AC15: the numbers of the space's accounts (module accounts); absent — no source is ever known. */
  readonly ownNumbers?: (householdId: string) => Promise<readonly OwnAccountNumber[]>;
  /** ARC-03@PoC FR 7: today's date in the space's time zone (YYYY-MM-DD) — household's `today(space)`. */
  readonly today: (householdId: string) => Promise<string>;
}

/**
 * FR 14, FR 15: flags the free transactions that are one-sided transfers now — never a side of a pair the read scored
 * (an open proposal or its alternative: its pair may wait for «Підтвердити»). How many were flagged.
 */
export async function flagOneSidedTransfers(
  deps: ProposalDeps,
  oneSided: OneSidedDeps,
  householdId: string,
  actorAccountId: string,
  ownSources?: ReadonlySet<string>,
): Promise<number> {
  let numbersRead: readonly OwnAccountNumber[] | undefined;
  let flagged = 0;
  const today = await oneSided.today(householdId);
  // The whole space, one bounded page at a time (keyset): a page is checked and flagged, then dropped. NFR-04@accounts:
  // only the rows that could get a flag are read, and the pairs only of the rows that would get one.
  for (let after: { date: string; id: string } | undefined; ;) {
    const singles = await oneSided.singles(householdId, SINGLES_PAGE, after, ONE_SIDED_MARKERS);
    if (singles.length === 0) break;
    // Only a line that reads as a card's repayment needs its account's kind (domain `isCardPayment`).
    const repaid = [...new Set(singles.filter(readsAsCardPayment).map((t) => t.accountId))];
    const cards = repaid.length === 0 ? new Set<string>() : await oneSided.cards(householdId, repaid);
    if (cards.size > 0 && oneSided.ownNumbers && !numbersRead)
      numbersRead = await oneSided.ownNumbers(householdId);
    const numbers = cards.size > 0 ? numbersRead : undefined;
    const found = oneSidedToFlag(singles, {
      today,
      cards,
      proposed: new Set(),
      ...(numbers ? { numbers } : {}),
      ...(ownSources && ownSources.size > 0 ? { ownSources } : {}),
    });
    const items = found.length > 0 ? await unproposed(deps, householdId, found) : [];
    if (items.length > 0) flagged += await oneSided.flag(householdId, actorAccountId, items);
    if (singles.length < SINGLES_PAGE) break;
    const last = singles[singles.length - 1]!;
    after = { date: last.date, id: last.transactionId };
  }
  return flagged;
}

/** The most candidate pairs one read of `unproposed` looks at: pairs of two currencies are candidates at any amount. */
const UNPROPOSED_MAX = 20_000;

/**
 * `items` without those that are a side of a scored candidate: their pair may wait for «Підтвердити». A read capped at
 * `UNPROPOSED_MAX` cannot tell that for every id: those it did not find are read again in halves until each read is
 * whole. One id whose candidates alone pass the cap, none of the read ones scored, stays without a flag.
 */
async function unproposed<T extends { readonly transactionId: string }>(
  deps: ProposalDeps,
  householdId: string,
  items: readonly T[],
): Promise<readonly T[]> {
  const { candidates, more } = await listProposals(
    deps,
    householdId,
    UNPROPOSED_MAX,
    items.map((i) => i.transactionId),
  );
  const proposed = new Set(candidates.flatMap((c) => [c.outflow.transactionId, c.inflow.transactionId]));
  const rest = items.filter((i) => !proposed.has(i.transactionId));
  if (!more || rest.length === 0) return rest;
  if (items.length === 1) return [];
  const half = Math.ceil(rest.length / 2);
  return [
    ...(await unproposed(deps, householdId, rest.slice(0, half))),
    ...(await unproposed(deps, householdId, rest.slice(half))),
  ];
}

/** FR 23 «Шукати пари знову»: the proposals again over every free transaction, and the one-sided transfers flagged. */
export async function searchPairsAgain(
  deps: ProposalDeps,
  oneSided: OneSidedDeps,
  householdId: string,
  actorAccountId: string,
  obvious: ObviousPairs | null = null,
): Promise<{
  readonly count: number;
  readonly more: boolean;
  readonly flagged: number;
  /** Absent without «Очевидна пара» (its flag off): the answer is as it was. */
  readonly joined?: number;
}> {
  // FR 28: the obvious pairs first — the proposals counted are the ones left.
  const joined =
    obvious && (await obvious.enabled(householdId)) ? await obvious.join(householdId, null) : undefined;
  const flagged = await flagOneSidedTransfers(deps, oneSided, householdId, actorAccountId);
  const { proposals, more } = await listProposals(deps, householdId);
  return { count: proposals.length, more, flagged, ...(joined === undefined ? {} : { joined }) };
}
