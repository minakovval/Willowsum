import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { outgoingFieldViolations, type AdapterClock } from "../../../../platform/adapters/index.ts";
import { recordingFetch } from "../../../../platform/adapters/testing.ts";
import {
  combinedRateFeed,
  ecbRateFeed,
  fxRateFeed,
  nbuRateFeed,
  OFFICIAL_RATES_PORT,
  parseEcbHistory,
  parseNbuRange,
  syntheticRateFeed,
} from "./index.ts";

/** Past rates (VAL-05@accounts): cuts of the sources' real answer formats. */
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const NBU = read("nbu-range-2026-12-11.json");
const ECB = read("ecb-eurofxref-hist-2026-12-24.xml");

const instantClock: AdapterClock = {
  now: () => Date.UTC(2026, 11, 12, 14, 0),
  setTimeout: (callback, ms) => {
    if (ms < 10_000) queueMicrotask(callback);
    return 0;
  },
  clearTimeout: () => undefined,
};
const options = (answer: (r: Request) => Response) => {
  const recorder = recordingFetch(answer);
  return {
    recorder,
    options: { fetch: recorder.fetch, clock: instantClock, random: () => 0, history: true },
  };
};
const item = (patch: Record<string, unknown> = {}) => ({
  exchangedate: "11.12.2026",
  cc: "USD",
  rate: 45.5,
  units: 1,
  rate_per_unit: 45.5,
  ...patch,
});
const parse = (items: unknown[]) => parseNbuRange(JSON.stringify(items), "2026-12-11", "2026-12-11");

describe("VAL-05@accounts: the NBU's range answer", () => {
  it("VAL-05@accounts FR 3: the rate of one unit is taken from rate_per_unit, not from rate per `units`; unknown codes are skipped", () => {
    const rates = parseNbuRange(NBU, "2026-12-11", "2026-12-12");
    expect(
      rates.filter((r) => r.date === "2026-12-11").map((r) => [r.currency, r.rate.toFixed(), r.source]),
    ).toEqual([
      ["AED", "12.3208", "NBU"],
      ["VND", "0.0017414", "NBU"],
      ["EUR", "49.1597", "NBU"],
      ["HUF", "0.133729", "NBU"],
      ["USD", "45.2543", "NBU"],
    ]);
    expect(rates).toHaveLength(10);
    expect(parse([item(), item({ cc: "___" })]).map((r) => r.currency)).toEqual(["USD"]);
  });

  it("VAL-05@accounts FR 3: a range answer is refused whole when a rate disagrees with its unit rate, repeats, leaves the range, lacks the last day or is implausible", () => {
    const refused: [string, unknown[]][] = [
      ["rate != rate_per_unit * units", [item({ units: 10 })]],
      ["no rate_per_unit", [item({ rate_per_unit: undefined })]],
      ["currency twice on a date", [item(), item()]],
      ["a date before the range", [item(), item({ cc: "EUR", exchangedate: "10.12.2026" })]],
      ["a date after the range", [item(), item({ cc: "EUR", exchangedate: "12.12.2026" })]],
      ["too small", [item({ rate: 0.0000001, rate_per_unit: 0.0000001 })]],
      ["too large", [item({ rate: 20000000, rate_per_unit: 20000000 })]],
      ["empty", []],
    ];
    for (const [name, items] of refused) expect(() => parse(items), name).toThrow();
    expect(() => parseNbuRange(JSON.stringify([item()]), "2026-12-11", "2026-12-12")).toThrow(/last asked/);
  });

  it("VAL-05@accounts FR 2: one request asks every day of the range for all currencies, and only its declared fields", async () => {
    const { recorder, options: o } = options(() => new Response(NBU));
    await nbuRateFeed(o).ratesBetween!("2026-12-11", "2026-12-12");
    expect(recorder.requests.map((r) => r.url)).toEqual([
      "https://bank.gov.ua/NBU_Exchange/exchange_site?start=20261211&end=20261212&sort=exchangedate&order=asc&json=",
    ]);
    expect(
      await outgoingFieldViolations(OFFICIAL_RATES_PORT.operations.ratesBetween, recorder.requests),
    ).toEqual([]);
  });

  it("VAL-05@accounts FR 2: of a longer range the NBU is asked only the newest 3 years; the ECB's file gives all of it", async () => {
    const { recorder, options: o } = options(() => new Response(JSON.stringify([item()])));
    await nbuRateFeed(o).ratesBetween!("2014-12-12", "2026-12-11");
    expect(recorder.requests.map((r) => new URL(r.url).searchParams.get("start"))).toEqual(["20231212"]);
    const ecb = options(() => new Response(ECB));
    const rates = await ecbRateFeed(ecb.options).ratesBetween!("2014-12-12", "2026-12-24");
    expect(rates.some((r) => r.date === "2026-12-11")).toBe(true);
  });

  it("VAL-05@accounts FR 3: an older part needs a rate within 7 days of its start and of its end, and is checked as today's part otherwise", async () => {
    const answer = (items: unknown[]) => options(() => new Response(JSON.stringify(items))).options;
    const older = (items: unknown[], to: string) => nbuRateFeed(answer(items)).olderRates!("2026-12-04", to);
    await expect(older([item()], "2026-12-18")).resolves.toHaveLength(1);
    await expect(older([item()], "2026-12-19")).rejects.toThrow();
    await expect(older([item({ units: 10 })], "2026-12-11")).rejects.toThrow();
    await expect(older([item(), item()], "2026-12-11")).rejects.toThrow();
    await expect(older([item()], "2026-12-10")).rejects.toThrow();
    await expect(older([item({ rate: 2e7, rate_per_unit: 2e7 })], "2026-12-11")).rejects.toThrow();
    const combined = combinedRateFeed([nbuRateFeed(answer([item()])), ecbRateFeed(answer([]))]);
    await expect(combined.olderRates!("2026-12-04", "2026-12-11")).resolves.toHaveLength(1);
  });

  it("VAL-05@accounts FR 3: an older part whose first rate is more than 7 days after its start is refused", async () => {
    const feed = () => nbuRateFeed(options(() => new Response(JSON.stringify([item()]))).options);
    await expect(feed().olderRates!("2026-12-04", "2026-12-11")).resolves.toHaveLength(1);
    await expect(feed().olderRates!("2026-12-03", "2026-12-11")).rejects.toThrow();
    // The newest part is checked for its end only.
    await expect(feed().ratesBetween!("2026-12-03", "2026-12-11")).resolves.toHaveLength(1);
  });

  it("VAL-05@accounts FR 3: the newest part without a rate of today is refused: the 7 days are for older parts", async () => {
    const feed = () => nbuRateFeed(options(() => new Response(JSON.stringify([item()]))).options);
    await expect(feed().ratesBetween!("2026-12-01", "2026-12-11")).resolves.toHaveLength(1);
    await expect(feed().ratesBetween!("2026-12-01", "2026-12-12")).rejects.toThrow();
  });

  it("VAL-05@accounts FR 2: the range request reads an answer of several MiB, and a failed one is not repeated at once", async () => {
    const padded = `${NBU}${" ".repeat(13 * 1024 * 1024)}`;
    const big = options(() => new Response(padded));
    await expect(nbuRateFeed(big.options).ratesBetween!("2026-12-11", "2026-12-12")).resolves.toHaveLength(
      10,
    );
    const down = options(() => new Response("", { status: 503 }));
    await expect(nbuRateFeed(down.options).ratesBetween!("2026-12-11", "2026-12-12")).rejects.toThrow();
    expect(down.recorder.requests).toHaveLength(1);
  });
});

describe("VAL-05@accounts: the ECB's history file", () => {
  it("VAL-05@accounts FR 3: only the days of the range are kept, each with the date it was published for", () => {
    const rates = parseEcbHistory(ECB, "2026-12-11", "2026-12-15");
    expect([...new Set(rates.map((r) => r.date))]).toEqual(["2026-12-15", "2026-12-14", "2026-12-11"]);
    expect(rates.find((r) => r.date === "2026-12-11" && r.currency === "USD")).toMatchObject({
      source: "ECB",
      base: "EUR",
    });
    expect(rates.find((r) => r.date === "2026-12-11" && r.currency === "USD")!.rate.toFixed()).toBe("1.082");
  });

  it("VAL-05@accounts FR 3: a range without a working day still gives the latest day, as the daily file does; a broken file is refused", () => {
    const weekend = parseEcbHistory(ECB, "2026-12-12", "2026-12-13");
    expect([...new Set(weekend.map((r) => r.date))]).toEqual(["2026-12-11"]);
    expect(() => parseEcbHistory("<html/>", "2026-12-11", "2026-12-15")).toThrow();
    const twice = '<Cube time="2026-12-11"><Cube currency="USD" rate="1.1"/></Cube>';
    expect(() => parseEcbHistory(twice + twice, "2026-12-11", "2026-12-15")).toThrow(/twice/);
    const bad = '<Cube time="2026-12-11"><Cube currency="USD" rate="-1"/></Cube>';
    expect(() => parseEcbHistory(bad, "2026-12-11", "2026-12-15")).toThrow();
  });

  it("VAL-05@accounts FR 3: the history is read from eurofxref-hist.xml, several MiB, in one request", async () => {
    const { recorder, options: o } = options(() => new Response(`${ECB}${" ".repeat(9 * 1024 * 1024)}`));
    const rates = await ecbRateFeed(o).ratesBetween!("2026-12-23", "2026-12-24");
    expect(rates).toHaveLength(6);
    expect(recorder.requests.map((r) => r.url)).toEqual([
      "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml",
    ]);
  });

  it("VAL-05@accounts FR 5: only sources with a past offer it: a combined feed when all do, never the synthetic one", () => {
    const o = options(() => new Response("")).options;
    const plain = { ...o, history: false };
    expect(combinedRateFeed([nbuRateFeed(o), ecbRateFeed(o)]).ratesBetween).toBeDefined();
    expect(combinedRateFeed([nbuRateFeed(o), ecbRateFeed(plain)]).ratesBetween).toBeUndefined();
    expect(fxRateFeed("live", () => o).ratesBetween).toBeDefined();
    expect(fxRateFeed("live", () => plain).ratesBetween).toBeUndefined();
    expect(syntheticRateFeed().ratesBetween).toBeUndefined();
    expect(ecbRateFeed(o).olderRates).toBeUndefined();
    expect(fxRateFeed("live", () => o).olderRates).toBeDefined();
    expect(fxRateFeed("live", () => plain).olderRates).toBeUndefined();
  });
});
