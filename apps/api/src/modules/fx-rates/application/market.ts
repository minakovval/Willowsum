import { Decimal, RATE_MAX_SCALE, exchangeRate, type ExchangeRate } from "@willowsum/domain-kernel";
import {
  STALE_AFTER_MS,
  RateUnavailableError,
  checkMarketPrices,
  closingDate,
  marketInstrumentOf,
  rateIsStale,
  type Instrument,
  type MarketPrice,
} from "../domain/index.ts";
import type { FxClock } from "./ports.ts";
import { conversionOf, type FxRates, type QuotedRate, type RateRequest } from "./rates.ts";

/**
 * The provider port of the one market price feed (INV-02@accounts FR 1; ARC-05): swapping the implementation
 * changes nothing for the readers.
 */
export interface MarketPriceFeed {
  /** The source's technical name: stored with every price, and what a licence confirmation names. */
  readonly name: string;
  /** The close of each instrument the source knows, of `date` or its latest trading day before it. */
  dailyCloses(request: {
    readonly date: string;
    readonly instruments: readonly Instrument[];
  }): Promise<readonly MarketPrice[]>;
}

export interface StoredMarketPrice extends MarketPrice {
  /** ISO 8601 (UTC): when the price was fetched (FR 3). */
  readonly fetchedAt: string;
}

/** The price history in the module's own schema. */
export interface MarketPriceStore {
  /** Writes one successful update (a price of the same instrument and date is replaced). */
  saveUpdate(update: {
    readonly prices: readonly MarketPrice[];
    readonly feed: string;
    readonly requestedDate: string;
    readonly completedAt: number;
  }): Promise<void>;
  lastSuccessAt(): Promise<number | null>;
  /** For each request the close of its date or the latest one before it, or null. In the order of `requests`. */
  closesOnOrBeforeEach(
    requests: readonly (Instrument & { readonly date: string })[],
  ): Promise<(StoredMarketPrice | null)[]>;
}

/** One update (FR 3, FR 8): the closes of the last finished day, checked whole, stored with their source. */
export async function refreshMarketPrices(deps: {
  feed: MarketPriceFeed;
  store: Pick<MarketPriceStore, "saveUpdate">;
  clock: Pick<FxClock, "now">;
  instruments: () => Promise<readonly Instrument[]>;
}): Promise<number> {
  const now = deps.clock.now();
  const date = closingDate(now);
  const instruments = await deps.instruments();
  const prices = await deps.feed.dailyCloses({ date, instruments });
  checkMarketPrices(prices, { date, source: deps.feed.name, instruments });
  await deps.store.saveUpdate({ prices, feed: deps.feed.name, requestedDate: date, completedAt: now });
  return prices.length;
}

/** Reading prices for display, from the history only: an outage of the source never blocks viewing. */
export interface MarketPrices {
  /**
   * The last known close of `date` or earlier, with its currency, date, source and fetch time, or null (the caller
   * then takes a broker's, a manual or the last deal's price, FR 10). `stale` — «ціна застаріла» (FR 5): more than
   * 3 working days lie between the price's date and `date`.
   */
  latest(instrument: Instrument, date: string): Promise<(StoredMarketPrice & { stale: boolean }) | null>;
}

export function createMarketPriceReader(store: Pick<MarketPriceStore, "closesOnOrBeforeEach">): MarketPrices {
  return {
    async latest({ kind, symbol }, date) {
      const [price] = await store.closesOnOrBeforeEach([{ kind, symbol, date }]);
      return price ? { ...price, stale: rateIsStale(price.date, date) } : null;
    },
  };
}

/**
 * The rates of `official` plus the market feed's (FR 1): an amount of a crypto-asset or a metal converts at its
 * close, crossed to the asked currency with the official rate of the close's currency. The result carries the
 * feed's source and the older of the two dates. Without a stored close — the feed was never on — the official
 * reader answers as before.
 */
export function withMarketRates(
  official: FxRates,
  market: Pick<MarketPriceStore, "closesOnOrBeforeEach" | "lastSuccessAt">,
  now: () => number,
): FxRates {
  const compose = (
    request: RateRequest,
    price: StoredMarketPrice,
    leg: ExchangeRate | null,
  ): ExchangeRate | null => {
    const rate = price.price
      .times(leg ? leg.rate : new Decimal("1"))
      .toDecimalPlaces(RATE_MAX_SCALE, Decimal.ROUND_HALF_EVEN);
    // As `crossRate`: a product too small for a rate is no rate, never a zero one that would fail a whole total.
    if (rate.isZero()) return null;
    return exchangeRate({
      base: request.from,
      quote: request.to,
      rate,
      date: leg && leg.date < price.date ? leg.date : price.date,
      source: price.source,
    });
  };

  /** The close behind each request, or null. */
  const closesFor = async (requests: readonly RateRequest[]) => {
    const wanted = requests.map((r) => {
      const instrument = marketInstrumentOf(r.from);
      return instrument ? { ...instrument, date: r.date } : null;
    });
    const asked = wanted.flatMap((w) => (w ? [w] : []));
    const found = asked.length === 0 ? [] : await market.closesOnOrBeforeEach(asked);
    let next = 0;
    return wanted.map((w) => (w ? (found[next++] ?? null) : null));
  };

  const ratesOf = async (
    requests: readonly RateRequest[],
    closes: readonly (StoredMarketPrice | null)[],
  ): Promise<(ExchangeRate | null)[]> => {
    // One read of the official history for the plain requests and the second legs of the closes.
    const legs = requests.flatMap((r, i) => {
      const close = closes[i];
      if (!close) return [r];
      return close.currency === r.to ? [] : [{ from: close.currency, to: r.to, date: r.date }];
    });
    const read = legs.length === 0 ? [] : await official.rates(legs);
    let next = 0;
    return requests.map((r, i) => {
      const close = closes[i];
      if (!close) return read[next++] ?? null;
      if (close.currency === r.to) return compose(r, close, null);
      const leg = read[next++] ?? null;
      return leg ? compose(r, close, leg) : null;
    });
  };

  const rate = async (from: string, to: string, date: string): Promise<QuotedRate> => {
    const request = { from, to, date };
    const closes = await closesFor([request]);
    if (!closes[0]) return official.rate(from, to, date);
    const [found] = await ratesOf([request], closes);
    if (!found) throw new RateUnavailableError();
    const last = await market.lastSuccessAt();
    return {
      rate: found,
      updatedAt: last === null ? null : new Date(last).toISOString(),
      stale: last === null || now() - last >= STALE_AFTER_MS,
    };
  };

  return {
    rate,
    async rates(requests) {
      return ratesOf(requests, await closesFor(requests));
    },
    async convert(amount, to, date) {
      return conversionOf(amount, await rate(amount.currency, to, date), date);
    },
    freshness: () => official.freshness(),
  };
}
