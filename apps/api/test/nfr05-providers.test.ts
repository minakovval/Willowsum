import { describe, expect, it } from "vitest";
import {
  PROVIDER_MODES,
  ProviderError,
  createLastKnown,
  memoryLastKnownStore,
  selectImplementation,
} from "../src/platform/adapters/index.ts";
import { CAPTCHA_IMPLEMENTATIONS } from "../src/platform/adapters/captcha/index.ts";
import { KMS_IMPLEMENTATIONS } from "../src/platform/adapters/kms/index.ts";
import { MAIL_IMPLEMENTATIONS } from "../src/platform/adapters/mail/index.ts";
import { OBJECT_STORAGE_IMPLEMENTATIONS } from "../src/platform/adapters/object-storage/index.ts";
import { EXCHANGE_RATE_IMPLEMENTATIONS } from "../src/platform/adapters/reference/exchange-rates/index.ts";
import { FX_RATE_FEEDS, fxRateFeed } from "../src/modules/fx-rates/adapters/feeds/index.ts";

const KEY_PROVIDERS = {
  mail: MAIL_IMPLEMENTATIONS,
  kms: KMS_IMPLEMENTATIONS,
  captcha: CAPTCHA_IMPLEMENTATIONS,
  "object-storage": OBJECT_STORAGE_IMPLEMENTATIONS,
  "exchange-rates": EXCHANGE_RATE_IMPLEMENTATIONS,
  "fx-rate-feed": FX_RATE_FEEDS,
} as const;

describe("NFR-05@PoC FR 5: providers behind an abstraction, two implementations of each key provider", () => {
  it("NFR-05@PoC FR 5: every key provider ships a test and a live implementation, both factories", () => {
    for (const [name, impls] of Object.entries(KEY_PROVIDERS)) {
      expect(typeof impls.test, `${name}.test`).toBe("function");
      expect(typeof impls.live, `${name}.live`).toBe("function");
      expect(Object.isFrozen(impls), `${name} frozen`).toBe(true);
    }
  });

  it("NFR-05@PoC FR 5: the mode alone selects the implementation, without a change in the caller", () => {
    expect([...PROVIDER_MODES].sort()).toEqual(["live", "test"]);
    const calls: string[] = [];
    const impls = {
      test: () => (calls.push("test"), "synthetic"),
      live: (o: { url: string }) => (calls.push(`live:${o.url}`), "real"),
    };
    expect(selectImplementation("test", impls, () => ({ url: "x" }))).toBe("synthetic");
    expect(selectImplementation("live", impls, () => ({ url: "x" }))).toBe("real");
    expect(calls).toEqual(["test", "live:x"]);
  });

  it("NFR-05@PoC FR 5: the test mode needs no live options and the exchange-rate feed keeps one interface", async () => {
    const synthetic = fxRateFeed("test", () => {
      throw new Error("live options must not be read in test mode");
    });
    const nbu = fxRateFeed("live", () => ({ fetch: async () => new Response("[]") }));
    expect(synthetic.name).toBe("synthetic");
    expect(nbu.name).toBe("nbu");
    expect(Object.keys(synthetic).sort()).toEqual(Object.keys(nbu).sort());
    const rates = await synthetic.dailyRates("2026-03-02");
    expect(rates.length).toBeGreaterThan(0);
  });
});

describe("NFR-05@PoC EC1: a provider answer in an unexpected format is refused and the last stored value is shown", () => {
  const unexpected = [
    "not json at all",
    '{"unexpected":"object"}',
    '[{"cc":"USD","rate":"abc","exchangedate":"02.03.2026"}]',
    '[{"cc":"USD","rate":-5,"exchangedate":"02.03.2026"}]',
  ];

  it("NFR-05@PoC EC1: the live feed turns an unexpected format into an invalid-response provider error", async () => {
    for (const body of unexpected) {
      const feed = fxRateFeed("live", () => ({
        fetch: async () => new Response(body, { status: 200 }),
        policy: { retry: { maxAttempts: 1 } },
      }));
      const error = await feed.dailyRates("2026-03-02").catch((e: unknown) => e);
      expect(error, body).toBeInstanceOf(ProviderError);
      expect((error as ProviderError).kind).toBe("invalid-response");
    }
  });

  it("NFR-05@PoC EC1: after such an answer the reader gets the last known value, marked stale with its date", async () => {
    let now = Date.parse("2026-03-02T08:00:00.000Z");
    const clock = { now: () => now, setTimeout: () => undefined, clearTimeout: () => undefined };
    const lastKnown = createLastKnown<readonly string[]>({ store: memoryLastKnownStore(), clock });
    const good = await lastKnown.read("rates", async () => ["USD 41.5"]);
    expect(good.stale).toBe(false);
    now = Date.parse("2026-03-03T08:00:00.000Z");
    const feed = fxRateFeed("live", () => ({
      fetch: async () => new Response("<html>maintenance</html>", { status: 200 }),
      policy: { retry: { maxAttempts: 1 } },
    }));
    const shown = await lastKnown.read("rates", async () => {
      await feed.dailyRates("2026-03-03");
      return ["never"];
    });
    expect(shown).toEqual({ value: ["USD 41.5"], asOf: "2026-03-02T08:00:00.000Z", stale: true });
  });
});
