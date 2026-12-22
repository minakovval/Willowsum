import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { syntheticMarketFeed } from "./adapters/index.ts";
import {
  createFxRates,
  createFxReporting,
  createMarketPrices,
  LICENCE_CONFIRMATIONS,
  startMarketPriceRefresh,
  REFRESH_INTERVAL_MS,
  type FxClock,
  type MarketPriceFeed,
  type MarketRefreshOptions,
} from "./index.ts";

/**
 * INV-02@accounts, the market price feed on a real PostgreSQL, with the synthetic implementation only.
 * 2026-11-10 is a Tuesday: the closes of Monday 2026-11-09 are loaded.
 */
let db: RealModulesDatabase;
let t = Date.UTC(2026, 10, 10, 6, 0);
let armed: number[] = [];
const clock: FxClock = {
  now: () => t,
  setTimeout: (_callback, ms) => {
    armed.push(ms);
    return 0;
  },
  clearTimeout: () => undefined,
};
const confirmations = [{ source: "synthetic", confirmedOn: "2026-11-09", reference: "test record" }];
const etf = { kind: "etf", symbol: "SYN-ETF" } as const;
const btc = { kind: "crypto", symbol: "BTC" } as const;
let asked = 0;
const counting = (feed: MarketPriceFeed): MarketPriceFeed => ({
  name: feed.name,
  dailyCloses: (request) => {
    asked += 1;
    return feed.dailyCloses(request);
  },
});

const fx = () => db.databases.for("fx-rates");
const start = (over: Partial<MarketRefreshOptions> = {}) =>
  startMarketPriceRefresh({
    db: fx(),
    mode: "test",
    enabled: true,
    deployed: true,
    confirmations,
    feed: counting(syntheticMarketFeed()),
    instruments: async () => [etf, btc],
    clock,
    report: () => undefined,
    ...over,
  });
async function refresh(over: Partial<MarketRefreshOptions> = {}) {
  const running = start(over);
  if (running.blocked !== null) return running.blocked;
  const outcome = await running.attempt();
  await running.stop();
  return outcome;
}
const prices = () => createMarketPrices({ db: fx() });
const reporting = () => createFxReporting({ db: fx(), now: () => t });
const balance = (today: string) =>
  reporting().toReporting({ amount: Money.of("0.5", "BTC"), date: null }, "EUR", { today });
const stored = async () =>
  (await db.owner.query("SELECT count(*)::int AS n FROM fx_rates.market_prices")).rows[0].n as number;

/** 1 USD = 40 UAH, 1 EUR = 50 UAH: 1 USD = 0.8 EUR. */
async function seedUsdEur(date: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
     VALUES ($1, 'USD', 40, 'NBU', now()), ($1, 'EUR', 50, 'NBU', now())`,
    [date],
  );
}

beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.owner.query(
    "TRUNCATE fx_rates.rates, fx_rates.eur_rates, fx_rates.updates, fx_rates.market_prices, fx_rates.market_updates",
  );
  t = Date.UTC(2026, 10, 10, 6, 0);
  armed = [];
  asked = 0;
});

describe("INV-02@accounts: the market price feed", () => {
  it("INV-02@accounts AC4: the daily update stores the close of an ETF and the rate of BTC with date, source and fetch time, and a BTC balance is shown with them", async () => {
    await seedUsdEur("2026-11-09");
    expect(await refresh()).toBe("updated");
    expect(armed.at(-1)).toBe(REFRESH_INTERVAL_MS);
    const close = await prices().latest(etf, "2026-11-10");
    expect(close).toMatchObject({
      ...etf,
      currency: "USD",
      date: "2026-11-09",
      source: "synthetic",
      fetchedAt: "2026-11-10T06:00:00.000Z",
      stale: false,
    });
    const coin = (await prices().latest(btc, "2026-11-10"))!;
    const shown = await balance("2026-11-10");
    if (shown.kind !== "converted") throw new Error(shown.kind);
    expect(shown.conversion.rateDate).toBe("2026-11-09");
    expect(shown.conversion.source).toBe("synthetic");
    expect(shown.value.amount.toFixed()).toBe(coin.price.times("0.8").times("0.5").toFixed());
    expect(shown.rateStale).toBe(false);
    // The same rate through `rate` and `convert`, with the freshness of the price feed.
    expect(shown.conversion.source).toBe(coin.source);
    const quoted = await createFxRates({ db: fx(), now: () => t }).rate("BTC", "USD", "2026-11-10");
    expect(quoted.rate.rate.toFixed()).toBe(coin.price.toFixed());
    expect(quoted).toMatchObject({ updatedAt: "2026-11-10T06:00:00.000Z", stale: false });
  });

  it("INV-02@accounts AC5: a price not updated for 4 business days is the last known one, marked stale, with its date", async () => {
    await seedUsdEur("2026-11-09");
    await refresh();
    // Wed, Thu (10, 11, 12): 3 business days after Monday's close; Friday is the fourth.
    expect((await prices().latest(etf, "2026-11-12"))!.stale).toBe(false);
    expect(await prices().latest(etf, "2026-11-13")).toMatchObject({ date: "2026-11-09", stale: true });
    const shown = await balance("2026-11-13");
    if (shown.kind !== "converted") throw new Error(shown.kind);
    expect(shown.rateStale).toBe(true);
    expect(shown.conversion.rateDate).toBe("2026-11-09");
  });

  it("INV-02@accounts EC2, FR 10: switched off, without a provider or without a licence the source is never asked and nothing is stored", async () => {
    expect(await refresh({ enabled: false })).toBe("off");
    expect(await refresh({ mode: "live", feed: null })).toBe("no-provider");
    expect(await refresh({ confirmations: LICENCE_CONFIRMATIONS })).toBe("no-licence");
    expect(asked).toBe(0);
    expect(await stored()).toBe(0);
    expect(await prices().latest(btc, "2026-11-10")).toBeNull();
    await seedUsdEur("2026-11-09");
    expect((await balance("2026-11-10")).kind).toBe("rate-unavailable");
  });

  it("INV-02@accounts AC3: enabling a source without a recorded licence confirmation in production is blocked", async () => {
    const running = start({ confirmations: [] });
    expect(running).toEqual({ blocked: "no-licence" });
    expect(armed).toEqual([]);
  });

  it("INV-02@accounts FR 3: the history keeps each day, a second update of a day replaces it, a failed one keeps the last price", async () => {
    await refresh();
    await refresh();
    expect(await stored()).toBe(2);
    const monday = (await prices().latest(etf, "2026-11-09"))!;
    t = Date.UTC(2026, 10, 11, 6, 0);
    await refresh();
    expect(await stored()).toBe(4);
    expect((await prices().latest(etf, "2026-11-09"))!.price.toFixed()).toBe(monday.price.toFixed());
    expect(await prices().latest(etf, "2026-11-08")).toBeNull();
    t = Date.UTC(2026, 10, 12, 6, 0);
    const down: MarketPriceFeed = {
      name: "synthetic",
      dailyCloses: async () => {
        throw new Error("source down");
      },
    };
    expect(await refresh({ feed: down })).toBe("failed");
    expect((await prices().latest(etf, "2026-11-12"))!.date).toBe("2026-11-10");
  });

  it("INV-02@accounts FR 9: amounts of several dates take the close of their own date, and fiat amounts keep the official rates", async () => {
    await seedUsdEur("2026-11-09");
    await refresh();
    const monday = (await prices().latest(btc, "2026-11-09"))!;
    t = Date.UTC(2026, 10, 11, 6, 0);
    await refresh();
    const tuesday = (await prices().latest(btc, "2026-11-10"))!;
    const total = await reporting().total(
      [
        { amount: Money.of("1", "BTC"), date: "2026-11-09" },
        { amount: Money.of("1", "BTC"), date: "2026-11-10" },
        { amount: Money.of("10", "USD"), date: "2026-11-09" },
        { amount: Money.of("1", "ETH"), date: "2026-11-09" },
      ],
      "EUR",
    );
    expect(total.total!.amount.toFixed()).toBe(
      monday.price.times("0.8").plus(tuesday.price.times("0.8")).plus("8").toFixed(),
    );
    expect(total.unavailableCount).toBe(1); // no ETH price was asked for
  });

  it("INV-02@accounts FR 1: a metal keeps the official rate until the feed has stored a close, then takes the close", async () => {
    await seedUsdEur("2026-11-09");
    await db.owner.query(
      `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
       VALUES ('2026-11-06', 'XAU', 200000, 'NBU', now()), ('2026-11-06', 'EUR', 50, 'NBU', now()),
              ('2026-11-09', 'XAU', 250000, 'NBU', now())`,
    );
    const gold = (date: string) =>
      reporting().toReporting({ amount: Money.of("1", "XAU"), date }, "EUR", { today: "2026-11-10" });
    const xau = { kind: "metal", symbol: "XAU" } as const;
    expect(await refresh({ enabled: false })).toBe("off");
    expect(await gold("2026-11-09")).toMatchObject({ conversion: { source: "NBU", rateDate: "2026-11-09" } });
    await refresh({ instruments: async () => [xau] });
    const close = (await prices().latest(xau, "2026-11-09"))!;
    const shown = await gold("2026-11-09");
    if (shown.kind !== "converted") throw new Error(shown.kind);
    expect(shown.conversion.source).toBe("synthetic");
    expect(shown.value.amount.toFixed()).toBe(close.price.times("0.8").toFixed());
    // A date before the first close: still the official rate, never a later close.
    const before = await gold("2026-11-06");
    if (before.kind !== "converted") throw new Error(before.kind);
    expect(before.conversion.source).toBe("NBU");
    expect(before.value.amount.toFixed()).toBe("4000");
  });

  it("INV-02@accounts FR 3: a close too small for a rate leaves its own amount without a rate and does not break the total", async () => {
    await seedUsdEur("2026-11-09");
    await db.owner.query(
      `INSERT INTO fx_rates.market_prices (kind, symbol, price_date, price, currency, source, fetched_at)
       VALUES ('crypto', 'BTC', '2026-11-09', 0.000000000000000001, 'UAH', 'synthetic', now())`,
    );
    const total = await reporting().total(
      [
        { amount: Money.of("1", "BTC"), date: "2026-11-09" },
        { amount: Money.of("10", "USD"), date: "2026-11-09" },
      ],
      "EUR",
    );
    expect(total.total!.amount.toFixed()).toBe("8");
    expect(total.unavailableCount).toBe(1);
    await expect(createFxRates({ db: fx(), now: () => t }).rate("BTC", "EUR", "2026-11-09")).rejects.toThrow(
      "No rate on or before",
    );
  });
});
