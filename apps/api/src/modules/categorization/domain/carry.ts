import { rankOf, type TransactionCategory } from "./transaction-category.ts";

/**
 * The category a manual transaction gives the bank's one it is merged into (FIN-03@PoC FR 11, IMP-04@PoC FR 5) and its
 * «Роз'єднати» (FIN-03@PoC edge case 4; owner, 2026-11-28, question 1 — a), pure. The merge carries the manual one's
 * category over; the unmerge takes it off again — back to what the bank's row had before the merge — so the expense is
 * never counted twice in the category. A category changed after the merge (by hand, a rule run, a bulk action: any
 * later version of the bank's row) is the user's choice and stays (lead's decision, 2026-11-28).
 */

/** A category as written back, with the rule that set it (BUD-14 FR 13). */
export interface CarriedCategory extends TransactionCategory {
  readonly ruleId: string | null;
}

/** What module categorization remembers of one pair (the bank's transaction, the manual one merged into it). */
export interface CarryRecord {
  /** Merged now, by the latest event applied. */
  readonly merged: boolean;
  /** The manual one's row version of the latest event applied (`mergeVersion`). */
  readonly mergeVersion: number;
  /** The bank's category row version the carry wrote; null — nothing carried (or taken off already). */
  readonly carriedVersion: number | null;
  /** The bank's category before the carry; null — nothing carried. */
  readonly before: CarriedCategory | null;
  /** The bank's category row version the unmerge wrote taking the category off; null — none written. */
  readonly revertedVersion: number | null;
}

/**
 * The events of a pair apply in the order of the manual one's row versions: an event at a version not above the latest
 * one applied (a retry, a dead job put back, a job that ran late) changes nothing. Without a version (an event written
 * before versions) it is 0: it applies only if nothing of the pair was seen yet.
 */
export function staleMergeEvent(record: CarryRecord | null, mergeVersion: number): boolean {
  return record !== null && record.mergeVersion >= mergeVersion;
}

/**
 * Whether the bank's row takes the manual one's category on a merge (IMP-04 FR 5): a row never touched (none, or
 * «Без категорії» at its first version — or the «Без категорії» an unmerge wrote back, still at that version), or one a
 * weaker source set; the user's own («вручну» or a «Без категорії» set later) stays.
 */
export function carryTakes(
  from: TransactionCategory,
  current: (TransactionCategory & { readonly version: number }) | null,
  record: CarryRecord | null,
): boolean {
  if (from.source === "none" || from.categoryId === null) return false;
  if (current === null) return true;
  const untouched =
    current.source === "none" &&
    (current.version === 1 ||
      (record?.revertedVersion != null && record.revertedVersion === current.version));
  if (untouched) return true;
  return (
    current.source !== "none" && current.source !== "manual" && rankOf(from.source) <= rankOf(current.source)
  );
}

/**
 * «Роз'єднати»: the category to write back on the bank's row — what it had before the merge — or null when nothing is
 * taken off: nothing was carried, the pair is unmerged already, or the row changed since the carry (the user's choice).
 */
export function carriedBack(
  record: CarryRecord | null,
  current: { readonly version: number },
): CarriedCategory | null {
  if (record === null || !record.merged || record.carriedVersion === null || record.before === null)
    return null;
  return current.version === record.carriedVersion ? record.before : null;
}
