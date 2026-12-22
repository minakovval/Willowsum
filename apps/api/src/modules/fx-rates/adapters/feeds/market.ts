import { Decimal } from "@willowsum/domain-kernel";
import { defineProviderPort, type ProviderMode } from "../../../../platform/adapters/index.ts";
import type { MarketPriceFeed } from "../../application/index.ts";

/**
 * The provider port of the market price feed (ARC-05; INV-02@accounts FR 1). It may send the date and the symbols
 * only — nothing about a space or how much of an instrument anyone holds. No provider is chosen yet (Q-116): the
 * synthetic implementation is the only one.
 */
export const MARKET_PRICES_PORT = defineProviderPort("market-prices", {
  dailyCloses: { idempotent: true, fields: ["date", "symbols"], path: "closes" },
});

/** FNV-1a, 32 bits: the same instrument and date always give the same synthetic price. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** Test implementation: invented but stable closes in US dollars, built from digits, no network. */
export function syntheticMarketFeed(): MarketPriceFeed {
  return {
    name: "synthetic",
    async dailyCloses({ date, instruments }) {
      return instruments.map(({ kind, symbol }) => {
        const h = hash(`${kind}:${symbol}:${date}`);
        const digits = `${100 + (h % 900)}.${String(Math.floor(h / 900) % 100).padStart(2, "0")}`;
        return { kind, symbol, price: new Decimal(digits), currency: "USD", date, source: "synthetic" };
      });
    },
  };
}

/** The feed of the configuration (`WS_PROVIDER_MODE`), or null: in `live` mode no provider exists yet. */
export function marketPriceFeed(mode: ProviderMode): MarketPriceFeed | null {
  return mode === "test" ? syntheticMarketFeed() : null;
}
