import { unpairHold, type HoldDeps, type HoldTx } from "./holds.ts";
import { unpairRefund, type RefundDeps, type RefundTx } from "./refunds.ts";

/**
 * IMP-16@PoC FR 6 with IMP-03@PoC FR 10, FR 11 (lead decision 2026-11-29, docs/decisions/log/2026-11-29-imp16-rollback-pairs.md):
 * a rollback of an import batch takes apart the refund and hold pairs its rolled-back transactions are in, as it unlinks a
 * transfer. It is the same «Роз'єднати» as `DELETE /v1/refund-pairs/{id}` and `/v1/hold-pairs/{id}` — a hold the pair hid is
 * shown again (unless it is rolled back itself), a refund's earlier category goes back (unless the refund is rolled back
 * itself) — with an audit entry of each pair that names the batch. The other side, of another batch or a manual one, stays.
 * A pair dismissal («Не пара») stays too, as a transfer's does: a rolled-back row is never a candidate again.
 *
 * Idempotent: it looks for the pairs of the given rolled-back transactions, so a repeat finds none. One transaction
 * per pair (below). Run by module
 * transactions after its rollback (another database, ARC-02): a failure goes up, and the next «Відкотити» or the daily
 * recovery runs it again.
 */
export interface PairReleaseTx {
  /** Takes the space's pairing lock (as a confirmation does), held until the transaction ends. */
  lockPairing(householdId: string): Promise<void>;
  /** The confirmed pairs with a side in `ids`. */
  pairsWith(
    householdId: string,
    ids: readonly string[],
  ): Promise<{
    readonly holds: readonly { readonly holdId: string; readonly chargeId: string }[];
    readonly refunds: readonly { readonly refundId: string; readonly purchaseId: string }[];
  }>;
  readonly hold: HoldTx;
  readonly refund: RefundTx;
}

/**
 * One transaction of the module's own database. `releaseRolledBackPairs` opens one to find the pairs and one per pair
 * (#811 review 6105430620): the hold's show (transactions), the refund's category (categorization) and the audit entry
 * are other modules' writes that a transaction here cannot undo, so a pair is never taken apart together with
 * another — a failure on pair k leaves pairs 1…k−1 whole and the retry finds only the rest.
 */
export type PairReleaseRun = <T>(work: (tx: PairReleaseTx) => Promise<T>) => Promise<T>;

export async function releaseRolledBackPairs(
  deps: { readonly holds: HoldDeps; readonly refunds: RefundDeps },
  run: PairReleaseRun,
  caller: { readonly householdId: string; readonly accountId: string },
  batchId: string,
  rolledBackIds: readonly string[],
): Promise<{ readonly holdPairs: number; readonly refundPairs: number }> {
  if (rolledBackIds.length === 0) return { holdPairs: 0, refundPairs: 0 };
  const rolledBack = new Set(rolledBackIds.map((i) => i.toLowerCase()));
  const { holds, refunds } = await run((tx) => tx.pairsWith(caller.householdId, rolledBackIds));
  let holdPairs = 0;
  let refundPairs = 0;
  for (const pair of holds) {
    // The pairing lock, then the pair as it is now: one taken apart meanwhile (a repeat, «Роз'єднати») is no pair.
    const out = await run(async (tx) => {
      await tx.lockPairing(caller.householdId);
      return unpairHold(deps.holds, tx.hold, caller, pair.holdId, {
        batchId,
        holdRolledBack: rolledBack.has(pair.holdId.toLowerCase()),
      });
    });
    if (out.kind === "ok") holdPairs += 1;
  }
  for (const pair of refunds) {
    const out = await run(async (tx) => {
      await tx.lockPairing(caller.householdId);
      return unpairRefund(deps.refunds, tx.refund, caller, pair.refundId, {
        batchId,
        refundRolledBack: rolledBack.has(pair.refundId.toLowerCase()),
      });
    });
    if (out.kind === "ok") refundPairs += 1;
  }
  return { holdPairs, refundPairs };
}
