import {
  BLENDED_HISTORY_START,
  HISTORY_SLACK_DAYS,
  addDays,
  blendedSettlingFrom,
  calendarYears,
  coversYearPart,
} from "../domain/index.ts";
import type { BlendedRateFeed, BlendedRateStore, FxClock, FxRefreshEvent } from "./ports.ts";

export interface BlendedRefreshDeps {
  readonly feed: BlendedRateFeed;
  readonly store: BlendedRateStore;
  readonly clock: FxClock;
  readonly report: (event: FxRefreshEvent) => void;
}

/**
 * One update of the third source (VAL-05@accounts FR 7). Nothing stored: the current calendar year up to today.
 * Otherwise from 3 days before the last stored day to today (it also fills a gap after downtime), year by year.
 * That is the successful update; then the older years are loaded (`loadOlderYears`). Resolves with the number of
 * currencies of the newest part.
 */
export async function refreshBlendedRates(
  deps: BlendedRefreshDeps,
  stopping: () => boolean = () => false,
): Promise<number> {
  const now = deps.clock.now();
  // The source's days are UTC ones; nothing here is a space's «сьогодні» (ARC-03@poc FR 7).
  const today = new Date(now).toISOString().slice(0, 10);
  const settlingFrom = blendedSettlingFrom(today);
  const stored = await deps.store.storedRange();
  const from = stored ? blendedSettlingFrom(stored.last) : `${today.slice(0, 4)}-01-01`;
  const currencies = new Set<string>();
  for (const part of calendarYears(from < today ? from : settlingFrom, today)) {
    const rates = await deps.feed.ratesBetween(part.from, part.to);
    if (rates.length === 0) throw new Error("The feed returned no rates");
    if (part.to < `${today.slice(0, 4)}-01-01` && !coversYearPart(rates, part.from, part.to))
      throw new Error("A wrong older part");
    await deps.store.save(rates, settlingFrom);
    for (const r of rates) currencies.add(r.currency);
  }
  await deps.store.recordUpdate({ requestedDate: today, currencies: currencies.size, completedAt: now });
  await loadOlderYears(deps, settlingFrom, stopping);
  return currencies.size;
}

/**
 * The years before the oldest stored day, newest first, back to 1999, each stored as it comes. A failure is not a
 * failed update: the next daily update goes on from the oldest stored day.
 */
async function loadOlderYears(
  deps: BlendedRefreshDeps,
  settlingFrom: string,
  stopping: () => boolean,
): Promise<void> {
  try {
    const stored = await deps.store.storedRange();
    if (!stored) return;
    // The first days of a year may have no rows: such a year counts as stored.
    let to =
      stored.first.slice(5) <= "01-08"
        ? addDays(`${stored.first.slice(0, 4)}-01-01`, -1)
        : addDays(stored.first, -1);
    while (to >= addDays(BLENDED_HISTORY_START, HISTORY_SLACK_DAYS) && !stopping()) {
      const from = `${to.slice(0, 4)}-01-01`;
      const rates = await deps.feed.ratesBetween(from, to);
      if (!coversYearPart(rates, from, to)) throw new Error("A wrong older part");
      await deps.store.save(rates, settlingFrom);
      to = addDays(from, -1);
    }
  } catch (error) {
    deps.report({
      kind: "past-failed",
      errorClass: error instanceof Error ? error.constructor.name || error.name : typeof error,
    });
  }
}
