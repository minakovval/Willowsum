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

/** The most candidate pairs one read looks at; `more` tells there were others. */
export const REFUND_CANDIDATES_MAX = 500;

/** A side as module transactions reads it (`RefundSideRow`), with what makes it no side of a pair. */
export interface RefundSideFacts extends RefundSide {
  readonly free: boolean;
}

/** The transactions module's `TransferCandidates.refundCandidates` and `refundSides`. */
export interface RefundSidesPort {
  refundCandidates(
    householdId: string,
    query: { readonly windowDays: number; readonly limit: number },
  ): Promise<readonly { readonly outflow: RefundSideFacts; readonly inflow: RefundSideFacts }[]>;
  refundSides(householdId: string, ids: readonly string[]): Promise<readonly RefundSideFacts[]>;
}

/** The categorization module's `RefundCategories`. */
export interface RefundCategoriesPort {
  carry(
    householdId: string,
    actorAccountId: string,
    pair: { readonly purchaseId: string; readonly refundId: string },
  ): Promise<RefundCarry | null>;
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
      readonly actor: { readonly kind: "user"; readonly id: string };
      readonly channel: "web";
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
  actorAccountId: string,
  action: "create" | "delete",
  pair: { readonly purchaseId: string; readonly refundId: string },
  categoryChanged: boolean,
): Promise<void> {
  await deps.audit.record(householdId, {
    actor: { kind: "user", id: actorAccountId },
    channel: "web",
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
  /** Removes the pair of the refund and returns it; null — none. */
  take(
    householdId: string,
    refundId: string,
  ): Promise<{ readonly purchaseId: string; readonly carry: RefundCarry | null } | null>;
}

/** The open «повернення» proposals (scored from 55, one-to-one), without a transaction of a confirmed pair. */
export async function listRefundProposals(
  deps: RefundDeps,
  tx: RefundTx,
  householdId: string,
): Promise<{
  readonly proposals: readonly RefundProposal[];
  readonly more: boolean;
  /** The transactions of confirmed refund pairs: no side of a transfer proposal either. */
  readonly paired: ReadonlySet<string>;
}> {
  const found = await deps.sides.refundCandidates(householdId, {
    windowDays: REFUND_WINDOW_DAYS,
    limit: REFUND_CANDIDATES_MAX + 1,
  });
  const paired = await tx.pairedIds(householdId);
  const scored = found
    .slice(0, REFUND_CANDIDATES_MAX)
    .filter((c) => !paired.has(c.outflow.transactionId) && !paired.has(c.inflow.transactionId))
    .flatMap((c) => scoredRefund(c) ?? []);
  return { proposals: chooseRefunds(scored), more: found.length > REFUND_CANDIDATES_MAX, paired };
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
  caller: { readonly householdId: string; readonly accountId: string },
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

/** «Роз'єднати»: the pair is removed and the refund's category goes back, unless the user changed it since. */
export async function unpairRefund(
  deps: RefundDeps,
  tx: RefundTx,
  caller: { readonly householdId: string; readonly accountId: string },
  refundId: string,
): Promise<UnpairRefundResult> {
  const taken = await tx.take(caller.householdId, refundId);
  if (!taken) return { kind: "not-found" };
  const categoryRestored =
    taken.carry !== null &&
    (await deps.categories.restore(caller.householdId, caller.accountId, refundId, taken.carry));
  await recordPair(
    deps,
    caller.householdId,
    caller.accountId,
    "delete",
    { purchaseId: taken.purchaseId, refundId },
    categoryRestored,
  );
  return { kind: "ok", purchaseId: taken.purchaseId, refundId, categoryRestored };
}
