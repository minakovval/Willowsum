import { Money, convert } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import type { AdapterClock } from "../../../../platform/adapters/index.ts";
import { recordingFetch } from "../../../../platform/adapters/testing.ts";
import { ECB_BASE, crossRate } from "../../domain/index.ts";
import { ecbRateFeed, parseEcbRates } from "./index.ts";

/** Security review of PR #1119: the ECB answer, the outbound call and the money math of the ECB rates. */
const T = Date.UTC(2026, 10, 12, 14, 0);
const instantClock: AdapterClock = {
  now: () => T,
  setTimeout: (callback, ms) => {
    if (ms < 10_000) queueMicrotask(callback);
    return 0;
  },
  clearTimeout: () => undefined,
};
/** Every timer fires at once, the call's time limit included. */
const expiringClock: AdapterClock = {
  now: () => T,
  setTimeout: (callback) => {
    queueMicrotask(callback);
    return 0;
  },
  clearTimeout: () => undefined,
};
const one = (code: string, rate: string) =>
  `<Cube time="2026-11-12"><Cube currency="${code}" rate="${rate}"/></Cube>`;
const ecbDay = (code: string, rate: string) =>
  new Map(parseEcbRates(one(code, rate), "2026-11-12").map((r) => [r.currency, r.rate]));

describe("sec#1119: ECB answer, outbound call and conversion", () => {
  it("only the ECB host is called, with no query; a redirect is never followed", async () => {
    const rec = recordingFetch(
      () => new Response(null, { status: 302, headers: { location: "https://evil.test/" } }),
    );
    const feed = ecbRateFeed({ fetch: rec.fetch, clock: instantClock, random: () => 0 });
    await expect(feed.dailyRates("2026-11-12")).rejects.toMatchObject({ kind: "rejected" });
    expect(rec.requests.map((r) => [new URL(r.url).host, new URL(r.url).search, r.redirect])).toEqual([
      ["www.ecb.europa.eu", "", "manual"],
    ]);
  });

  it("a hung ECB fails the call with «timeout», never waits forever", async () => {
    const feed = ecbRateFeed({
      fetch: () => new Promise<Response>(() => undefined),
      clock: expiringClock,
      random: () => 0,
    });
    await expect(feed.dailyRates("2026-11-12")).rejects.toMatchObject({ kind: "timeout" });
  });

  it("a DTD, internal or external entities are never resolved: an entity in place of a rate refuses the answer", () => {
    const dtd = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "1.25"><!ENTITY x SYSTEM "file:///etc/hostname">
      <!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>`;
    for (const rate of ["&a;", "&x;", "&b;", "&#49;"])
      expect(() => parseEcbRates(dtd + one("USD", rate), "2026-11-12"), rate).toThrow(/plain number/);
  });

  it("a large hostile answer is refused in linear time (no catastrophic backtracking in the patterns)", () => {
    const junk = '<Cube currency="USD" rate="' + "1".repeat(200_000) + " ".repeat(200_000);
    const started = performance.now();
    expect(() => parseEcbRates(`<Cube time="2026-11-12">${junk}`, "2026-11-12")).toThrow();
    const spaces = "<Cube" + " ".repeat(300_000) + "currency";
    expect(() => parseEcbRates(`<Cube time="2026-11-12">${spaces}`, "2026-11-12")).toThrow();
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("a row for the euro itself is skipped, never stored as a rate of the base (the table refuses EUR)", () => {
    const xml =
      '<Cube time="2026-11-12"><Cube currency="EUR" rate="2"/><Cube currency="USD" rate="1.25"/></Cube>';
    expect(parseEcbRates(xml, "2026-11-12").map((r) => r.currency)).toEqual(["USD"]);
  });

  it("a rate the ECB publishes is kept exactly (no rounding before display): EUR → CZK at 24.325 is 24.325", () => {
    expect(
      crossRate("EUR", "CZK", "2026-11-12", "ECB", ecbDay("CZK", "24.325"), ECB_BASE).rate.toFixed(),
    ).toBe("24.325");
    expect(
      crossRate("EUR", "ISK", "2026-11-12", "ECB", ecbDay("ISK", "147.5"), ECB_BASE).rate.toFixed(),
    ).toBe("147.5");
  });

  it("an exact half at display rounds half to even from the published rate: 1.00 EUR = 24.325 CZK shows 24.32, 1 EUR = 147.5 ISK shows 148", () => {
    const show = (code: string, published: string) => {
      const rate = crossRate("EUR", code, "2026-11-12", "ECB", ecbDay(code, published), ECB_BASE);
      return convert(Money.of("1.00", "EUR"), rate, "2026-11-12").to.toDisplayDecimal().toFixed();
    };
    expect(show("CZK", "24.325")).toBe("24.32");
    expect(show("ISK", "147.5")).toBe("148");
  });

  it("a cross pair through the euro divides once: USD → PLN = 4 / 1.25 = 3.2, PLN → USD = 0.3125", () => {
    const day = new Map([...ecbDay("USD", "1.25"), ...ecbDay("PLN", "4")]);
    expect(crossRate("USD", "PLN", "2026-11-12", "ECB", day, ECB_BASE).rate.toFixed()).toBe("3.2");
    expect(crossRate("PLN", "USD", "2026-11-12", "ECB", day, ECB_BASE).rate.toFixed()).toBe("0.3125");
    expect(crossRate("USD", "EUR", "2026-11-12", "ECB", day, ECB_BASE).rate.toFixed()).toBe("0.8");
  });
});
