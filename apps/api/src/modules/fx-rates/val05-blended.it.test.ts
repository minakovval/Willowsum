import { Decimal } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import type { BlendedRateFeed, FxRefreshEvent } from "./application/index.ts";
import { createFxRates, startBlendedRatesRefresh, startFxRatesRefresh, type FxClock } from "./index.ts";

/** The third source on a real PostgreSQL (VAL-05@accounts FR 6 to FR 8); the sources answer synthetically. */
const DAY = 24 * 60 * 60 * 1000;
const TODAY = "2026-12-28";
let db: RealModulesDatabase;
let t = Date.UTC(2026, 11, 28, 12, 0);
const clock: FxClock = { now: () => t, setTimeout: () => 0, clearTimeout: () => undefined };

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysOf = (from: string, to: string) => {
  const out: string[] = [];
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += DAY) out.push(iso(ms));
  return out;
};

/** A feed of `value` for every day asked; `broken` makes a request fail. */
function source(
  value = "4",
  broken: (from: string) => boolean = () => false,
  // Two days per request keep the test small: the first and the last of the range.
  days: (from: string, to: string) => string[] = (from, to) => [...new Set([from, to])],
) {
  const asked: [string, string][] = [];
  const feed: BlendedRateFeed = {
    name: "invented",
    async ratesBetween(from, to) {
      asked.push([from, to]);
      if (broken(from)) throw new Error("unavailable");
      return days(from, to).flatMap((date) =>
        ["KES", "UAH", "USD"].map((currency) => ({
          currency,
          rate: new Decimal(currency === "KES" ? value : currency === "UAH" ? "48" : "1.2"),
          date,
          source: "FRANKFURTER",
          base: "EUR",
        })),
      );
    },
  };
  return { feed, asked };
}

async function update(feed: BlendedRateFeed) {
  const events: FxRefreshEvent[] = [];
  const loop = startBlendedRatesRefresh({
    db: db.databases.for("fx-rates"),
    mode: "test",
    feed,
    clock,
    report: (e) => events.push(e),
  })!;
  const outcome = await loop.attempt();
  await loop.stop();
  return { outcome, events: events.map((e) => e.kind) };
}

async function seed(table: "rates" | "eur_rates", rows: [string, string, string][]) {
  for (const [d, c, r] of rows)
    await db.owner.query(
      `INSERT INTO fx_rates.${table} (rate_date, currency, rate, source, fetched_at) VALUES ($1, $2, $3, $4, now())`,
      [d, c, r, table === "rates" ? "NBU" : "ECB"],
    );
}
async function blended(rows: [string, string, string][]) {
  for (const [d, c, r] of rows)
    await db.owner.query(
      `INSERT INTO fx_rates.blended_rates (currency, rate_date, rate, source, fetched_at) VALUES ($2, $1, $3, 'FRANKFURTER', now())`,
      [d, c, r],
    );
}
const stored = async (date: string) =>
  (
    await db.owner.query<{ rate: string }>(
      "SELECT rate::float8::text AS rate FROM fx_rates.blended_rates WHERE currency = 'KES' AND rate_date = $1",
      [date],
    )
  ).rows[0]?.rate;

const fx = () => createFxRates({ db: db.databases.for("fx-rates"), now: () => t });
/** Both readings of one pair and date: the single one and the list's. */
async function read(from: string, to: string, date: string) {
  const single = await fx()
    .rate(from, to, date)
    .then(
      (q) => q.rate,
      () => null,
    );
  const [listed] = await fx().rates([{ from, to, date }]);
  expect(listed?.rate.toFixed()).toBe(single?.rate.toFixed());
  expect([listed?.date, listed?.source]).toEqual([single?.date, single?.source]);
  return (
    single && { rate: single.rate.toDecimalPlaces(6).toFixed(), date: single.date, source: single.source }
  );
}

beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.owner.query(
    "TRUNCATE fx_rates.rates, fx_rates.eur_rates, fx_rates.updates, fx_rates.stale_alerts, fx_rates.blended_rates, fx_rates.blended_updates",
  );
  t = Date.UTC(2026, 11, 28, 12, 0);
});

describe("VAL-05@accounts: loading the third source (real PostgreSQL)", () => {
  it("VAL-05@accounts FR 7, AC10: the first update stores the current year, then each year back to 1999, newest first", async () => {
    const { feed, asked } = source();
    expect((await update(feed)).outcome).toBe("updated");
    expect(asked[0]).toEqual(["2026-01-01", TODAY]);
    expect(asked[1]).toEqual(["2025-01-01", "2025-12-31"]);
    expect(asked.at(-1)).toEqual(["1999-01-01", "1999-12-31"]);
    expect(asked).toHaveLength(28);
    expect(await stored("1999-01-01")).toBe("4");
  });

  it("VAL-05@accounts AC11: a failed older year leaves the update successful; the next one asks only for what is missing", async () => {
    const first = source("4", (from) => from === "2024-01-01");
    expect(await update(first.feed)).toEqual({ outcome: "updated", events: ["past-failed", "updated"] });
    t += DAY;
    const next = source();
    await update(next.feed);
    expect(next.asked.slice(0, 2)).toEqual([
      ["2026-12-25", "2026-12-29"],
      ["2024-01-01", "2024-12-31"],
    ]);
  });

  it("VAL-05@accounts AC11: after downtime the gap is filled with one request per calendar year", async () => {
    await blended([
      ["1999-01-01", "KES", "4"],
      ["2025-11-10", "KES", "4"],
    ]);
    const { feed, asked } = source();
    await update(feed);
    expect(asked).toEqual([
      ["2025-11-07", "2025-12-31"],
      ["2026-01-01", TODAY],
    ]);
  });

  it("VAL-05@accounts AC11: a year stored from its middle is asked again from 1 January to the day before", async () => {
    await blended([
      ["2024-06-15", "KES", "4"],
      [TODAY, "KES", "4"],
    ]);
    const { feed, asked } = source();
    await update(feed);
    expect(asked.slice(1, 3)).toEqual([
      ["2024-01-01", "2024-06-14"],
      ["2023-01-01", "2023-12-31"],
    ]);
  });

  it.each([
    ["only its first day", (from: string) => [from]],
    ["only its last day", (_: string, to: string) => [to]],
  ])(
    "VAL-05@accounts AC11: an older year answered with %s is not stored and is asked again",
    async (_, days) => {
      const partial = source(
        "4",
        () => false,
        (from, to) => (from === "2025-01-01" ? days(from, to) : [...new Set([from, to])]),
      );
      expect(await update(partial.feed)).toEqual({ outcome: "updated", events: ["past-failed", "updated"] });
      expect(await stored("2025-01-01")).toBeUndefined();
      expect(await stored("2025-12-31")).toBeUndefined();
      t += DAY;
      const next = source();
      await update(next.feed);
      expect(next.asked[1]).toEqual(["2025-01-01", "2025-12-31"]);
    },
  );

  it("VAL-05@accounts AC11: a past year of a gap answered in part fails the update and stores nothing of it", async () => {
    await blended([
      ["1999-01-04", "KES", "4"],
      ["2025-11-10", "KES", "4"],
    ]);
    const { feed } = source(
      "4",
      () => false,
      (from) => [from],
    );
    expect((await update(feed)).outcome).toBe("failed");
    expect(await stored("2025-11-07")).toBeUndefined();
  });

  it("VAL-05@accounts AC12: only the rates of the last 3 days and today's are replaced", async () => {
    await blended([["1999-01-01", "KES", "9"]]);
    await blended(daysOf("2026-12-22", TODAY).map((d) => [d, "KES", "9"]));
    // The source answers every day of the range with another rate.
    const { feed } = source("5", () => false, daysOf);
    await update(feed);
    const after = [];
    for (const day of daysOf("2026-12-22", TODAY)) after.push(await stored(day));
    expect(after).toEqual(["9", "9", "9", "5", "5", "5", "5"]);
  });

  it("VAL-05@accounts AC13: a failure of the third source does not fail the official update, and the other way round", async () => {
    const official = startFxRatesRefresh({
      db: db.databases.for("fx-rates"),
      mode: "test",
      clock,
      report: () => undefined,
    });
    expect((await update(source("4", () => true).feed)).outcome).toBe("failed");
    expect(await official.attempt()).toBe("updated");
    await official.stop();
    await db.owner.query("TRUNCATE fx_rates.rates, fx_rates.eur_rates, fx_rates.updates");
    const failing = startFxRatesRefresh({
      db: db.databases.for("fx-rates"),
      mode: "test",
      feed: { name: "down", dailyRates: () => Promise.reject(new Error("down")) },
      clock,
      report: () => undefined,
    });
    expect(await failing.attempt()).toBe("failed");
    await failing.stop();
    expect((await update(source().feed)).outcome).toBe("updated");
  });

  it("VAL-05@accounts FR 6: the synthetic mode starts no load", () => {
    expect(
      startBlendedRatesRefresh({
        db: db.databases.for("fx-rates"),
        mode: "test",
        clock,
        report: () => undefined,
      }),
    ).toBeNull();
  });
});

describe("VAL-05@accounts: which source serves a pair (real PostgreSQL)", () => {
  it("VAL-05@accounts AC14: a current NBU or ECB rate stays exactly what it was", async () => {
    await seed("rates", [
      [TODAY, "USD", "40"],
      [TODAY, "EUR", "45"],
      // A weekend and a holiday behind: still within 3 days of the third source's day.
      ["2026-12-25", "KZT", "0.08"],
    ]);
    await seed("eur_rates", [["2026-12-25", "USD", "1.1"]]);
    const pairs = [
      ["USD", "UAH"],
      ["EUR", "USD"],
      ["KZT", "UAH"],
      ["USD", "EUR"],
    ] as const;
    const before = await Promise.all(pairs.map(([a, b]) => read(a, b, TODAY)));
    await blended([
      [TODAY, "USD", "1.5"],
      [TODAY, "UAH", "60"],
      [TODAY, "KZT", "500"],
    ]);
    expect(await Promise.all(pairs.map(([a, b]) => read(a, b, TODAY)))).toEqual(before);
    expect(before.map((r) => r!.source)).toEqual(["NBU", "ECB", "NBU", "ECB"]);
  });

  it("VAL-05@accounts AC15: a currency only the third source has converts, both legs of one date, with the hryvnia too", async () => {
    await seed("rates", [[TODAY, "USD", "40"]]);
    await blended([
      ["2026-12-20", "KES", "100"],
      ["2026-12-20", "UAH", "50"],
      ["2026-12-27", "KES", "160"],
      // No hryvnia on the 27th: the pair takes the 20th for both.
    ]);
    expect(await read("KES", "UAH", TODAY)).toEqual({
      rate: "0.5",
      date: "2026-12-20",
      source: "FRANKFURTER",
    });
    expect(await read("EUR", "KES", TODAY)).toEqual({
      rate: "160",
      date: "2026-12-27",
      source: "FRANKFURTER",
    });
    expect(await read("KES", "EUR", "2026-12-21")).toEqual({
      rate: "0.01",
      date: "2026-12-20",
      source: "FRANKFURTER",
    });
    expect(await read("KES", "UAH", "2026-12-19")).toBeNull();
    expect(await read("KES", "GEL", TODAY)).toBeNull();
  });

  it("VAL-05@accounts AC16: a whole NBU load 10 days behind keeps the NBU's rate and amount", async () => {
    await seed("rates", [
      ["2026-12-18", "USD", "40"],
      ["2026-12-18", "KZT", "0.08"],
    ]);
    const pairs = [
      ["KZT", "UAH"],
      ["USD", "UAH"],
    ] as const;
    const before = await Promise.all(pairs.map(([a, b]) => read(a, b, TODAY)));
    await blended([
      [TODAY, "USD", "1.5"],
      [TODAY, "KZT", "500"],
      [TODAY, "UAH", "60"],
    ]);
    expect(await Promise.all(pairs.map(([a, b]) => read(a, b, TODAY)))).toEqual(before);
    expect(before).toEqual([
      { rate: "0.08", date: "2026-12-18", source: "NBU" },
      { rate: "40", date: "2026-12-18", source: "NBU" },
    ]);
  });

  it("VAL-05@accounts AC16: a currency the NBU stopped publishing while USD goes on takes the third source", async () => {
    await seed("rates", [
      ["2026-12-20", "KZT", "0.08"],
      ["2026-12-23", "USD", "40"],
    ]);
    await blended([
      ["2026-12-27", "KZT", "500"],
      ["2026-12-27", "UAH", "50"],
    ]);
    // 3 days behind the NBU's own newest day: still published.
    expect((await read("KZT", "UAH", TODAY))!.source).toBe("NBU");
    await seed("rates", [["2026-12-24", "USD", "40"]]);
    expect(await read("KZT", "UAH", TODAY)).toEqual({
      rate: "0.1",
      date: "2026-12-27",
      source: "FRANKFURTER",
    });
    // On a date before the source moved on, the NBU's still serves.
    expect((await read("KZT", "UAH", "2026-12-23"))!.source).toBe("NBU");
  });

  it("VAL-05@accounts AC16: a dropped currency keeps the official rate when the third source has nothing newer", async () => {
    await seed("rates", [
      ["2026-12-10", "KZT", "0.08"],
      [TODAY, "USD", "40"],
    ]);
    await blended([
      ["2026-12-10", "KZT", "500"],
      ["2026-12-10", "UAH", "50"],
    ]);
    expect((await read("KZT", "UAH", TODAY))!.source).toBe("NBU");
  });

  it("VAL-05@accounts AC16: a currency the ECB stopped publishing while others go on takes the third source", async () => {
    await seed("eur_rates", [
      ["2026-12-20", "ISK", "150"],
      [TODAY, "USD", "1.1"],
    ]);
    await blended([[TODAY, "ISK", "160"]]);
    expect(await read("EUR", "ISK", TODAY)).toEqual({ rate: "160", date: TODAY, source: "FRANKFURTER" });
  });

  it("VAL-05@accounts AC16: over the ECB's Easter holidays its amount stays", async () => {
    // Thursday before Good Friday; the next ECB day is after Easter Monday, 2026-04-06.
    await seed("eur_rates", [
      ["2026-04-02", "ISK", "150"],
      ["2026-04-02", "USD", "1.1"],
    ]);
    await seed("rates", [["2026-04-06", "USD", "40"]]);
    const before = await read("EUR", "ISK", "2026-04-06");
    await blended([["2026-04-06", "ISK", "160"]]);
    expect(await read("EUR", "ISK", "2026-04-06")).toEqual(before);
    expect(before).toEqual({ rate: "150", date: "2026-04-02", source: "ECB" });
  });

  it("VAL-05@accounts AC16: a past hole of a whole source keeps the older official rate after the source goes on", async () => {
    // Nothing from 2026-12-11 to 2026-12-27; a later day must not make the earlier ones look dropped.
    await seed("rates", [
      ["2026-12-10", "KZT", "0.08"],
      [TODAY, "USD", "40"],
    ]);
    await seed("eur_rates", [
      ["2026-12-10", "ISK", "150"],
      [TODAY, "USD", "1.1"],
    ]);
    await blended([
      ["2026-12-20", "KZT", "500"],
      ["2026-12-20", "UAH", "50"],
      ["2026-12-20", "ISK", "160"],
    ]);
    expect(await read("KZT", "UAH", "2026-12-20")).toEqual({
      rate: "0.08",
      date: "2026-12-10",
      source: "NBU",
    });
    expect(await read("EUR", "ISK", "2026-12-20")).toEqual({
      rate: "150",
      date: "2026-12-10",
      source: "ECB",
    });
  });

  it("VAL-05@accounts AC15: HRK has no third-source rate from 2023, only the fixed one", async () => {
    await blended([
      [TODAY, "HRK", "7"],
      [TODAY, "USD", "1.2"],
    ]);
    expect(await read("HRK", "USD", TODAY)).toBeNull();
  });
});
