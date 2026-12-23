import { addDays, daysBetween, scheduleDate, type Frequency } from "./schedule.ts";
import { FRESH_GRACE_DAYS } from "./payments.ts";

/**
 * A series found in old history (BUD-07@PoC EC6, FR 1): its latest charge is old, but its account has no transactions
 * where the next charge should have been, so whether the payment goes on is not known. Pure rules, no I/O.
 */

/** The fewest days from a transaction to the account's next one that make a break. */
export const GAP_DAYS = 35;

/**
 * A break of an account's transactions (every transaction, with or without a counterparty): none for `GAP_DAYS` days or
 * more after `after`, or none at all after it.
 */
export interface AccountBreak {
  readonly accountId: string;
  /** The day of the latest transaction before the break. */
  readonly after: string;
  /** The day of the next transaction; null — there is none up to today. */
  readonly until: string | null;
  /** The break follows continuous data: a transaction less than `GAP_DAYS` before `after`. */
  readonly dense: boolean;
}

/**
 * EC6: the break of the account that began after the latest charge and no later than one interval of the series + 3 days
 * after it; null when the account's transactions go on there (the payment was probably cancelled, EC3). A break that
 * lasts to today is measured up to today.
 */
export function interruption(
  lastDate: string,
  frequency: Frequency,
  accountId: string,
  breaks: readonly AccountBreak[],
  today: string,
): AccountBreak | null {
  const deadline = addDays(scheduleDate(lastDate, frequency, 1), FRESH_GRACE_DAYS);
  return (
    breaks.find(
      (b) =>
        b.accountId === accountId &&
        b.after >= lastDate &&
        b.after <= deadline &&
        daysBetween(b.after, b.until ?? today) >= GAP_DAYS,
    ) ?? null
  );
}

export interface HistoryWindow {
  readonly accountId: string;
  readonly from: string;
  readonly to: string;
}

/**
 * FR 1: for each account whose transactions broke off for `GAP_DAYS` days or more, the `days` days that end where they
 * did — the latest such break after continuous data, so that single transactions entered by hand since do not move it;
 * without one, the latest such break. An account that goes on has none: the days up to today hold its series.
 */
export function historyWindows(
  breaks: readonly AccountBreak[],
  today: string,
  days: number,
): readonly HistoryWindow[] {
  const ends = new Map<string, AccountBreak>();
  for (const b of breaks) {
    if (daysBetween(b.after, b.until ?? today) < GAP_DAYS) continue;
    const known = ends.get(b.accountId);
    if (!known || (b.dense && !known.dense) || (b.dense === known.dense && b.after > known.after))
      ends.set(b.accountId, b);
  }
  return [...ends.values()]
    .map((b) => ({ accountId: b.accountId, from: addDays(b.after, -(days - 1)), to: b.after }))
    .sort((a, b) => a.accountId.localeCompare(b.accountId));
}
