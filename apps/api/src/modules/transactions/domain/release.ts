/**
 * BUD-12 «Операція з файлу не потрапляє в «До розбору», якщо категорію визначено …» (owner, 2027-01-01): which row of
 * the queue may leave it without a person, as far as the row and the space's money say. Whether its category is
 * reliable is module categorization's answer. Pure rules, no I/O.
 */
import { Decimal } from "@willowsum/domain-kernel";
import type { StoredTransaction } from "../application/stored.ts";

/** The usual expense is read over this many days, today included. */
export const USUAL_WINDOW_DAYS = 90;
/** With fewer expenses than this in the window there is no usual one: every expense is asked about. */
export const USUAL_MIN_EXPENSES = 20;
/** A large expense is at least this many times the usual one. */
export const LARGE_TIMES = 5;

/** The usual expense as its exact parts (`sum / count`), so nothing is rounded before a comparison. */
export interface UsualExpense {
  readonly sum: Decimal;
  readonly count: number;
}

/**
 * The mean of the expenses (their sizes, in one currency) without the floor(10 %) smallest and the floor(10 %) largest;
 * null with fewer than `USUAL_MIN_EXPENSES`.
 */
export function usualExpense(sizes: readonly Decimal[]): UsualExpense | null {
  if (sizes.length < USUAL_MIN_EXPENSES) return null;
  const cut = Math.floor(sizes.length / 10);
  const kept = [...sizes].sort((a, b) => a.comparedTo(b)).slice(cut, sizes.length - cut);
  return { sum: kept.reduce((sum, size) => sum.plus(size), new Decimal("0")), count: kept.length };
}

/** Exactly `LARGE_TIMES` the usual one is large. */
export const isLargeExpense = (size: Decimal, usual: UsualExpense): boolean =>
  size.times(usual.count).greaterThanOrEqualTo(usual.sum.times(LARGE_TIMES));

/**
 * Whether the row itself is one a person need not see: still queued, a posted expense that is shown, no side of a
 * transfer (a one-sided one proposed or marked; a dismissed «не переказ» is none), no bank conflict, no split that needs
 * review, nothing changed by hand.
 */
export function mayLeaveQueue(row: StoredTransaction): boolean {
  return (
    row.review === "queued" &&
    row.amount.isNegative() &&
    row.status === "posted" &&
    row.bankStatus === undefined &&
    !row.hidden &&
    row.mergedInto === null &&
    row.transfer === null &&
    (row.oneSided === null || row.oneSided === undefined || row.oneSided.state === "dismissed") &&
    row.edited === undefined &&
    row.split?.needsReview !== true &&
    (row.manualFields ?? []).length === 0
  );
}
