// Domain layer of fx-rates: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export {
  ECB_BASE,
  ECB_MAX_LAG_DAYS,
  ECB_SOURCE,
  HISTORY_SLACK_DAYS,
  HISTORY_YEARS,
  NBU_RANGE_YEARS,
  NBU_SOURCE,
  PIVOT_CURRENCY,
  QUICK_RETRIES,
  QUICK_RETRY_MS,
  REFRESH_INTERVAL_MS,
  RateUnavailableError,
  STALE_AFTER_MS,
  addDays,
  crossRate,
  ecbIsCurrent,
  historyFrom,
  historyStart,
  quotedCurrencyOn,
  quotedOn,
  kyivDate,
  retryDelayMs,
  staleAlertMessage,
  stalePeriodKey,
} from "./rates.ts";
export {
  stillPublishes,
  coversYearPart,
  BLENDED_HISTORY_START,
  BLENDED_SETTLING_DAYS,
  BLENDED_SOURCE,
  blendedSettlingFrom,
  calendarYears,
} from "./blended.ts";
export type { PivotRate, StoredHistory } from "./rates.ts";
export {
  REPORTING_CURRENCY,
  RESTRICTED_CONVERTIBILITY,
  TODAY_RATE_MAX_AGE_DAYS,
  isRestrictedConvertibility,
  rateCoversDate,
  rateIsStale,
  todayRateIsApproximate,
  STALE_RATE_WORKING_DAYS,
} from "./currencies.ts";
export { FIXED_CONVERSIONS, FIXED_CONVERSION_SOURCE, fixedConversionRate } from "./fixed-conversions.ts";
export type { FixedConversion } from "./fixed-conversions.ts";
export {
  LICENCE_CONFIRMATIONS,
  TRACKED_MARKET_INSTRUMENTS,
  checkMarketPrices,
  closingDate,
  marketFeedBlock,
  marketInstrumentOf,
} from "./market.ts";
export type {
  Instrument,
  InstrumentKind,
  LicenceConfirmation,
  MarketFeedBlock,
  MarketPrice,
} from "./market.ts";
