import { UNCATEGORIZED, categoryAllowed, type CategorySource } from "../domain/index.ts";
import type { CategoryHandOff } from "./hand-off.ts";
import { writeCategory, type CategoryFactsPort, type CategorizationTx } from "./transaction-categories.ts";

/**
 * IMP-03@PoC FR 10, AC8 (refund part): a confirmed «повернення» pair gives the refund the purchase's category when the
 * refund had an income category or none — so it is no income, and the purchase's category is reduced by it; a refund that
 * already has an expense category keeps it. «Роз'єднати» gives back what the refund had before, unless it was changed
 * since (its category row version moved on: the user's choice). Both write the row and its audit hand-off in the caller's
 * categorization transaction; the ledger is not touched.
 */

/** What the refund had before the pair (as `transaction_categories`), and the row version the pair wrote. */
export interface RefundCategoryCarry {
  readonly carriedVersion: number;
  readonly before: { readonly categoryId: string | null; readonly source: CategorySource };
}

async function handOff(
  tx: CategorizationTx,
  householdId: string,
  actorAccountId: string | null,
  transactionId: string,
  version: number,
  before: { categoryId: string | null; source: CategorySource },
  after: { categoryId: string | null; source: CategorySource },
): Promise<void> {
  const entry: CategoryHandOff = { transactionId, actorAccountId, version, before, after };
  await tx.enqueueHandOff(householdId, entry);
}

/**
 * The refund takes the purchase's category; null — nothing changed (the purchase has none, or the refund keeps its own).
 * With no actor (the system joins the pair, IMP-03 FR 28) both rows are locked first, and `"manual"` — nothing written —
 * when either category was set by hand or by the user's file (FR 27).
 */
export async function carryRefundCategory(
  tx: CategorizationTx,
  categories: CategoryFactsPort,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string | null;
    readonly purchaseId: string;
    readonly refundId: string;
  },
): Promise<RefundCategoryCarry | "manual" | null> {
  const { householdId, purchaseId, refundId } = input;
  if (input.actorAccountId === null) {
    for (const id of [purchaseId, refundId].sort()) await tx.lock(householdId, id);
    if ((await tx.manualAmong(householdId, [purchaseId, refundId])).length > 0) return "manual";
  }
  const read = await tx.read(householdId, [purchaseId, refundId]);
  const purchase = read.get(purchaseId);
  const own = read.get(refundId);
  const ownKind = own?.categoryId
    ? (await categories.category(householdId, own.categoryId))?.kind
    : undefined;
  // A refund with its own expense category keeps it.
  if (ownKind === "expense") return null;
  const target = purchase?.categoryId ? await categories.category(householdId, purchase.categoryId) : null;
  const takes = purchase?.categoryId != null && categoryAllowed(target) && target?.kind === "expense";
  // FR 10 «повернення не є доходом»: with no expense category to take, an income category is cleared (an uncategorized
  // inflow is no income); a refund already without a category stays as it is.
  if (!takes && ownKind !== "income") return null;
  const next = takes ? { categoryId: purchase!.categoryId, source: "manual" as const } : UNCATEGORIZED;
  const outcome = await writeCategory(tx, householdId, refundId, next);
  if (outcome.kind === "conflict") throw new Error("categorization.refund-carry: version conflict");
  if (outcome.kind === "unchanged") return null;
  // `before` is the stored row's category and source only (the audit entry takes nothing else).
  const before = { categoryId: outcome.before.categoryId, source: outcome.before.source };
  await handOff(tx, householdId, input.actorAccountId, refundId, outcome.row.version, before, next);
  return { carriedVersion: outcome.row.version, before };
}

/** «Роз'єднати»: the refund's category back to `carry.before`, unless it changed since the pair wrote it. */
export async function restoreRefundCategory(
  tx: CategorizationTx,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly refundId: string;
    readonly carry: RefundCategoryCarry;
  },
): Promise<boolean> {
  const { householdId, refundId, carry } = input;
  const current = await tx.lock(householdId, refundId);
  if ((current?.version ?? 0) !== carry.carriedVersion) return false;
  const back = carry.before.source === "none" ? UNCATEGORIZED : carry.before;
  const outcome = await writeCategory(tx, householdId, refundId, back);
  if (outcome.kind === "conflict") throw new Error("categorization.refund-restore: version conflict");
  if (outcome.kind === "unchanged") return false;
  const before = { categoryId: outcome.before.categoryId, source: outcome.before.source };
  await handOff(tx, householdId, input.actorAccountId, refundId, outcome.row.version, before, back);
  return true;
}
