import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { realModules, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createFxRates, createMarketPrices, startMarketPriceRefresh, type MarketPrice } from "./index.ts";

/** Security review of PR #2231 (INV-02@accounts): the stored closes, their exactness and the rates made of them. */
let db: RealModulesDatabase;
const NOW = Date.UTC(2026, 10, 10, 6, 0);
const fx = () => db.databases.for("fx-rates");
const rates = (now = NOW) => createFxRates({ db: fx(), now: () => now });
const btc = { kind: "crypto", symbol: "BTC" } as const;

async function close(kind: string, symbol: string, date: string, price: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.market_prices (kind, symbol, price_date, price, currency, source, fetched_at)
     VALUES ($1, $2, $3, $4, 'USD', 'synthetic', now())`,
    [kind, symbol, date, price],
  );
}
async function nbu(date: string, usd: string, eur: string) {
  await db.owner.query(
    `INSERT INTO fx_rates.rates (rate_date, currency, rate, source, fetched_at)
     VALUES ($1, 'USD', $2, 'NBU', now()), ($1, 'EUR', $3, 'NBU', now())`,
    [date, usd, eur],
  );
}
async function load(answer: Partial<MarketPrice>) {
  const running = startMarketPriceRefresh({
    db: fx(),
    mode: "test",
    enabled: true,
    deployed: false,
    instruments: async () => [btc],
    feed: {
      name: "synthetic",
      dailyCloses: async () => [
        {
          ...btc,
          price: new Decimal("100"),
          currency: "USD",
          date: "2026-11-09",
          source: "synthetic",
          ...answer,
        },
      ],
    },
    clock: { now: () => NOW, setTimeout: () => 0, clearTimeout: () => undefined },
    report: () => undefined,
  });
  if (running.blocked !== null) throw new Error(running.blocked);
  const outcome = await running.attempt();
  await running.stop();
  return outcome;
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
});

describe("sec#2231: closes of the market price feed", () => {
  it("a refused answer stores nothing: another source, a price needing more than 18 decimals", async () => {
    expect(await load({ source: "other" })).toBe("failed");
    expect(await load({ price: new Decimal("1.0000000000000000001") })).toBe("failed");
    expect(await createMarketPrices({ db: fx() }).latest(btc, "2026-11-10")).toBeNull();
    expect(await load({})).toBe("updated");
  });

  it("a close keeps all its digits from the history to the rate", async () => {
    await close("crypto", "BTC", "2026-11-09", "123456789.123456789012345678");
    const { rate } = await rates().rate("BTC", "USD", "2026-11-09");
    expect(rate.rate.toFixed()).toBe("123456789.123456789012345678");
  });

  it("a security with the ticker of a crypto-asset never prices the crypto-asset", async () => {
    await close("etf", "BTC", "2026-11-09", "30");
    expect(await rates().rates([{ from: "BTC", to: "USD", date: "2026-11-09" }])).toEqual([null]);
    await close("crypto", "BTC", "2026-11-06", "90000");
    const { rate } = await rates().rate("BTC", "USD", "2026-11-09");
    expect([rate.rate.toFixed(), rate.date]).toEqual(["90000", "2026-11-06"]);
  });

  it("the rate carries the older date of its two parts", async () => {
    await nbu("2026-11-03", "40", "50");
    await close("crypto", "BTC", "2026-11-09", "100");
    const { rate } = await rates().rate("BTC", "EUR", "2026-11-09");
    expect([rate.rate.toFixed(), rate.date]).toEqual(["80", "2026-11-03"]);
  });

  it("in one read of mixed requests every amount takes the rates of its own date and pair", async () => {
    await nbu("2026-11-06", "40", "50");
    await nbu("2026-11-09", "45", "50");
    await close("crypto", "BTC", "2026-11-06", "100");
    await close("crypto", "BTC", "2026-11-09", "200");
    const found = await rates().rates([
      { from: "BTC", to: "EUR", date: "2026-11-06" },
      { from: "USD", to: "EUR", date: "2026-11-09" },
      { from: "BTC", to: "USD", date: "2026-11-09" },
      { from: "BTC", to: "EUR", date: "2026-11-09" },
      { from: "USD", to: "EUR", date: "2026-11-06" },
    ]);
    expect(found.map((r) => r?.rate.toFixed())).toEqual(["80", "0.9", "200", "180", "0.8"]);
  });

  it("24 h without an update of the feed marks the quoted rate stale", async () => {
    expect(await load({})).toBe("updated");
    const day = 24 * 60 * 60 * 1000;
    expect((await rates(NOW + day - 1).rate("BTC", "USD", "2026-11-10")).stale).toBe(false);
    expect((await rates(NOW + day).rate("BTC", "USD", "2026-11-10")).stale).toBe(true);
  });

  it("another module's connection neither reads nor writes the closes", async () => {
    const other = db.databases.for(realModules.find((m) => m !== "fx-rates")!);
    for (const sql of ["SELECT 1 FROM fx_rates.market_prices", "DELETE FROM fx_rates.market_updates"])
      await expect(other.transaction((q) => q.query(sql))).rejects.toThrow(/permission denied/);
  });
});
