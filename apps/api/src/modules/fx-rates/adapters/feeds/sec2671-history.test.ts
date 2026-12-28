import { describe, expect, it } from "vitest";
import type { AdapterClock } from "../../../../platform/adapters/index.ts";
import { recordingFetch } from "../../../../platform/adapters/testing.ts";
import { ecbRateFeed, nbuRateFeed, parseNbuRange } from "./index.ts";

/** Security review of PR #2671: guards of the range answers that no other test holds. */
const DAY = "2026-12-11";
/** The answer as source text: `JSON.stringify` would turn a small or a long number into another one. */
const row = (rate: string, cc = "USD") =>
  `{"exchangedate":"11.12.2026","cc":"${cc}","rate":${rate},"units":1,"rate_per_unit":${rate}}`;
const parse = (...rows: string[]) => parseNbuRange(`[${rows.join(",")}]`, DAY, DAY);

const clock: AdapterClock = {
  now: () => Date.UTC(2026, 11, 12, 14, 0),
  setTimeout: (callback, ms) => {
    if (ms < 10_000) queueMicrotask(callback);
    return 0;
  },
  clearTimeout: () => undefined,
};
const feedOptions = (answer: () => Response) => {
  const recorder = recordingFetch(answer);
  return { recorder, options: { fetch: recorder.fetch, clock, random: () => 0, history: true } };
};

describe("sec#2671: the range answers of the rate sources", () => {
  it("VAL-05@accounts FR 3 (sec#2671): a rate below the plausible range is refused by the bound, not by its number format", () => {
    expect(() => parse(row("0.0000001"))).toThrow(/plausible/);
    expect(parse(row("0.000001"))).toHaveLength(1);
  });

  it("VAL-05@accounts FR 3 (sec#2671): the rate keeps every digit of the answer's text, never through a float", () => {
    expect(parse(row("45.123456789012345678"))[0]!.rate.toFixed()).toBe("45.123456789012345678");
  });

  it("VAL-05@accounts FR 3 (sec#2671): a row of the hryvnia itself is skipped", () => {
    expect(parse(row("1", "UAH"), row("45.5")).map((r) => r.currency)).toEqual(["USD"]);
  });

  it("VAL-05@accounts FR 4 (sec#2671): an answer over 16 MiB is refused, and the ECB's file is not asked again at once", async () => {
    const big = " ".repeat(16 * 1024 * 1024);
    const nbu = feedOptions(() => new Response(`[${row("45.5")}]${big}`));
    await expect(nbuRateFeed(nbu.options).ratesBetween!(DAY, DAY)).rejects.toThrow();
    const day = `<Cube time="${DAY}"><Cube currency="USD" rate="1.1"/></Cube>`;
    const ecb = feedOptions(() => new Response(`${day}${big}`));
    await expect(ecbRateFeed(ecb.options).ratesBetween!(DAY, DAY)).rejects.toThrow();
    const down = feedOptions(() => new Response("", { status: 503 }));
    await expect(ecbRateFeed(down.options).ratesBetween!(DAY, DAY)).rejects.toThrow();
    expect(down.recorder.requests).toHaveLength(1);
  });

  it("VAL-05@accounts FR 4 (sec#2671): a broken answer is refused at its first broken row, without an error for each", () => {
    let issues = 0;
    try {
      parse(...Array.from({ length: 1000 }, () => "{}"));
    } catch (error) {
      issues = (error as { issues: unknown[] }).issues.length;
    }
    expect(issues).toBeGreaterThan(0);
    expect(issues).toBeLessThan(10);
  });
});
