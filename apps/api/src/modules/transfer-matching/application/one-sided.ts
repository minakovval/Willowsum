import type { ExchangeRate, Money } from "@willowsum/domain-kernel";
import {
  isCardPayment,
  oneSidedToFlag,
  type OwnAccountNumber,
  type SingleTransaction,
  type TransferSide,
} from "../domain/index.ts";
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
}

/** What the one-sided check and the lists need besides the proposals' ports (wired in src/main.ts). */
export interface OneSidedDeps {
  /** The transactions module's `TransferCandidates.singles`. */
  readonly singles: (
    householdId: string,
    limit: number,
    after?: { readonly date: string; readonly id: string },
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
 * IMP-03@import FR 26: the card payments among `singles` whose counterparty IBAN is the full IBAN of another account of
 * the space — their source is an own account.
 */
async function cardPaymentsFromOwnIban(
  deps: ProposalDeps,
  householdId: string,
  singles: readonly SingleTransaction[],
  cards: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const lines = singles.filter((s) => isCardPayment(s, cards));
  if (!deps.ibanAccounts || lines.length === 0) return new Set();
  const named = await deps.ibanAccounts(
    householdId,
    lines.map((s) => s.transactionId),
  );
  return new Set(
    lines
      .filter((s) => [...(named.get(s.transactionId) ?? [])].some((id) => id !== s.accountId))
      .map((s) => s.transactionId),
  );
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
  let proposed: ReadonlySet<string> | undefined;
  let numbersRead: readonly OwnAccountNumber[] | undefined;
  let flagged = 0;
  const today = await oneSided.today(householdId);
  // The whole space, one bounded page at a time (keyset): a page is checked and flagged, then dropped.
  for (let after: { date: string; id: string } | undefined; ;) {
    const singles = await oneSided.singles(householdId, SINGLES_PAGE, after);
    if (singles.length === 0) break;
    if (!proposed) {
      const { candidates } = await listProposals(deps, householdId);
      proposed = new Set(candidates.flatMap((c) => [c.outflow.transactionId, c.inflow.transactionId]));
    }
    const positiveAccounts = [
      ...new Set(singles.filter((s) => !s.amount.isNegative()).map((s) => s.accountId)),
    ];
    const cards =
      positiveAccounts.length === 0 ? new Set<string>() : await oneSided.cards(householdId, positiveAccounts);
    if (cards.size > 0 && oneSided.ownNumbers && !numbersRead)
      numbersRead = await oneSided.ownNumbers(householdId);
    const numbers = cards.size > 0 ? numbersRead : undefined;
    const ibanSources = await cardPaymentsFromOwnIban(deps, householdId, singles, cards);
    const items = oneSidedToFlag(singles, {
      today,
      cards,
      proposed,
      ...(numbers ? { numbers } : {}),
      ...(ownSources && ownSources.size > 0 ? { ownSources } : {}),
      ...(ibanSources.size > 0 ? { ibanSources } : {}),
    });
    if (items.length > 0) flagged += await oneSided.flag(householdId, actorAccountId, items);
    if (singles.length < SINGLES_PAGE) break;
    const last = singles[singles.length - 1]!;
    after = { date: last.date, id: last.transactionId };
  }
  return flagged;
}

/** FR 23 «Шукати пари знову»: the proposals again over every free transaction, and the one-sided transfers flagged. */
export async function searchPairsAgain(
  deps: ProposalDeps,
  oneSided: OneSidedDeps,
  householdId: string,
  actorAccountId: string,
): Promise<{ readonly count: number; readonly more: boolean; readonly flagged: number }> {
  const flagged = await flagOneSidedTransfers(deps, oneSided, householdId, actorAccountId);
  const { proposals, more } = await listProposals(deps, householdId);
  return { count: proposals.length, more, flagged };
}
