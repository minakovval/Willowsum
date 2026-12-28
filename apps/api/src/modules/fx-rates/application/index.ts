// Application layer of fx-rates: use cases (ARC-01 FR 5). Uses ports; adapters are wired in ../adapters.
export { createFxRateReader, officialDatedRates } from "./rates.ts";
export type { FxConversion, FxFreshness, FxRates, QuotedRate, RateRequest } from "./rates.ts";
export { createFxReportingReader } from "./reporting.ts";
export type {
  DatedAmount,
  FxReporting,
  ReportedAmount,
  ReportedTotal,
  ReportingOptions,
} from "./reporting.ts";
export { FIRST_ATTEMPT_DELAY_MS, refreshRates, startFxRefresh } from "./refresh.ts";
export type { FxAttemptOutcome, FxRefreshDeps, FxRefreshLoop } from "./refresh.ts";
export { refreshBlendedRates } from "./blended.ts";
export type { BlendedRefreshDeps } from "./blended.ts";
export type { BlendedRateFeed, BlendedRateStore, ReadBase } from "./ports.ts";
export type { FxClock, FxRateFeed, FxRateStore, FxRefreshEvent, FxStaleAlert, RatesOfDate } from "./ports.ts";
export { startDailyRefresh } from "./refresh.ts";
export type { DailyRefreshDeps } from "./refresh.ts";
export { createMarketPriceReader, refreshMarketPrices, withMarketRates } from "./market.ts";
export type { MarketPriceFeed, MarketPriceStore, MarketPrices, StoredMarketPrice } from "./market.ts";
