import { describe, expect, it } from "vitest";
import { recordingFetch } from "../../../../platform/adapters/testing.ts";
import { FRANKFURTER_MAX_BYTES, frankfurterRateFeed, parseFrankfurterRates } from "./frankfurter.ts";

/** Security review of PR #2692: hostile or broken answers of the third source (VAL-05@accounts FR 6, FR 7). */
const FROM = "2026-01-01";
const TO = "2026-12-28";
const row = (quote: string, rate: string, date = "2026-01-02") =>
  `{"date":"${date}","base":"EUR","quote":"${quote}","rate":${rate}}`;

describe("VAL-05@accounts: a hostile answer of the third source (sec#2692)", () => {
  it("VAL-05@accounts FR 7 (sec#2692): a broken answer is refused at its first broken row, without an error for each", () => {
    let issues = 0;
    try {
      parseFrankfurterRates(`[${Array.from({ length: 1000 }, () => "{}").join(",")}]`, FROM, TO);
    } catch (error) {
      issues = (error as { issues: unknown[] }).issues.length;
    }
    expect(issues).toBeGreaterThan(0);
    expect(issues).toBeLessThan(10);
  });

  it("VAL-05@accounts AC9 (sec#2692): a known currency dated before the asked range is skipped", () => {
    const rates = parseFrankfurterRates(
      `[${row("USD", "1.1", "2025-12-30")},${row("USD", "1.2")}]`,
      FROM,
      TO,
    );
    expect(rates.map((r) => r.date)).toEqual(["2026-01-02"]);
  });

  it.each(["0.0000009", "1000000000001"])(
    "VAL-05@accounts AC9 (sec#2692): the rate %s just outside the bounds refuses the answer",
    (rate) => {
      expect(() => parseFrankfurterRates(`[${row("USD", "1.1")},${row("KES", rate)}]`, FROM, TO)).toThrow();
    },
  );

  it("VAL-05@accounts FR 6 (sec#2692): an answer over the size limit, a 503 and a redirect are refused, each after one request", async () => {
    const good = `[${row("USD", "1.1")}]`;
    const answers = [
      () => new Response(good + " ".repeat(FRANKFURTER_MAX_BYTES)),
      () => new Response("", { status: 503 }),
      () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } }),
    ];
    for (const answer of answers) {
      const recorder = recordingFetch(answer);
      const feed = frankfurterRateFeed({ fetch: recorder.fetch, random: () => 0 });
      await expect(feed.ratesBetween(FROM, TO)).rejects.toThrow();
      expect(recorder.requests).toHaveLength(1);
      expect(recorder.requests[0]!.redirect).toBe("manual");
    }
  });
});
