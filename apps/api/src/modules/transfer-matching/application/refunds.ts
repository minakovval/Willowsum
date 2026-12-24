import {
  chooseRefunds,
  REFUND_WINDOW_DAYS,
  scoredRefund,
  isRefundPair,
  type RefundProposal,
  type RefundSide,
} from "../domain/index.ts";

/**
 * IMP-03@PoC FR 5, FR 10, AC8 (refund part; holds are a later part): the «повернення» pairs in the same «Пропозиції» list
 * as the transfers. Proposals are found on each read from the space's transactions (module transactions' candidates), as
 * the transfers' are; only a confirmed pair is stored (`refund_pairs`). «Підтвердити» keeps the pair and gives the refund
 * the purchase's category when it had an income category or none (module categorization) — the ledger does not change,
 * the refund is not income. «Роз'єднати» removes the pair and restores the refund's previous category.
 */

/** The key a dismissed pair («Не пара») is looked up by: its first transaction (purchase, hold) and its second. */
export const pairKey = (firstId: string, secondId: string): string => `${firstId}:${secondId}`;

/** The most candidate pairs one read looks at; `more` tells there were others. */
export const REFUND_CANDIDATES_MAX = 500;

/** A side as module transactions reads it (`RefundSideRow`), with what makes it no side of a pair. */
export interface RefundSideFacts extends RefundSide {
  readonly counterparty: string | null;
  readonly description: string | null;
  readonly free: boolean;
}

/** The transactions module's `TransferCandidates.refundCandidates` and `refundSides`. */
export interface RefundSidesPort {
  refundCandidates(
    householdId: string,
    query: { readonly windowDays: number; readonly limit: number; readonly ids?: readonly string[] },
  ): Promise<readonly { readonly outflow: RefundSideFacts; readonly inflow: RefundSideFacts }[]>;
  refundSides(householdId: string, ids: readonly string[]): Promise<readonly RefundSideFacts[]>;
  /**
   * `work` while the two transactions' rows are locked (module transactions' `TransferMarking.holding`): `rows` — as
   * read under those locks, an absent one absent.
   */
  holding<T>(
    householdId: string,
    ids: readonly [string, string],
    work: (rows: readonly RefundSideFacts[]) => Promise<T>,
  ): Promise<T>;
}

/** The categorization module's `RefundCategories`. */
export interface RefundCategoriesPort {
  carry(
    householdId: string,
    /** Null — the system joins the pair (FR 28): refused as `"manual"` when either category was set by hand (FR 27). */
    actorAccountId: string | null,
    pair: { readonly purchaseId: string; readonly refundId: string },
  ): Promise<RefundCarry | "manual" | null>;
  /** IMP-03@PoC FR 27: which of the transactions have a category set by hand or by the user's file. */
  manualAmong(householdId: string, ids: readonly string[]): Promise<ReadonlySet<string>>;
  restore(
    householdId: string,
    actorAccountId: string,
    refundId: string,
    carry: RefundCarry,
  ): Promise<boolean>;
}

export interface RefundCarry {
  readonly carriedVersion: number;
  readonly before: { readonly categoryId: string | null; readonly source: string };
}

/** The space's audit log (П-10), by shape (the audit module's `AuditLog.record`): the change of a refund pair. */
export interface RefundAudit {
  record(
    householdId: string,
    entry: {
      readonly actor: { readonly kind: "user"; readonly id: string } | { readonly kind: "system" };
      readonly channel: "web" | "system";
      readonly entity: { readonly type: string; readonly id: string };
      readonly action: "create" | "delete";
      readonly changes: {
        readonly field: string;
        readonly before: string | null;
        readonly after: string | null;
        readonly sensitive: boolean;
      }[];
    },
  ): Promise<unknown>;
}

export interface RefundDeps {
  readonly sides: RefundSidesPort;
  readonly categories: RefundCategoriesPort;
  readonly audit: RefundAudit;
}

/** П-10: who confirmed or unpaired which pair and when — ids only, no amounts, texts or personal data. */
async function recordPair(
  deps: RefundDeps,
  householdId: string,
  /** Null — the system (the pair was joined by «Очевидна пара»). */
  actorAccountId: string | null,
  action: "create" | "delete",
  pair: { readonly purchaseId: string; readonly refundId: string },
  categoryChanged: boolean,
  rolledBackBatchId?: string,
): Promise<void> {
  await deps.audit.record(householdId, {
    actor: actorAccountId === null ? { kind: "system" } : { kind: "user", id: actorAccountId },
    channel: actorAccountId === null ? "system" : "web",
    entity: { type: "transfer-matching.refund-pair", id: pair.refundId },
    action,
    changes: [
      {
        field: "purchaseId",
        before: action === "create" ? null : pair.purchaseId,
        after: action === "create" ? pair.purchaseId : null,
        sensitive: false,
      },
      { field: "categoryChanged", before: null, after: String(categoryChanged), sensitive: false },
      // IMP-16 FR 6: the pair was taken apart by the rollback of this import batch.
      ...(rolledBackBatchId !== undefined
        ? [{ field: "rolledBackBatch", before: null, after: rolledBackBatchId, sensitive: false }]
        : []),
    ],
  });
}

/** The `refund_pairs` table in one transfer-matching transaction, bound to one space (adapters/db/refund-store.ts). */
export interface RefundTx {
  /** Every transaction (purchase or refund) of a confirmed pair. */
  pairedIds(householdId: string): Promise<ReadonlySet<string>>;
  /** A new pair; false when either transaction is in a pair already (waits for a concurrent insert to commit first). */
  insert(householdId: string, refundId: string, purchaseId: string): Promise<boolean>;
  saveCarry(householdId: string, refundId: string, carry: RefundCarry): Promise<void>;
  /** IMP-03 FR 12: the `pairKey`s (purchase, refund) of the space's dismissed pairs. */
  dismissed(householdId: string): Promise<ReadonlySet<string>>;
  /** A new dismissal; false when the pair was dismissed already. */
  dismiss(householdId: string, purchaseId: string, refundId: string): Promise<boolean>;
  /** The space's confirmed pairs, newest first, at most `limit`; `count` — all of them. */
  confirmed(
    householdId: string,
    limit: number,
  ): Promise<{
    readonly pairs: readonly {
      readonly refundId: string;
      readonly purchaseId: string;
      readonly joinedBySystem: boolean;
    }[];
    readonly count: number;
  }>;
  /** The space's pairing lock (hold-store.ts `lockPairing`), held until the transaction ends. */
  lock(householdId: string): Promise<void>;
  /** IMP-03@PoC FR 26: the `pairKey`s (purchase, refund) of the pairs a person took apart. */
  unpaired(householdId: string): Promise<ReadonlySet<string>>;
  recordUnpair(householdId: string, purchaseId: string, refundId: string): Promise<void>;
  /** IMP-03@PoC FR 29: the refund's pair was joined by the system, in the search after `batchId` (null — another). */
  markJoined(householdId: string, refundId: string, batchId: string | null): Promise<void>;
  joinedCount(householdId: string, batchId: string): Promise<number>;
  /** Removes the pair of the refund and returns it; null — none. */
  take(
    householdId: string,
    refundId: string,
  ): Promise<{ readonly purchaseId: string; readonly carry: RefundCarry | null } | null>;
}

/** The open «повернення» proposals (scored from 55, one-to-one), without a transaction of a confirmed pair or a dismissed («Не пара») pair. */
export async function listRefundProposals(
  deps: RefundDeps,
  tx: RefundTx,
  householdId: string,
  /** The most candidate pairs to look at; a total looks at them all (IMP-03 FR 34). */
  max: number = REFUND_CANDIDATES_MAX,
): Promise<{
  readonly proposals: readonly RefundProposal[];
  /** Every scored candidate, the proposals among them: what makes a proposal ambiguous (FR 30). */
  readonly candidates: readonly NonNullable<ReturnType<typeof scoredRefund>>[];
  readonly more: boolean;
  /** The transactions of confirmed refund pairs: no side of a transfer proposal either. */
  readonly paired: ReadonlySet<string>;
}> {
  const found = await deps.sides.refundCandidates(householdId, {
    windowDays: REFUND_WINDOW_DAYS,
    limit: max + 1,
  });
  const paired = await tx.pairedIds(householdId);
  const dismissed = await tx.dismissed(householdId);
  const scored = found
    .slice(0, max)
    .filter((c) => !paired.has(c.outflow.transactionId) && !paired.has(c.inflow.transactionId))
    .filter((c) => !dismissed.has(pairKey(c.outflow.transactionId, c.inflow.transactionId)))
    .flatMap((c) => scoredRefund(c) ?? []);
  return {
    proposals: chooseRefunds(scored),
    candidates: scored,
    more: found.length > max,
    paired,
  };
}

/**
 * `deps` for work done while `holding`: the sides are the rows it read, so no second transactions connection is taken
 * while one is held (several spaces on a small pool would wait for each other).
 */
export const heldSides = (deps: RefundDeps, rows: readonly RefundSideFacts[]): RefundDeps => ({
  ...deps,
  sides: { ...deps.sides, refundSides: () => Promise.resolve(rows) },
});

/**
 * A person's «Підтвердити» and «Не пара»: `work` opens its transfer-matching transaction only after the two transactions
 * are locked — the one order the system's join takes too, so neither waits for the other's connection, and `free` is read
 * under the locks: a transfer mark of either side commits before (and is seen) or after (and sees the pair).
 */
export function holdingSides<T>(
  deps: RefundDeps,
  householdId: string,
  pair: { readonly purchaseId: string; readonly refundId: string },
  work: (held: RefundDeps) => Promise<T>,
): Promise<T> {
  return deps.sides.holding(householdId, [pair.purchaseId, pair.refundId], (rows) =>
    work(heldSides(deps, rows)),
  );
}

export type RefundIssue = "not_free" | "not_a_refund_pair" | "already_paired";

export type ConfirmRefundResult =
  | {
      readonly kind: "ok";
      readonly purchaseId: string;
      readonly refundId: string;
      /** The refund took the purchase's category. */
      readonly categoryTaken: boolean;
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "invalid"; readonly issue: RefundIssue };

/** The system's join met a category set by hand (FR 27): thrown so the caller's transaction is rolled back. */
export class ManualCategoryKept extends Error {
  override readonly name = "ManualCategoryKept";
}

/**
 * «Підтвердити» a refund pair: both transactions of the space, free, and a purchase with its refund by the rule (the
 * same account, currency and merchant, the amount not above, within 120 days). `tx` is the caller's transfer-matching
 * transaction; the category change and the audit entry are written in their own modules' transactions (other
 * databases, ARC-02) while `tx` is open, after the pair row: a failure of either rolls the pair row back (the request
 * fails), while a failure of `tx`'s own commit after them leaves the refund carrying the purchase's category without a
 * pair — a state the user can change by hand. Two simultaneous confirmations of a transaction leave one pair (the
 * second answers `already_paired`, before any category write).
 */
export async function confirmRefund(
  deps: RefundDeps,
  tx: RefundTx,
  /** `accountId` null — the system joins the pair (FR 28). */
  caller: { readonly householdId: string; readonly accountId: string | null },
  pair: { readonly purchaseId: string; readonly refundId: string },
): Promise<ConfirmRefundResult> {
  const { householdId } = caller;
  const sides = await deps.sides.refundSides(householdId, [pair.purchaseId, pair.refundId]);
  const outflow = sides.find((s) => s.transactionId === pair.purchaseId);
  const inflow = sides.find((s) => s.transactionId === pair.refundId);
  if (!outflow || !inflow) return { kind: "not-found" };
  if (!outflow.free || !inflow.free) return { kind: "invalid", issue: "not_free" };
  if (!isRefundPair({ outflow, inflow })) return { kind: "invalid", issue: "not_a_refund_pair" };
  if (!(await tx.insert(householdId, pair.refundId, pair.purchaseId)))
    return { kind: "invalid", issue: "already_paired" };
  const carry = await deps.categories.carry(householdId, caller.accountId, pair);
  if (carry === "manual") throw new ManualCategoryKept();
  if (carry) await tx.saveCarry(householdId, pair.refundId, carry);
  await recordPair(deps, householdId, caller.accountId, "create", pair, carry !== null);
  return { kind: "ok", ...pair, categoryTaken: carry !== null };
}

export type UnpairRefundResult =
  | {
      readonly kind: "ok";
      readonly purchaseId: string;
      readonly refundId: string;
      readonly categoryRestored: boolean;
    }
  | { readonly kind: "not-found" };

/**
 * «Роз'єднати»: the pair is removed and the refund's category goes back, unless the user changed it since. `rollback`
 * (IMP-16 FR 6): taken apart by the rollback of an import batch — the audit entry names the batch, and the category of a
 * refund that is itself rolled back is left alone.
 */
export async function unpairRefund(
  deps: RefundDeps,
  tx: RefundTx,
  caller: { readonly householdId: string; readonly accountId: string },
  refundId: string,
  rollback?: { readonly batchId: string; readonly refundRolledBack: boolean },
): Promise<UnpairRefundResult> {
  // A rollback holds the pairing lock already (pair-release.ts).
  if (!rollback) await tx.lock(caller.householdId);
  const taken = await tx.take(caller.householdId, refundId);
  if (!taken) return { kind: "not-found" };
  // FR 26: a pair a person takes apart is never joined again by the rule; a rollback's is not a person's choice.
  if (!rollback) await tx.recordUnpair(caller.householdId, taken.purchaseId, refundId);
  const categoryRestored =
    !rollback?.refundRolledBack &&
    taken.carry !== null &&
    (await deps.categories.restore(caller.householdId, caller.accountId, refundId, taken.carry));
  await recordPair(
    deps,
    caller.householdId,
    caller.accountId,
    "delete",
    { purchaseId: taken.purchaseId, refundId },
    categoryRestored,
    rollback?.batchId,
  );
  return { kind: "ok", purchaseId: taken.purchaseId, refundId, categoryRestored };
}

export type DismissRefundResult =
  | { readonly kind: "ok"; readonly purchaseId: string; readonly refundId: string }
  | { readonly kind: "not-found" }
  | { readonly kind: "invalid"; readonly issue: RefundIssue };

/**
 * IMP-03@PoC FR 10, FR 12, FR 19 «Не пара» of a refund proposal: the pair is never proposed again, even after a
 * confirmation is undone. The pair must be one «Підтвердити» could take (both transactions of the space, free, a purchase
 * with its refund by the rule, in no pair); nothing else changes — no category, no journal event. Twice: nothing
 * changes and no second audit entry. A failed audit entry rolls the dismissal back with the caller's transaction.
 */
export async function dismissRefund(
  deps: RefundDeps,
  tx: RefundTx,
  caller: { readonly householdId: string; readonly accountId: string },
  pair: { readonly purchaseId: string; readonly refundId: string },
): Promise<DismissRefundResult> {
  const { householdId } = caller;
  const sides = await deps.sides.refundSides(householdId, [pair.purchaseId, pair.refundId]);
  const outflow = sides.find((s) => s.transactionId === pair.purchaseId);
  const inflow = sides.find((s) => s.transactionId === pair.refundId);
  if (!outflow || !inflow) return { kind: "not-found" };
  // Before the pairing lock: a hold's confirmation and its undoing hold that lock and wait for the hold's row, which this
  // request has locked (`holdingSides`). A hold is not free, so it is refused here and nobody waits for the other.
  if (!outflow.free || !inflow.free) return { kind: "invalid", issue: "not_free" };
  if (!isRefundPair({ outflow, inflow })) return { kind: "invalid", issue: "not_a_refund_pair" };
  // Waits for a system join of the space in flight, so «Не пара» never lands next to the pair it rejects.
  await tx.lock(householdId);
  const paired = await tx.pairedIds(householdId);
  if (paired.has(pair.purchaseId) || paired.has(pair.refundId))
    return { kind: "invalid", issue: "already_paired" };
  if (!(await tx.dismiss(householdId, pair.purchaseId, pair.refundId))) return { kind: "ok", ...pair };
  await deps.audit.record(householdId, {
    actor: { kind: "user", id: caller.accountId },
    channel: "web",
    entity: { type: "transfer-matching.refund-pair-dismissal", id: pair.refundId },
    action: "create",
    changes: [{ field: "purchaseId", before: null, after: pair.purchaseId, sensitive: false }],
  });
  return { kind: "ok", ...pair };
}
