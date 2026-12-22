import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";

/** INV-02@accounts FR 7: the switch of the market price feed. */
const env = {
  WS_DB_HOST: "localhost",
  WS_DB_NAME: "willowsum",
  WS_DB_PROBE_PASSWORD: "probe-secret-value-0001",
  WS_DB_CONTEXT_PASSWORD: "context-secret-value-01",
};
const load = (extra: Record<string, string>) => loadConfig({ ...env, ...extra }, "scheduler", []);

describe("INV-02@accounts: the configuration of the market price feed", () => {
  it("INV-02@accounts FR 7: the feed is off unless the setting says on; another value is refused by name", () => {
    expect(load({}).marketPriceFeed).toBe(false);
    expect(load({ WS_MARKET_PRICE_FEED: "off" }).marketPriceFeed).toBe(false);
    expect(load({ WS_MARKET_PRICE_FEED: "on" }).marketPriceFeed).toBe(true);
    expect(() => load({ WS_MARKET_PRICE_FEED: "yes" })).toThrow(ConfigError);
  });
});
