/**
 * BUD-12 «Операція з файлу не потрапляє в «До розбору», якщо категорію визначено …» (owner, 2027-01-01): which row of
 * the queue may leave it without a person, as far as the row and the space's money say. Whether its category is
 * reliable is module categorization's answer. Pure rules, no I/O.
 */
import { Decimal, type Money } from "@willowsum/domain-kernel";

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

/** What of a stored transaction decides whether it may leave the queue. */
export interface QueuedRow {
  readonly review: string | null;
  readonly version: number;
  readonly amount: Money;
  readonly status: string;
  readonly bankStatus?: unknown;
  readonly hidden: boolean;
  readonly mergedInto: string | null;
  readonly transfer: unknown;
  readonly oneSided?: { readonly state: string } | null | undefined;
  readonly edited?: unknown;
  readonly split: { readonly needsReview?: boolean } | null;
  readonly manualFields?: readonly string[] | undefined;
}

/**
 * Whether the row itself is one a person need not see: still queued, a posted expense that is shown, no side of a
 * transfer (a one-sided one proposed or marked; a dismissed «не переказ» is none), no bank conflict, no split that needs
 * review, nothing changed by hand. Any change since the import has raised the version, also one without an audit
 * hand-off of its own (a bulk «Підтвердити категорії» and its «Відмінити»): such a row is for the person (AC20).
 */
export function mayLeaveQueue(row: QueuedRow): boolean {
  return (
    row.review === "queued" &&
    row.version === 1 &&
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

/**
 * #3025: whether a row the system now calls a transfer may go back into «До розбору», as far as the row says: imported,
 * never confirmed, and nothing has changed it since it left — a release takes only a row of version 1, so it is at
 * version 2. That it did leave by a release (a row of a table was never in the queue), and that no person set its
 * category since (which does not change the row), the caller asks.
 */
export const mayReturnToQueue = (row: Pick<QueuedRow, "review" | "version"> & { readonly source: string }) =>
  row.source === "imported" && row.review === null && row.version === 2;
