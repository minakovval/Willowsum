import type { FxRateFeed } from "../../application/index.ts";

/**
 * Both sources as one feed (VAL-05@accounts FR 3): the ECB for the major currencies, the NBU for the hryvnia. One
 * update is both answers or none: either source failing fails the attempt, nothing is stored, and the retry rules
 * of FR 4 apply (the NBU is still asked at most once a day after a success, FR 2). The date asked of the ECB is the
 * same Kyiv date; the ECB file carries its own (earlier) date, which is the date its rates are stored under.
 */
export function combinedRateFeed(feeds: readonly FxRateFeed[]): FxRateFeed {
  if (feeds.length === 0) throw new Error("A combined feed needs a source");
  const feed: FxRateFeed = {
    name: feeds.map((f) => f.name).join("+"),
    async dailyRates(date) {
      const parts = await Promise.all(feeds.map((f) => f.dailyRates(date)));
      return parts.flat();
    },
  };
  // The past only when every source has it: a history of one source would look complete and is not.
  if (!feeds.every((f) => f.ratesBetween)) return feed;
  const limited = feeds.filter((f) => f.olderRates);
  return {
    ...feed,
    async ratesBetween(from, to) {
      const parts = await Promise.all(feeds.map((f) => f.ratesBetween!(from, to)));
      return parts.flat();
    },
    ...(limited.length === 0
      ? {}
      : {
          async olderRates(from: string, to: string) {
            const parts = await Promise.all(limited.map((f) => f.olderRates!(from, to)));
            return parts.flat();
          },
        }),
  };
}
