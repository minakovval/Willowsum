import type { FxRateFeed } from "../../application/index.ts";

/**
 * Both sources as one feed (VAL-05@accounts FR 3): the ECB for the major currencies, the NBU for the hryvnia. One
 * update is both answers or none: either source failing fails the attempt, nothing is stored, and the retry rules
 * of FR 4 apply (the NBU is still asked at most once a day after a success, FR 2). The date asked of the ECB is the
 * same Kyiv date; the ECB file carries its own (earlier) date, which is the date its rates are stored under.
 */
export function combinedRateFeed(feeds: readonly FxRateFeed[]): FxRateFeed {
  if (feeds.length === 0) throw new Error("A combined feed needs a source");
  return {
    name: feeds.map((f) => f.name).join("+"),
    async dailyRates(date) {
      const parts = await Promise.all(feeds.map((f) => f.dailyRates(date)));
      return parts.flat();
    },
  };
}
