// Adapters of fx-rates: database (ModuleDatabase, schema «fx_rates») and the rate feeds (ARC-05).
import { systemClock, type ProviderMode } from "../../../platform/adapters/index.ts";
import type { MailSender } from "../../../platform/adapters/mail/index.ts";
import type { ModuleDatabase } from "../../../platform/db/module-db.ts";
import {
  TRACKED_MARKET_INSTRUMENTS,
  marketFeedBlock,
  staleAlertMessage,
  type Instrument,
  type LicenceConfirmation,
  type MarketFeedBlock,
} from "../domain/index.ts";
import {
  createFxRateReader,
  createFxReportingReader,
  createMarketPriceReader,
  refreshBlendedRates,
  refreshMarketPrices,
  startDailyRefresh,
  startFxRefresh,
  withMarketRates,
  type BlendedRateFeed,
  type FxClock,
  type FxRateFeed,
  type FxRates,
  type FxReporting,
  type FxRefreshDeps,
  type FxRefreshLoop,
  type MarketPriceFeed,
  type MarketPrices,
} from "../application/index.ts";
import { databaseBlendedRateStore } from "./db/blended-store.ts";
import { databaseMarketPriceStore } from "./db/market-store.ts";
import { databaseFxRateStore } from "./db/store.ts";
import { blendedRateFeed } from "./feeds/frankfurter.ts";
import { fxRateFeed } from "./feeds/index.ts";
import { marketPriceFeed } from "./feeds/market.ts";

export { databaseBlendedRateStore } from "./db/blended-store.ts";
export { databaseFxRateStore } from "./db/store.ts";
export {
  BLENDED_RATES_PORT,
  FRANKFURTER_BASE_URL,
  frankfurterRateFeed,
  parseFrankfurterRates,
} from "./feeds/frankfurter.ts";
export { MARKET_PRICES_PORT, marketPriceFeed, syntheticMarketFeed } from "./feeds/market.ts";
export {
  ECB_BASE_URL,
  ECB_RATES_PORT,
  FX_RATE_FEEDS,
  NBU_BASE_URL,
  OFFICIAL_RATES_PORT,
  SYNTHETIC_CURRENCIES,
  combinedRateFeed,
  ecbRateFeed,
  fxRateFeed,
  liveRateFeed,
  nbuRateFeed,
  parseEcbRates,
  parseNbuRates,
  syntheticRateFeed,
} from "./feeds/index.ts";
export type { EcbFeedOptions, LiveFeedOptions, NbuFeedOptions } from "./feeds/index.ts";

/** Reading rates for display, from the module's history (other modules: net worth, accounts). */
export function createFxRates(options: { db: ModuleDatabase; now?: () => number }): FxRates {
  const now = options.now ?? Date.now;
  const official = createFxRateReader({ store: databaseFxRateStore(options.db), now });
  // Crypto-assets and metals convert at the market feed's close when the history has one (INV-02@accounts FR 1).
  return withMarketRates(official, databaseMarketPriceStore(options.db), now);
}

/** The last known closing prices of instruments (INV-02@accounts FR 3, FR 5), from the module's history. */
export function createMarketPrices(options: { db: ModuleDatabase }): MarketPrices {
  return createMarketPriceReader(databaseMarketPriceStore(options.db));
}

export interface MarketRefreshOptions {
  db: ModuleDatabase;
  mode: ProviderMode;
  /** The switch of the feed (`WS_MARKET_PRICE_FEED=on`); off by default. */
  enabled: boolean;
  /** Staging or production: the source then needs a recorded licence confirmation (FR 7). */
  deployed: boolean;
  report: FxRefreshDeps["report"];
  /** What is priced; by default every crypto-asset and metal the platform knows. */
  instruments?: () => Promise<readonly Instrument[]>;
  /** Tests only: their own source, licence records and clock. */
  feed?: MarketPriceFeed | null;
  confirmations?: readonly LicenceConfirmation[];
  clock?: FxClock;
  firstDelayMs?: number;
}

export type MarketRefresh = { blocked: MarketFeedBlock } | ({ blocked: null } & FxRefreshLoop);

/**
 * The scheduler's daily load of closing prices, with the retries of the currency rates. A blocked feed (switched
 * off, no provider, no licence) starts nothing: the source is never asked.
 */
export function startMarketPriceRefresh(options: MarketRefreshOptions): MarketRefresh {
  const feed = options.feed === undefined ? marketPriceFeed(options.mode) : options.feed;
  const blocked = marketFeedBlock({
    enabled: options.enabled,
    deployed: options.deployed,
    source: feed?.name ?? null,
    ...(options.confirmations ? { confirmations: options.confirmations } : {}),
  });
  if (blocked !== null || feed === null) return { blocked: blocked ?? "no-provider" };
  const store = databaseMarketPriceStore(options.db);
  const clock = options.clock ?? systemClock;
  const instruments = options.instruments ?? (async () => TRACKED_MARKET_INSTRUMENTS);
  const loop = startDailyRefresh(
    {
      work: () => refreshMarketPrices({ feed, store, clock, instruments }),
      // No alert letter for prices (VAL-05@PoC FR 4 is about the currency rates): the claims are never made.
      store: {
        lastSuccessAt: () => store.lastSuccessAt(),
        claimStaleAlert: async () => false,
        releaseStaleAlert: async () => undefined,
      },
      clock,
      report: options.report,
    },
    options.firstDelayMs !== undefined ? { firstDelayMs: options.firstDelayMs } : {},
  );
  return { blocked: null, ...loop };
}

/**
 * Amounts in the space's reporting currency (VAL-04@PoC): conversion at the official rate of each amount's date,
 * «приблизно» with the nearest earlier rate, «Курс недоступний» without any rate. Reads the module's history only.
 */
export function createFxReporting(options: { db: ModuleDatabase; now?: () => number }): FxReporting {
  const now = options.now ?? Date.now;
  return createFxReportingReader({ fx: createFxRates({ db: options.db, now }) });
}

/**
 * The scheduler's daily update with retries (VAL-05 FR 1, 2, 4). `mode` picks the feed (`WS_PROVIDER_MODE`): the
 * ECB and the NBU in deployed environments, the synthetic feed locally and in CI; a test may pass its own `feed`.
 */
export function startFxRatesRefresh(options: {
  db: ModuleDatabase;
  mode: ProviderMode;
  report: FxRefreshDeps["report"];
  run?: FxRefreshDeps["run"];
  feed?: FxRateFeed;
  clock?: FxClock;
  /**
   * The alert letter after 24 h without an update (FR 4, AC2): the app's mail adapter and the product owner's
   * address (`WS_ALERT_EMAIL`). Without it only the error-level log event is written.
   */
  alertMail?: { mail: MailSender; to: string };
  firstDelayMs?: number;
}): FxRefreshLoop {
  return startFxRefresh(
    {
      // The scheduler also loads the past (VAL-05@accounts); the synthetic feed has none.
      feed: options.feed ?? fxRateFeed(options.mode, () => ({ history: true })),
      store: databaseFxRateStore(options.db),
      clock: options.clock ?? systemClock,
      report: options.report,
      ...(options.run ? { run: options.run } : {}),
      ...(options.alertMail ? { alert: mailAlert(options.alertMail) } : {}),
    },
    options.firstDelayMs !== undefined ? { firstDelayMs: options.firstDelayMs } : {},
  );
}

/**
 * The daily load of the third source (VAL-05@accounts FR 6, FR 7), a loop of its own with the same retries: its
 * failure never delays or fails the official update, and vice versa. No alert letter. Null in the synthetic mode:
 * nothing is asked.
 */
export function startBlendedRatesRefresh(options: {
  db: ModuleDatabase;
  mode: ProviderMode;
  report: FxRefreshDeps["report"];
  feed?: BlendedRateFeed;
  clock?: FxClock;
  firstDelayMs?: number;
}): FxRefreshLoop | null {
  const feed = options.feed ?? blendedRateFeed(options.mode);
  if (feed === null) return null;
  const store = databaseBlendedRateStore(options.db);
  const clock = options.clock ?? systemClock;
  const deps = { feed, store, clock, report: options.report };
  return startDailyRefresh(
    {
      work: (stopping) => refreshBlendedRates(deps, stopping),
      // No alert letter (as the market feed): the claims are never made.
      store: {
        lastSuccessAt: () => store.lastSuccessAt(),
        claimStaleAlert: async () => false,
        releaseStaleAlert: async () => undefined,
      },
      clock,
      report: options.report,
    },
    options.firstDelayMs !== undefined ? { firstDelayMs: options.firstDelayMs } : {},
  );
}

/** The stale-rates letter through the mail adapter; its text holds no amounts (domain `staleAlertMessage`). */
function mailAlert({ mail, to }: { mail: MailSender; to: string }) {
  return async (info: { lastSuccessAt: number | null; failures: number }) => {
    await mail.send({ to, ...staleAlertMessage(info) });
  };
}
