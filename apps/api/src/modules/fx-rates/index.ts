// Public interface of the fx-rates module (ARC-01 FR 2). Other modules import only this file.
import { defineModule } from "../../platform/modules/define.ts";

export const fxRatesModule = defineModule({
  name: "fx-rates",
  publishes: [],
  consumes: [],
});

export {
  createFxRates,
  createFxReporting,
  createMarketPrices,
  startBlendedRatesRefresh,
  startFxRatesRefresh,
  startMarketPriceRefresh,
} from "./adapters/index.ts";
export type { MarketRefresh, MarketRefreshOptions } from "./adapters/index.ts";
export { officialDatedRates } from "./application/index.ts";
export type {
  DatedAmount,
  FxAttemptOutcome,
  FxClock,
  FxConversion,
  FxFreshness,
  FxRateFeed,
  FxRates,
  FxRefreshEvent,
  FxRefreshLoop,
  FxReporting,
  MarketPriceFeed,
  MarketPrices,
  QuotedRate,
  StoredMarketPrice,
  RateRequest,
  ReportedAmount,
  ReportedTotal,
  ReportingOptions,
} from "./application/index.ts";
export {
  FIXED_CONVERSIONS,
  LICENCE_CONFIRMATIONS,
  FIXED_CONVERSION_SOURCE,
  NBU_SOURCE,
  PIVOT_CURRENCY,
  REFRESH_INTERVAL_MS,
  REPORTING_CURRENCY,
  RESTRICTED_CONVERTIBILITY,
  RateUnavailableError,
  STALE_AFTER_MS,
  STALE_RATE_WORKING_DAYS,
  TODAY_RATE_MAX_AGE_DAYS,
  fixedConversionRate,
  isRestrictedConvertibility,
  rateCoversDate,
  rateIsStale,
  retryDelayMs,
  todayRateIsApproximate,
} from "./domain/index.ts";
export type {
  FixedConversion,
  Instrument,
  InstrumentKind,
  LicenceConfirmation,
  MarketFeedBlock,
  MarketPrice,
  PivotRate,
} from "./domain/index.ts";
