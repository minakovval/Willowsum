import {
  isHoldPair,
  isObviousPair,
  isRefundPair,
  obviousPairs,
  proposalOf,
  candidateQuery,
  rateRequestOf,
  scored,
  scoredRefund,
  HOLD_MAX_DIFFERENCE,
  HOLD_WINDOW_DAYS,
  REFUND_WINDOW_DAYS,
  type ObviousKind,
  type ObviousSide,
  type PairCandidate,
} from "../domain/index.ts";
import { HOLD_CANDIDATES_MAX, type HoldDeps } from "./holds.ts";
import { CANDIDATES_MAX, type ProposalDeps } from "./proposals.ts";
import {
  confirmRefund,
  ManualCategoryKept,
  pairKey,
  REFUND_CANDIDATES_MAX,
  type RefundDeps,
  type RefundTx,
} from "./refunds.ts";

/**
 * IMP-03@PoC «Очевидна пара» (FR 25–29): during a pair search the system joins the proposals the rule finds obvious
 * (domain obvious.ts), transfers through the transactions module's mark and refunds through «Підтвердити», each as the
 * system. Every guard is checked again while the pair is written; anything that no longer holds leaves a proposal.
 */

/** The module's «Очевидна пара» for its callers (index.ts `createObviousPairs`). */
export interface ObviousPairs {
  enabled(householdId: string): Promise<boolean>;
  /** Joins the space's obvious pairs; `batchId` — the import whose search this is. How many this call joined. */
  join(householdId: string, batchId: string | null): Promise<number>;
  /** IMP-03@PoC FR 17: how many pairs, transfers and refunds, the search after the batch's import joined. */
  joinedCount(householdId: string, batchId: string): Promise<number>;
}

/** A side's state as module transactions reads it now (`ObviousFacts`). */
export interface ObviousFactsRow extends ObviousSide {
  readonly free: boolean;
  /** A person marked it «Це не переказ». */
  readonly notTransfer: boolean;
}

export interface ObviousDeps {
  /** The flag `transactions.obvious-pairs` of the space; off — nothing is joined. */
  readonly enabled: (householdId: string) => Promise<boolean>;
  readonly candidates: {
    candidatePairs(
      householdId: string,
      query: Parameters<ProposalDeps["candidates"]["candidatePairs"]>[1] & { readonly includeRefused: true },
    ): Promise<readonly (PairCandidate & { readonly refused?: boolean })[]>;
    obviousFacts(householdId: string, ids: readonly string[]): Promise<readonly ObviousFactsRow[]>;
    joinedCount(householdId: string, batchId: string): Promise<number>;
  };
  /** The transactions module's `TransferMarking`: `join` and `holding`. */
  readonly marking: {
    join(
      householdId: string,
      outflowId: string,
      inflowId: string,
      join: { readonly batchId: string | null; readonly allows: () => Promise<boolean> },
    ): Promise<boolean>;
    holding<T>(householdId: string, ids: readonly [string, string], work: () => Promise<T>): Promise<T>;
  };
  readonly rates: ProposalDeps["rates"];
  readonly refunds: RefundDeps;
  readonly holds: Pick<HoldDeps, "sides">;
  /** One transfer-matching transaction bound to the space. */
  readonly inRefunds: <T>(householdId: string, work: (tx: RefundTx) => Promise<T>) => Promise<T>;
}

interface Pair {
  readonly kind: ObviousKind;
  readonly outflowId: string;
  readonly inflowId: string;
}

async function factsOf(deps: ObviousDeps, householdId: string, ids: readonly string[]) {
  const rows = await deps.candidates.obviousFacts(householdId, ids);
  return new Map(rows.map((r) => [r.transactionId, r]));
}

/** Whether the pair still meets the rule with the sides as they are now. */
async function stillObvious(deps: ObviousDeps, householdId: string, pair: Pair): Promise<boolean> {
  const ids = [pair.outflowId, pair.inflowId];
  const facts = await factsOf(deps, householdId, ids);
  const outflow = facts.get(pair.outflowId);
  const inflow = facts.get(pair.inflowId);
  if (!outflow || !inflow || !outflow.free || !inflow.free) return false;
  if (outflow.notTransfer || inflow.notTransfer) return false;
  if ((await deps.refunds.categories.manualAmong(householdId, ids)).size > 0) return false;
  return isObviousPair(pair.kind, outflow, inflow);
}

/** The obvious pairs of the space as it is now; none when a read of any kind was cut short (FR 26). */
async function findObvious(deps: ObviousDeps, householdId: string): Promise<readonly Pair[]> {
  const transfers = await deps.candidates.candidatePairs(householdId, {
    ...candidateQuery,
    limit: CANDIDATES_MAX + 1,
    includeRefused: true,
  });
  const refunds = await deps.refunds.sides.refundCandidates(householdId, {
    windowDays: REFUND_WINDOW_DAYS,
    limit: REFUND_CANDIDATES_MAX + 1,
  });
  const holds = await deps.holds.sides.holdCandidates(householdId, {
    windowDays: HOLD_WINDOW_DAYS,
    maxShare: HOLD_MAX_DIFFERENCE.toString(),
    limit: HOLD_CANDIDATES_MAX + 1,
  });
  const truncated =
    transfers.length > CANDIDATES_MAX ||
    refunds.length > REFUND_CANDIDATES_MAX ||
    holds.length > HOLD_CANDIDATES_MAX;
  if (truncated) return [];
  const { paired, dismissed, unpaired } = await deps.inRefunds(householdId, async (tx) => ({
    paired: await tx.pairedIds(householdId),
    dismissed: await tx.dismissed(householdId),
    unpaired: await tx.unpaired(householdId),
  }));
  const open = (a: string, b: string) => !paired.has(a) && !paired.has(b);

  const links: { firstId: string; secondId: string }[] = [];
  const eligible: (Pair & { refused: boolean })[] = [];
  const link = (firstId: string, secondId: string) => links.push({ firstId, secondId });

  const openTransfers = transfers.filter((c) => open(c.outflow.transactionId, c.inflow.transactionId));
  const requests = openTransfers.map(rateRequestOf);
  const wanted = requests.filter((r) => r !== null);
  const rates = wanted.length === 0 ? [] : await deps.rates(wanted);
  let next = 0;
  openTransfers.forEach((c, i) => {
    const rate = requests[i] === null ? null : (rates[next++] ?? null);
    const proposal = proposalOf(c, rate);
    // Fail closed: a pair in two currencies whose rate is unknown may still be a pair, so it counts.
    if (!proposal && !(requests[i] !== null && rate === null)) return;
    link(c.outflow.transactionId, c.inflow.transactionId);
    if (proposal && scored(proposal))
      eligible.push({
        kind: "transfer",
        outflowId: c.outflow.transactionId,
        inflowId: c.inflow.transactionId,
        refused: c.refused === true,
      });
  });
  for (const c of refunds) {
    const [a, b] = [c.outflow.transactionId, c.inflow.transactionId];
    if (!open(a, b) || !isRefundPair(c)) continue;
    // A rejected candidate still counts (FR 26).
    link(a, b);
    if (scoredRefund(c))
      eligible.push({
        kind: "refund",
        outflowId: a,
        inflowId: b,
        refused: dismissed.has(pairKey(a, b)) || unpaired.has(pairKey(a, b)),
      });
  }
  for (const c of holds) {
    if (open(c.hold.transactionId, c.charge.transactionId) && isHoldPair(c))
      link(c.hold.transactionId, c.charge.transactionId);
  }

  const ids = [...new Set(eligible.flatMap((p) => [p.outflowId, p.inflowId]))];
  if (ids.length === 0) return [];
  const facts = await factsOf(deps, householdId, ids);
  const manual = await deps.refunds.categories.manualAmong(householdId, ids);
  const sided = eligible.flatMap((p) => {
    const outflow = facts.get(p.outflowId);
    const inflow = facts.get(p.inflowId);
    if (!outflow || !inflow) return [];
    const blocked = p.refused || [outflow, inflow].some((s) => s.notTransfer || manual.has(s.transactionId));
    return [{ ...p, outflow, inflow, blocked }];
  });
  return obviousPairs({ eligible: sided, links, truncated });
}

/** The system's «Підтвердити» of a refund pair, with both transactions held so neither changes meanwhile. */
async function joinRefund(
  deps: ObviousDeps,
  householdId: string,
  pair: Pair,
  batchId: string | null,
): Promise<boolean> {
  const { outflowId: purchaseId, inflowId: refundId } = pair;
  return deps.marking.holding(householdId, [purchaseId, refundId], async () => {
    if (!(await stillObvious(deps, householdId, pair))) return false;
    try {
      return await deps.inRefunds(householdId, async (tx) => {
        await tx.lock(householdId);
        const key = pairKey(purchaseId, refundId);
        if ((await tx.dismissed(householdId)).has(key) || (await tx.unpaired(householdId)).has(key))
          return false;
        const result = await confirmRefund(
          deps.refunds,
          tx,
          { householdId, accountId: null },
          { purchaseId, refundId },
        );
        if (result.kind !== "ok") return false;
        await tx.markJoined(householdId, refundId, batchId);
        return true;
      });
    } catch (error) {
      if (error instanceof ManualCategoryKept) return false;
      throw error;
    }
  });
}

/** Joins the space's obvious pairs; `batchId` — the import whose search this is. Returns how many this call joined. */
export async function joinObviousPairs(
  deps: ObviousDeps,
  householdId: string,
  batchId: string | null,
): Promise<number> {
  if (!(await deps.enabled(householdId))) return 0;
  let joined = 0;
  // One at a time, each in its own transactions: a pair another request took first is refused, not counted.
  for (const pair of await findObvious(deps, householdId)) {
    const done =
      pair.kind === "transfer"
        ? await deps.marking.join(householdId, pair.outflowId, pair.inflowId, {
            batchId,
            allows: () => stillObvious(deps, householdId, pair),
          })
        : await joinRefund(deps, householdId, pair, batchId);
    if (done) joined++;
  }
  return joined;
}
