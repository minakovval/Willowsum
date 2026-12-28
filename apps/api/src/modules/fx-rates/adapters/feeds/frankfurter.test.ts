import { describe, expect, it } from "vitest";
import { recordingFetch } from "../../../../platform/adapters/testing.ts";
import { blendedRateFeed, frankfurterRateFeed, parseFrankfurterRates } from "./frankfurter.ts";

/** The third source's answers (VAL-05@accounts FR 6); invented rows, never the network. */
const row = (date: string, quote: string, rate: string, base = "EUR") =>
  `{"date":"${date}","base":"${base}","quote":"${quote}","rate":${rate}}`;
const answer = (...rows: string[]) => `[${rows.join(",")}]`;
const parse = (text: string) => parseFrankfurterRates(text, "2026-01-01", "2026-12-28");

describe("VAL-05@accounts: the third source of rates", () => {
  it("VAL-05@accounts AC9: rates are read from the text, never through a float", () => {
    const [usd, vef] = parse(
      answer(row("2026-01-02", "USD", "1.10000000000000000001"), row("2026-01-02", "KES", "1.5e2")),
    );
    expect(usd).toMatchObject({ currency: "USD", date: "2026-01-02", source: "FRANKFURTER", base: "EUR" });
    expect(usd!.rate.toFixed()).toBe("1.10000000000000000001");
    expect(vef!.rate.toFixed()).toBe("150");
  });

  it("VAL-05@accounts AC9: unknown units, crypto, metals, the euro, a withdrawn kuna and days before the asked range are skipped", () => {
    const rates = parse(
      answer(
        row("2025-12-30", "ANG", "2.1"),
        row("2026-01-02", "USD", "1.1"),
        row("2026-01-02", "BTC", "0.0000217"),
        row("2026-01-02", "XAU", "0.0005"),
        row("2026-01-02", "CNH", "8.1"),
        row("2026-01-02", "EUR", "1"),
        row("2026-01-02", "HRK", "7.5"),
      ),
    );
    expect(rates.map((r) => r.currency)).toEqual(["USD"]);
  });

  it.each([
    ["a later date than asked", answer(row("2026-12-29", "USD", "1.1"))],
    [
      "a currency twice on one date",
      answer(row("2026-01-02", "USD", "1.1"), row("2026-01-02", "USD", "1.2")),
    ],
    ["another base", answer(row("2026-01-02", "USD", "1.1", "USD"))],
    ["a rate as a string", answer(row("2026-01-02", "USD", '"1.1"'))],
    ["a zero rate", answer(row("2026-01-02", "USD", "0"))],
    ["a negative rate", answer(row("2026-01-02", "USD", "-1.1"))],
    ["a rate out of range", answer(row("2026-01-02", "USD", "1e30"))],
    ["no known row", answer(row("2026-01-02", "BTC", "0.1"))],
    ["not an array", '{"message":"slow down"}'],
  ])("VAL-05@accounts AC9: an answer with %s is refused whole", (_, text) => {
    expect(() => parse(text)).toThrow();
  });

  it("VAL-05@accounts FR 6: the request sends the base and the two dates only, without a key", async () => {
    const recorder = recordingFetch(() => new Response(answer(row("2026-01-02", "USD", "1.1"))));
    const feed = frankfurterRateFeed({ fetch: recorder.fetch, random: () => 0 });
    expect(await feed.ratesBetween("2026-01-01", "2026-01-02")).toHaveLength(1);
    const url = new URL(recorder.requests[0]!.url);
    expect(`${url.origin}${url.pathname}`).toBe("https://api.frankfurter.dev/v2/rates");
    expect([...url.searchParams]).toEqual([
      ["base", "EUR"],
      ["from", "2026-01-01"],
      ["to", "2026-01-02"],
    ]);
  });

  it("VAL-05@accounts FR 6: the synthetic mode has no third source", () => {
    expect(blendedRateFeed("test")).toBeNull();
    expect(blendedRateFeed("live")?.name).toBe("frankfurter");
  });
});
