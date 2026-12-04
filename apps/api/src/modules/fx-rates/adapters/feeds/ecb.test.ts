import { readFileSync } from "node:fs";
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { type AdapterClock } from "../../../../platform/adapters/index.ts";
import { recordingFetch } from "../../../../platform/adapters/testing.ts";
import { NBU_SOURCE } from "../../domain/index.ts";
import {
  combinedRateFeed,
  ecbRateFeed,
  fxRateFeed,
  nbuRateFeed,
  parseEcbRates,
  syntheticRateFeed,
} from "./index.ts";

/** Recorded (synthetic) answers in the formats of the real ones: no test calls the ECB or the NBU. */
const ECB_XML = readFileSync(
  new URL("./fixtures/ecb-eurofxref-daily-2026-11-12.xml", import.meta.url),
  "utf8",
);
const NBU_JSON = readFileSync(new URL("./fixtures/nbu-exchange-2026-11-12.json", import.meta.url), "utf8");
const T = Date.UTC(2026, 10, 12, 14, 0);
const instantClock: AdapterClock = {
  now: () => T,
  setTimeout: (callback, ms) => {
    if (ms < 10_000) queueMicrotask(callback);
    return 0;
  },
  clearTimeout: () => undefined,
};
const body = (text: string, status = 200) => new Response(text, { status });

function sources(answer: (url: URL) => Response) {
  const recorder = recordingFetch((r) => answer(new URL(r.url)));
  const options = { fetch: recorder.fetch, clock: instantClock, random: () => 0 };
  return { recorder, ecb: ecbRateFeed(options), nbu: nbuRateFeed(options) };
}

describe("VAL-05@PoC v2: the ECB adapter and the two sources", () => {
  it("VAL-05@PoC v2 FR 3: the ECB's rates come from the recorded file as Decimals, inverted to «1 currency = x EUR», source ECB, base EUR", async () => {
    const { ecb, recorder } = sources(() => body(ECB_XML));
    const rates = await ecb.dailyRates("2026-11-12");
    expect(recorder.requests.map((r) => r.url)).toEqual([
      "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
    ]);
    // 1 EUR = 1.25 USD → 1 USD = 0.8 EUR; the code ZZZ is no known currency and is skipped.
    expect(rates.map((r) => [r.currency, r.rate.toFixed(), r.date, r.source, r.base])).toEqual([
      ["USD", "0.8", "2026-11-12", "ECB", "EUR"],
      ["JPY", "0.00625", "2026-11-12", "ECB", "EUR"],
      ["PLN", "0.25", "2026-11-12", "ECB", "EUR"],
      ["GBP", "1.25", "2026-11-12", "ECB", "EUR"],
      ["CHF", "1.041666666666666667", "2026-11-12", "ECB", "EUR"],
    ]);
    expect(rates.every((r) => r.rate instanceof Decimal)).toBe(true);
  });

  it("VAL-05@PoC v2 FR 3: the inversion keeps 18 decimals rounded half to even (1/0.96 and 1/3 are not exact)", () => {
    const [third] = parseEcbRates(
      '<Cube time="2026-11-12"><Cube currency="USD" rate="3"/></Cube>',
      "2026-11-12",
    );
    expect(third!.rate.toFixed()).toBe("0.333333333333333333");
    const [twoThirds] = parseEcbRates(
      '<Cube time="2026-11-12"><Cube currency="USD" rate="1.5"/></Cube>',
      "2026-11-12",
    );
    expect(twoThirds!.rate.toFixed()).toBe("0.666666666666666667");
  });

  it("VAL-05@PoC v2 FR 3: an answer with a later date, a repeated currency, a broken rate or nothing known is refused whole", async () => {
    const one = (rate: string, time = "2026-11-12") =>
      `<Cube time="${time}"><Cube currency="USD" rate="${rate}"/></Cube>`;
    expect(() => parseEcbRates(one("1.25", "2026-11-13"), "2026-11-12")).toThrow(/later date/);
    expect(() =>
      parseEcbRates(
        '<Cube time="2026-11-12"><Cube currency="USD" rate="1.2"/><Cube currency="USD" rate="1.3"/></Cube>',
        "2026-11-12",
      ),
    ).toThrow(/twice/);
    for (const bad of ["0", "-1", "1e3", "abc", "0.00000001", "9999999"])
      expect(() => parseEcbRates(one(bad), "2026-11-12"), bad).toThrow();
    expect(() => parseEcbRates("<Cube/>", "2026-11-12")).toThrow(/No date/);
    expect(() => parseEcbRates('<Cube time="2026-11-12"></Cube>', "2026-11-12")).toThrow(/No known/);
    // Through the feed an invalid answer is a provider failure, not stored rates.
    const { ecb } = sources(() => body(one("abc")));
    await expect(ecb.dailyRates("2026-11-12")).rejects.toThrow();
    await expect(ecb.dailyRates("12.11.2026")).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("VAL-05@PoC v2 FR 3: the live feed asks both sources and returns the NBU's rates to the hryvnia and the ECB's to the euro", async () => {
    const { nbu, ecb, recorder } = sources((url) => body(url.host === "bank.gov.ua" ? NBU_JSON : ECB_XML));
    const feed = combinedRateFeed([nbu, ecb]);
    expect(feed.name).toBe("nbu+ecb");
    const rates = await feed.dailyRates("2026-11-12");
    expect(recorder.requests.map((r) => new URL(r.url).host).sort()).toEqual([
      "bank.gov.ua",
      "www.ecb.europa.eu",
    ]);
    expect(rates.filter((r) => r.source === NBU_SOURCE)).toHaveLength(5);
    expect(rates.filter((r) => r.base === "EUR")).toHaveLength(5);
  });

  it("VAL-05@PoC v2 FR 3, FR 4: either source failing fails the whole update — a half update is never returned", async () => {
    for (const down of ["bank.gov.ua", "www.ecb.europa.eu"]) {
      const { nbu, ecb } = sources((url) =>
        url.host === down ? body("down", 503) : body(url.host === "bank.gov.ua" ? NBU_JSON : ECB_XML),
      );
      await expect(combinedRateFeed([nbu, ecb]).dailyRates("2026-11-12"), down).rejects.toThrow();
    }
    expect(() => combinedRateFeed([])).toThrow(/needs a source/);
  });

  it("VAL-05@PoC v2 FR 5: the feed is chosen by the mode: synthetic in test, the two live sources in live — callers see one interface", () => {
    expect(fxRateFeed("test").name).toBe(syntheticRateFeed().name);
    expect(fxRateFeed("live").name).toBe("nbu+ecb");
  });
});
