import {
  chooseHolds,
  HOLD_MAX_DIFFERENCE,
  HOLD_WINDOW_DAYS,
  isHoldPair,
  type HoldCandidate,
  scoredHold,
  type HoldProposal,
  type HoldSide,
} from "../domain/index.ts";
import { pairKey, type RefundAudit } from "./refunds.ts";

/**
 * IMP-03@PoC FR 5, FR 11, AC7 (hold part): the «холд → списання» pairs in the same «Пропозиції» list as the transfers.
 * Found on each read from the space's transactions (module transactions' candidates), as the refunds'; only a confirmed
 * pair is stored (`hold_pairs`). «Підтвердити» keeps the pair and hides the hold (module transactions; a bank-synced one
 * is hidden by FR 11, any other is hidden too — nothing is deleted, so «Роз'єднати» shows it again). The ledger does not
 * change: a hold is pending and has no journal entry. FR 12: the sides of a hold pair are in no refund or transfer pair.
 */

/** The most candidate pairs one read looks at; `more` tells there were others. */
export const HOLD_CANDIDATES_MAX = 500;

/** A side as module transactions reads it (`HoldSideRow`). */
export interface HoldSideFacts extends HoldSide {
  readonly counterparty: string | null;
  readonly description: string | null;
  readonly pending: boolean;
  readonly free: boolean;
}

/** The transactions module's `TransferCandidates.holdCandidates` and `holdSides`. */
export interface HoldSidesPort {
  holdCandidates(
    householdId: string,
    query: { readonly windowDays: number; readonly maxShare: string; readonly limit: number },
  ): Promise<readonly { readonly hold: HoldSideFacts; readonly charge: HoldSideFacts }[]>;
  holdSides(householdId: string, ids: readonly string[]): Promise<readonly HoldSideFacts[]>;
}

/** The transactions module's `HoldSettlement`. */
export interface HoldSettlementPort {
  hide(householdId: string, actorAccountId: string, holdId: string): Promise<boolean>;
  show(householdId: string, actorAccountId: string, holdId: string): Promise<boolean>;
}

export interface HoldDeps {
  readonly sides: HoldSidesPort;
  readonly settlement: HoldSettlementPort;
  readonly audit: RefundAudit;
}

/** The `hold_pairs` table in one transfer-matching transaction, bound to one space (adapters/db/hold-store.ts). */
export interface HoldTx {
  /** Every transaction of a confirmed pair of any kind (a hold, a charge, a purchase or a refund). */
  pairedIds(householdId: string): Promise<ReadonlySet<string>>;
  /** A new pair; false when either transaction is in a pair of any kind (takes the space's pairing lock first). */
  insert(householdId: string, holdId: string, chargeId: string): Promise<boolean>;
  /** IMP-03 FR 12: the `pairKey`s (hold, charge) of the space's dismissed pairs. */
  dismissed(householdId: string): Promise<ReadonlySet<string>>;
  /** A new dismissal; false when the pair was dismissed already. */
  dismiss(householdId: string, holdId: string, chargeId: string): Promise<boolean>;
  /** The space's confirmed pairs, newest first, at most `limit`; `count` — all of them. */
  confirmed(
    householdId: string,
    limit: number,
  ): Promise<{
    readonly pairs: readonly { readonly holdId: string; readonly chargeId: string }[];
    readonly count: number;
  }>;
  /** Removes the pair of the hold and returns its charge; null — none. */
  take(householdId: string, holdId: string): Promise<{ readonly chargeId: string } | null>;
}

/** П-10: who confirmed or unpaired which pair — ids only, no amounts, texts or personal data. */
async function recordPair(
  deps: HoldDeps,
  householdId: string,
  actorAccountId: string,
  action: "create" | "delete",
  pair: { readonly holdId: string; readonly chargeId: string },
  rolledBackBatchId?: string,
): Promise<void> {
  await deps.audit.record(householdId, {
    actor: { kind: "user", id: actorAccountId },
    channel: "web",
    entity: { type: "transfer-matching.hold-pair", id: pair.holdId },
    action,
    changes: [
      {
        field: "chargeId",
        before: action === "create" ? null : pair.chargeId,
        after: action === "create" ? pair.chargeId : null,
        sensitive: false,
      },
      // IMP-16 FR 6: the pair was taken apart by the rollback of this import batch.
      ...(rolledBackBatchId !== undefined
        ? [{ field: "rolledBackBatch", before: null, after: rolledBackBatchId, sensitive: false }]
        : []),
    ],
  });
}

/** The open «холд → списання» proposals (scored from 55, one-to-one), without a transaction of a confirmed pair. */
export async function listHoldProposals(
  deps: HoldDeps,
  tx: Pick<HoldTx, "pairedIds" | "dismissed">,
  householdId: string,
  /** The most candidate pairs to look at; a total looks at them all (IMP-03 FR 34). */
  max: number = HOLD_CANDIDATES_MAX,
): Promise<{
  readonly proposals: readonly HoldProposal[];
  /** Every scored candidate (FR 30). */
  readonly candidates: readonly (HoldCandidate & { readonly score: number })[];
  readonly more: boolean;
}> {
  const found = await deps.sides.holdCandidates(householdId, {
    windowDays: HOLD_WINDOW_DAYS,
    maxShare: HOLD_MAX_DIFFERENCE.toString(),
    limit: max + 1,
  });
  const paired = await tx.pairedIds(householdId);
  const dismissed = await tx.dismissed(householdId);
  const scored = found
    .slice(0, max)
    .filter((c) => !paired.has(c.hold.transactionId) && !paired.has(c.charge.transactionId))
    .filter((c) => !dismissed.has(pairKey(c.hold.transactionId, c.charge.transactionId)))
    .flatMap((c) => scoredHold(c) ?? []);
  return { proposals: chooseHolds(scored), candidates: scored, more: found.length > max };
}

export type HoldIssue = "not_free" | "not_a_hold_pair" | "already_paired" | "not_settled";

export type ConfirmHoldResult =
  | { readonly kind: "ok"; readonly holdId: string; readonly chargeId: string }
  | { readonly kind: "not-found" }
  | { readonly kind: "invalid"; readonly issue: HoldIssue };

/**
 * «Підтвердити» a hold pair: both transactions of the space, free, the hold pending and the charge posted, by the rule
 * (the same account, currency and merchant, within 10 days, the amount within 40 %). `tx` is the caller's
 * transfer-matching transaction; hiding the hold and the audit entry are written in their own modules' transactions
 * (other databases, ARC-02) while `tx` is open, after the pair row. A failure of the hiding rolls the pair row back (the
 * request fails, the hold is untouched); a failure of the audit entry shows the hold again before the request fails; a
 * failure of `tx`'s own commit after both leaves the hold hidden without a pair — the one gap (the hold is shown from its
 * hidden list). Two simultaneous confirmations of a transaction leave one pair (the second answers `already_paired`,
 * before the hold is touched).
 */
export async function confirmHold(
  deps: HoldDeps,
  tx: HoldTx,
  caller: { readonly householdId: string; readonly accountId: string },
  pair: { readonly holdId: string; readonly chargeId: string },
): Promise<ConfirmHoldResult> {
  const { householdId, accountId } = caller;
  const sides = await deps.sides.holdSides(householdId, [pair.holdId, pair.chargeId]);
  const hold = sides.find((s) => s.transactionId === pair.holdId);
  const charge = sides.find((s) => s.transactionId === pair.chargeId);
  if (!hold || !charge) return { kind: "not-found" };
  if (!hold.free || !charge.free) return { kind: "invalid", issue: "not_free" };
  if (!hold.pending || charge.pending || !isHoldPair({ hold, charge }))
    return { kind: "invalid", issue: "not_a_hold_pair" };
  if (!(await tx.insert(householdId, pair.holdId, pair.chargeId)))
    return { kind: "invalid", issue: "already_paired" };
  if (!(await deps.settlement.hide(householdId, accountId, pair.holdId)))
    return { kind: "invalid", issue: "not_settled" };
  try {
    await recordPair(deps, householdId, accountId, "create", pair);
  } catch (error) {
    await deps.settlement.show(householdId, accountId, pair.holdId).catch(() => false);
    throw error;
  }
  return { kind: "ok", ...pair };
}

export type UnpairHoldResult =
  | {
      readonly kind: "ok";
      readonly holdId: string;
      readonly chargeId: string;
      /** The hold is shown again (false — it is gone or was shown already). */
      readonly holdRestored: boolean;
    }
  | { readonly kind: "not-found" };

/**
 * «Роз'єднати»: the pair is removed and the hold is shown again. `rollback` (IMP-16 FR 6): the pair is taken apart by
 * the rollback of an import batch — the audit entry names the batch, and a hold that is itself rolled back stays hidden.
 */
export async function unpairHold(
  deps: HoldDeps,
  tx: HoldTx,
  caller: { readonly householdId: string; readonly accountId: string },
  holdId: string,
  rollback?: { readonly batchId: string; readonly holdRolledBack: boolean },
): Promise<UnpairHoldResult> {
  const taken = await tx.take(caller.householdId, holdId);
  if (!taken) return { kind: "not-found" };
  const holdRestored =
    !rollback?.holdRolledBack && (await deps.settlement.show(caller.householdId, caller.accountId, holdId));
  try {
    await recordPair(
      deps,
      caller.householdId,
      caller.accountId,
      "delete",
      { holdId, chargeId: taken.chargeId },
      rollback?.batchId,
    );
  } catch (error) {
    // The pair row comes back with `tx`'s rollback: hide the hold again, so the hold and its charge are never both counted.
    if (holdRestored)
      await deps.settlement.hide(caller.householdId, caller.accountId, holdId).catch(() => false);
    throw error;
  }
  return { kind: "ok", holdId, chargeId: taken.chargeId, holdRestored };
}

export type DismissHoldResult =
  | { readonly kind: "ok"; readonly holdId: string; readonly chargeId: string }
  | { readonly kind: "not-found" }
  | { readonly kind: "invalid"; readonly issue: HoldIssue };

/**
 * IMP-03@PoC FR 11, FR 12, FR 19 «Не пара» of a hold proposal: the pair is never proposed again, even after
 * «Роз'єднати». The pair must be one «Підтвердити» could take (the hold pending, the charge posted, both free, by the
 * rule, in no pair); the hold stays shown. Twice: nothing changes and no second audit entry.
 */
export async function dismissHold(
  deps: HoldDeps,
  tx: HoldTx,
  caller: { readonly householdId: string; readonly accountId: string },
  pair: { readonly holdId: string; readonly chargeId: string },
): Promise<DismissHoldResult> {
  const { householdId } = caller;
  const sides = await deps.sides.holdSides(householdId, [pair.holdId, pair.chargeId]);
  const hold = sides.find((s) => s.transactionId === pair.holdId);
  const charge = sides.find((s) => s.transactionId === pair.chargeId);
  if (!hold || !charge) return { kind: "not-found" };
  const paired = await tx.pairedIds(householdId);
  if (paired.has(pair.holdId) || paired.has(pair.chargeId))
    return { kind: "invalid", issue: "already_paired" };
  if (!hold.free || !charge.free) return { kind: "invalid", issue: "not_free" };
  if (!hold.pending || charge.pending || !isHoldPair({ hold, charge }))
    return { kind: "invalid", issue: "not_a_hold_pair" };
  if (!(await tx.dismiss(householdId, pair.holdId, pair.chargeId))) return { kind: "ok", ...pair };
  await deps.audit.record(householdId, {
    actor: { kind: "user", id: caller.accountId },
    channel: "web",
    entity: { type: "transfer-matching.hold-pair-dismissal", id: pair.holdId },
    action: "create",
    changes: [{ field: "chargeId", before: null, after: pair.chargeId, sensitive: false }],
  });
  return { kind: "ok", ...pair };
}
