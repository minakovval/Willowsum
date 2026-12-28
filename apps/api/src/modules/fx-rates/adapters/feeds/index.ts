import {
  selectImplementation,
  type ProviderImplementations,
  type ProviderMode,
} from "../../../../platform/adapters/index.ts";
import type { FxRateFeed } from "../../application/index.ts";
import { combinedRateFeed } from "./combined.ts";
import { ecbRateFeed, type EcbFeedOptions } from "./ecb.ts";
import { nbuRateFeed, type NbuFeedOptions } from "./nbu.ts";
import { syntheticRateFeed } from "./synthetic.ts";

export {
  NBU_BASE_URL,
  NBU_RANGE_BASE_URL,
  NBU_RATE_MAX,
  NBU_RATE_MIN,
  OFFICIAL_RATES_PORT,
  nbuRateFeed,
  parseNbuRange,
  parseNbuRates,
} from "./nbu.ts";
export type { NbuFeedOptions } from "./nbu.ts";
export {
  ECB_BASE_URL,
  ECB_RATES_PORT,
  ECB_RATE_MAX,
  ECB_RATE_MIN,
  ecbRateFeed,
  parseEcbHistory,
  parseEcbRates,
} from "./ecb.ts";
export type { EcbFeedOptions } from "./ecb.ts";
export { combinedRateFeed } from "./combined.ts";
export { SYNTHETIC_CURRENCIES, syntheticRateFeed } from "./synthetic.ts";

/** Options of the live feed: the NBU's and the ECB's (tests point both at a recorded answer). */
export interface LiveFeedOptions extends NbuFeedOptions {
  readonly ecb?: EcbFeedOptions;
}

/**
 * The live feed: the ECB for the major currencies and the NBU for the hryvnia (VAL-05@accounts FR 3). Its name stays
 * `nbu` (NFR-05@PoC FR 5: the live implementation of the feed is the NBU's): the NBU is the provider of record of
 * an update (FR 2, once a day), the ECB a second source within it; each stored rate keeps its own source (NBU, ECB).
 */
export function liveRateFeed(options: LiveFeedOptions = {}): FxRateFeed {
  const { ecb, ...nbu } = options;
  const past = nbu.history === undefined ? {} : { history: nbu.history };
  return { ...combinedRateFeed([nbuRateFeed(nbu), ecbRateFeed({ ...ecb, ...past })]), name: "nbu" };
}

/** Both implementations of the feed (ARC-05 FR 2): synthetic, and the live pair of sources. */
export const FX_RATE_FEEDS: ProviderImplementations<FxRateFeed, LiveFeedOptions> = Object.freeze({
  test: syntheticRateFeed,
  live: liveRateFeed,
});

/** The implementation the configuration selects (`WS_PROVIDER_MODE`; `test` unless set to `live`). */
export function fxRateFeed(mode: ProviderMode, liveOptions: () => LiveFeedOptions = () => ({})): FxRateFeed {
  return selectImplementation(mode, FX_RATE_FEEDS, liveOptions);
}
