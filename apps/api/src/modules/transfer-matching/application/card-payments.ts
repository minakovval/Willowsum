import { cardPaymentsOf, isCardPayment } from "../domain/index.ts";
import type { ObviousPairs } from "./auto-join.ts";
import type { OneSidedDeps } from "./one-sided.ts";
import type { TableTransferDeps } from "./table-transfers.ts";
import { listProposals, type ProposalDeps } from "./proposals.ts";

/**
 * BUD-01@PoC FR 7, AC4 (#722 D): «платіж на кредитну картку з відомого власного рахунку цього простору: обидві
 * транзакції стають переказом одразу». Run right after new transactions arrive in a space (an import batch's apply, a
 * transaction entered by hand): the proposals as «Пари · N» reads them now, the card payments among them with a side
 * among the new ones whose card credit reads as a repayment (IMP-03 FR 15; domain cardPaymentsOf), each marked by the
 * transactions module's «Позначити як переказ» — the same mark, journal event and audit entry as «Підтвердити». Nothing is stored here; a pair the mark refuses (a side
 * changed or an account closed meanwhile) stays a proposal.
 */

export interface CardPaymentDeps extends ProposalDeps {
  /** The ids among `accountIds` that are credit cards of the space (module accounts' kind `credit-card`). */
  readonly cards: (householdId: string, accountIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /**
   * IMP-03@PoC FR 15 (#731 item 2): the texts of the transactions `ids` of the space (the counterparty, and the description
   * as typed or imported with the bank's own one) — the transactions module's `TransferCandidates.pairingTexts`. An id
   * not in the space is absent; read only.
   */
  readonly texts: (
    householdId: string,
    ids: readonly string[],
  ) => Promise<
    readonly {
      readonly transactionId: string;
      readonly counterparty: string | null;
      readonly description: string | null;
    }[]
  >;
  /** Whether transfers (`transactions.transfers`) are on for the space; off — nothing is marked. */
  readonly enabled: (householdId: string) => Promise<boolean>;
  /** The transactions module's `TransferMarking.mark`: true — marked now; false — refused, nothing changed. */
  readonly mark: (
    householdId: string,
    actorAccountId: string,
    outflowId: string,
    inflowId: string,
  ) => Promise<boolean>;
  /**
   * IMP-03@PoC FR 1, FR 14, FR 15 (row 242): the one-sided check, run after the card payments over the space's free
   * transactions (index.ts `createCardPaymentTransfers`); left out — none.
   */
  readonly oneSided?: OneSidedDeps;
  /**
   * IMP-03@main-flows FR 1, FR 2 (G6 part 3): the sides the user's own table marked as transfers, for `markTableTransfers`
   * (the transactions module's `TransferCandidates.tableTransferSides`); left out — none.
   */
  readonly tableSides?: TableTransferDeps["tableSides"];
  /** IMP-03@PoC FR 28: «Очевидна пара», joined after an import (index.ts `createCardPaymentTransfers`); left out — none. */
  readonly obvious?: ObviousPairs;
}

/** Which sides are new: the ids given, or the sides an import batch wrote. */
export type FreshSides =
  | { readonly transactionIds: readonly string[] }
  | {
      readonly importBatchId: string;
      /** IMP-03 FR 15, AC15: `lineKey`s (see `ownSourceKeys`) of the batch's lines that named a full own number. */
      readonly ownSources?: readonly string[];
    };

/**
 * The proposals a mark is decided from. NFR-04@accounts FR 1: transactions entered by hand are not worth the whole space.
 * A pair is marked only when neither side is in any other candidate (domain `cardPaymentsOf`), so it is chosen the same
 * among the candidates of both its sides as among all: first the pairs of the new ids, then those of the new ids and
 * their partners, which holds every rival of either side. Null — no pair has a new side. An import batch reads the whole
 * space. `more` then tells that the pairs of these ids alone passed the cap.
 */
async function readForMarks(
  deps: ProposalDeps,
  householdId: string,
  fresh: FreshSides,
): Promise<Awaited<ReturnType<typeof listProposals>> | null> {
  if (!("transactionIds" in fresh)) return listProposals(deps, householdId);
  const of = (ids: readonly string[]) => listProposals(deps, householdId, undefined, ids);
  const first = await of(fresh.transactionIds);
  if (first.more) return first;
  if (first.candidates.length === 0) return null;
  const sides = first.candidates.flatMap((c) => [c.outflow.transactionId, c.inflow.transactionId]);
  return of([...new Set([...fresh.transactionIds, ...sides])]);
}

export async function markCardPayments(
  deps: CardPaymentDeps,
  householdId: string,
  actorAccountId: string,
  fresh: FreshSides,
): Promise<number> {
  if (!(await deps.enabled(householdId))) return 0;
  const read = await readForMarks(deps, householdId, fresh);
  if (!read) return 0;
  const { proposals, candidates, more } = read;
  // #731 item 1: a capped read may miss the other candidate of a side, so a pair could only look unambiguous — mark
  // none; the pairs stay proposals for the person.
  if (more || proposals.length === 0) return 0;
  const ids = "transactionIds" in fresh ? new Set(fresh.transactionIds) : null;
  const batchId = "importBatchId" in fresh ? fresh.importBatchId : null;
  const sides = new Map(
    proposals.flatMap((p) => [
      [p.outflow.transactionId, p.outflow],
      [p.inflow.transactionId, p.inflow],
    ]),
  );
  const isFresh = (id: string) =>
    ids?.has(id) === true || (batchId !== null && sides.get(id)?.importBatchId === batchId);
  if (!proposals.some((p) => isFresh(p.outflow.transactionId) || isFresh(p.inflow.transactionId))) return 0;
  const cards = await deps.cards(householdId, [...new Set(proposals.map((p) => p.inflow.accountId))]);
  const credits = proposals.filter((p) => cards.has(p.inflow.accountId)).map((p) => p.inflow);
  if (credits.length === 0) return 0;
  // IMP-03 FR 15: the card's credit reads as its repayment — by its texts as they are now (an id absent: not).
  const texts = new Map(
    (
      await deps.texts(
        householdId,
        credits.map((c) => c.transactionId),
      )
    ).map((t) => [t.transactionId, t]),
  );
  const repayments = new Set(
    credits
      .filter((c) => {
        const t = texts.get(c.transactionId);
        return (
          t !== undefined &&
          isCardPayment({ ...c, counterparty: t.counterparty, description: t.description }, cards)
        );
      })
      .map((c) => c.transactionId),
  );
  let marked = 0;
  for (const p of cardPaymentsOf(proposals, {
    cards,
    fresh: isFresh,
    repayment: (id) => repayments.has(id),
    candidates,
  }))
    if (await deps.mark(householdId, actorAccountId, p.outflow.transactionId, p.inflow.transactionId))
      marked++;
  return marked;
}
