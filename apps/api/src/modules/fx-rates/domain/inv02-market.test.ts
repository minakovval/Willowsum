import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  LICENCE_CONFIRMATIONS,
  TRACKED_MARKET_INSTRUMENTS,
  checkMarketPrices,
  closingDate,
  marketFeedBlock,
  marketInstrumentOf,
  rateIsStale,
  type MarketPrice,
} from "./index.ts";

/** INV-02@accounts, the market price feed: the pure rules. 2026-11-09 is a Monday. */
const price = (over: Partial<MarketPrice> = {}): MarketPrice => ({
  kind: "etf",
  symbol: "SYN-ETF",
  price: new Decimal("101.25"),
  currency: "USD",
  date: "2026-11-09",
  source: "synthetic",
  ...over,
});
const asked = {
  date: "2026-11-09",
  source: "synthetic",
  instruments: [{ kind: "etf", symbol: "SYN-ETF" }],
} as const;
const confirmed = [{ source: "synthetic", confirmedOn: "2026-11-09", reference: "test record" }];

describe("INV-02@accounts: the licence gate of a price source", () => {
  it("INV-02@accounts AC3: in production a source without a recorded licence confirmation is not enabled", () => {
    const enable = { enabled: true, deployed: true, source: "new-source" };
    expect(marketFeedBlock({ ...enable, confirmations: [] })).toBe("no-licence");
    expect(marketFeedBlock({ ...enable, confirmations: confirmed })).toBe("no-licence");
    expect(marketFeedBlock({ ...enable, source: "synthetic", confirmations: confirmed })).toBeNull();
  });

  it("INV-02@accounts FR 7: the repository records no confirmation yet, so no source runs in production", () => {
    expect(LICENCE_CONFIRMATIONS).toEqual([]);
    expect(marketFeedBlock({ enabled: true, deployed: true, source: "synthetic" })).toBe("no-licence");
  });

  it("INV-02@accounts EC2: the feed is off unless switched on, and has no source without a chosen provider", () => {
    const base = { deployed: false, confirmations: confirmed };
    expect(marketFeedBlock({ ...base, enabled: false, source: "synthetic" })).toBe("off");
    expect(marketFeedBlock({ ...base, enabled: true, source: null })).toBe("no-provider");
    expect(marketFeedBlock({ ...base, enabled: true, source: "synthetic" })).toBeNull();
  });
});

describe("INV-02@accounts: closing prices", () => {
  it("INV-02@accounts FR 8: only a finished day is asked for: the day before today (UTC)", () => {
    expect(closingDate(Date.UTC(2026, 10, 10, 0, 30))).toBe("2026-11-09");
    expect(closingDate(Date.UTC(2026, 10, 10, 23, 59))).toBe("2026-11-09");
  });

  it("INV-02@accounts FR 1: crypto and metals are asked of the feed, a fiat currency is not", () => {
    expect(marketInstrumentOf("BTC")).toEqual({ kind: "crypto", symbol: "BTC" });
    expect(marketInstrumentOf("XAG")).toEqual({ kind: "metal", symbol: "XAG" });
    expect(marketInstrumentOf("USD")).toBeNull();
    expect(TRACKED_MARKET_INSTRUMENTS).toEqual(
      expect.arrayContaining([marketInstrumentOf("BTC"), marketInstrumentOf("XAU")]),
    );
  });

  it("INV-02@accounts FR 3: an answer is accepted whole or not at all", () => {
    expect(() => checkMarketPrices([price()], asked)).not.toThrow();
    const bad: Partial<MarketPrice>[] = [
      { price: new Decimal("0") },
      { price: new Decimal("-1") },
      { price: new Decimal("1e21") },
      { price: new Decimal("1e18") },
      { price: new Decimal("1e-18") },
      { price: new Decimal("0.0000000000000000001") },
      { price: new Decimal(Number.NaN) },
      { currency: "BTC" },
      { currency: "ZZZ" },
      { date: "2026-11-10" },
      { date: "yesterday" },
      { source: "other" },
      { symbol: "NOT-ASKED" },
      { kind: "stock" },
    ];
    // Beside a good price of another instrument, so only the bad one can be the reason of the refusal.
    const other = { kind: "crypto", symbol: "BTC" } as const;
    const both = { ...asked, instruments: [...asked.instruments, other] };
    expect(() => checkMarketPrices([price(other), price()], both)).not.toThrow();
    for (const over of bad)
      expect(() => checkMarketPrices([price(other), price(over)], both), JSON.stringify(over)).toThrow();
    expect(() => checkMarketPrices([price(), price()], asked)).toThrow();
    expect(() => checkMarketPrices([], asked)).toThrow();
  });

  it("INV-02@accounts FR 5: a price is stale after more than 3 business days, weekends not counted", () => {
    expect(rateIsStale("2026-11-13", "2026-11-18")).toBe(false);
    expect(rateIsStale("2026-11-13", "2026-11-19")).toBe(true);
  });
});
